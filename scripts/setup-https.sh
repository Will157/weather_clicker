#!/usr/bin/env bash
# Настройка HTTPS для «Погодного кликера» через Caddy на хосте.
#
#   sudo bash scripts/setup-https.sh weather.example.com
#   sudo bash scripts/setup-https.sh weather.example.com --app-port 8080 --yes
#
# Что делает:
#   1. проверяет, что домен резолвится в публичный IP этого сервера;
#   2. переводит контейнер на 127.0.0.1:<порт>, чтобы наружу был открыт только Caddy;
#   3. устанавливает Caddy из официального репозитория, если его ещё нет;
#   4. пишет /etc/caddy/Caddyfile (предыдущий сохраняет в Caddyfile.bak);
#   5. открывает 80/443 в ufw (если он активен) и убирает порт приложения;
#   6. ждёт выпуск сертификата Let's Encrypt и проверяет /api/health по HTTPS.
#
# Фаервол в панели хостера (security group) скрипт не настраивает:
# TCP 80 и 443 нужно открыть там вручную.

set -euo pipefail

APP_PORT=8080
ASSUME_YES=0
DOMAIN=""

REPO_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$REPO_DIR/.env"
CADDYFILE=/etc/caddy/Caddyfile

RED=$'\033[31m'
GREEN=$'\033[32m'
YELLOW=$'\033[33m'
RESET=$'\033[0m'

info() { printf '%s==>%s %s\n' "$GREEN" "$RESET" "$*"; }
warn() { printf '%s[!]%s %s\n' "$YELLOW" "$RESET" "$*" >&2; }
die() { printf '%s[x]%s %s\n' "$RED" "$RESET" "$*" >&2; exit 1; }

usage() {
	cat <<'EOF'
Настройка HTTPS (Caddy + Let's Encrypt) для «Погодного кликера».

Использование:
  sudo bash scripts/setup-https.sh <домен> [--app-port 8080] [--yes]

  <домен>        Домен, который уже указывает A-записью на этот сервер.
                 Например: weather.example.com или 68973.koara.live
  --app-port N   Порт приложения на хосте (по умолчанию 8080).
  --yes, -y      Не задавать вопросов (для автоматизации).

DNS-панель не нужна: Let's Encrypt подтверждает домен по HTTP-01,
достаточно, чтобы A-запись уже указывала на сервер и был открыт порт 80.
EOF
}

confirm() {
	local prompt="$1"
	if [[ $ASSUME_YES -eq 1 ]]; then
		return 0
	fi
	if [[ ! -t 0 ]]; then
		die "$prompt (нет tty; повторите с --yes)"
	fi
	local answer
	read -r -p "$prompt [y/N] " answer
	[[ "$answer" =~ ^[Yy]$ ]]
}

# help показываем без root
for arg in "$@"; do
	case "$arg" in
		-h | --help)
			usage
			exit 0
			;;
	esac
done

if [[ ${EUID} -ne 0 ]]; then
	info "Нужны права root, перезапускаю через sudo…"
	exec sudo bash "$0" "$@"
fi

while [[ $# -gt 0 ]]; do
	case "$1" in
		--app-port)
			[[ $# -ge 2 ]] || die "После --app-port нужен номер порта"
			APP_PORT="$2"
			shift 2
			;;
		--app-port=*)
			APP_PORT="${1#*=}"
			shift
			;;
		-y | --yes)
			ASSUME_YES=1
			shift
			;;
		-h | --help)
			usage
			exit 0
			;;
		-*)
			die "Неизвестный флаг: $1 (см. --help)"
			;;
		*)
			[[ -z $DOMAIN ]] || die "Лишний аргумент: $1"
			DOMAIN="$1"
			shift
			;;
	esac
done

[[ -n $DOMAIN ]] || {
	usage
	exit 1
}

# --- проверки окружения -----------------------------------------------------

[[ $DOMAIN =~ ^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$ ]] ||
	die "Некорректный домен: $DOMAIN (нужно имя без http:// и без пути)"
DOMAIN="${DOMAIN,,}"

[[ $APP_PORT =~ ^[0-9]+$ ]] || die "APP_PORT должен быть числом: $APP_PORT"
((APP_PORT >= 1 && APP_PORT <= 65535)) || die "APP_PORT вне диапазона: $APP_PORT"
[[ $APP_PORT != 80 && $APP_PORT != 443 ]] ||
	die "APP_PORT не может быть 80 или 443 — эти порты нужны Caddy"

[[ -f $REPO_DIR/docker-compose.yml ]] || die "Не найден $REPO_DIR/docker-compose.yml"
command -v docker >/dev/null 2>&1 || die "Docker не установлен: https://get.docker.com"
docker compose version >/dev/null 2>&1 ||
	die "Нет плагина 'docker compose'. Установите Docker Compose v2."
docker info >/dev/null 2>&1 ||
	die "Docker-демон не запущен: systemctl enable --now docker"

command -v curl >/dev/null 2>&1 || die "Нужен curl"

resolve_ipv4() {
	local name="$1" ip=""
	if command -v getent >/dev/null 2>&1; then
		ip="$(getent ahostsv4 "$name" 2>/dev/null | awk 'NR==1{print $1}')"
	fi
	if [[ -z $ip ]] && command -v dig >/dev/null 2>&1; then
		ip="$(dig +short A "$name" 2>/dev/null | awk 'NR==1{print $1}')"
	fi
	printf '%s' "$ip"
}

resolve_ipv6() {
	local name="$1" ip=""
	if command -v getent >/dev/null 2>&1; then
		ip="$(getent ahostsv6 "$name" 2>/dev/null | awk '$1 ~ /:/ {print $1; exit}')"
	fi
	if [[ -z $ip ]] && command -v dig >/dev/null 2>&1; then
		ip="$(dig +short AAAA "$name" 2>/dev/null | awk '$1 ~ /:/ {print $1; exit}')"
	fi
	printf '%s' "$ip"
}

detect_public_ip() {
	local url ip
	for url in https://api.ipify.org https://ifconfig.me/ip https://icanhazip.com; do
		if ip="$(curl -4 -fsS --max-time 5 "$url" 2>/dev/null)"; then
			ip="${ip//[[:space:]]/}"
			if [[ $ip =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]; then
				printf '%s' "$ip"
				return 0
			fi
		fi
	done
	return 1
}

port_listener() {
	local port="$1"
	command -v ss >/dev/null 2>&1 || return 0
	ss -ltnpH "sport = :$port" 2>/dev/null || true
}

# --- DNS и занятые порты ----------------------------------------------------

info "Проверяю DNS для $DOMAIN…"
DOMAIN_IP="$(resolve_ipv4 "$DOMAIN")"
[[ -n $DOMAIN_IP ]] ||
	die "Домен $DOMAIN не резолвится. Добавьте A-запись на IP сервера и подождите обновления DNS (TTL)."

PUBLIC_IP="$(detect_public_ip || true)"
if [[ -z $PUBLIC_IP ]]; then
	warn "Не удалось определить публичный IP сервера. Продолжаю без сверки."
elif [[ $DOMAIN_IP != "$PUBLIC_IP" ]]; then
	warn "Домен указывает на $DOMAIN_IP, а публичный IP этого сервера — $PUBLIC_IP."
	warn "Let's Encrypt не сможет подтвердить домен, пока A-запись не исправлена."
	confirm "Продолжить всё равно?" || die "Отменено."
else
	info "DNS в порядке: $DOMAIN → $DOMAIN_IP"
fi

DOMAIN_IPV6="$(resolve_ipv6 "$DOMAIN")"
if [[ -n $DOMAIN_IPV6 ]]; then
	warn "У домена есть AAAA-запись ($DOMAIN_IPV6). Let's Encrypt проверяет и IPv6 —"
	warn "убедитесь, что он тоже указывает на этот сервер, иначе выпуск может упасть."
fi

for port in 80 443; do
	listener="$(port_listener "$port")"
	if [[ -n $listener ]] && ! grep -q 'caddy' <<<"$listener"; then
		warn "Порт $port уже занят другим процессом:"
		printf '    %s\n' "$listener" >&2
		confirm "Продолжить? Caddy может не запуститься." || die "Отменено."
	fi
done

# --- приложение -------------------------------------------------------------

if [[ ! -f $ENV_FILE ]]; then
	[[ -f $REPO_DIR/.env.example ]] || die "Нет ни $ENV_FILE, ни .env.example"
	cp "$REPO_DIR/.env.example" "$ENV_FILE"
	info "Создан .env из .env.example"
fi

sed -i 's/\r$//' "$ENV_FILE" 2>/dev/null || true

if grep -qE '^[[:space:]]*APP_PORT=' "$ENV_FILE"; then
	sed -i -E "s|^[[:space:]]*APP_PORT=.*$|APP_PORT=127.0.0.1:${APP_PORT}|" "$ENV_FILE"
else
	printf '\nAPP_PORT=127.0.0.1:%s\n' "$APP_PORT" >>"$ENV_FILE"
fi

if grep -qE '^[[:space:]]*ADMIN_PASSWORD=[[:space:]]*$' "$ENV_FILE"; then
	warn "ADMIN_PASSWORD пуст: пароль сгенерируется в $REPO_DIR/data/admin-password.txt"
fi

info "Перезапускаю контейнер с привязкой к 127.0.0.1:${APP_PORT}…"
if ! (cd "$REPO_DIR" && docker compose up -d); then
	die "docker compose up -d завершился ошибкой. Логи: cd $REPO_DIR && docker compose logs --tail=100"
fi

info "Жду ответа приложения на 127.0.0.1:${APP_PORT}…"
HEALTH_OK=0
for _ in $(seq 1 45); do
	if curl -fsS --max-time 3 "http://127.0.0.1:${APP_PORT}/api/health" >/dev/null 2>&1; then
		HEALTH_OK=1
		break
	fi
	sleep 2
done
if [[ $HEALTH_OK -eq 1 ]]; then
	info "Приложение отвечает."
else
	warn "Приложение не ответило за 90 секунд. Продолжаю настройку Caddy."
	warn "Проверьте: cd $REPO_DIR && docker compose logs --tail=100"
fi

listener="$(port_listener "$APP_PORT" | head -n1 || true)"
if [[ -n $listener ]] && ! grep -q '127\.0\.0\.1' <<<"$listener"; then
	warn "Порт ${APP_PORT} слушает не только loopback:"
	printf '    %s\n' "$listener" >&2
	warn "Проверьте APP_PORT в $ENV_FILE (ожидается 127.0.0.1:${APP_PORT})."
fi

# --- Caddy ------------------------------------------------------------------

install_caddy() {
	command -v caddy >/dev/null 2>&1 && return 0

	command -v apt-get >/dev/null 2>&1 ||
		die "Поддерживаются Debian/Ubuntu (apt). Установите Caddy вручную: https://caddyserver.com/docs/install"

	info "Устанавливаю Caddy из официального репозитория…"
	export DEBIAN_FRONTEND=noninteractive
	apt-get update -qq
	apt-get install -y -qq debian-keyring debian-archive-keyring apt-transport-https curl gnupg >/dev/null

	rm -f /usr/share/keyrings/caddy-stable-archive-keyring.gpg
	curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' |
		gpg --batch --yes --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
	curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
		-o /etc/apt/sources.list.d/caddy-stable.list
	chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg \
		/etc/apt/sources.list.d/caddy-stable.list

	apt-get update -qq
	apt-get install -y -qq caddy >/dev/null
}

command -v systemctl >/dev/null 2>&1 ||
	die "systemd не найден — этот скрипт рассчитан на обычный VPS с systemd"

install_caddy

mkdir -p "$(dirname "$CADDYFILE")"

GENERATED_MARKER='Сгенерировано scripts/setup-https.sh'
restore_previous_caddyfile() {
	if [[ -f ${CADDYFILE}.bak ]]; then
		cp -f "${CADDYFILE}.bak" "$CADDYFILE"
		warn "Восстановил предыдущий Caddyfile из ${CADDYFILE}.bak"
	fi
}

if [[ -f $CADDYFILE ]] && ! grep -qF "$GENERATED_MARKER" "$CADDYFILE" &&
	! grep -qF "$DOMAIN" "$CADDYFILE"; then
	warn "В $CADDYFILE уже есть другая конфигурация."
	confirm "Перезаписать его? Текущий файл сохранится в ${CADDYFILE}.bak" ||
		die "Отменено."
fi

if [[ -f $CADDYFILE ]] && ! grep -qF "$GENERATED_MARKER" "$CADDYFILE"; then
	cp -f "$CADDYFILE" "${CADDYFILE}.bak"
	info "Бэкап прежнего конфига: ${CADDYFILE}.bak"
fi

cat >"$CADDYFILE" <<EOF
# ${GENERATED_MARKER}
# Домен: ${DOMAIN}
${DOMAIN} {
	encode zstd gzip
	reverse_proxy 127.0.0.1:${APP_PORT}
}
EOF

info "Проверяю конфиг Caddy…"
caddy fmt --overwrite "$CADDYFILE" >/dev/null
if ! caddy validate --config "$CADDYFILE" --adapter caddyfile >/dev/null 2>&1; then
	warn "Caddyfile не прошёл проверку. Вывод caddy validate:"
	caddy validate --config "$CADDYFILE" --adapter caddyfile || true
	restore_previous_caddyfile
	exit 1
fi

systemctl enable caddy >/dev/null 2>&1 || true
info "Применяю конфиг Caddy…"
if ! systemctl reload caddy >/dev/null 2>&1; then
	if ! systemctl restart caddy; then
		warn "Caddy не запустился. Последние строки журнала:"
		journalctl -u caddy -n 30 --no-pager || true
		restore_previous_caddyfile
		die "Проверьте конфиг: caddy validate --config $CADDYFILE --adapter caddyfile"
	fi
fi

# --- файрвол ----------------------------------------------------------------

if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -qi '^Status: active'; then
	info "Настраиваю ufw: открываю 80/443, закрываю ${APP_PORT}…"
	ufw allow 80/tcp >/dev/null
	ufw allow 443/tcp >/dev/null
	ufw delete allow "${APP_PORT}/tcp" >/dev/null 2>&1 || true
elif command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
	info "Настраиваю firewalld: открываю http/https, закрываю ${APP_PORT}…"
	firewall-cmd --permanent --add-service=http >/dev/null
	firewall-cmd --permanent --add-service=https >/dev/null
	firewall-cmd --permanent --remove-port="${APP_PORT}/tcp" >/dev/null 2>&1 || true
	firewall-cmd --reload >/dev/null
fi

# --- сертификат -------------------------------------------------------------

info "Запрашиваю сертификат Let's Encrypt (обычно 5–30 секунд)…"
CERT_OK=0
for _ in $(seq 1 60); do
	# Любой HTTP-код означает, что TLS-рукопожатие прошло и сертификат уже есть.
	code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 \
		--resolve "${DOMAIN}:443:127.0.0.1" "https://${DOMAIN}/" 2>/dev/null || true)"
	if [[ $code =~ ^[1-5][0-9]{2}$ ]]; then
		CERT_OK=1
		break
	fi
	sleep 2
done

if [[ $CERT_OK -ne 1 ]]; then
	warn "Не удалось получить ответ по HTTPS за 120 секунд. Последние строки журнала Caddy:"
	journalctl -u caddy -n 40 --no-pager || true
	cat >&2 <<'EOF'

Что проверить:
  * TCP 80 и 443 открыты снаружи — в ufw и в фаерволе панели хостера;
  * A-запись домена указывает именно на этот сервер;
  * в /etc/caddy/Caddyfile нет дефолтного блока ":80 { root * /usr/share/caddy }";
  * порты 80/443 не заняты nginx/apache: ss -ltnp | grep -E ':(80|443)';
  * лимит Let's Encrypt для общего бесплатного домена (см. README, раздел HTTPS).
EOF
	exit 1
fi

info "Сертификат получен, HTTPS работает."

APP_HTTPS_CODE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 \
	--resolve "${DOMAIN}:443:127.0.0.1" "https://${DOMAIN}/api/health" 2>/dev/null || true)"
if [[ $APP_HTTPS_CODE == 200 ]]; then
	info "Прокси до приложения работает (/api/health → 200)."
else
	warn "HTTPS отвечает, но /api/health вернул ${APP_HTTPS_CODE:-000}."
	warn "Проверьте приложение: cd $REPO_DIR && docker compose logs --tail=100"
fi

HTTP_CODE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 8 "http://${DOMAIN}/" || true)"
case "$HTTP_CODE" in
	301 | 302 | 307 | 308)
		info "HTTP → HTTPS редирект работает (${HTTP_CODE})."
		;;
	000 | '')
		warn "Не смог проверить HTTP с самого сервера (возможен NAT без hairpin). Проверьте с другого устройства."
		;;
	*)
		warn "http://${DOMAIN}/ вернул код ${HTTP_CODE} — проверьте вручную."
		;;
esac

echo
info "Готово: https://${DOMAIN}"
echo "  • логи Caddy:  journalctl -u caddy -f"
echo "  • проверка:    curl -I https://${DOMAIN}"
echo "  • API:         curl -fsS https://${DOMAIN}/api/health"
echo "  • админка на хосте: http://127.0.0.1:${APP_PORT} (снаружи закрыта)"
echo
warn "Если у хостера есть свой фаервол/security group — откройте там TCP 80 и 443."
