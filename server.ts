import { readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createBuilder, type Builder } from "./agent.ts";

const PORT = 4224;
const HOST = "127.0.0.1";
const ROOT = import.meta.dir;
const APPS_ROOT = join(ROOT, "apps");
const APPS_PREFIX = `${APPS_ROOT}/`;
const STT_COMMAND = [
  "/Library/Frameworks/Python.framework/Versions/3.13/bin/python3.13",
  "stt-daemon.py",
];

type Socket = { send(data: string): unknown };
type PendingRequest = {
  resolve: (text: string) => void;
  reject: (error: Error) => void;
};
type SttProcess = {
  stdin: { write(data: string): unknown };
  stdout: ReadableStream<Uint8Array>;
  exited: Promise<number>;
};


const clients = new Set<Socket>();
const pending = new Map<number, PendingRequest>();
let stt: SttProcess | null = null;
let sttReady = false;
let agentWorking = false;
let activeApp: string | null = null;
let requestId = 0;
let audioId = 0;
let restartTimes: number[] = [];

function statusFrame() {
  return {
    type: "status",
    stt: sttReady ? "ready" : "loading",
    agent: agentWorking ? "working" : "idle",
  };
}

function send(socket: Socket, frame: object) {
  try {
    socket.send(JSON.stringify(frame));
  } catch {
    clients.delete(socket);
  }
}

function broadcast(frame: object) {
  for (const socket of clients) send(socket, frame);
}

function rejectPending(error: Error) {
  for (const request of pending.values()) request.reject(error);
  pending.clear();
}

function handleSttLine(process: SttProcess, line: string) {
  if (process !== stt || !line.trim()) return;
  try {
    const parsed: unknown = JSON.parse(line);
    if (parsed === null || typeof parsed !== "object") throw new Error("Antwort ist kein Objekt");
    if ("ready" in parsed && parsed.ready === true) {
      sttReady = true;
      broadcast(statusFrame());
      return;
    }
    if (!("id" in parsed) || typeof parsed.id !== "number") return;
    const request = pending.get(parsed.id);
    if (!request) return;
    pending.delete(parsed.id);
    if ("error" in parsed && typeof parsed.error === "string") request.reject(new Error(parsed.error));
    else request.resolve("text" in parsed && typeof parsed.text === "string" ? parsed.text : "");
  } catch (error) {
    console.error("Ungültige Antwort des STT-Daemons:", error);
  }
}

async function readStt(process: SttProcess) {
  const decoder = new TextDecoder();
  let buffered = "";
  for await (const chunk of process.stdout) {
    buffered += decoder.decode(chunk, { stream: true });
    let newline: number;
    while ((newline = buffered.indexOf("\n")) >= 0) {
      handleSttLine(process, buffered.slice(0, newline));
      buffered = buffered.slice(newline + 1);
    }
  }
  handleSttLine(process, buffered + decoder.decode());
}

function scheduleSttRestart() {
  const now = Date.now();
  restartTimes = restartTimes.filter((time) => now - time < 60_000);
  if (restartTimes.length >= 3) {
    console.error("STT-Daemon dauerhaft gescheitert");
    broadcast({ type: "error", text: "STT-Daemon dauerhaft gescheitert" });
    return;
  }
  restartTimes.push(now);
  console.error("STT-Daemon beendet, starte neu");
  queueMicrotask(startStt);
}

function sttExited(process: SttProcess) {
  if (process !== stt) return;
  stt = null;
  sttReady = false;
  rejectPending(new Error("STT-Daemon beendet"));
  broadcast(statusFrame());
  scheduleSttRestart();
}

function startStt() {
  try {
    const process: SttProcess = Bun.spawn(STT_COMMAND, {
      cwd: ROOT,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "inherit",
    });
    stt = process;
    void readStt(process).catch((error) => console.error("STT-Ausgabe fehlgeschlagen:", error));
    void process.exited.then(() => sttExited(process));
  } catch (error) {
    console.error("STT-Daemon konnte nicht starten:", error);
    sttReady = false;
    broadcast(statusFrame());
    scheduleSttRestart();
  }
}

function requestStt(wav: string, prompt: string): Promise<string> {
  const stdin = stt?.stdin;
  if (!sttReady || !stdin) return Promise.reject(new Error("STT lädt noch"));
  const id = ++requestId;
  const deferred = Promise.withResolvers<string>();
  pending.set(id, deferred);
  try {
    stdin.write(`${JSON.stringify({ id, wav, prompt })}\n`);
  } catch (error) {
    pending.delete(id);
    deferred.reject(error instanceof Error ? error : new Error("STT-Anfrage fehlgeschlagen"));
  }
  return deferred.promise;
}

function wavFile(pcm: Uint8Array) {
  const wav = new Uint8Array(44 + pcm.byteLength);
  const view = new DataView(wav.buffer);
  wav.set(new TextEncoder().encode("RIFF"), 0);
  view.setUint32(4, 36 + pcm.byteLength, true);
  wav.set(new TextEncoder().encode("WAVEfmt "), 8);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 32_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  wav.set(new TextEncoder().encode("data"), 36);
  view.setUint32(40, pcm.byteLength, true);
  wav.set(pcm, 44);
  return wav;
}

function bytesOf(message: unknown): Uint8Array | null {
  if (message instanceof ArrayBuffer) return new Uint8Array(message);
  if (ArrayBuffer.isView(message)) {
    return new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
  }
  return null;
}

async function appManifests(): Promise<unknown[]> {
  try {
    const entries = await readdir(APPS_ROOT, { withFileTypes: true });
    const manifests: unknown[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const file = Bun.file(join(APPS_ROOT, entry.name, "manifest.json"));
      if (!(await file.exists())) continue;
      try {
        manifests.push(await file.json());
      } catch (error) {
        console.error(`Ungültiges Manifest für ${entry.name}:`, error);
      }
    }
    return manifests;
  } catch (error) {
    console.error("Apps konnten nicht gelesen werden:", error);
    return [];
  }
}

async function currentAppSlugs() {
  const manifests = await appManifests();
  return manifests.flatMap((manifest) => {
    if (manifest && typeof manifest === "object" && "slug" in manifest && typeof manifest.slug === "string") {
      return [manifest.slug];
    }
    return [];
  });
}

function notFound() {
  return new Response("Nicht gefunden", { status: 404 });
}

async function serveFile(path: string) {
  try {
    if ((await stat(path)).isDirectory()) path = join(path, "index.html");
    const file = Bun.file(path);
    return (await file.exists()) ? new Response(file) : notFound();
  } catch {
    return notFound();
  }
}

async function sttPrompt(): Promise<string> {
  const names = (await appManifests())
    .flatMap((manifest) => {
      const entry = manifest as { name?: unknown; aliases?: unknown };
      const aliases = Array.isArray(entry.aliases) ? entry.aliases : [];
      return [entry.name, ...aliases].filter((value) => typeof value === "string") as string[];
    });
  return `Sprachbefehle: Agent, App, Karl, VibeHoc, öffne, schließe, stopp. Apps: ${[...new Set(names)].join(", ")}.`;
}

async function handleAudio(socket: Socket, pcm: Uint8Array) {
  if (!sttReady) return send(socket, { type: "error", text: "STT lädt noch" });
  const wav = join(tmpdir(), `vibehoc-${Date.now()}-${++audioId}.wav`);
  try {
    await Bun.write(wav, wavFile(pcm));
    broadcast({ type: "transcript", text: await requestStt(wav, await sttPrompt()) });
  } catch (error) {
    console.error("Transkription fehlgeschlagen:", error);
    send(socket, { type: "error", text: "Transkription fehlgeschlagen" });
  } finally {
    // VIBEHOC_KEEP_WAV=1 behält Aufnahmen für ein Real-A/B des STT-Bias (mit/ohne prompt).
    if (!process.env.VIBEHOC_KEEP_WAV) await rm(wav, { force: true }).catch(() => undefined);
  }
}

async function handleText(socket: Socket, raw: string, builder: Builder) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    send(socket, { type: "error", text: "Ungültige Nachricht" });
    return;
  }
  if (parsed === null || typeof parsed !== "object" || !("type" in parsed)) {
    send(socket, { type: "error", text: "Ungültige Nachricht" });
    return;
  }
  if (parsed.type === "prompt") {
    if (!("text" in parsed) || typeof parsed.text !== "string") {
      return send(socket, { type: "error", text: "Ungültiger Prompt" });
    }
    try {
      await builder.send(parsed.text, { activeApp, apps: await currentAppSlugs() });
    } catch (error) {
      console.error("Agent-Anfrage fehlgeschlagen:", error);
      send(socket, { type: "error", terminal: true, text: "Agent-Anfrage fehlgeschlagen" });
    }
  } else if (parsed.type === "abort") {
    builder.abort();
  } else if (parsed.type === "ui") {
    activeApp = "activeApp" in parsed && typeof parsed.activeApp === "string" ? parsed.activeApp : null;
  }
}

startStt();
const builder = await createBuilder({
  onDelta: (text) => broadcast({ type: "agent_delta", text }),
  onTurnEnd: (text) => {
    agentWorking = false;
    broadcast({ type: "agent_turn_end", text });
    broadcast(statusFrame());
  },
  onToolActivity: (name, phase, detail) => {
    if (phase === "start" && !agentWorking) {
      agentWorking = true;
      broadcast(statusFrame());
    }
    broadcast({ type: "tool_activity", name, phase, detail });
  },
  onOpenApp: (slug) => {
    activeApp = slug;
    broadcast({ type: "open_app", slug });
  },
  onCloseApp: () => {
    activeApp = null;
    broadcast({ type: "close_app" });
  },
  onAppsChanged: () => broadcast({ type: "apps_changed" }),
});

Bun.serve({
  hostname: HOST,
  port: PORT,
  async fetch(request, runtimeServer) {
    const url = new URL(request.url);
    let pathname: string;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return notFound();
    }
    if (pathname === "/ws") {
      return runtimeServer.upgrade(request) ? undefined : new Response("WebSocket-Upgrade fehlgeschlagen", { status: 400 });
    }
    if (request.method !== "GET") return notFound();
    if (pathname === "/api/apps") return Response.json(await appManifests());
    if (pathname === "/") return serveFile(join(ROOT, "shell", "index.html"));
    if (pathname === "/vibehoc-sdk.js") return serveFile(join(ROOT, "shell", "vibehoc-sdk.js"));
    if (pathname.startsWith("/shell/")) {
      const file = resolve(ROOT, `.${pathname}`);
      return file.startsWith(`${ROOT}/shell/`) ? serveFile(file) : notFound();
    }
    if (pathname.startsWith("/apps/")) {
      const file = resolve(ROOT, `.${pathname}`);
      return file.startsWith(APPS_PREFIX) ? serveFile(file) : notFound();
    }
    return notFound();
  },
  websocket: {
    open(socket) {
      clients.add(socket);
      send(socket, statusFrame());
    },
    message(socket, message) {
      if (typeof message === "string") void handleText(socket, message, builder);
      else {
        const pcm = bytesOf(message);
        if (pcm) void handleAudio(socket, pcm);
      }
    },
    close(socket) {
      clients.delete(socket);
    },
  },
});

console.log(`VibeHoc läuft auf http://${HOST}:${PORT}`);
