#!/usr/bin/env bash
set -euo pipefail

export DISPLAY="${DISPLAY:-:99}"
DATA_DIR="${DATA_DIR:-/data}"
mkdir -p "$DATA_DIR/screenshots"

# Виртуальный экран для «видимого» браузера при входе в Яндекс.
if ! pgrep -x Xvfb >/dev/null 2>&1; then
    Xvfb "$DISPLAY" -screen 0 1280x800x24 -nolisten tcp >/tmp/xvfb.log 2>&1 &
    sleep 1
fi

# VNC слушает только localhost: наружу он доступен исключительно
# через админку (прокси /vnc/ с проверкой авторизации).
if ! pgrep -x x11vnc >/dev/null 2>&1; then
    x11vnc -display "$DISPLAY" -forever -shared -nopw -localhost \
        -rfbport 5900 -quiet >/tmp/x11vnc.log 2>&1 &
    sleep 0.5
fi

# noVNC + websockify на localhost:6080.
if ! pgrep -f "websockify" >/dev/null 2>&1; then
    websockify --web=/usr/share/novnc 127.0.0.1:6080 127.0.0.1:5900 \
        >/tmp/websockify.log 2>&1 &
    sleep 0.5
fi

exec node src/server.js
