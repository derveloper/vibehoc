import { progress, progressFail } from "./progress.js";
import { initTts, isSpeaking, speak, stopSpeech } from "./tts.js";
const $ = selector => document.querySelector(selector);
const frame = $("#appframe");
const startCard = $("#startcard");
const chips = $("#appchips");
const appTitle = $("#apptitle");
const micDot = $("#micdot");
const micLabel = $("#miclabel");
const toolStatus = $("#toolstatus");
const muteButton = $("#mutebutton");
const log = $("#transcriptlog");
const textForm = $("#textform");
const textInput = $("#textinput");
const connectionStatus = $("#connectionstatus");
const HALLUCINATIONS = ["untertitel", "amara.org", "copyright", "vielen dank fürs zuschauen"];
const WS_URL = "ws://127.0.0.1:4224/ws";
let socket;
let reconnectDelay = 1000;
let reconnectTimer;
let manifests = [];
let currentSlug = null;
let muted = false;
let micReady = false;
let worklet;
let audioContext;
let sttState = "loading";
let agentWorking = false;
const tools = new Map();
let toolActivity = "";
let liveLine;
let liveText = "";
let liveTimer;
let voiceId = 0;
const pendingVoices = new Map();
let lastLevel = 0;
let turnState = "idle"; // idle | active | aborting
let beepUntil = 0;
let beepCtx = null;
function addLog(text, tone = "grey") {
  const line = document.createElement("div");
  line.className = `log-entry log-${tone}`;
  line.textContent = text;
  log.append(line);
  log.scrollTop = log.scrollHeight;
  return line;
}
function sendJson(message) {
  if (socket?.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify(message));
  return true;
}

function sendUi() {
  sendJson({ type: "ui", activeApp: currentSlug });
}

function sendPrompt(text) {
  if (turnState === "aborting") {
    addLog("Abbruch läuft — gleich nochmal versuchen", "orange");
    return;
  }
  stopSpeech();
  if (!sendJson({ type: "prompt", text })) {
    addLog("Keine Verbindung zum Server", "red");
    return;
  }
  turnState = "active";
  progress.reset();
}

function connect() {
  clearTimeout(reconnectTimer);
  connectionStatus.textContent = "verbindet…";
  const nextSocket = new WebSocket(WS_URL);
  nextSocket.binaryType = "arraybuffer";
  socket = nextSocket;
  nextSocket.addEventListener("open", () => {
    if (socket !== nextSocket) return;
    reconnectDelay = 1000;
    connectionStatus.textContent = "verbunden";
    sendUi();
  });
  nextSocket.addEventListener("message", event => {
    if (typeof event.data !== "string") return;
    try {
      handleServerFrame(JSON.parse(event.data));
    } catch {
      addLog("Ungültige Servernachricht", "red");
    }
  });
  nextSocket.addEventListener("close", () => {
    if (socket !== nextSocket) return;
    connectionStatus.textContent = "getrennt";
    turnState = "idle";
    failTurn("Verbindung getrennt");
    reconnectTimer = setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 10000);
  });
}

function updateStatus() {
  const runningTool = [...tools.keys()][0];
  const working = agentWorking || tools.size > 0;
  const listening = micReady && !muted && sttState === "ready";
  const status = isSpeaking() ? "speaking" : working ? "working" : listening ? "listening" : micReady && !muted ? "loading" : "off";
  micDot.className = `dot ${status}`;
  micLabel.textContent = !micReady ? "Mikrofon aus"
    : muted ? "Stumm"
    : isSpeaking() ? "Spricht"
    : sttState !== "ready" ? "STT lädt…"
    : "Hört zu";
  toolStatus.textContent = runningTool ? `Werkzeug: ${runningTool} läuft` : working ? toolActivity || "Agent arbeitet" : toolActivity;
}

function setWorkletFlag(type, value) {
  worklet?.port.postMessage({ type, value });
}

function playBeep(freq = 880, ms = 120, count = 1) {
  const tones = Math.max(1, Math.min(10, Math.floor(Number(count) || 1)));
  const dur = Math.max(20, Math.min(2000, Number(ms) || 120));
  const total = tones * dur + (tones - 1) * 60;
  beepUntil = Date.now() + total + 300;
  setWorkletFlag("suppress", true);
  try {
    const ctx = audioContext ?? (beepCtx ??= new AudioContext());
    ctx.resume();
    const f = Math.max(80, Math.min(4000, Number(freq) || 880));
    for (let index = 0; index < tones; index++) {
      const start = ctx.currentTime + index * (dur + 60) / 1000;
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = "square";
      oscillator.frequency.value = f;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.12, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + dur / 1000);
      oscillator.connect(gain).connect(ctx.destination);
      oscillator.start(start);
      oscillator.stop(start + dur / 1000 + 0.01);
    }
  } catch {}
  setTimeout(() => {
    if (!isSpeaking() && Date.now() >= beepUntil) setWorkletFlag("suppress", false);
  }, total + 300);
}


async function startMicrophone() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    audioContext = new AudioContext();
    audioContext.resume().catch(() => {});
    await audioContext.audioWorklet.addModule("/shell/vad-worklet.js");
    const source = audioContext.createMediaStreamSource(stream);
    worklet = new AudioWorkletNode(audioContext, "vad");
    const silent = audioContext.createGain();
    silent.gain.value = 0;
    source.connect(worklet).connect(silent).connect(audioContext.destination);
    worklet.port.onmessage = ({ data }) => {
      if (data?.type === "utterance") sendUtterance(data.pcm);
      if (data?.type === "level") showLevel(data.rms);
    };
    micReady = true;
    setWorkletFlag("mute", muted);
    updateStatus();
  } catch {
    addLog("Mikrofon konnte nicht gestartet werden", "red");
    micReady = false;
    updateStatus();
  }
}

function sendUtterance(pcm) {
  if (socket?.readyState === WebSocket.OPEN && pcm instanceof Int16Array) socket.send(pcm.buffer);
}

function showLevel(rms) {
  const now = performance.now();
  if (now - lastLevel < 100) return;
  lastLevel = now;
  micDot.style.setProperty("--level", Math.min(1, rms / 0.08));
}

function toggleMute() {
  muted = !muted;
  muteButton.textContent = muted ? "🔇" : "🎤";
  muteButton.setAttribute("aria-label", muted ? "Mikrofon einschalten" : "Mikrofon stummschalten");
  setWorkletFlag("mute", muted);
  if (!muted) audioContext?.resume();
  updateStatus();
}

function findApp(name) {
  const query = name.trim().toLowerCase().replace(/[.!?,]+$/g, "");
  return manifests.find(app => [app.name, ...(app.aliases || [])].some(alias => {
    const candidate = String(alias).toLowerCase();
    return candidate === query || candidate.includes(query) || query.includes(candidate);
  }));
}

function openApp(slug) {
  if (!/^[a-z0-9-]+$/.test(slug)) return;
  currentSlug = slug;
  const app = manifests.find(candidate => candidate.slug === slug);
  appTitle.textContent = app?.name || slug;
  frame.src = `/apps/${encodeURIComponent(slug)}/`;
  frame.hidden = false;
  startCard.hidden = true;
  sendUi();
  updateStatus();
}

function closeApp() {
  currentSlug = null;
  frame.removeAttribute("src");
  frame.hidden = true;
  startCard.hidden = false;
  appTitle.textContent = "keine";
  sendUi();
}

function renderApps() {
  chips.replaceChildren();
  if (!manifests.length) {
    chips.textContent = "Noch keine Apps verfügbar.";
    return;
  }
  for (const app of manifests) {
    const button = document.createElement("button");
    button.className = "app-chip";
    button.type = "button";
    button.innerHTML = `${escapeHtml(app.name)}<small>${escapeHtml(app.description || "App öffnen")}</small>`;
    button.addEventListener("click", () => openApp(app.slug));
    chips.append(button);
  }
  if (currentSlug) appTitle.textContent = manifests.find(app => app.slug === currentSlug)?.name || currentSlug;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
}

async function loadApps(reloadActive = false) {
  try {
    const response = await fetch("/api/apps");
    if (!response.ok) throw new Error("apps");
    const data = await response.json();
    manifests = Array.isArray(data) ? data.filter(app => /^[a-z0-9-]+$/.test(app?.slug || "")) : [];
    renderApps();
    if (reloadActive && currentSlug && frame.src) frame.src = frame.src;
  } catch {
    addLog("Apps konnten nicht geladen werden", "red");
  }
}

function offerToApp(text) {
  const id = ++voiceId;
  return new Promise(resolve => {
    const timeout = setTimeout(() => {
      pendingVoices.delete(id);
      resolve(false);
    }, 300);
    pendingVoices.set(id, { resolve, timeout });
    frame.contentWindow?.postMessage({ type: "vibehoc:voice", id, text }, "*");
  });
}

async function route(textValue) {
  const text = String(textValue || "").trim();
  const lower = text.toLowerCase();
  if (lower.length < 2 || HALLUCINATIONS.some(fragment => lower.includes(fragment))) {
    addLog(`⤫ ${text || "verworfen"}`, "grey");
    return;
  }
  if (/^(?:stopp?|stop)\s+agent|^agent\s+(?:stopp?|abbrechen)/.test(lower)) {
    sendJson({ type: "abort" });
    if (turnState === "active") turnState = "aborting";
    stopSpeech();
    failTurn("Abgebrochen");
    addLog("Agent abgebrochen", "orange");
    return;
  }
  const agentMatch = text.match(/^(hey\s+)?(agent|karl)[,:.!]?\s+(.+)$/i);
  if (agentMatch) {
    const prompt = agentMatch[3].trim();
    addLog(`→ Agent: ${prompt}`, "blue");
    sendPrompt(prompt);
    return;
  }
  const openMatch = lower.match(/^(öffne|starte|zeige?)\s+(die\s+)?(app\s+)?(.+)$/) || lower.match(/^wechsle\s+zu\s+(.+)$/);
  if (openMatch) {
    const requested = openMatch[4] || openMatch[1];
    const app = findApp(requested);
    if (app) {
      openApp(app.slug);
      addLog(`App geöffnet: ${app.name}`, "green");
      return;
    }
  }
  if (/(schließ|schliess)e?\s+(die\s+)?app/.test(lower)) {
    closeApp();
    addLog("App geschlossen", "orange");
    return;
  }
  const appMatch = text.match(/^app[,:.!]?\s+(.+)$/i);
  if (appMatch) {
    if (!currentSlug) {
      addLog("Keine App offen", "orange");
      return;
    }
    const command = appMatch[1].trim();
    const handled = await offerToApp(command);
    addLog(handled ? `✓ App: ${command}` : `⤫ App hat's nicht verstanden: ${command}`, handled ? "green" : "grey");
    return;
  }
  addLog(`⤫ ignoriert (sag „Agent, …" oder „App, …"): ${text}`, "grey");
}

function queueDelta(text) {
  liveText += text;
  progress.setLive(liveText);
  if (!liveLine) liveLine = addLog("", "blue");
  if (liveTimer) return;
  liveTimer = setTimeout(() => {
    liveTimer = null;
    if (liveLine) liveLine.textContent = liveText;
    log.scrollTop = log.scrollHeight;
  }, 90);
}

function finishDelta() {
  clearTimeout(liveTimer);
  liveTimer = null;
  liveLine?.remove();
  liveLine = null;
  liveText = "";
}

function failTurn(label) {
  // turnState wird vom Aufrufer gesetzt (Abort behält "aborting" bis zum turn_end).
  finishDelta();
  agentWorking = false;
  tools.clear();
  toolActivity = "";
  updateStatus();
  progressFail(label);
}
function handleServerFrame(message) {
  switch (message?.type) {
    case "transcript": route(message.text); break;
    case "agent_delta": queueDelta(String(message.text || "")); break;
    case "agent_turn_end": {
      const endedState = turnState;
      turnState = "idle";
      finishDelta();
      agentWorking = false;
      toolActivity = "";
      updateStatus();
      if (endedState === "aborting") {
        progressFail("Abgebrochen");
        if (message.text) addLog(message.text, "grey");
      } else if (endedState === "active") {
        progress.finish();
        if (message.text) {
          addLog(message.text, "violet");
          speak(message.text);
        }
      }
      break;
    }
    case "open_app": openApp(message.slug); break;
    case "close_app": closeApp(); break;
    case "apps_changed": loadApps(true); break;
    case "tool_activity":
      toolActivity = `${String(message.name || "Werkzeug")}: ${message.phase === "start" ? "läuft" : "fertig"}`;
      progress.step(String(message.name || "Werkzeug"), message.phase, typeof message.detail === "string" ? message.detail : undefined);
      if (message.phase === "start") tools.set(message.name, (tools.get(message.name) || 0) + 1);
      if (message.phase === "end") {
        const active = (tools.get(message.name) || 1) - 1;
        active > 0 ? tools.set(message.name, active) : tools.delete(message.name);
      }
      updateStatus();
      break;
    case "status":
      sttState = message.stt === "ready" ? "ready" : "loading";
      agentWorking = message.agent === "working";
      updateStatus();
      break;
    case "error":
      addLog(String(message.text || "Serverfehler"), "red");
      if (message.terminal) {
        turnState = "idle";
        failTurn("Fehler");
      }
      break;
  }
}
window.addEventListener("message", event => {
  if (event.source !== frame.contentWindow) return;
  const message = event.data;
  if (message?.type === "vibehoc:speak") speak(message.text);
  if (message?.type === "vibehoc:beep") playBeep(message.freq, message.ms, message.count);
  if (message?.type === "vibehoc:handled") {
    const pending = pendingVoices.get(message.id);
    if (!pending) return;
    clearTimeout(pending.timeout);
    pendingVoices.delete(message.id);
    pending.resolve(Boolean(message.handled));
  }
});

muteButton.addEventListener("click", toggleMute);
textForm.addEventListener("submit", event => {
  event.preventDefault();
  const text = textInput.value;
  textInput.value = "";
  route(text);
});

initTts({
  setSuppress: value => setWorkletFlag("suppress", value),
  onChange: updateStatus,
  holdSuppress: () => Date.now() < beepUntil,
  onWarn: message => addLog(message, "grey"),
});
connect();
loadApps();
startMicrophone();
updateStatus();
