import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createAgentSession,
  SessionManager,
  type CustomTool,
} from "@oh-my-pi/pi-coding-agent";
import { z } from "zod/v4";

export interface BuilderEvents {
  onDelta(text: string): void;
  onTurnEnd(fullText: string): void;
  onToolActivity(name: string, phase: "start" | "end", detail?: string): void;
  onOpenApp(slug: string): void;
  onCloseApp(): void;
  onAppsChanged(): void;
}

export interface Builder {
  send(
    text: string,
    ui: { activeApp: string | null; apps: string[] },
  ): Promise<void>;
  abort(): void;
  dispose(): Promise<void>;
}

const APPS_DIR = join(import.meta.dir, "apps");
const SLUG = /^[a-z0-9-]+$/;

const BUILDER_PROMPT = `Du bist der VibeHoc-Builder. Du baust und wartest Micro-Apps unter apps/<slug>/ und steuerst eine Sprach-UI.

1. Jede App liegt in apps/<slug>/ und enthält manifest.json ({name, slug, aliases[], description}) und index.html. Nutze alles in einer index.html mit Inline-CSS und -JavaScript, außer weitere Dateien sind wirklich nötig. Slugs dürfen nur [a-z0-9-] enthalten.
2. Jede index.html bindet <script src="/vibehoc-sdk.js"></script> ein und verwendet vibehoc.onVoice(fn), vibehoc.speak(text) und vibehoc.beep({freq, ms, count}). Der onVoice-Handler gibt nur bei eindeutig app-bezogenen Befehlen true zurück, sonst false.
3. Sprachbefehle sind deutsch; Zahlen können als Wörter wie „fünfundvierzig“ kommen und müssen robust verarbeitet werden. Gestalte große Schrift, hohen Kontrast und ein dunkles Theme, das aus zwei Metern lesbar ist.
4. Rufe nach jedem Anlegen oder Ändern einer App vibehoc_reload auf. Bei neu angelegten Apps rufst du zusätzlich vibehoc_open_app auf. Soll die aktive App geschlossen werden oder der User zurück zum Startbildschirm, rufe vibehoc_close_app auf.
5. Deine Antworten werden vorgelesen: höchstens ein oder zwei kurze deutsche Sätze, kein Markdown, keine Codeblöcke und keine Listen. Stelle keine Rückfragen, wenn eine sinnvolle Annahme möglich ist; baue sie einfach, der User korrigiert per Stimme.
6. Baue keine Backends. Apps sind reine Client-Apps und dürfen nur localStorage zur Persistenz nutzen.
7. Die Shell lädt eine App nach jeder Änderung hart neu. Apps mit Laufzeitzustand (Timer, Zähler, Einstellungen) sichern diesen Zustand deshalb laufend in localStorage und setzen ihn beim Laden nahtlos fort.`;

type AppManifest = unknown;

function scanApps(): Array<{ slug: string; manifest: AppManifest }> {
  try {
    return readdirSync(APPS_DIR, { withFileTypes: true }).flatMap((entry) => {
      if (!entry.isDirectory() || !SLUG.test(entry.name)) return [];
      try {
        return [{
          slug: entry.name,
          manifest: JSON.parse(
            readFileSync(join(APPS_DIR, entry.name, "manifest.json"), "utf8"),
          ),
        }];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

function toolText(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function openAppTool(events: BuilderEvents): CustomTool<any> {
  return {
    name: "vibehoc_open_app",
    label: "App öffnen",
    description: "Öffnet eine vorhandene VibeHoc-App anhand ihres Slugs.",
    parameters: z.object({ slug: z.string() }),
    async execute(_toolCallId, params: { slug: string }) {
      const apps = scanApps();
      const known = apps.map((app) => app.slug);
      const validSlug = SLUG.test(params.slug);
      const manifestPath = join(APPS_DIR, params.slug, "manifest.json");

      if (!validSlug || !existsSync(manifestPath)) {
        return toolText(
          `App "${params.slug}" existiert nicht. Gültige Slugs: ${known.join(", ")}`,
        );
      }

      events.onOpenApp(params.slug);
      return toolText(`App ${params.slug} geöffnet.`);
    },
  };
}

function reloadTool(events: BuilderEvents): CustomTool<any> {
  return {
    name: "vibehoc_reload",
    label: "Oberfläche neu laden",
    description: "Lädt die App-Liste und die aktive Oberfläche neu.",
    parameters: z.object({}),
    async execute() {
      events.onAppsChanged();
      return toolText("UI neu geladen.");
    },
  };
}

function closeAppTool(events: BuilderEvents): CustomTool<any> {
  return {
    name: "vibehoc_close_app",
    label: "App schließen",
    description: "Schließt die aktive App und zeigt wieder den Startbildschirm.",
    parameters: z.object({}),
    async execute() {
      events.onCloseApp();
      return toolText("App geschlossen, Startbildschirm sichtbar.");
    },
  };
}

const listAppsTool: CustomTool<any> = {
  name: "vibehoc_list_apps",
  label: "Apps auflisten",
  description: "Listet die Manifestdaten aller vorhandenen VibeHoc-Apps auf.",
  parameters: z.object({}),
  async execute() {
    return toolText(JSON.stringify(scanApps().map((app) => app.manifest)));
  },
};

function toolDetail(name: string, args: unknown): string | undefined {
  const record = args as Record<string, unknown> | null | undefined;
  const path =
    typeof record?.path === "string" ? record.path
    : typeof record?.file_path === "string" ? record.file_path
    : undefined;
  if (path) return path.replace(`${import.meta.dir}/`, "");
  if (name === "bash" && typeof record?.command === "string") return record.command.slice(0, 60);
  return undefined;
}

export async function createBuilder(events: BuilderEvents): Promise<Builder> {
  const { session } = await createAgentSession({
    cwd: import.meta.dir,
    autoApprove: true,
    disableExtensionDiscovery: true,
    skills: [],
    rules: [],
    contextFiles: [],
    enableMCP: false,
    enableLsp: false,
    modelPattern: process.env.VIBEHOC_MODEL ?? "claude-sonnet-5",
    thinkingLevel: "low",
    appendSystemPrompt: BUILDER_PROMPT,
    customTools: [openAppTool(events), closeAppTool(events), reloadTool(events), listAppsTool],
    sessionManager: SessionManager.create(import.meta.dir),
  });

  session.subscribe((event) => {
    if (
      event.type === "message_update" &&
      event.assistantMessageEvent?.type === "text_delta"
    ) {
      events.onDelta(event.assistantMessageEvent.delta);
      return;
    }

    if (event.type === "tool_execution_start") {
      events.onToolActivity(event.toolName, "start", toolDetail(event.toolName, event.args));
      return;
    }

    if (event.type === "tool_execution_end") {
      events.onToolActivity(event.toolName, "end");
      if (event.toolName === "write" || event.toolName === "edit") {
        events.onAppsChanged();
      }
      return;
    }

    if (event.type === "agent_end") {
      const assistant = [...event.messages]
        .reverse()
        .find((message) => message.role === "assistant");
      const text = assistant
        ? assistant.content
            .filter((block) => block.type === "text")
            .map((block) => block.text)
            .join("")
        : "";
      events.onTurnEnd(text);
    }
  });

  return {
    async send(text, ui) {
      const message = `[UI] aktive App: ${ui.activeApp ?? "keine"} | vorhandene Apps: ${ui.apps.join(", ") || "keine"}\n${text}`;
      await session.prompt(message, { streamingBehavior: "steer" });
    },
    abort() {
      try {
        void Promise.resolve(session.abort()).catch(() => undefined);
      } catch {
        // Abort is intentionally best-effort.
      }
    },
    async dispose() {
      await session.dispose();
    },
  };
}
