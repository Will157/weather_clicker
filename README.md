# ☂ Погодный кликер

Сервис, который периодически открывает страницу погоды Яндекса и нажимает кнопку
**«Да»** в опросе «Пасмурно / Да / Нет», чтобы участвовать в программе наград
(зонты). С лёгкой веб-админкой: статистика, расписание, вход в аккаунт через
браузер в контейнере, импорт cookies, логи и скриншот последней проверки.

Запуск — одна команда на VPS с Docker.

---

## Возможности

- **Поиск кнопки, устойчивый к смене классов.** Сначала ищется семантический
  атрибут `data-val="correct"`, затем — пара кнопок «Да»/«Нет» по тексту.
  Хешированные CSS-классы вроде `button_inner__5lVdT` не используются.
- **Вход в Яндекс через браузер в контейнере** (Xvfb + x11vnc + noVNC):
  логинитесь как обычно, включая пароль, SMS и капчу. Сессия сохраняется
  в `./data/session.json` и переиспользуется.
- **Альтернатива — импорт cookies** из вашего браузера (JSON / Netscape
  `cookies.txt`), если не хочется открывать удалённый браузер.
- **Расписание**: интервал по умолчанию **8 часов**, настраивается, плюс
  случайный разброс, чтобы не долбить Яндекс ровно по таймеру.
- **Статистика**: успешные нажатия, всего проверок, «опрос не найден»,
  ошибки, капчи, последний успех, следующий запуск с обратным отсчётом.
- **Ручной запуск** кнопкой «Проверить сейчас».
- **Диагностика**: журнал, скриншот последней проверки, HTTP-статус и список
  XHR-запросов в истории.
- Никаких внешних баз: состояние в JSON на volume `./data`.

---

## Быстрый старт

Требуется Docker с плагином Compose и ~1 ГБ свободной RAM (Chromium).

```bash
# скопируйте проект на сервер (git clone … или scp -r …), затем:
cd weather_clicker
docker compose up -d --build
```

Первый запуск собирает образ (5–10 минут: Node, Chromium и его библиотеки).

Откройте админку:

```
http://<IP-сервера>:8080
```

**Пароль**:

- если задан `ADMIN_PASSWORD` в `.env` — используется он;
- иначе пароль генерируется при первом старте, пишется в лог и в
  `./data/admin-password.txt`:

```bash
docker compose logs weather-clicker | grep -i "пароль"
# или
cat ./data/admin-password.txt
```

Дальше настоятельно рекомендуется закрыть админку HTTPS — это одна команда,
доступ к DNS-панели не нужен:

```bash
sudo bash scripts/setup-https.sh <домен>
```

Подробности и ручной вариант — в разделе 3.

Чтобы задать свой пароль заранее:

```bash
cp .env.example .env
# отредактируйте ADMIN_PASSWORD в .env
docker compose up -d --build
```

### Первый вход в Яндекс

1. В админке нажмите **«Войти в Яндекс»** — в контейнере откроется браузер.
2. Нажмите **«Открыть браузер»** — откроется noVNC в новой вкладке.
3. Войдите в свой аккаунт (пароль, SMS, ключ, капча — как обычно).
4. Вернитесь в админку и нажмите **«Я вошёл»**.

Сервис проверит сессию через паспорт Яндекса, сохранит cookies и закроет
браузер. Дальше всё работает автоматически.

> noVNC доступен только по адресу `/vnc/...` и только после входа в админку —
> отдельный порт наружу не публикуется.

### Если браузер в контейнере не нужен

Можно импортировать cookies из своего браузера:

1. Установите расширение Cookie-Editor или EditThisCookie.
2. Зайдите на `yandex.ru` под своим аккаунтом.
3. Экспортируйте cookies в JSON (или возьмите `cookies.txt`).
4. В админке раскройте **«Импортировать cookies вручную»**, вставьте текст
   или выберите файл, нажмите **«Импортировать»**.

Cookies живут долго, но иногда Яндекс их ротирует/сбрасывает — тогда нужно
войти заново. Сервис сам обновляет сохранённую сессию после успешных проверок.

---

## Деплой на VPS

### Что понадобится

- VPS с Ubuntu 22.04/24.04, **2 ГБ RAM** (минимум 1 ГБ), 10 ГБ диска, x86_64.
- Docker с плагином Compose.
- Желательно домен — свой или бесплатный поддомен: без HTTPS пароль админки и
  сессия Яндекса передаются по сети открытым текстом (см. раздел 3).

### 1. Подготовка сервера

```bash
ssh root@<IP>

apt update && apt upgrade -y
curl -fsSL https://get.docker.com | sh
systemctl enable --now docker
docker compose version
```

Если работаете не под root, добавьте пользователя в группу `docker`:

```bash
usermod -aG docker <user>
```

Файрвол (вариант без HTTPS):

```bash
ufw allow OpenSSH
ufw allow 8080/tcp
ufw enable
```

### 2. Запуск вручную (самый простой путь)

Репозиторий клонируется на VPS **один раз**:

```bash
git clone https://github.com/Will157/weather_clicker.git
cd weather_clicker
cp .env.example .env
nano .env          # задайте ADMIN_PASSWORD
docker compose up -d --build --wait
```

Откройте `http://<IP>:8080` и войдите в Яндекс через noVNC. Пароль админки —
тот, что задали в `.env` (или `cat data/admin-password.txt`).

Сразу после этого можно закрыть админку HTTPS (раздел 3):

```bash
sudo bash scripts/setup-https.sh weather.example.com
```

Обновление после изменений в репозитории:

```bash
cd weather_clicker
git pull
docker compose up -d --build --wait
```

Этот вариант не требует CI/CD: VPS сам собирает образ (5–10 минут на слабом
сервере). Если репозиторий приватный — клонируйте по SSH с deploy-ключом.

### 3. HTTPS (настоятельно рекомендуется)

Без HTTPS пароль админки и сессия Яндекса передаются по сети открытым текстом.
Сертификат Let's Encrypt можно получить **без доступа к DNS-панели**: достаточно,
чтобы домен уже указывал A-записью на ваш сервер, а порты 80/443 были открыты.
Подойдёт и бесплатный поддомен вроде `68973.koara.live`.

#### Вариант А: скрипт (проще всего)

```bash
cd /opt/weather_clicker            # каталог с docker-compose.yml
sudo bash scripts/setup-https.sh weather.example.com
```

Скрипт идемпотентен — повторный запуск безопасен. Он:

1. проверяет, что домен резолвится в публичный IP этого сервера;
2. ставит в `.env` `APP_PORT=127.0.0.1:8080` (порт приложения закрывается
   снаружи) и перезапускает контейнер;
3. устанавливает Caddy из официального репозитория, если его ещё нет;
4. пишет `/etc/caddy/Caddyfile`, сохраняя предыдущий в `Caddyfile.bak`;
5. открывает 80/443 в ufw (или firewalld) и убирает порт приложения;
6. ждёт выпуск сертификата и проверяет `https://<домен>/api/health`.

Флаги: `--app-port 8080` (если порт приложения другой), `--yes` (без вопросов,
для автоматизации).

> Фаервол в панели хостера (security group) скрипт не настраивает — TCP 80 и 443
> нужно открыть там вручную.

#### Вариант Б: вручную

Caddy в стандартных репозиториях Ubuntu отсутствует, ставим из официального:

```bash
apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
  | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
  > /etc/apt/sources.list.d/caddy-stable.list
chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg \
  /etc/apt/sources.list.d/caddy-stable.list
apt update && apt install -y caddy
```

`/etc/caddy/Caddyfile` — замените файл целиком. После `apt install` там лежит
дефолтный блок `:80 { root * /usr/share/caddy }`, и Caddy даже не пытается
выпускать сертификат (в логе — `server is listening only on the HTTP port`).

```
weather.example.com {
	encode zstd gzip
	reverse_proxy 127.0.0.1:8080
}
```

В `.env` закройте порт приложения наружу и перезапустите контейнер:

```bash
sed -i 's/^APP_PORT=.*/APP_PORT=127.0.0.1:8080/' .env
docker compose up -d
ss -ltnp | grep 8080        # должно быть 127.0.0.1:8080, а не 0.0.0.0
```

Проверьте конфиг и примените:

```bash
caddy fmt --overwrite /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile
systemctl reload caddy
journalctl -u caddy -f      # ждём "certificate obtained successfully"
```

Файрвол:

```bash
ufw allow 80/tcp
ufw allow 443/tcp
ufw delete allow 8080/tcp
```

Проверка:

```bash
curl -I https://weather.example.com
curl -fsS https://weather.example.com/api/health
ss -ltnp | grep -E ':(80|443|8080)'
```

Caddy сам получает и продлевает сертификат, редиректит HTTP на HTTPS и
проксирует WebSocket noVNC. Cookie админки автоматически получает флаг `Secure`
(сервис смотрит на `X-Forwarded-Proto`).

#### Если сертификат не выпускается

| В логе Caddy | Причина | Что делать |
| --- | --- | --- |
| `server is listening only on the HTTP port` | в Caddyfile остался дефолтный `:80` или адрес записан как `http://…` | заменить Caddyfile, убрать схему и порт из адреса |
| `connection refused` / `timeout` на `/.well-known/acme-challenge/` | порт 80 не открыт снаружи | открыть 80 в ufw **и** у хостера |
| `too many certificates already issued for koara.live` | лимит Let's Encrypt на общий бесплатный домен | см. ниже |
| `no such host` | A-запись не указывает на сервер | исправить DNS |
| `unauthorized` (TLS-ALPN-01) | 443 занят или не проброшен | освободить 443, проверить фаервол |

`koara.live` — общий бесплатный домен, его нет в Public Suffix List, поэтому
лимит «50 сертификатов в неделю на домен» делится между всеми его
пользователями. Если упёрлись в лимит, есть альтернативы:

- свой домен + Cloudflare/DNS-01 (работает даже с закрытым 80-м портом);
- бесплатный DuckDNS + DNS-01;
- Cloudflare Tunnel или Tailscale Funnel — HTTPS без открытых портов;
- короткоживущий сертификат прямо на IP (Let's Encrypt, профиль `shortlived`).

> Если админка нужна только вам, публичный HTTPS не обязателен:
> Tailscale/WireGuard и закрытые 80/443 безопаснее. Но и в этом случае
> `APP_PORT` лучше держать на `127.0.0.1`.

### 4. CI/CD: push → сборка → деплой на VPS

Этот раздел — пошаговая настройка. В репозитории уже лежит готовый workflow
`.github/workflows/deploy.yml`; менять в нём ничего не нужно, если только вы не
хотите другой registry, ветку или сборку под ARM.

#### Как это работает

```
git push в master
        │
        ▼
GitHub Actions (ubuntu-latest)
  ├─ собирает Docker-образ
  ├─ пушит ghcr.io/<owner>/<repo>:latest
  └─ и :sha-<короткий-хеш>
        │
        ▼
SSH на VPS
  ├─ git pull --ff-only            (обновить compose и код)
  ├─ docker compose pull           (скачать готовый образ)
  ├─ docker compose up -d --no-build --wait
  └─ docker image prune -f         (удалить старые образы)
        │
        ▼
Контейнер перезапущен, healthcheck пройден
```

Что где выполняется:

| Этап | Где | Время |
| --- | --- | --- |
| Сборка Chromium и образа | GitHub Actions | 5–10 мин первый раз, 2–4 мин с кэшем |
| Скачивание образа (~1.5 ГБ) | VPS | зависит от канала |
| Перезапуск | VPS | 10–30 сек + healthcheck |

Данные (`./data`: cookies, статистика, скриншоты) при деплое не трогаются —
они лежат в bind-mount и не входят в образ.

#### Что должно быть готово

1. Репозиторий на GitHub, ветка `master` (именно её слушает workflow).
2. VPS из разделов выше: Docker, Docker Compose, доступ по SSH.
3. На VPS один раз склонирован репозиторий и создан `.env`.
4. Доступ к GHCR: публичный пакет **или** PAT с правом `read:packages`.

#### Шаг 1. Запушить репозиторий

Если репозиторий ещё не на GitHub:

```bash
cd weather_clicker
git remote add origin https://github.com/Will157/weather_clicker.git  # если remote нет
git push -u origin master
```

GitHub не принимает пароль аккаунта при HTTPS-пуше — нужен PAT или `gh`:

```bash
gh auth login
# или переключитесь на SSH:
git remote set-url origin git@github.com:Will157/weather_clicker.git
git push -u origin master
```

После пуша откройте GitHub → **Actions** — должен появиться workflow
**Deploy to VPS**. Если его нет, проверьте, что `.github/workflows/deploy.yml`
попал в ветку `master`, а Actions включены в
**Settings → Actions → General**.

> Workflow слушает ветку `master`. Если у вас `main`, поменяйте
> `branches: [master]` в `.github/workflows/deploy.yml` на `[main]` или
> переименуйте ветку.

> Первый пуш запустит workflow сразу. Пока не добавлены секреты (шаг 5),
> job **Deploy over SSH** упадёт — это нормально. Настройте секреты и
> перезапустите workflow кнопкой **Run workflow** или пустым коммитом.

#### Шаг 2. Подготовить VPS

```bash
ssh root@<IP>

# Docker (если ещё не установлен)
apt update && apt upgrade -y
curl -fsSL https://get.docker.com | sh
systemctl enable --now docker

# Репозиторий — один раз
git clone https://github.com/Will157/weather_clicker.git /opt/weather_clicker
cd /opt/weather_clicker

cp .env.example .env
nano .env
```

Минимальный `.env` для CI/CD:

```dotenv
APP_PORT=8080
ADMIN_PASSWORD=<надёжный-пароль>
TZ=Europe/Moscow
WC_IMAGE=ghcr.io/will157/weather_clicker:latest
```

`WC_IMAGE` обязателен: без него `docker compose pull` будет искать локальный
`weather-clicker:latest`, которого на VPS нет.

Если SSH-пользователь не root, добавьте его в группу `docker` и перелогиньтесь:

```bash
usermod -aG docker <user>
exit
ssh <user>@<IP>
docker ps          # должно работать без sudo
```

Пользователь, под которым ходит GitHub Actions, должен иметь право писать в
каталог репозитория (workflow делает `git pull`). Если клонировали под root,
а деплой идёт под `ubuntu`:

```bash
chown -R ubuntu:ubuntu /opt/weather_clicker
```

> Для приватного репозитория `git pull` на VPS тоже требует доступа:
> используйте SSH-адрес и deploy key, добавленный в
> **GitHub → Settings → Deploy keys** (достаточно read-only).

#### Шаг 3. Настроить доступ к GHCR

При первом успешном билде GitHub создаёт пакет `weather_clicker` в GHCR.
По умолчанию он **приватный**. Есть два варианта.

> Пакет появляется только после первого билда. Если ссылка ниже открывается
> с 404 — сначала запустите workflow (шаг 6), дождитесь зелёного job
> **Build and push image**, затем вернитесь сюда. Первый деплой при приватном
> пакете может упасть на скачивании образа — после настройки доступа
> перезапустите workflow.

**Вариант А — сделать пакет публичным (проще, без токена).**

1. Откройте пакет:
   `https://github.com/users/Will157/packages/container/weather_clicker/settings`
   (для организации — `https://github.com/organizations/<org>/packages/container/weather_clicker/settings`).
2. Внизу, в **Danger Zone**, нажмите **Change visibility**.
3. Выберите **Public** и подтвердите.

> GitHub предупреждает: **публичный пакет нельзя снова сделать приватным**.
> Если сомневаетесь — используйте вариант Б.

После этого VPS скачивает образ без авторизации, а `GHCR_TOKEN` не нужен.
В образе нет ваших cookies и паролей — они лежат только в `./data` на VPS.
Но если репозиторий приватный и код показывать нельзя — используйте вариант Б.

**Вариант Б — оставить пакет приватным и выдать токен.**

1. Откройте `https://github.com/settings/tokens`.
2. **Generate new token (classic)**.
3. Note: `weather-clicker GHCR`; Expiration: например, 90 дней.
4. Отметьте только scope **`read:packages`**.
5. **Generate token** и сразу скопируйте — второй раз он не показывается.

Токен можно использовать двумя способами (достаточно любого):

- добавить в GitHub-секрет `GHCR_TOKEN` — тогда workflow логинится на VPS
  при каждом деплое;
- один раз выполнить на VPS:
  ```bash
  echo "<PAT>" | docker login ghcr.io -u Will157 --password-stdin
  ```
  логин сохранится в `~/.docker/config.json`, и `docker compose pull` будет
  работать без секрета.

Токен истекает — обновите его в секрете или выполните `docker login` заново.

> `GITHUB_TOKEN`, которым workflow пушит образ, **нельзя** переиспользовать на
> VPS: он существует только внутри запуска Actions.

> PAT должен принадлежать тому же аккаунту, от имени которого запускается
> workflow (`github.actor`), иначе `docker login` на VPS не сработает. Если
> нужен отдельный бот-аккаунт — добавьте секрет `GHCR_USER` и передайте его
> в `envs`/`env` шага деплоя.

#### Шаг 4. Создать SSH-ключ для деплоя

Ключ создаётся **на вашей машине**, публичная часть добавляется на VPS,
приватная — в секрет GitHub. Это отдельный ключ только для деплоя.

Linux / macOS:

```bash
ssh-keygen -t ed25519 -C "github-actions-weather" -f ~/.ssh/weather_deploy -N ""
ssh-copy-id -i ~/.ssh/weather_deploy.pub root@<IP>
ssh -i ~/.ssh/weather_deploy root@<IP> "echo SSH OK"
```

Windows PowerShell (аналог `ssh-copy-id`):

```powershell
ssh-keygen -t ed25519 -C "github-actions-weather" -f $env:USERPROFILE\.ssh\weather_deploy
type $env:USERPROFILE\.ssh\weather_deploy.pub | ssh root@<IP> "mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"
ssh -i $env:USERPROFILE\.ssh\weather_deploy root@<IP> "echo SSH OK"
```

Скопировать приватный ключ в буфер обмена:

```powershell
Get-Content $env:USERPROFILE\.ssh\weather_deploy -Raw | Set-Clipboard
```

Linux / macOS:

```bash
cat ~/.ssh/weather_deploy
```

Нужен **весь** текст, включая строки
`-----BEGIN OPENSSH PRIVATE KEY-----` и `-----END OPENSSH PRIVATE KEY-----`.

Не задавайте пароль на ключ: workflow не передаёт passphrase. Не используйте
свой личный ключ. При компрометации удалите строку из
`~/.ssh/authorized_keys` на VPS и создайте новый ключ.

#### Шаг 5. Добавить секреты в GitHub

Репозиторий → **Settings** → **Secrets and variables** → **Actions** →
**New repository secret**. Для каждого имени из таблицы — отдельный секрет.

| Секрет | Обязателен | Пример | Комментарий |
| --- | --- | --- | --- |
| `VPS_HOST` | да | `203.0.113.10` | IP или домен |
| `VPS_USER` | да | `root` | пользователь SSH |
| `VPS_SSH_KEY` | да | `-----BEGIN OPENSSH...` | приватный ключ целиком |
| `VPS_APP_DIR` | да | `/opt/weather_clicker` | путь к клону на VPS |
| `VPS_PORT` | нет | `2222` | если SSH не на 22 |
| `GHCR_TOKEN` | нет | `ghp_...` | только для приватного пакета |

После сохранения значения не показываются — их можно только заменить.
Если ошиблись, удалите секрет и создайте заново.

#### Шаг 6. Первый деплой

Любой из вариантов:

- сделайте пустой коммит и пуш:
  ```bash
  git commit --allow-empty -m "Trigger deploy"
  git push
  ```
- или GitHub → **Actions** → **Deploy to VPS** → **Run workflow** → **Run**.

Что смотреть:

1. Job **Build and push image** — зелёный, в логах `exporting to image` и
   `pushing`.
2. Job **Deploy over SSH** — зелёный, в логах `Container weather-clicker
   Started` и успешный healthcheck.
3. На VPS:

   ```bash
   cd /opt/weather_clicker
   docker compose ps
   curl -fsS http://127.0.0.1:8080/api/health
   docker compose logs -f --tail=50 weather-clicker
   ```

4. В браузере: `http://<IP>:8080` (или ваш HTTPS-домен). Пароль — из `.env`.

Первый билд идёт 5–10 минут: скачиваются Chromium и системные библиотеки.
Последующие сборки используют кэш GitHub Actions и проходят быстрее.

#### Как выкатывать обновления

```bash
# локально
git add .
git commit -m "что изменилось"
git push
```

Всё. Workflow сам соберёт и задеплоит. Одновременно выполняется только один
деплой (`concurrency`), поэтому несколько быстрых пушей не подерутся.

- Ветка: только `master` (или та, что указана в `on.push.branches`).
- Тег `latest` всегда указывает на последний успешный билд.
- Тег `sha-<хеш>` остаётся на конкретный коммит — удобно для отката.
- Старые образы на VPS удаляются (`docker image prune -f`).
- `./data` не затрагивается: статистика, cookies и настройки сохраняются.

#### Откат на предыдущую версию

1. GitHub → **Actions** → предыдущий успешный запуск
   **Build and push image** → в логах найдите тег `sha-...` (или посмотрите
   теги пакета в GHCR).
2. На VPS скачайте и запустите этот тег, не меняя `.env`:

   ```bash
   cd /opt/weather_clicker
   docker pull ghcr.io/will157/weather_clicker:sha-1a2b3c4
   WC_IMAGE=ghcr.io/will157/weather_clicker:sha-1a2b3c4 \
     docker compose up -d --no-build --wait
   ```

3. Чтобы вернуться на актуальную версию, просто выполните:

   ```bash
   docker compose pull
   docker compose up -d --no-build --wait
   ```

   (`WC_IMAGE` из `.env` снова укажет на `:latest`.)

4. Параллельно исправьте проблему в коде и сделайте `git push` — новый деплой
   перезапишет `latest`.

#### Если что-то не работает

| Симптом | Причина | Решение |
| --- | --- | --- |
| Workflow не появился в Actions | не запушен `.github/workflows/deploy.yml`, выключены Actions, другая ветка | проверьте ветку и **Settings → Actions → General** |
| `Permission denied (publickey)` | публичный ключ не в `authorized_keys`, не тот пользователь, права на `.ssh` | проверьте `ssh -i ...`, права `700`/`600` |
| `cd: ... No such file or directory` | неверный `VPS_APP_DIR` | укажите реальный путь к клону |
| `git pull --ff-only` падает | на VPS есть локальные изменения в файлах из git | `git status`; аккуратно `git reset --hard origin/master` (затронет только git-файлы, `.env` и `data/` останутся) |
| `unauthorized` / `denied` при `docker compose pull` | приватный пакет GHCR без токена | сделайте пакет публичным или задайте `GHCR_TOKEN` / `docker login` на VPS |
| `port is already allocated` | порт 8080 занят | измените `APP_PORT` или остановите старый контейнер |
| Healthcheck timeout | контейнер не стартовал, мало RAM, ошибка в коде | `docker compose logs --tail=100`, `docker compose ps`, проверьте `free -h` |
| `no space left on device` | закончилось место | `df -h`, затем `docker system prune -af` (том `./data` не удаляется) |
| `permission denied` на `docker` | пользователь не в группе `docker` | `usermod -aG docker <user>`, перелогиниться |
| Образ не найден в GHCR | первый билд ещё не закончился или пакет приватный | дождитесь Build job, проверьте имя пакета |
| VPS на ARM | образ собран под amd64 | добавьте `platforms: linux/arm64` в `docker/build-push-action` |

#### Ограничения и полезные мелочи

- Клонировать репозиторий на VPS всё равно нужно: там лежат
  `docker-compose.yml` и `.env`. CI/CD убирает **сборку** на VPS, а не клон.
- На VPS не редактируйте файлы, которые есть в git: workflow делает
  `git pull --ff-only` и упадёт при локальных изменениях. Все настройки — в
  `.env` и `data/`, они не попадают в git.
- GitHub Actions бесплатны для публичных репозиториев; для приватных расходуется
  квота минут, а GHCR — квота хранилища и трафика. Обычно это сотни мегабайт
  и несколько минут на деплой.
- Если не нужен автодеплой на каждый пуш, уберите блок `push` из
  `.github/workflows/deploy.yml` — останется только ручной запуск через
  **Run workflow**.
- Для ручного подтверждения деплоя создайте environment:
  **Settings → Environments → New environment** → `production`, добавьте
  **Required reviewers**, затем в job `deploy` укажите
  `environment: production`. Workflow будет ждать подтверждения.

---

## Настройки

| Параметр | По умолчанию | Описание |
| --- | --- | --- |
| Автопроверки | включены | Главный выключатель планировщика |
| Интервал | **8 часов** | От 15 минут до 7 дней |
| Разброс | 15 минут | Случайное отклонение ± к интервалу |
| Город | `kirov` | Слаг из `https://yandex.ru/pogoda/<слаг>` |
| Часовой пояс | `Europe/Moscow` | Для браузера внутри контейнера |
| Таймаут | 60 сек | Ожидание загрузки страницы |
| Скриншот | включён | Снимок последней проверки в админке |

Интервал и город можно менять на лету — перезапуск не нужен.

Дополнительно переменной окружения `BROWSER_HEADLESS=1` можно принудительно
включить headless-режим (по умолчанию в Docker используется видимый браузер
на виртуальном экране).

---

## Как это работает

1. Планировщик раз в N часов запускает Chromium с сохранённой сессией.
   В Docker браузер работает на виртуальном экране (Xvfb) в обычном,
   «видимом» режиме — так меньше шансов получить капчу, чем в headless.
2. Открывается `https://yandex.ru/pogoda/<город>`.
3. Проверяется сессия через `passport.yandex.ru/profile` (и по кнопке «Войти»
   на странице как запасной вариант).
4. Кнопка ищется так:
   - `[data-val="correct"]` — основной, семантический признак;
   - иначе кнопка с текстом «Да», рядом с которой есть «Нет».
5. Кнопка нажимается; сервис ждёт подтверждение (disabled/aria-pressed/
   «спасибо»), сохраняет обновлённые cookies и делает скриншот.
6. Результат попадает в статистику и историю.

### Статусы проверки

| Статус | Что значит |
| --- | --- |
| **Успех** | Кнопка найдена и нажата |
| **Опрос не найден** | Кнопки нет: уже отвечали сегодня или опрос не показывается. Это не ошибка |
| **Нужен вход** | Сессия Яндекса истекла или не сохранена |
| **Капча** | Яндекс показал SmartCaptcha — нужно пройти вручную через браузер |
| **Ошибка** | Сеть, таймаут, HTTP-ошибка или неожиданное поведение страницы |

---

## Обслуживание

```bash
# логи сервиса
docker compose logs -f weather-clicker

# перезапуск
docker compose restart

# обновление после изменения кода (если CI/CD не настроен)
docker compose up -d --build

# если настроен CI/CD — просто сделайте git push, VPS обновится сам

# остановка
docker compose down
```

Всё состояние — в `./data`:

```
data/
├── state.json            # настройки, статистика, история
├── session.json          # cookies Яндекса (не коммитить!)
├── admin-password.txt    # сгенерированный пароль админки
├── admin-sessions.json   # сессии админки
└── screenshots/
    └── last-run.png      # последний скриншот
```

Бэкап — просто скопировать папку `data`. Для переноса на другой сервер
достаточно `data/session.json` и `data/state.json`.

---

## Безопасность

- Админка закрыта паролем, сессионная cookie — `HttpOnly`, `SameSite=Lax`.
- noVNC не публикуется отдельным портом: доступ только через
  авторизованный прокси `/vnc/`.
- Если выставляете сервис в интернет, поставьте перед ним HTTPS
  (Caddy/Nginx/Traefik). При наличии заголовка `X-Forwarded-Proto: https`
  cookie админки автоматически получает флаг `Secure`.
- `data/session.json` — это фактически доступ к вашему аккаунту. Не публикуйте
  папку `data`, не кладите её в git (она уже в `.gitignore`).

---

## Ограничения и важное

- Сервис **имитирует обычное нажатие кнопки** в вашем аккаунте. Начисление
  наград (зонтов) полностью на стороне Яндекса: сервис не гарантирует выплату,
  а только участвует в опросе.
- Яндекс может менять разметку и защиту. Основной селектор — `data-val="correct"`,
  поэтому смена классов не страшна, но при изменении самого механизма опроса
  потребуется правка `src/clicker.js`.
- Слишком частые проверки могут привести к капче или ограничениям аккаунта.
  8 часов — разумный дефолт; не ставьте меньше часа.
- Автоматизация может нарушать пользовательское соглашение Яндекса.
  Используйте на свой риск и только со своим аккаунтом.

---

## Разработка

```bash
npm install
npm start          # http://localhost:8080, данные в ./data
npm run test:clicker   # тест поиска кнопки на локальных макетах
```

Тест поднимает Chromium и проверяет, что кнопка находится по `data-val`,
по паре «Да/Нет» и что одиночная «Да» без пары не нажимается.

### Структура

```
src/
├── server.js      # HTTP-сервер, API, админка, прокси noVNC
├── scheduler.js   # расписание и сериализация проверок
├── clicker.js     # Playwright: открытие страницы, поиск и нажатие кнопки
├── browser.js     # управление сессией и режимом входа
├── cookies.js     # импорт cookies (JSON / Netscape)
├── store.js       # state.json и валидация настроек
├── auth.js        # пароль и сессии админки
├── config.js      # пути, порт, пароль
└── logger.js      # журнал в память + stdout
public/            # админка без сборки: HTML + CSS + JS
scripts/           # локальные тесты и setup-https.sh
```

---

## Если что-то не работает

**«Нужен вход в Яндекс»** — сессия истекла. Нажмите «Войти в Яндекс» и
повторите вход. Если импортировали cookies — экспортируйте их заново.

**Постоянно «Опрос не найден»** — Яндекс показывает опрос не каждый раз,
а после ответа он может не появляться до следующих суток. Проверьте город:
он должен совпадать с городом, для которого открывается прогноз.

**«Капча»** — откройте браузер через админку (`Войти в Яндекс`), пройдите
капчу на странице погоды и нажмите «Я вошёл». Сессия с пройденной капчей
сохранится.

**noVNC: чёрный экран** — подождите 2–3 секунды и обновите вкладку; браузер
запускается только после нажатия «Войти в Яндекс».

**Контейнер падает / браузер не стартует** — проверьте, что у VPS достаточно
RAM (1 ГБ+). В `docker-compose.yml` уже задан `shm_size: 1gb`.

**Забыли пароль админки** — посмотрите `data/admin-password.txt` или задайте
`ADMIN_PASSWORD` в `.env` и перезапустите.
