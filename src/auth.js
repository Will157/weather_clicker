'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DATA_DIR, adminPassword } = require('./config');

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

class Auth {
  constructor() {
    this.password = adminPassword.password;
    this.file = path.join(DATA_DIR, 'admin-sessions.json');
    this.sessions = new Map();
    this.load();
    this.prune();
  }

  load() {
    try {
      if (!fs.existsSync(this.file)) return;
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (raw && typeof raw === 'object') {
        for (const [token, expiresAt] of Object.entries(raw)) {
          if (typeof expiresAt === 'number') this.sessions.set(token, expiresAt);
        }
      }
    } catch {
      this.sessions.clear();
    }
  }

  save() {
    try {
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.sessions)));
      fs.renameSync(tmp, this.file);
    } catch {
      /* ignore */
    }
  }

  prune() {
    const now = Date.now();
    let changed = false;
    for (const [token, expiresAt] of this.sessions) {
      if (expiresAt <= now) {
        this.sessions.delete(token);
        changed = true;
      }
    }
    if (changed) this.save();
  }

  checkPassword(input) {
    const left = crypto.createHash('sha256').update(String(input ?? '')).digest();
    const right = crypto.createHash('sha256').update(String(this.password ?? '')).digest();
    return crypto.timingSafeEqual(left, right);
  }

  createSession() {
    const token = crypto.randomBytes(32).toString('hex');
    this.sessions.set(token, Date.now() + SESSION_TTL_MS);
    this.prune();
    this.save();
    return token;
  }

  validate(token) {
    if (!token) return false;
    const expiresAt = this.sessions.get(token);
    if (!expiresAt) return false;
    if (expiresAt <= Date.now()) {
      this.sessions.delete(token);
      this.save();
      return false;
    }
    return true;
  }

  destroy(token) {
    if (token && this.sessions.delete(token)) this.save();
  }
}

module.exports = { Auth, SESSION_TTL_MS };
