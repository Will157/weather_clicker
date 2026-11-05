'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(ROOT, 'data');
const PUBLIC_DIR = path.join(ROOT, 'public');
const SCREENSHOT_DIR = path.join(DATA_DIR, 'screenshots');
const SESSION_FILE = path.join(DATA_DIR, 'session.json');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const LATEST_SCREENSHOT = path.join(SCREENSHOT_DIR, 'last-run.png');

for (const dir of [DATA_DIR, SCREENSHOT_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

/**
 * Пароль в админку: из переменной окружения ADMIN_PASSWORD либо
 * сгенерированный один раз и сохранённый в data/admin-password.txt.
 */
function resolveAdminPassword() {
  const fromEnv = (process.env.ADMIN_PASSWORD || '').trim();
  if (fromEnv) {
    return { password: fromEnv, generated: false, file: null };
  }

  const file = path.join(DATA_DIR, 'admin-password.txt');
  try {
    if (fs.existsSync(file)) {
      const saved = fs.readFileSync(file, 'utf8').trim();
      if (saved) return { password: saved, generated: true, file };
    }
  } catch {
    /* ignore */
  }

  const password = crypto.randomBytes(9).toString('base64url');
  try {
    fs.writeFileSync(file, `${password}\n`, { mode: 0o600 });
  } catch {
    /* ignore */
  }
  return { password, generated: true, file };
}

const pkg = require('../package.json');

module.exports = {
  ROOT,
  DATA_DIR,
  PUBLIC_DIR,
  SCREENSHOT_DIR,
  SESSION_FILE,
  STATE_FILE,
  LATEST_SCREENSHOT,
  VERSION: pkg.version,
  PORT: Number(process.env.PORT) || 8080,
  adminPassword: resolveAdminPassword(),
};
