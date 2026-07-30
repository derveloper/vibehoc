#!/bin/sh
# VibeHoc starten und Browser öffnen. Läuft der Server schon, wird nur der Browser geöffnet.
cd "$(dirname "$0")" || exit 1
URL="http://127.0.0.1:4224"

open_browser() {
	open -a Firefox "$URL" 2>/dev/null \
		|| open -a "Firefox Developer Edition" "$URL" 2>/dev/null \
		|| open "$URL"
}

if nc -z 127.0.0.1 4224 2>/dev/null; then
	echo "VibeHoc läuft bereits — öffne $URL"
	open_browser
	exit 0
fi

(
	i=0
	while [ "$i" -lt 120 ]; do
		nc -z 127.0.0.1 4224 2>/dev/null && break
		sleep 0.5
		i=$((i + 1))
	done
	open_browser
) &

exec bun server.ts
