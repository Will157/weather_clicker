'use strict';

const fs = require('node:fs');
const { STATE_FILE } = require('./config');
const { log } = require('./logger');

const DEFAULT_SETTINGS = {
  enabled: true,
  city: 'kirov',
  intervalHours: 8,
  jitterMinutes: 15,
  timezone: 'Europe/Moscow',
  timeoutSec: 60,
  initialDelayMinutes: 1,
  saveScreenshots: true,
};

const DEFAULT_STATS = {
  totalRuns: 0,
  success: 0,
  noPoll: 0,
  authRequired: 0,
  captcha: 0,
  errors: 0,
  lastRunAt: null,
  lastSuccessAt: null,
  lastStatus: null,
  lastMessage: null,
  lastDurationMs: null,
};

function defaults() {
  return {
    version: 1,
    settings: { ...DEFAULT_SETTINGS },
    stats: { ...DEFAULT_STATS },
    session: { cookies: 0, savedAt: null, source: null },
    history: [],
  };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

class Store {
  constructor() {
    this.state = defaults();
    this.load();
  }

  load() {
    try {
      if (!fs.existsSync(STATE_FILE)) return;
      const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      const base = defaults();
      this.state = {
        ...base,
        ...raw,
        settings: { ...base.settings, ...(isPlainObject(raw.settings) ? raw.settings : {}) },
        stats: { ...base.stats, ...(isPlainObject(raw.stats) ? raw.stats : {}) },
        session: { ...base.session, ...(isPlainObject(raw.session) ? raw.session : {}) },
        history: Array.isArray(raw.history) ? raw.history.slice(0, 200) : [],
      };
    } catch (error) {
      log('error', 'Не удалось прочитать state.json, использую настройки по умолчанию', {
        error: error.message,
      });
    }
  }

  save() {
    try {
      const tmp = `${STATE_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
      fs.renameSync(tmp, STATE_FILE);
    } catch (error) {
      log('error', 'Не удалось сохранить состояние', { error: error.message });
    }
  }

  get settings() {
    return this.state.settings;
  }

  get stats() {
    return this.state.stats;
  }

  addRun(result) {
    const stats = this.state.stats;
    stats.totalRuns += 1;

    switch (result.status) {
      case 'success':
        stats.success += 1;
        stats.lastSuccessAt = result.finishedAt;
        break;
      case 'no_poll':
        stats.noPoll += 1;
        break;
      case 'auth_required':
        stats.authRequired += 1;
        break;
      case 'captcha':
        stats.captcha += 1;
        break;
      default:
        stats.errors += 1;
    }

    stats.lastRunAt = result.finishedAt;
    stats.lastStatus = result.status;
    stats.lastMessage = result.message;
    stats.lastDurationMs = result.durationMs ?? null;

    this.state.history.unshift(result);
    if (this.state.history.length > 200) this.state.history.length = 200;

    this.save();
  }
}

function toNumber(value, min, max, label) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) {
    throw new Error(`${label}: нужно число от ${min} до ${max}`);
  }
  return number;
}

function normalizeSettings(input, current) {
  const source = isPlainObject(input) ? input : {};
  const settings = { ...DEFAULT_SETTINGS, ...(current || {}) };
  const has = (key) => Object.prototype.hasOwnProperty.call(source, key);

  if (has('enabled')) settings.enabled = Boolean(source.enabled);

  if (has('city')) {
    const city = String(source.city || '').trim().toLowerCase();
    if (city && !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(city)) {
      throw new Error(
        'Город: используйте латинский слаг из адреса страницы, например kirov или sankt-peterburg',
      );
    }
    settings.city = city;
  }

  if (has('intervalHours')) {
    settings.intervalHours = toNumber(source.intervalHours, 0.25, 168, 'Интервал');
  }
  if (has('jitterMinutes')) {
    settings.jitterMinutes = toNumber(source.jitterMinutes, 0, 180, 'Разброс');
  }
  if (has('timeoutSec')) {
    settings.timeoutSec = toNumber(source.timeoutSec, 15, 180, 'Таймаут');
  }
  if (has('initialDelayMinutes')) {
    settings.initialDelayMinutes = toNumber(source.initialDelayMinutes, 0, 1440, 'Стартовая задержка');
  }
  if (has('saveScreenshots')) settings.saveScreenshots = Boolean(source.saveScreenshots);

  if (has('timezone')) {
    const timezone = String(source.timezone || '').trim() || 'Europe/Moscow';
    try {
      new Intl.DateTimeFormat('ru-RU', { timeZone: timezone });
    } catch {
      throw new Error('Неизвестный часовой пояс');
    }
    settings.timezone = timezone;
  }

  return settings;
}

module.exports = { Store, normalizeSettings, DEFAULT_SETTINGS };
