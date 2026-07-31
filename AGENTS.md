# VibeHoc — Agent Guide

Voice-driven micro-app platform. A Bun server embeds an OMP agent session (the "builder") that creates/edits tiny web apps under `apps/<slug>/` on voice command. Firefox shell captures mic audio (VAD worklet), the server transcribes locally (mlx-whisper daemon), transcripts are routed by strict triggers, replies are spoken via `speechSynthesis`.

**Important:** the embedded builder session does NOT load this file (`contextFiles: []` in `agent.ts`). The builder's contract lives in `BUILDER_PROMPT` inside `agent.ts` (rules 1–7). This file is for agents/developers working on the VibeHoc codebase itself.

## Architecture & flow

Mic → `shell/vad-worklet.js` (RMS VAD, 16 kHz PCM16 utterances) → WS binary → `server.ts` → `stt-daemon.py` (mlx-whisper, JSONL stdin/stdout, dynamic `initial_prompt` with trigger words + app names) → transcript frame → `shell/shell.js` routing:

1. Hallucination/short filter (drop, grey log)
2. `stopp agent` → abort
3. `^(hey )?(agent|karl)` → builder prompt (strips prefix)
4. Shell commands: `öffne/starte/zeige [die] [app] X`, `wechsle zu X`, `schließe die app`
5. `^app …` → active app iframe via postMessage (300 ms handled-timeout; unhandled stays with the app, NEVER falls through to the builder)
6. Anything else → ignored with hint (strict triggers by explicit user decision — do not re-add fallbacks)

Builder events stream back as WS frames (`agent_delta`, `agent_turn_end`, `tool_activity`, `open_app`, `apps_changed`). Turn state machine in shell: `idle | active | aborting` — `agent_turn_end` speaks only for `active`, keeps "Abgebrochen" for `aborting`; `failTurn()` never touches state (callsites set it explicitly).

## Key files

- `server.ts` — Bun.serve on 127.0.0.1:4224: static routes, WS hub, STT child (respawn ≤3/60 s), builder bridge. WS/STT/manifest contracts live here in code.
- `agent.ts` — `createAgentSession` wiring (autoApprove, no extensions/skills/rules/contextFiles, no MCP/LSP, thinking low), custom tools `vibehoc_open_app`/`vibehoc_close_app`/`vibehoc_reload`/`vibehoc_list_apps`, `BUILDER_PROMPT`.
- `stt-daemon.py` — persistent mlx-whisper worker; request `{"id","wav","prompt"?}` → `{"id","text"}`; `{"ready":true}` after warmup; stderr for logs.
- `shell/shell.js` — WS client, mic pipeline, routing, app/iframe management. `shell/tts.js` — speechSynthesis + suppress hooks. `shell/progress.js` — right-side progress rail. `shell/vibehoc-sdk.js` — iframe API (`onVoice`/`speak`/`beep` relay).
- `apps/<slug>/{manifest.json,index.html}` — micro-apps; manifest `{name, slug, aliases[], description}`, slug `[a-z0-9-]+`.

## Commands

```sh
bun start           # server + open Firefox (start.sh)
bun run server      # server only (foreground)
# STT daemon standalone smoke:
printf '{"id":1,"wav":"/abs/file.wav"}\n' | /Library/Frameworks/Python.framework/Versions/3.13/bin/python3.13 stt-daemon.py
```

No test suite, no linter, no build step. Verification = targeted smokes: daemon JSONL round-trip, WS prompt → `agent_delta`/`agent_turn_end` frames, browser text-input driving `route()` (behaves exactly like a spoken final transcript).

## Conventions

- Bun + ESM; browser code is plain vanilla JS, no bundler — files are served as-is.
- Keep every file under 400 LoC (hard gate at 500). When shell.js grows, extract a module (see `tts.js`, `progress.js`).
- User-visible strings are German; code/comments English or German.
- WS frame names, SDK message types (`vibehoc:voice|handled|speak|beep|ready`), and the manifest schema are load-bearing contracts between server, shell, SDK, and builder-generated apps — change them only with a migration for existing apps in `apps/`.
- The server runs as a persistent hub process (`vibehoc`) during development sessions; static files need no restart, `server.ts`/`agent.ts`/`stt-daemon.py` changes do.
- STT vocab bias (`initial_prompt`) is prepared but NOT validated on a real microphone; silence/noise hallucination was tested safe (yields `"!"`, dropped by length filter). `VIBEHOC_KEEP_WAV=1` keeps recordings for a real A/B.
