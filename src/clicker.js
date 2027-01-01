'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { SESSION_FILE, LATEST_SCREENSHOT } = require('./config');
const { log } = require('./logger');

const CHROME_ARGS = [
  '--no-sandbox',
  '--disable-dev-shm-usage',
  '--disable-blink-features=AutomationControlled',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-networking',
  '--disable-sync',
  '--mute-audio',
  '--hide-scrollbars',
];

const STATUS_LABELS = {
  success: 'успех',
  no_poll: 'опрос не найден',
  auth_required: 'нужен вход',
  captcha: 'капча',
  error: 'ошибка',
};

const STEALTH = () => {
  try {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    Object.defineProperty(navigator, 'languages', {
      get: () => ['ru-RU', 'ru', 'en-US', 'en'],
    });
    Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
  } catch {
    /* ignore */
  }
};

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildPogodaUrl(settings = {}) {
  const city = String(settings.city || '')
    .trim()
    .toLowerCase();
  return city
    ? `https://yandex.ru/pogoda/${encodeURIComponent(city)}`
    : 'https://yandex.ru/pogoda/ru/';
}

function userAgentFor(browser) {
  const major = String(browser.version() || '124').split('.')[0];
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

async function createContext(browser, settings = {}, options = {}) {
  const useSession = options.useSession !== false;
  const hasSession = useSession && fs.existsSync(SESSION_FILE);

  const context = await browser.newContext({
    locale: 'ru-RU',
    timezoneId: settings.timezone || 'Europe/Moscow',
    // В headful-режиме размер окна задаётся аргументом --window-size,
    // а viewport/screen/deviceScaleFactor Playwright запрещает сочетать с viewport: null.
    ...(options.headful
      ? { viewport: null }
      : {
          viewport: { width: 1440, height: 900 },
          screen: { width: 1440, height: 900 },
          deviceScaleFactor: 1,
        }),
    colorScheme: 'light',
    userAgent: userAgentFor(browser),
    storageState: hasSession ? SESSION_FILE : undefined,
    extraHTTPHeaders: {
      'Accept-Language': 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7',
    },
  });

  context.setDefaultTimeout(30_000);
  await context.addInitScript(STEALTH);
  return context;
}

async function launchBrowser({ headless = true, fallbackHeadless = false } = {}) {
  const args = headless
    ? CHROME_ARGS
    : [
        ...CHROME_ARGS.filter((arg) => arg !== '--hide-scrollbars'),
        '--window-size=1280,800',
        '--window-position=0,0',
      ];

  try {
    return await chromium.launch({ headless, args });
  } catch (error) {
    if (headless || !fallbackHeadless) throw error;
    log('warn', 'Не удалось запустить видимый Chromium, переключаюсь на headless', {
      error: error.message,
    });
    return chromium.launch({ headless: true, args: CHROME_ARGS });
  }
}

function localDisplaySocket(display) {
  if (!display) return null;
  const match = /^(?:unix)?:(\d+)(?:\.\d+)?$/.exec(String(display).trim());
  if (!match) return null;
  return `/tmp/.X11-unix/X${match[1]}`;
}

/**
 * Реально ли доступен X-сервер. В контейнере DISPLAY=:99 задан всегда,
 * но если Xvfb не запустился или упал, видимый Chromium падает с
 * "Missing X server or $DISPLAY". Для локального display проверяем сокет.
 */
function hasDisplay() {
  const display = process.env.DISPLAY;
  if (!display) return false;
  const socket = localDisplaySocket(display);
  if (!socket) return true;
  return fs.existsSync(socket);
}

/**
 * В Docker проверки идут в обычном «видимом» Chromium на виртуальном экране
 * (DISPLAY=:99) — так меньше шансов поймать капчу. Если X-сервера нет,
 * используется headless. Можно переопределить переменной BROWSER_HEADLESS=1|0.
 */
function useHeadless() {
  const forced = String(process.env.BROWSER_HEADLESS || '').toLowerCase();
  if (forced === '1' || forced === 'true') return true;
  if (forced === '0' || forced === 'false') return false;
  return !hasDisplay();
}

/**
 * Проверка, что сессия Яндекса жива.
 * Сначала спрашиваем паспорт (надёжно), потом смотрим на страницу.
 */
async function checkSession(context, page, options = {}) {
  let cookies = [];
  try {
    cookies = await context.cookies();
  } catch {
    /* ignore */
  }

  if (options.navigate) {
    try {
      await page.goto(buildPogodaUrl(options.settings), {
        waitUntil: 'domcontentloaded',
        timeout: 45_000,
      });
      await delay(2000);
    } catch (error) {
      log('warn', 'Не удалось открыть страницу погоды при проверке сессии', {
        error: error.message,
      });
    }
  }

  try {
    const response = await context.request.get('https://passport.yandex.ru/profile', {
      maxRedirects: 10,
      timeout: 20_000,
      failOnStatusCode: false,
    });
    const finalUrl = response.url();
    const status = response.status();
    const body = status === 200 ? await response.text().catch(() => '') : '';
    const isAuthPage =
      /\/auth(\/|\?|$)/.test(finalUrl) || /passp-field-login|Войти в Яндекс/.test(body);

    if (isAuthPage) {
      return {
        ok: false,
        reason: 'Яндекс не видит активную сессию: паспорт предлагает войти заново.',
      };
    }
    if (status >= 200 && status < 400 && /passport\.yandex/.test(finalUrl)) {
      return { ok: true, reason: 'Сессия активна', cookies: cookies.length };
    }
  } catch {
    /* паспорт недоступен — проверяем по странице */
  }

  const loginVisible = await page
    .evaluate(() => {
      const candidates = [...document.querySelectorAll('a[href*="passport.yandex"], button')];
      return candidates.some((el) => {
        const visible = el.offsetWidth > 0 || el.offsetHeight > 0;
        return visible && /^\s*Войти\s*$/i.test(el.textContent || '');
      });
    })
    .catch(() => false);

  if (loginVisible) {
    return { ok: false, reason: 'На странице погоды видна кнопка «Войти» — сессия не активна.' };
  }

  const hasSessionCookie = cookies.some(
    (cookie) => ['Session_id', 'sessionid', 'Session_id2'].includes(cookie.name) && cookie.value,
  );
  if (!hasSessionCookie) {
    return { ok: false, reason: 'В браузере нет cookie сессии Яндекса.' };
  }

  return { ok: true, reason: 'Сессия активна', cookies: cookies.length };
}

async function detectCaptcha(page) {
  return page
    .evaluate(() => {
      const selectors = [
        '.CheckboxCaptcha',
        '#captcha',
        'iframe[src*="captcha"]',
        '[class*="SmartCaptcha"]',
        'form[action*="captcha"]',
      ];
      return selectors.some((selector) => document.querySelector(selector));
    })
    .catch(() => false);
}

/**
 * Ищет кнопку «Да» в опросе о погоде.
 * 1) по смысловому атрибуту data-val="correct" (классы могут меняться — они не используются);
 * 2) запасной вариант: кнопка с текстом «Да», рядом с которой есть «Нет».
 */
async function findYesButton(page) {
  const handle = await page.evaluateHandle(() => {
    const isVisible = (el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = getComputedStyle(el);
      return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
    };
    const norm = (value) => (value || '').replace(/\s+/g, ' ').trim().toLowerCase();

    const semantic = [...document.querySelectorAll('[data-val="correct"]')].filter(isVisible);
    if (semantic.length) return semantic[0];

    const buttons = [...document.querySelectorAll('button, [role="button"]')].filter(isVisible);
    for (const button of buttons) {
      if (norm(button.textContent) !== 'да') continue;

      // Ищем «Нет» рядом, но не поднимаемся до body — иначе можно
      // зацепить несвязанную кнопку в другом блоке страницы.
      let scope = button.parentElement;
      for (let depth = 0; scope && scope !== document.body && depth < 5; depth += 1) {
        const hasNo = [...scope.querySelectorAll('button, [role="button"]')]
          .filter(isVisible)
          .some((peer) => norm(peer.textContent) === 'нет');
        if (hasNo) return button;
        scope = scope.parentElement;
      }
    }
    return null;
  });

  const element = handle.asElement();
  if (!element) {
    await handle.dispose();
    return null;
  }
  return element;
}

async function waitForYesButton(page, timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const element = await findYesButton(page);
    if (element) return element;
    await delay(500);
  }
  return null;
}

async function dismissOverlays(page) {
  try {
    const handle = await page.evaluateHandle(() => {
      const isVisible = (el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const label = /^(хорошо|принять|принять всё|принять все|согласен|согласна|понятно|разрешить)$/i;
      const roots = [
        ...document.querySelectorAll(
          '[class*="cookie" i], [class*="consent" i], [class*="gdpr" i], [class*="banner" i], [class*="modal" i], [role="dialog"]',
        ),
      ];
      for (const root of roots) {
        const button = [...root.querySelectorAll('button, [role="button"]')].find(
          (el) => isVisible(el) && label.test((el.textContent || '').trim()),
        );
        if (button) return button;
      }
      return null;
    });

    const element = handle.asElement();
    if (element) {
      await element.click({ timeout: 3000 }).catch(() => {});
      await delay(400);
    } else {
      await handle.dispose();
    }
  } catch {
    /* ignore */
  }
}

async function saveScreenshot(page, settings) {
  if (settings && settings.saveScreenshots === false) return false;
  try {
    fs.mkdirSync(path.dirname(LATEST_SCREENSHOT), { recursive: true });
    await page.screenshot({ path: LATEST_SCREENSHOT, fullPage: false, timeout: 15_000 });
    return true;
  } catch (error) {
    log('warn', 'Не удалось сделать скриншот', { error: error.message });
    return false;
  }
}

async function collectSelector(element) {
  try {
    return await element.evaluate((el) => {
      if (el.dataset && el.dataset.val) return `[data-val="${el.dataset.val}"]`;
      return 'button:has-text("Да")';
    });
  } catch {
    return 'button:has-text("Да")';
  }
}

async function runCheck(settings = {}) {
  const startedAt = Date.now();
  const url = buildPogodaUrl(settings);
  const result = {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: null,
    status: 'error',
    message: '',
    url,
    selector: null,
    confirmed: false,
    httpStatus: null,
    durationMs: 0,
    screenshot: false,
    stateSaved: false,
    apiCalls: [],
  };

  let browser = null;
  let context = null;

  try {
    browser = await launchBrowser({ headless: useHeadless(), fallbackHeadless: true });
    context = await createContext(browser, settings);
    const page = await context.newPage();

    const apiCalls = [];
    page.on('response', (response) => {
      try {
        const request = response.request();
        const type = request.resourceType();
        if (type !== 'xhr' && type !== 'fetch') return;
        const requestUrl = response.url();
        if (!/yandex/i.test(requestUrl)) return;

        let postData = '';
        try {
          postData = (request.postData() || '').slice(0, 300);
        } catch {
          /* ignore */
        }

        apiCalls.push({
          url: requestUrl.slice(0, 240),
          status: response.status(),
          method: request.method(),
          post: postData,
        });
        if (apiCalls.length > 30) apiCalls.shift();
      } catch {
        /* ignore */
      }
    });

    const response = await page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: (Number(settings.timeoutSec) || 60) * 1000,
    });
    result.httpStatus = response ? response.status() : null;

    await page
      .waitForLoadState('load', { timeout: Math.min(20_000, (Number(settings.timeoutSec) || 60) * 1000) })
      .catch(() => {});
    await delay(1500 + Math.random() * 1500);
    await dismissOverlays(page);

    if (await detectCaptcha(page)) {
      result.status = 'captcha';
      result.message =
        'Яндекс показал капчу. Откройте браузер через админку («Войти в Яндекс») и пройдите проверку вручную.';
      result.screenshot = await saveScreenshot(page, settings);
      return result;
    }

    const session = await checkSession(context, page, { navigate: false, settings });
    if (!session.ok) {
      result.status = 'auth_required';
      result.message = session.reason;
      result.screenshot = await saveScreenshot(page, settings);
      return result;
    }

    const button = await waitForYesButton(page, 12_000);
    if (!button) {
      result.status = 'no_poll';
      result.message =
        'Опрос «Да/Нет» не найден. Скорее всего, вы уже отвечали сегодня или опрос ещё не показывается.';
      result.screenshot = await saveScreenshot(page, settings);
      return result;
    }

    result.selector = await collectSelector(button);

    await button.scrollIntoViewIfNeeded().catch(() => {});
    try {
      await button.click({ timeout: 15_000 });
    } catch {
      await button.click({ timeout: 5000, force: true });
    }

    result.confirmed = await page
      .waitForFunction(
        (node) => {
          if (!node || !node.isConnected) return true;
          if (node.disabled) return true;
          if (node.getAttribute('aria-pressed') === 'true') return true;
          const text = (document.body.innerText || '').toLowerCase();
          return (
            text.includes('спасибо') ||
            text.includes('мнение учтено') ||
            text.includes('ответ учтён') ||
            text.includes('ответ учтен') ||
            text.includes('ваш ответ')
          );
        },
        button,
        { timeout: 8000 },
      )
      .then(() => true)
      .catch(() => false);

    await delay(1200);

    const failedCall = apiCalls.find(
      (call) =>
        call.status >= 400 && /pogoda\/api|vote|poll|condition|weather/i.test(call.url),
    );

    result.apiCalls = apiCalls.slice(-10);
    result.screenshot = await saveScreenshot(page, settings);

    if (failedCall) {
      result.status = 'error';
      result.message = `Кнопка нажата, но сервер ответил ${failedCall.status}. Возможно, сессия недействительна или Яндекс ограничил запросы.`;
      return result;
    }

    result.status = 'success';
    result.message = result.confirmed
      ? 'Кнопка «Да» нажата, ответ подтверждён на странице.'
      : 'Кнопка «Да» нажата (явного подтверждения на странице не было).';
  } catch (error) {
    result.status = 'error';
    result.message = `Ошибка: ${error.message}`;
    log('error', 'Проверка погоды завершилась ошибкой', { error: error.message });
  } finally {
    if (context) {
      try {
        if (result.status === 'success' || result.status === 'no_poll') {
          await context.storageState({ path: SESSION_FILE });
          result.stateSaved = true;
        }
      } catch {
        /* ignore */
      }
    }
    if (browser) await browser.close().catch(() => {});
    result.durationMs = Date.now() - startedAt;
    result.finishedAt = new Date().toISOString();
  }

  log(
    result.status === 'success' ? 'info' : 'warn',
    `Проверка погоды: ${STATUS_LABELS[result.status] || result.status}`,
    { message: result.message, durationMs: result.durationMs },
  );

  return result;
}

module.exports = {
  STATUS_LABELS,
  runCheck,
  checkSession,
  findYesButton,
  buildPogodaUrl,
  createContext,
  launchBrowser,
  hasDisplay,
  useHeadless,
  delay,
};
