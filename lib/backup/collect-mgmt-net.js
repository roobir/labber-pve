// The lab management network's part of a backup (lib/backup/collect.js),
// built from an allow-list like the rest:
//
//   settings/mgmt-network.json    Settings -> Lab mgmt network (no secrets)
//   mgmt-net/reservations.json    every MAC -> IP reservation (labber's source
//                                 of truth: a new gateway is synced from it)
//   mgmt-net/gateway.json         the deployed gateway's VMID, phase and its
//                                 PUBLIC host key -- never its console password
//   mgmt-net/events.jsonl         the event feed
//   mgmt-net/migrations/*.bak     lab files as they were before each migration
//
// Never included: labber's SSH private key for the gateway, the gateway's
// generated root password.
const fs = require('fs');
const path = require('path');
const { insideDir } = require('../safe-path');

const LABS_DIR = process.env.LABS_DIR || '/labs';
const CONFIG_DIR = path.join(LABS_DIR, '.config');
const MGMT_DIR = path.join(LABS_DIR, '.mgmt-net');
const GATEWAY_FIELDS = ['vmid', 'phase', 'hostKey', 'deployedAt', 'deployedBy', 'readyAt'];

function readIfExists(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : null;
}

function gatewayWithoutSecrets() {
  const raw = readIfExists(path.join(CONFIG_DIR, 'mgmt-gateway.json'));
  if (!raw) return null;
  const record = JSON.parse(raw);
  const safe = Object.fromEntries(GATEWAY_FIELDS.filter((k) => record[k] !== undefined).map((k) => [k, record[k]]));
  return `${JSON.stringify(safe, null, 2)}\n`;
}

function migrationBackups() {
  const dir = path.join(MGMT_DIR, 'migrations');
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => /^[A-Za-z0-9_-]+\.lab\.yml\.\d+\.bak$/.test(n)).sort(); } catch (e) { /* none yet */ }
  return names.map((n) => ({ path: `mgmt-net/migrations/${n}`, content: fs.readFileSync(insideDir(dir, n), 'utf-8') }));
}

// -> [{ path, content }]; empty when the feature was never used.
function collectMgmtNet() {
  const files = [
    ['settings/mgmt-network.json', readIfExists(path.join(CONFIG_DIR, 'mgmt-network.json'))],
    ['mgmt-net/reservations.json', readIfExists(path.join(CONFIG_DIR, 'mgmt-reservations.json'))],
    ['mgmt-net/gateway.json', gatewayWithoutSecrets()],
    ['mgmt-net/events.jsonl', readIfExists(path.join(MGMT_DIR, 'events.jsonl'))],
  ].filter(([, content]) => content !== null).map(([p, content]) => ({ path: p, content }));
  return [...files, ...migrationBackups()];
}

module.exports = { collectMgmtNet };
