'use strict';

const { STATUS_LABELS } = require('./clicker');
const { log } = require('./logger');

const MAX_TIMEOUT = 2_147_483_647;

class Scheduler {
  constructor({ store, manager, runtime }) {
    this.store = store;
    this.manager = manager;
    this.runtime = runtime;
    this.timer = null;
    this.chain = Promise.resolve();
  }

  get settings() {
    return this.store.state.settings;
  }

  start() {
    this.rescheduleAfterSettings();
  }

  /** Пересчитать следующий запуск от последнего запуска (после смены настроек). */
  rescheduleAfterSettings() {
    clearTimeout(this.timer);
    this.timer = null;

    const settings = this.settings;
    if (!settings.enabled) {
      this.runtime.nextRunAt = null;
      return;
    }

    const lastRunAt = this.store.state.stats.lastRunAt
      ? Date.parse(this.store.state.stats.lastRunAt)
      : null;
    const intervalMs = settings.intervalHours * 3600 * 1000;

    let nextAt;
    if (lastRunAt && Number.isFinite(lastRunAt)) {
      nextAt = lastRunAt + intervalMs;
    } else {
      nextAt = Date.now() + settings.initialDelayMinutes * 60 * 1000;
    }
    if (nextAt < Date.now() + 5000) nextAt = Date.now() + 5000;

    this.schedule(nextAt - Date.now());
  }

  scheduleNextAfterRun() {
    const settings = this.settings;
    if (!settings.enabled) {
      this.runtime.nextRunAt = null;
      return;
    }

    const base = settings.intervalHours * 3600 * 1000;
    const jitter = Math.max(0, Number(settings.jitterMinutes) || 0) * 60 * 1000;
    const offset = jitter ? (Math.random() * 2 - 1) * jitter : 0;
    const delay = Math.max(60 * 1000, base + offset);

    this.schedule(delay);
  }

  schedule(delayMs) {
    clearTimeout(this.timer);
    const safeDelay = Math.max(1000, delayMs);
    this.runtime.nextRunAt = Date.now() + safeDelay;

    this.timer = setTimeout(() => {
      if (this.runtime.nextRunAt && Date.now() < this.runtime.nextRunAt - 2000) {
        this.schedule(this.runtime.nextRunAt - Date.now());
        return;
      }
      this.run('schedule').catch((error) => {
        log('error', 'Сбой планировщика', { error: error.message });
      });
    }, Math.min(safeDelay, MAX_TIMEOUT));
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = null;
    this.runtime.nextRunAt = null;
  }

  /** Запуск с сериализацией: одновременно выполняется только одна проверка. */
  run(reason = 'manual') {
    this.chain = this.chain.then(
      () => this.execute(reason),
      () => this.execute(reason),
    );
    return this.chain;
  }

  async execute(reason) {
    if (this.runtime.running) {
      return { ok: false, status: 'busy', message: 'Проверка уже выполняется.' };
    }

    const settings = this.settings;

    if (reason === 'schedule' && !settings.enabled) {
      this.runtime.nextRunAt = null;
      return { ok: false, status: 'disabled', message: 'Автоматические проверки выключены.' };
    }

    if (!this.manager.hasSession()) {
      this.runtime.needsLogin = true;
      if (reason === 'schedule') this.schedule(15 * 60 * 1000);
      return {
        ok: false,
        status: 'auth_required',
        message: 'Нет сессии Яндекса: войдите через админку.',
      };
    }

    if (this.manager.login) {
      if (reason === 'schedule') this.schedule(5 * 60 * 1000);
      return {
        ok: false,
        status: 'busy',
        message: 'Открыт браузер для входа. Завершите вход и повторите.',
      };
    }

    this.runtime.running = true;
    this.runtime.needsLogin = false;
    this.runtime.currentReason = reason;

    log('info', reason === 'manual' ? 'Ручная проверка погоды' : 'Плановая проверка погоды');

    let result;
    try {
      result = await this.manager.runCheck(settings);
      result.reason = reason;
      this.store.addRun(result);

      this.runtime.lastResult = {
        status: result.status,
        message: result.message,
        at: result.finishedAt,
      };
      this.runtime.lastRunAt = Date.now();

      if (result.status === 'auth_required') this.runtime.needsLogin = true;

      const level = result.status === 'success' || result.status === 'no_poll' ? 'info' : 'warn';
      log(level, `Результат: ${STATUS_LABELS[result.status] || result.status}`, {
        message: result.message,
        durationMs: result.durationMs,
      });
    } catch (error) {
      log('error', 'Непредвиденная ошибка проверки', { error: error.message });
      result = {
        id: `${Date.now().toString(36)}err`,
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        status: 'error',
        message: `Внутренняя ошибка: ${error.message}`,
        durationMs: 0,
        reason,
      };
      this.store.addRun(result);
    } finally {
      this.runtime.running = false;
      this.runtime.currentReason = null;
      if (reason === 'schedule' || reason === 'manual') {
        this.scheduleNextAfterRun();
      }
    }

    return { ok: result.status === 'success', ...result };
  }
}

module.exports = { Scheduler };
