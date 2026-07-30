# VibeHoc

Sprachgesteuerte Micro-App-Plattform: Ein lokaler Bun-Server bettet eine OMP-Agent-Session ein, die auf Zuruf winzige Web-Apps baut, ändert und öffnet. Bedienung komplett Voice-to-Voice im Browser — Speech-to-Text lokal per mlx-whisper, Sprachausgabe per `speechSynthesis`.

## Voraussetzungen

- macOS (Apple Silicon), [Bun](https://bun.sh) ≥ 1.3.14, Firefox
- `mlx_whisper` im Framework-Python 3.13 (`/Library/Frameworks/Python.framework/Versions/3.13`) — Modell `mlx-community/whisper-large-v3-turbo` wird beim ersten Start gecached
- Eine in OMP eingeloggte Modell-Auth (`~/.omp/agent`), Standard-Modell: `claude-sonnet-5`

## Starten

```sh
bun start        # startet den Server und öffnet Firefox auf http://127.0.0.1:4224
```

Alternativ nur der Server: `bun run server`. Danach im Browser Mikrofon erlauben. Der Punkt oben links zeigt den Zustand: grau = aus, gelb pulsierend = STT lädt, grün = hört zu, gelb = spricht, blau = Agent arbeitet.

## Bedienung (strikte Trigger)

| Sprachbefehl | Wirkung |
|---|---|
| **„Agent, …"** / „Karl, …" | geht an den Builder-Agenten (baut/ändert Apps, beantwortet Fragen) |
| **„App, …"** | geht an die aktive App (z. B. „App, Stopp") — versteht sie es nicht, passiert nichts |
| „öffne die *X*-App" / „wechsle zu *X*" | öffnet eine vorhandene App |
| „schließe die App" | schließt die aktive App |
| „stopp Agent" | bricht den laufenden Agent-Turn ab |
| *(ohne Trigger)* | wird ignoriert und nur im Transkript-Log angezeigt |

Unten gibt es ein Textfeld — Eingaben dort verhalten sich exakt wie gesprochene Sätze (praktisch zum Testen).

Beispiel für den Einstieg: *„Agent, bau mir einen Intervall-Timer: zählt eine angesagte Zahl Sekunden runter, macht Pause, zählt weiter, bis ich App Stopp sage, und zählt die Runden."*

## Apps

Jede Micro-App liegt unter `apps/<slug>/` mit `manifest.json` (`{name, slug, aliases[], description}`) und einer `index.html`. Apps binden `/vibehoc-sdk.js` ein und nutzen `vibehoc.onVoice(fn)`, `vibehoc.speak(text)`, `vibehoc.beep({freq, ms, count})`. Der Builder legt neue Apps selbst an — Handarbeit ist möglich, aber nicht nötig.

## Konfiguration (Umgebungsvariablen)

| Variable | Default | Zweck |
|---|---|---|
| `VIBEHOC_MODEL` | `claude-sonnet-5` | Modell der Builder-Session (Fuzzy-Pattern) |
| `VIBEHOC_STT_MODEL` | `mlx-community/whisper-large-v3-turbo` | Whisper-Modell |
| `VIBEHOC_KEEP_WAV` | *(leer)* | `1` = Aufnahmen unter `$TMPDIR/vibehoc-*.wav` behalten (STT-Debugging) |

Port/Host: Konstanten oben in `server.ts` (`127.0.0.1:4224`).

## Troubleshooting

- **„STT lädt…" bleibt stehen**: erster Start lädt das Whisper-Modell; dauert es ewig, `bun run server` im Terminal starten und stderr lesen.
- **Keine Sprachausgabe**: Firefox nutzt die macOS-Systemstimmen; unter Systemeinstellungen → Sprachausgabe eine deutsche Stimme (z. B. Anna) installieren.
- **Mikrofon tot**: Firefox-Berechtigung für `127.0.0.1` prüfen; der Mute-Button (🎤) muss aktiv sein.
- Architektur- und Contract-Details für Entwicklung: siehe [AGENTS.md](AGENTS.md).
