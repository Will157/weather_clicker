#!/usr/bin/env bash
set -euo pipefail

export DISPLAY="${DISPLAY:-:99}"
DATA_DIR="${DATA_DIR:-/data}"
mkdir -p "$DATA_DIR/screenshots"

entrypoint_log() {
    printf '[entrypoint] %s\n' "$*"
}

display_number() {
    local value="${1#:}"
    printf '%s' "${value%%.*}"
}

x_socket_path() {
    printf '/tmp/.X11-unix/X%s' "$(display_number "$DISPLAY")"
}

x_socket_ready() {
    [ -S "$(x_socket_path)" ]
}

wait_for_x_socket() {
    local attempts="${1:-50}"
    for ((i = 0; i < attempts; i += 1)); do
        x_socket_ready && return 0
        sleep 0.1
    done
    return 1
}

start_xvfb() {
    if pgrep -x Xvfb >/dev/null 2>&1; then
        if wait_for_x_socket 10; then
            return 0
        fi
        # Процесс есть, но экран не отвечает — перезапускаем.
        pkill -x Xvfb >/dev/null 2>&1 || true
        sleep 0.3
    fi

    local number
    number="$(display_number "$DISPLAY")"

    # После перезапуска контейнера (docker compose restart) в /tmp остаются
    # lock-файл и сокет от убитого Xvfb. Из-за них новый Xvfb падает с
    # "Server is already active for display 99" — чистим stale-файлы.
    mkdir -p /tmp/.X11-unix
    rm -f "/tmp/.X${number}-lock" "/tmp/.X11-unix/X${number}"

    Xvfb "$DISPLAY" -screen 0 1280x800x24 -nolisten tcp >/tmp/xvfb.log 2>&1 &
    local xvfb_pid=$!

    for ((i = 0; i < 50; i += 1)); do
        if ! kill -0 "$xvfb_pid" 2>/dev/null; then
            entrypoint_log "Xvfb не запустился: $(tr '\n' ' ' </tmp/xvfb.log 2>/dev/null || true)"
            return 1
        fi
        if x_socket_ready; then
            return 0
        fi
        sleep 0.1
    done

    entrypoint_log "Xvfb не создал сокет для $DISPLAY за 5 секунд"
    return 1
}

# Виртуальный экран для «видимого» браузера при входе в Яндекс.
if start_xvfb; then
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
else
    # Без X-сервера видимый Chromium не стартует. Переводим проверки в
    # headless-режим, чтобы сервис продолжил работать.
    export BROWSER_HEADLESS=1
    unset DISPLAY
    entrypoint_log "Виртуальный экран недоступен: проверки пойдут в headless-режиме, вход через VNC не сработает"
fi

exec node src/server.js
