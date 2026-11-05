'use strict';

const MAX_ENTRIES = 500;
const buffer = [];

function formatLine(entry) {
  const extra = entry.extra ? ` ${JSON.stringify(entry.extra)}` : '';
  return `[${entry.at}] ${entry.level.toUpperCase().padEnd(5)} ${entry.message}${extra}`;
}

function log(level, message, extra) {
  const entry = {
    at: new Date().toISOString(),
    level,
    message: String(message),
    ...(extra && Object.keys(extra).length ? { extra } : {}),
  };
  buffer.push(entry);
  if (buffer.length > MAX_ENTRIES) buffer.shift();

  const line = formatLine(entry);
  if (level === 'error') console.error(line);
  else console.log(line);
}

function getLogs(limit = 200) {
  const n = Math.max(1, Math.min(Number(limit) || 200, MAX_ENTRIES));
  return buffer.slice(-n);
}

module.exports = { log, getLogs };
