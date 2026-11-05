'use strict';

const $ = (id) => document.getElementById(id);

const STATUS_LABELS = {
  success: 'Успех',
  no_poll: 'Опрос не найден',
  auth_required: 'Нужен вход',
  captcha: 'Капча',
  error: 'Ошибка',
};

const SOURCE_LABELS = {
  'browser-login': 'вход через браузер',
  'cookie-import': 'импорт cookies',
  auto: 'обновлена автоматически',
};

const TIMEZONES = [
  'Europe/Kaliningrad',
  'Europe/Moscow',
  'Europe/Samara',
  'Asia/Yekaterinburg',
  'Asia/Omsk',
  'Asia/Novosibirsk',
  'Asia/Krasnoyarsk',
  'Asia/Irkutsk',
  'Asia/Yakutsk',
  'Asia/Vladivostok',
  'Asia/Magadan',
  'Asia/Kamchatka',
];

let state = null;
let formInitialized = false;
let formDirty = false;
let lastScreenshotAt = null;
let toastTimer = null;
let actionInProgress = false;

/* ------------------------------- helpers -------------------------------- */

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      default: return '&#39;';
    }
  });
}

function fmtDate(value, withSeconds = false) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    ...(withSeconds ? { second: '2-digit' } : {}),
  });
}

function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} с`;
  return `${Math.floor(seconds / 60)} мин ${seconds % 60} с`;
}

function fmtLeft(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours} ч ${minutes} мин`;
  if (minutes > 0) return `${minutes} мин ${seconds} с`;
  return `${seconds} с`;
}

async function api(url, options = {}) {
  const response = await fetch(url, { cache: 'no-store', ...options });
  if (response.status === 401) {
    location.href = '/login';
    throw new Error('Требуется вход');
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    /* ignore */
  }
  if (!response.ok) {
    throw new Error((data && (data.error || data.message)) || `Ошибка HTTP ${response.status}`);
  }
  return data;
}

function showToast(message, kind) {
  const element = $('toast');
  element.textContent = message;
  element.className = `toast${kind ? ` toast--${kind}` : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.add('hidden'), 7000);
}

/* -------------------------------- render -------------------------------- */

function render() {
  if (!state) return;
  const { settings, stats, session, runtime } = state;

  $('version').textContent = `v${state.version}`;

  let pill = { text: 'Активен', className: 'pill pill--ok' };
  if (!settings.enabled) pill = { text: 'Выключено', className: 'pill pill--muted' };
  else if (runtime.running) pill = { text: 'Проверка…', className: 'pill pill--run' };
  else if (runtime.needsLogin) pill = { text: 'Нужен вход', className: 'pill pill--warn' };
  else if (stats.lastStatus === 'error') pill = { text: 'Ошибка', className: 'pill pill--bad' };
  else if (stats.lastStatus === 'captcha') pill = { text: 'Капча', className: 'pill pill--warn' };

  const statusPill = $('statusPill');
  statusPill.textContent = pill.text;
  statusPill.className = pill.className;

  renderBanner();
  renderStats(stats);
  renderSchedule(settings, runtime);
  renderSession(session);
  renderHistory(state.history);
  renderScreenshot();
  renderLoginModal(runtime);

  if (!formInitialized) initForm(settings);
}

function renderBanner() {
  const { runtime, stats, settings } = state;
  const banner = $('banner');
  let html = '';

  if (runtime.needsLogin) {
    html = `<div><b>Нужен вход в Яндекс.</b> Без активной сессии опрос не считается. Войдите один раз — сессия сохранится.</div>
      <div class="banner-actions"><button class="btn btn--primary btn--sm" data-action="login">Войти в Яндекс</button></div>`;
  } else if (runtime.login && runtime.login.active) {
    html = `<div>Браузер для входа открыт. Войдите в аккаунт и нажмите «Я вошёл».</div>
      <div class="banner-actions"><button class="btn btn--sm" data-action="login">Продолжить вход</button></div>`;
  } else if (runtime.running) {
    html = `<div>Идёт проверка погоды — это может занять до минуты.</div>`;
  } else if (!settings.enabled) {
    html = `<div>Автоматические проверки выключены. Их можно включить в настройках.</div>`;
  } else if (stats.lastStatus === 'captcha') {
    html = `<div><b>Яндекс показал капчу.</b> Откройте браузер и пройдите проверку вручную.</div>
      <div class="banner-actions"><button class="btn btn--sm" data-action="login">Открыть браузер</button></div>`;
  } else if (stats.lastStatus === 'error') {
    html = `<div><b>Последняя проверка завершилась ошибкой.</b> ${escapeHtml(stats.lastMessage || '')}</div>`;
  }

  if (!html) {
    banner.classList.add('hidden');
    banner.className = 'banner hidden';
    banner.innerHTML = '';
    return;
  }

  banner.className = 'banner';
  banner.classList.remove('hidden');
  banner.innerHTML = html;
}

function renderStats(stats) {
  $('statSuccess').textContent = stats.success ?? 0;
  $('statRuns').textContent = stats.totalRuns ?? 0;
  $('statNoPoll').textContent = stats.noPoll ?? 0;
  $('statErrors').textContent = (stats.errors ?? 0) + (stats.captcha ?? 0);

  $('lastSuccess').textContent = fmtDate(stats.lastSuccessAt);
  $('lastRun').textContent = fmtDate(stats.lastRunAt);

  if (stats.lastStatus) {
    const label = STATUS_LABELS[stats.lastStatus] || stats.lastStatus;
    $('lastResult').innerHTML = `<span class="badge badge--${escapeHtml(stats.lastStatus)}">${escapeHtml(label)}</span>`;
    if (stats.lastMessage) $('lastResult').title = stats.lastMessage;
  } else {
    $('lastResult').textContent = '—';
  }
}

function renderSchedule(settings, runtime) {
  $('scheduleState').textContent = !settings.enabled
    ? 'выключено'
    : `каждые ${settings.intervalHours} ч`;

  if (!settings.enabled) {
    $('nextRunTime').textContent = '—';
    $('nextRunHint').textContent = 'Автоматические проверки выключены';
    return;
  }
  if (!runtime.nextRunAt) {
    $('nextRunTime').textContent = '—';
    $('nextRunHint').textContent = 'Ожидание расписания';
    return;
  }

  $('nextRunHint').textContent = `следующая: ${fmtDate(new Date(runtime.nextRunAt).toISOString())}`;
  tickCountdown();
}

function tickCountdown() {
  if (!state) return;
  const nextRunAt = state.runtime.nextRunAt;
  if (!nextRunAt) return;
  const left = nextRunAt - Date.now();
  $('nextRunTime').textContent = left > 0 ? `через ${fmtLeft(left)}` : 'вот-вот';
}

function renderSession(session) {
  const dot = $('sessionDot');
  const exists = Boolean(session.exists) && session.cookies > 0;

  dot.className = exists ? 'dot dot--ok' : 'dot dot--bad';
  $('sessionState').textContent = exists ? 'Сессия сохранена' : 'Нужен вход в Яндекс';
  $('sessionCookies').textContent = session.cookies ? String(session.cookies) : '—';

  const saved = session.savedAt ? fmtDate(session.savedAt) : '—';
  const source = session.source ? SOURCE_LABELS[session.source] || session.source : '';
  $('sessionSaved').textContent = source ? `${saved} (${source})` : saved;
}

function renderHistory(history) {
  const body = $('historyBody');
  if (!history || !history.length) {
    body.innerHTML = '<tr><td colspan="4" class="muted">Проверок пока не было</td></tr>';
    return;
  }

  body.innerHTML = history
    .map((item) => {
      const label = STATUS_LABELS[item.status] || item.status;
      return `<tr>
        <td>${escapeHtml(fmtDate(item.finishedAt, true))}</td>
        <td><span class="badge badge--${escapeHtml(item.status)}">${escapeHtml(label)}</span></td>
        <td>${escapeHtml(fmtDuration(item.durationMs))}</td>
        <td>${escapeHtml(item.message || '')}</td>
      </tr>`;
    })
    .join('');
}

function renderScreenshot() {
  const block = $('screenshotBlock');
  if (!state.hasScreenshot) {
    block.classList.add('hidden');
    return;
  }
  block.classList.remove('hidden');
  if (lastScreenshotAt !== state.screenshotAt) {
    lastScreenshotAt = state.screenshotAt;
    $('screenshot').src = `/api/screenshot?t=${state.screenshotAt}`;
  }
}

function renderLoginModal(runtime) {
  const modal = $('loginModal');
  const active = Boolean(runtime.login && runtime.login.active);
  modal.classList.toggle('hidden', !active);
  if (active) {
    const startedAt = runtime.login.startedAt ? new Date(runtime.login.startedAt) : null;
    const minutes = startedAt ? Math.max(0, 20 - Math.floor((Date.now() - startedAt.getTime()) / 60000)) : 20;
    $('loginStatus').textContent = `Браузер закроется автоматически примерно через ${minutes} мин.`;
  }
}

/* --------------------------------- form --------------------------------- */

function initForm(settings) {
  formInitialized = true;

  $('setEnabled').checked = Boolean(settings.enabled);
  $('setInterval').value = settings.intervalHours;
  $('setJitter').value = settings.jitterMinutes;
  $('setCity').value = settings.city || '';
  $('setTimeout').value = settings.timeoutSec;
  $('setScreenshots').checked = settings.saveScreenshots !== false;

  const select = $('setTimezone');
  const zones = [...TIMEZONES];
  if (settings.timezone && !zones.includes(settings.timezone)) zones.push(settings.timezone);
  select.innerHTML = zones
    .map((zone) => `<option value="${escapeHtml(zone)}">${escapeHtml(zone)}</option>`)
    .join('');
  select.value = settings.timezone || 'Europe/Moscow';
}

function collectSettings() {
  return {
    enabled: $('setEnabled').checked,
    intervalHours: Number($('setInterval').value),
    jitterMinutes: Number($('setJitter').value),
    city: $('setCity').value.trim().toLowerCase(),
    timezone: $('setTimezone').value,
    timeoutSec: Number($('setTimeout').value),
    saveScreenshots: $('setScreenshots').checked,
  };
}

/* -------------------------------- actions ------------------------------- */

async function refresh() {
  try {
    const [nextState, logs] = await Promise.all([
      api('/api/state'),
      api('/api/logs?limit=150'),
    ]);
    state = nextState;
    render();
    renderLogs(logs.logs || []);
  } catch (error) {
    if (error.message !== 'Требуется вход') showToast(error.message, 'bad');
  }
}

function renderLogs(logs) {
  const element = $('logs');
  const atBottom =
    element.scrollTop + element.clientHeight >= element.scrollHeight - 40;

  element.textContent =
    logs
      .map((entry) => {
        const extra = entry.extra ? ` ${JSON.stringify(entry.extra)}` : '';
        return `[${fmtDate(entry.at, true)}] ${String(entry.level).toUpperCase().padEnd(5)} ${entry.message}${extra}`;
      })
      .join('\n') || '—';

  if (atBottom) element.scrollTop = element.scrollHeight;
  $('logsUpdated').textContent = `обновлено ${new Date().toLocaleTimeString('ru-RU')}`;
}

async function startLogin() {
  try {
    await api('/api/login/start', { method: 'POST' });
    await refresh();
  } catch (error) {
    showToast(error.message, 'bad');
  }
}

async function runNow() {
  if (actionInProgress) return;
  actionInProgress = true;

  const button = $('runNow');
  const originalText = button.textContent;
  button.disabled = true;
  button.textContent = 'Проверяю…';

  try {
    const data = await api('/api/run', { method: 'POST' });
    state = data;
    render();

    const action = data.lastAction;
    if (action) {
      const ok = action.status === 'success';
      showToast(action.message || STATUS_LABELS[action.status] || 'Готово', ok ? 'ok' : 'bad');
    }
    await refresh();
  } catch (error) {
    showToast(error.message, 'bad');
  } finally {
    button.disabled = false;
    button.textContent = originalText;
    actionInProgress = false;
  }
}

/* -------------------------------- events -------------------------------- */

$('runNow').addEventListener('click', runNow);
$('loginBtn').addEventListener('click', startLogin);
$('reloginBtn').addEventListener('click', startLogin);

$('loginDone').addEventListener('click', async () => {
  const button = $('loginDone');
  button.disabled = true;
  try {
    const result = await api('/api/login/finish', { method: 'POST' });
    showToast(result.message || 'Готово', 'ok');
    await refresh();
  } catch (error) {
    $('loginStatus').textContent = error.message;
    showToast(error.message, 'bad');
  } finally {
    button.disabled = false;
  }
});

$('loginCancel').addEventListener('click', async () => {
  try {
    await api('/api/login/cancel', { method: 'POST' });
  } catch {
    /* ignore */
  }
  await refresh();
});

$('logoutAccountBtn').addEventListener('click', async () => {
  if (!confirm('Удалить сохранённую сессию Яндекса? Понадобится войти заново.')) return;
  try {
    const result = await api('/api/session/logout', { method: 'POST' });
    showToast(result.message || 'Сессия удалена', 'ok');
    await refresh();
  } catch (error) {
    showToast(error.message, 'bad');
  }
});

$('settingsForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('saveSettings');
  button.disabled = true;
  try {
    await api('/api/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(collectSettings()),
    });
    formDirty = false;
    $('saveHint').textContent = '';
    showToast('Настройки сохранены', 'ok');
    await refresh();
  } catch (error) {
    showToast(error.message, 'bad');
  } finally {
    button.disabled = false;
  }
});

$('settingsForm').addEventListener('input', () => {
  formDirty = true;
  $('saveHint').textContent = 'есть несохранённые изменения';
});

$('cookieFile').addEventListener('change', async (event) => {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  try {
    $('cookieText').value = await file.text();
    $('cookieHint').textContent = `Загружен файл: ${file.name}`;
  } catch {
    showToast('Не удалось прочитать файл', 'bad');
  }
});

$('importCookiesBtn').addEventListener('click', async () => {
  const text = $('cookieText').value.trim();
  if (!text) {
    showToast('Вставьте cookies или выберите файл', 'bad');
    return;
  }

  const button = $('importCookiesBtn');
  button.disabled = true;
  try {
    const result = await api('/api/cookies', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    $('cookieHint').textContent = `Импортировано cookie: ${result.cookies}`;
    $('cookieText').value = '';
    showToast(`Cookies импортированы (${result.cookies})`, 'ok');
    await refresh();
  } catch (error) {
    $('cookieHint').textContent = error.message;
    showToast(error.message, 'bad');
  } finally {
    button.disabled = false;
  }
});

$('banner').addEventListener('click', (event) => {
  const action = event.target.closest('[data-action]');
  if (!action) return;
  if (action.dataset.action === 'login') startLogin();
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  const modal = $('loginModal');
  if (!modal.classList.contains('hidden')) {
    $('loginCancel').click();
  }
});

/* --------------------------------- start -------------------------------- */

refresh();
setInterval(refresh, 5000);
setInterval(tickCountdown, 1000);
