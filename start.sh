#!/bin/sh
# VibeHoc starten und Browser öffnen. Läuft der Server schon, wird nur der Browser geöffnet.
cd "$(dirname "$0")" || exit 1
URL="http://127.0.0.1:4224"

vibehoc_up() {
	curl -sf -m 2 -o /dev/null "$URL/api/apps"
}

open_browser() {
	open -a Firefox "$URL" 2>/dev/null \
		|| open -a "Firefox Developer Edition" "$URL" 2>/dev/null \
		|| open "$URL"
}

if vibehoc_up; then
	echo "VibeHoc läuft bereits — öffne $URL"
	open_browser
	exit 0
fi

if nc -z 127.0.0.1 4224 2>/dev/null; then
	echo "Port 4224 ist von einem anderen Dienst belegt — Abbruch." >&2
	exit 1
fi

(
	i=0
	while [ "$i" -lt 120 ]; do
		if vibehoc_up; then
			open_browser
			exit 0
		fi
		sleep 0.5
		i=$((i + 1))
	done
	echo "VibeHoc wurde nicht rechtzeitig erreichbar — Browser wird nicht geöffnet." >&2
) &

exec bun server.ts
