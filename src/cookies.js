'use strict';

/**
 * Преобразование cookies из разных форматов в storageState Playwright.
 * Поддерживаются:
 *  - storageState Playwright ({cookies: [...], origins: [...]})
 *  - массив cookie (EditThisCookie / Cookie-Editor)
 *  - Netscape cookies.txt
 */

function mapSameSite(value) {
  const v = String(value || '').toLowerCase();
  if (v === 'no_restriction' || v === 'none') return 'None';
  if (v === 'strict') return 'Strict';
  return 'Lax';
}

function normalizeCookie(raw) {
  if (!raw || typeof raw !== 'object' || !raw.name) return null;

  let expires = raw.expires;
  if (expires === undefined || expires === null) expires = raw.expirationDate;
  if (expires === undefined || expires === null) expires = raw.session ? -1 : -1;
  expires = Number(expires);
  if (!Number.isFinite(expires)) expires = -1;
  // Часть расширений отдаёт миллисекунды.
  if (expires > 1e12) expires = Math.floor(expires / 1000);

  const sameSite = mapSameSite(raw.sameSite);
  const secure = Boolean(raw.secure) || sameSite === 'None';

  return {
    name: String(raw.name),
    value: String(raw.value ?? ''),
    domain: String(raw.domain || '.yandex.ru'),
    path: String(raw.path || '/'),
    expires,
    httpOnly: Boolean(raw.httpOnly ?? raw.httponly),
    secure,
    sameSite,
  };
}

function parseJson(text) {
  const data = JSON.parse(text);

  if (data && Array.isArray(data.cookies)) {
    return {
      cookies: data.cookies.map(normalizeCookie).filter(Boolean),
      origins: Array.isArray(data.origins) ? data.origins : [],
    };
  }
  if (Array.isArray(data)) {
    return { cookies: data.map(normalizeCookie).filter(Boolean), origins: [] };
  }
  if (data && data.name) {
    return { cookies: [normalizeCookie(data)].filter(Boolean), origins: [] };
  }
  throw new Error('Не понял формат файла: ожидались cookies или storageState');
}

function parseNetscape(text) {
  const cookies = [];

  for (let line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;

    let httpOnly = false;
    if (line.startsWith('#HttpOnly_')) {
      httpOnly = true;
      line = line.slice('#HttpOnly_'.length);
    } else if (line.startsWith('#')) {
      continue;
    }

    const parts = line.split('\t');
    if (parts.length < 7) continue;

    const [domain, , cookiePath, secure, expires, name, ...rest] = parts;
    if (!name) continue;

    cookies.push({
      name,
      value: rest.join('\t'),
      domain,
      path: cookiePath || '/',
      expires: Number(expires) || -1,
      httpOnly,
      secure: String(secure).toUpperCase() === 'TRUE',
      sameSite: 'Lax',
    });
  }

  return { cookies, origins: [] };
}

function parseCookieText(text) {
  const raw = String(text || '').trim();
  if (!raw) throw new Error('Пусто: вставьте cookies или выберите файл');

  let state;
  if (raw.startsWith('{') || raw.startsWith('[')) {
    state = parseJson(raw);
  } else {
    state = parseNetscape(raw);
  }

  state.cookies = (state.cookies || []).filter(
    (cookie) => cookie && cookie.name && /yandex|yastatic/i.test(cookie.domain || ''),
  );

  if (!state.cookies.length) {
    throw new Error('В наборе нет cookie для домена yandex.ru — проверьте, что экспортировали именно их');
  }

  return state;
}

module.exports = { parseCookieText, normalizeCookie };
