'use strict';

const fs = require('node:fs');
const { SESSION_FILE } = require('./config');
const {
  buildPogodaUrl,
  checkSession,
  createContext,
  launchBrowser,
  runCheck,
} = require('./clicker');
const { parseCookieText } = require('./cookies');
const { log } = require('./logger');

const LOGIN_TIMEOUT_MS = 20 * 60 * 1000;

function countSessionCookies() {
  try {
    const state = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
    return Array.isArray(state.cookies) ? state.cookies.length : 0;
  } catch {
    return 0;
  }
}

class BrowserManager {
  constructor(store) {
    this.store = store;
    this.login = null;
    this.runningCheck = false;
  }

  hasSession() {
    return fs.existsSync(SESSION_FILE);
  }

  updateSessionMeta(source) {
    this.store.state.session = {
      cookies: countSessionCookies(),
      savedAt: new Date().toISOString(),
      source,
    };
    this.store.save();
  }

  async startLogin(settings) {
    if (this.login) return { ok: true, already: true };
    if (this.runningCheck) {
      return { ok: false, message: 'Сейчас идёт проверка погоды. Подождите минуту и попробуйте снова.' };
    }

    let browser = null;
    try {
      browser = await launchBrowser({ headless: false });
      const context = await createContext(browser, settings, { headful: true });
      const page = await context.newPage();

      const authUrl =
        'https://passport.yandex.ru/auth?retpath=' +
        encodeURIComponent(buildPogodaUrl(settings));
      await page.goto(authUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {});

      this.login = {
        browser,
        context,
        page,
        startedAt: Date.now(),
        timer: null,
      };

      this.login.timer = setTimeout(() => {
        this.cancelLogin('Истекло время ожидания входа (20 минут).').catch(() => {});
      }, LOGIN_TIMEOUT_MS);

      log('info', 'Открыт браузер для входа в Яндекс');
      return { ok: true };
    } catch (error) {
      if (browser) await browser.close().catch(() => {});
      log('error', 'Не удалось открыть браузер для входа', { error: error.message });
      return { ok: false, message: `Не удалось открыть браузер: ${error.message}` };
    }
  }

  async finishLogin() {
    if (!this.login) {
      return { ok: false, message: 'Браузер для входа не открыт.' };
    }

    const { context, page } = this.login;

    try {
      const session = await checkSession(context, page, {
        navigate: true,
        settings: this.store.state.settings,
      });

      if (!session.ok) {
        return {
          ok: false,
          message: `${session.reason} Войдите в аккаунт в открытом браузере и нажмите «Я вошёл» ещё раз.`,
        };
      }

      await context.storageState({ path: SESSION_FILE });
      this.updateSessionMeta('browser-login');
      await this.closeLogin();

      log('info', 'Вход выполнен, сессия сохранена', { cookies: countSessionCookies() });
      return { ok: true, message: 'Вход выполнен, сессия Яндекса сохранена.' };
    } catch (error) {
      log('error', 'Ошибка при сохранении сессии', { error: error.message });
      return { ok: false, message: `Ошибка при сохранении сессии: ${error.message}` };
    }
  }

  async cancelLogin(reason = 'Вход отменён.') {
    if (!this.login) return { ok: true };
    await this.closeLogin();
    log('info', 'Браузер для входа закрыт', { reason });
    return { ok: true, message: reason };
  }

  async closeLogin() {
    if (!this.login) return;
    const { browser, timer } = this.login;
    if (timer) clearTimeout(timer);
    this.login = null;
    await browser.close().catch(() => {});
  }

  async logout() {
    try {
      fs.rmSync(SESSION_FILE, { force: true });
    } catch {
      /* ignore */
    }
    this.store.state.session = { cookies: 0, savedAt: null, source: null };
    this.store.save();
    log('info', 'Сессия Яндекса удалена из сервиса');
    return { ok: true, message: 'Сессия удалена. Чтобы продолжить, войдите в Яндекс заново.' };
  }

  importCookies(text) {
    const state = parseCookieText(text);
    fs.writeFileSync(SESSION_FILE, JSON.stringify(state, null, 2), { mode: 0o600 });
    this.updateSessionMeta('cookie-import');
    log('info', 'Cookies импортированы', { cookies: state.cookies.length });
    return { ok: true, cookies: state.cookies.length };
  }

  async runCheck(settings) {
    if (this.login) {
      return {
        status: 'error',
        message: 'Открыт браузер для входа. Завершите вход (или закройте браузер) и повторите.',
        durationMs: 0,
        finishedAt: new Date().toISOString(),
      };
    }

    this.runningCheck = true;
    try {
      const result = await runCheck(settings);
      if (result.stateSaved) this.updateSessionMeta('auto');
      return result;
    } finally {
      this.runningCheck = false;
    }
  }

  async closeAll() {
    await this.closeLogin();
  }
}

module.exports = { BrowserManager, countSessionCookies };
