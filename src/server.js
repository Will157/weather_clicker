'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const httpProxy = require('http-proxy');

const config = require('./config');
const { log, getLogs } = require('./logger');
const { Store, normalizeSettings } = require('./store');
const { Auth, SESSION_TTL_MS } = require('./auth');
const { BrowserManager } = require('./browser');
const { Scheduler } = require('./scheduler');

const store = new Store();
const auth = new Auth();
const manager = new BrowserManager(store);
const runtime = {
  running: false,
  nextRunAt: null,
  needsLogin: !manager.hasSession(),
  lastResult: null,
  lastRunAt: null,
  currentReason: null,
  startedAt: Date.now(),
};
const scheduler = new Scheduler({ store, manager, runtime });

const SESSION_COOKIE = 'wc_admin';
const loginAttempts = new Map();

const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
};

function json(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function redirect(res, location) {
  res.writeHead(302, { location, 'cache-control': 'no-store' });
  res.end();
}

function parseCookies(header) {
  const result = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      result[key] = part.slice(index + 1).trim();
    }
  }
  return result;
}

function sessionToken(req) {
  return parseCookies(req.headers.cookie)[SESSION_COOKIE];
}

function isAuthed(req) {
  return auth.validate(sessionToken(req));
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(httpError(413, 'Слишком большой запрос'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const text = await readBody(req);
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw httpError(400, 'Некорректный JSON в запросе');
  }
}

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function serveStatic(res, fileName) {
  const filePath = path.join(config.PUBLIC_DIR, fileName);
  if (!fs.existsSync(filePath)) return json(res, 404, { error: 'not found' });
  const [name, contentType] = STATIC_FILES[`/${fileName}`] || [fileName, 'application/octet-stream'];
  res.writeHead(200, {
    'content-type': contentType,
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
    'content-length': fs.statSync(filePath).size,
  });
  fs.createReadStream(filePath).pipe(res);
  return name;
}

/* ------------------------------- login page ------------------------------ */

function loginPage(errorText) {
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Вход — Погодный кликер</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
    background: radial-gradient(1200px 600px at 20% -10%, #1d3a5c 0%, #0b1220 55%, #070b12 100%);
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #e8eef8;
  }
  .card {
    width: 100%; max-width: 380px; padding: 32px 28px; border-radius: 18px;
    background: rgba(19, 28, 44, .82); border: 1px solid rgba(255,255,255,.08);
    box-shadow: 0 24px 60px rgba(0,0,0,.45); backdrop-filter: blur(12px);
  }
  .logo { font-size: 34px; line-height: 1; margin-bottom: 14px; }
  h1 { margin: 0 0 6px; font-size: 20px; font-weight: 650; }
  p.hint { margin: 0 0 20px; color: #94a3b8; font-size: 13.5px; line-height: 1.45; }
  label { display: block; font-size: 12.5px; color: #9fb0c7; margin-bottom: 7px; }
  input {
    width: 100%; padding: 12px 14px; border-radius: 11px; font-size: 15px;
    background: #0c1422; border: 1px solid #263449; color: #e8eef8; outline: none;
  }
  input:focus { border-color: #4c8dff; box-shadow: 0 0 0 3px rgba(76,141,255,.18); }
  button {
    width: 100%; margin-top: 16px; padding: 12px 14px; border: 0; border-radius: 11px;
    background: linear-gradient(180deg, #4c8dff, #3a72e0); color: #fff; font-size: 15px;
    font-weight: 600; cursor: pointer;
  }
  button:hover { filter: brightness(1.06); }
  .error {
    margin: 0 0 16px; padding: 10px 12px; border-radius: 10px; font-size: 13px;
    background: rgba(255, 92, 92, .12); border: 1px solid rgba(255, 92, 92, .35); color: #ffb4b4;
  }
  .foot { margin-top: 18px; font-size: 12px; color: #6b7c93; line-height: 1.5; }
</style>
</head>
<body>
  <form class="card" id="form">
    <div class="logo">☂️</div>
    <h1>Погодный кликер</h1>
    <p class="hint">Введите пароль администратора, чтобы открыть панель управления.</p>
    ${errorText ? `<div class="error">${errorText}</div>` : ''}
    <label for="password">Пароль</label>
    <input id="password" name="password" type="password" autocomplete="current-password" autofocus>
    <button type="submit">Войти</button>
    <div class="foot">Пароль задаётся переменной <code>ADMIN_PASSWORD</code> или генерируется при первом запуске (см. <code>data/admin-password.txt</code>).</div>
  </form>
  <script>
    const form = document.getElementById('form');
    const input = document.getElementById('password');
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const response = await fetch('/api/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: input.value })
      }).catch(() => null);
      if (response && response.ok) {
        location.replace('/');
      } else {
        const data = response ? await response.json().catch(() => ({})) : {};
        const old = document.querySelector('.error');
        if (old) old.remove();
        const box = document.createElement('div');
        box.className = 'error';
        box.textContent = data.error || 'Не удалось войти';
        form.insertBefore(box, form.querySelector('label'));
        input.select();
      }
    });
  </script>
</body>
</html>`;
}

function sendLoginPage(res, errorText) {
  const body = loginPage(errorText);
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'x-frame-options': 'DENY',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

/* -------------------------------- VNC proxy ------------------------------ */

const proxy = httpProxy.createProxyServer({
  target: 'http://127.0.0.1:6080',
  ws: true,
  changeOrigin: false,
  xfwd: false,
});

proxy.on('error', (error, req, res) => {
  log('warn', 'Прокси noVNC недоступен', { error: error.message });
  if (res && typeof res.writeHead === 'function' && !res.headersSent) {
    res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('noVNC недоступен. Перезапустите контейнер или проверьте логи.');
  } else if (res && typeof res.destroy === 'function') {
    res.destroy();
  }
});

function proxyVnc(req, res) {
  req.url = req.url.replace(/^\/vnc/, '') || '/';
  proxy.web(req, res);
}

/* --------------------------------- routes -------------------------------- */

async function handleLogin(req, res, ip) {
  const now = Date.now();
  let record = loginAttempts.get(ip);
  if (!record || now > record.resetAt) {
    record = { count: 0, resetAt: now + 5 * 60 * 1000 };
    loginAttempts.set(ip, record);
  }
  if (record.count >= 8) {
    return json(res, 429, { error: 'Слишком много попыток. Попробуйте через 5 минут.' });
  }

  let body;
  try {
    body = await readJson(req);
  } catch (error) {
    return json(res, 400, { error: error.message });
  }

  if (!auth.checkPassword(body.password)) {
    record.count += 1;
    log('warn', 'Неудачная попытка входа в админку', { ip });
    return json(res, 401, { error: 'Неверный пароль' });
  }

  loginAttempts.delete(ip);
  const token = auth.createSession();
  const secure = String(req.headers['x-forwarded-proto'] || '').includes('https') ? '; Secure' : '';
  res.setHeader(
    'set-cookie',
    `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(
      SESSION_TTL_MS / 1000,
    )}${secure}`,
  );
  log('info', 'Вход в админку выполнен', { ip });
  return json(res, 200, { ok: true });
}

function currentState() {
  const screenshotExists = fs.existsSync(config.LATEST_SCREENSHOT);
  return {
    version: config.VERSION,
    now: Date.now(),
    settings: store.state.settings,
    stats: store.state.stats,
    session: {
      ...store.state.session,
      exists: manager.hasSession(),
    },
    runtime: {
      running: runtime.running,
      nextRunAt: runtime.nextRunAt,
      needsLogin: runtime.needsLogin || !manager.hasSession(),
      currentReason: runtime.currentReason,
      lastResult: runtime.lastResult,
      startedAt: runtime.startedAt,
      login: manager.login
        ? {
            active: true,
            startedAt: manager.login.startedAt,
            vncUrl: '/vnc/vnc.html?autoconnect=1&resize=remote&path=vnc/websockify',
          }
        : { active: false },
    },
    hasScreenshot: screenshotExists,
    screenshotAt: screenshotExists ? fs.statSync(config.LATEST_SCREENSHOT).mtimeMs : null,
    history: store.state.history.slice(0, 25),
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;
  const ip =
    String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    req.socket.remoteAddress ||
    'unknown';

  try {
    if (pathname === '/api/health') {
      return json(res, 200, { ok: true, uptime: Math.round(process.uptime()) });
    }

    if (pathname === '/login' && req.method === 'GET') {
      return sendLoginPage(res, url.searchParams.get('error'));
    }

    if (pathname === '/api/login' && req.method === 'POST') {
      return await handleLogin(req, res, ip);
    }

    if (pathname === '/logout') {
      auth.destroy(sessionToken(req));
      res.setHeader('set-cookie', `${SESSION_COOKIE}=; HttpOnly; Path=/; Max-Age=0`);
      return redirect(res, '/login');
    }

    if (pathname.startsWith('/vnc/')) {
      if (!isAuthed(req)) return json(res, 401, { error: 'unauthorized' });
      return proxyVnc(req, res);
    }

    if (!isAuthed(req)) {
      if (pathname.startsWith('/api/')) return json(res, 401, { error: 'unauthorized' });
      return redirect(res, '/login');
    }

    if (pathname === '/api/state' && req.method === 'GET') {
      return json(res, 200, currentState());
    }

    if (pathname === '/api/settings' && (req.method === 'PUT' || req.method === 'POST')) {
      const body = await readJson(req);
      let next;
      try {
        next = normalizeSettings(body, store.state.settings);
      } catch (error) {
        throw httpError(400, error.message);
      }
      store.state.settings = next;
      store.save();
      scheduler.rescheduleAfterSettings();
      log('info', 'Настройки обновлены', { settings: next });
      return json(res, 200, { ok: true, settings: next });
    }

    if (pathname === '/api/run' && req.method === 'POST') {
      if (runtime.running) {
        return json(res, 409, { ok: false, error: 'Проверка уже выполняется' });
      }
      const result = await scheduler.run('manual');
      const state = currentState();
      state.lastAction = result;
      return json(res, 200, state);
    }

    if (pathname === '/api/login/start' && req.method === 'POST') {
      const result = await manager.startLogin(store.state.settings);
      if (!result.ok) return json(res, 409, result);
      return json(res, 200, { ...result, vncUrl: '/vnc/vnc.html?autoconnect=1&resize=remote&path=vnc/websockify' });
    }

    if (pathname === '/api/login/finish' && req.method === 'POST') {
      const result = await manager.finishLogin();
      if (result.ok) {
        runtime.needsLogin = false;
        scheduler.rescheduleAfterSettings();
      }
      return json(res, result.ok ? 200 : 409, result);
    }

    if (pathname === '/api/login/cancel' && req.method === 'POST') {
      const result = await manager.cancelLogin();
      return json(res, 200, result);
    }

    if (pathname === '/api/session/logout' && req.method === 'POST') {
      const result = await manager.logout();
      runtime.needsLogin = true;
      return json(res, 200, result);
    }

    if (pathname === '/api/cookies' && req.method === 'POST') {
      const body = await readJson(req);
      if (!body.text) throw httpError(400, 'Вставьте cookies или выберите файл');
      let result;
      try {
        result = manager.importCookies(body.text);
      } catch (error) {
        throw httpError(400, error.message);
      }
      runtime.needsLogin = false;
      return json(res, 200, result);
    }

    if (pathname === '/api/logs' && req.method === 'GET') {
      return json(res, 200, { logs: getLogs(url.searchParams.get('limit') || 200) });
    }

    if (pathname === '/api/screenshot' && req.method === 'GET') {
      if (!fs.existsSync(config.LATEST_SCREENSHOT)) {
        return json(res, 404, { error: 'Скриншотов пока нет' });
      }
      res.writeHead(200, {
        'content-type': 'image/png',
        'cache-control': 'no-store',
      });
      return fs.createReadStream(config.LATEST_SCREENSHOT).pipe(res);
    }

    if (req.method === 'GET' && STATIC_FILES[pathname]) {
      return serveStatic(res, STATIC_FILES[pathname][0]);
    }

    return json(res, 404, { error: 'not found' });
  } catch (error) {
    const statusCode = error.statusCode || 500;
    if (statusCode >= 500) {
      log('error', 'Ошибка HTTP-запроса', { path: pathname, error: error.message });
    }
    if (!res.headersSent) return json(res, statusCode, { error: error.message });
    return res.end();
  }
});

server.on('upgrade', (req, socket, head) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const underVnc = url.pathname.startsWith('/vnc/');
    // noVNC по умолчанию строит wss://host/websockify (без префикса /vnc).
    // Поддерживаем и такой путь, чтобы работала и страница без ?path=vnc/websockify.
    const legacyRoot = url.pathname === '/websockify';
    if (!underVnc && !legacyRoot) return socket.destroy();
    if (!isAuthed(req)) return socket.destroy();
    if (underVnc) req.url = req.url.replace(/^\/vnc/, '');
    proxy.ws(req, socket, head);
  } catch {
    socket.destroy();
  }
});

server.requestTimeout = 5 * 60 * 1000;
server.headersTimeout = 65 * 1000;

server.listen(config.PORT, '0.0.0.0', () => {
  log('info', `Погодный кликер запущен на порту ${config.PORT}`, {
    dataDir: config.DATA_DIR,
    node: process.version,
  });

  if (config.adminPassword.generated) {
    log('info', `Пароль админки: ${config.adminPassword.password}`);
    if (config.adminPassword.file) {
      log('info', `Пароль также сохранён в ${config.adminPassword.file}`);
    }
  } else {
    log('info', 'Пароль админки взят из переменной ADMIN_PASSWORD');
  }

  scheduler.start();
});

async function shutdown(signal) {
  log('info', `Получен ${signal}, останавливаюсь`);
  scheduler.stop();
  await manager.closeAll();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (reason) => {
  log('error', 'Необработанный reject', { error: String(reason) });
});
