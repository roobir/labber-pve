// The lab management network's event feed: what the gateway and labber did
// and saw (deploy steps, SSH connects/drops, host-key mismatches, DHCP leases
// appearing/expiring, reservation syncs, NIC migrations). Shown in Settings ->
// Lab management network -> Events. Kept apart from the audit log on
// purpose: the audit log records who changed what; this records what the
// network itself is doing, including things nobody clicked.
//
// Kept in memory (last MAX_EVENTS) and appended to LABS_DIR/.mgmt-net/
// events.jsonl so a restart doesn't blank the feed; the file is trimmed back
// to MAX_EVENTS lines on start.
const fs = require('fs');
const path = require('path');

const DIR = path.join(process.env.LABS_DIR || '/labs', '.mgmt-net');
const FILE = path.join(DIR, 'events.jsonl');
const MAX_EVENTS = 1000;
const LEVELS = new Set(['info', 'warn', 'error']);

let events = [];
let nextId = 1;
let loaded = false;

function load() {
  if (loaded) return;
  loaded = true;
  try {
    const lines = fs.readFileSync(FILE, 'utf-8').split('\n').filter(Boolean).slice(-MAX_EVENTS);
    events = lines.map((line) => JSON.parse(line));
    nextId = events.length ? events[events.length - 1].id + 1 : 1;
    fs.writeFileSync(FILE, lines.map((l) => `${l}\n`).join(''), { mode: 0o600 });
  } catch (err) {
    if (err.code !== 'ENOENT') console.error(`mgmt-net events: could not read ${FILE} (${err.message}) -- starting an empty feed`);
  }
}

// kind: a short dotted name ("lease.new", "ssh.connected", "deploy.step");
// message: one human sentence; detail: small JSON-safe object (never secrets).
function record(kind, message, { level = 'info', detail } = {}) {
  load();
  const event = { id: nextId++, at: new Date().toISOString(), level: LEVELS.has(level) ? level : 'info', kind, message, ...(detail ? { detail } : {}) };
  events.push(event);
  if (events.length > MAX_EVENTS) events = events.slice(-MAX_EVENTS);
  try {
    fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
    fs.appendFileSync(FILE, `${JSON.stringify(event)}\n`, { mode: 0o600 });
  } catch (err) {
    console.error(`mgmt-net events: could not append to ${FILE}: ${err.message}`);
  }
  if (level !== 'info') console.warn(`mgmt-net ${level}: ${kind} -- ${message}`);
  return event;
}

// Events newer than `sinceId`, oldest first, at most `limit` of them.
function list({ sinceId = 0, limit = 200 } = {}) {
  load();
  return events.filter((e) => e.id > sinceId).slice(-limit);
}

module.exports = { record, list, MAX_EVENTS };
