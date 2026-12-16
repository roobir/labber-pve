// Restore dry run: decides, for every file of a backup, what restoring would
// do -- without writing anything. lib/backup/restore-apply.js carries out
// exactly this plan. Paths are matched against strict patterns, so a backup
// (or a tampered repository) can never write outside labber's own folders.
//
// Statuses:  new      not here yet -> written
//            same     identical here -> nothing to do
//            differs  here but different -> kept (or replaced with "overwrite")
//            keep     never overwritten (activity log, run history, deploy
//                     state, events: what is here is newer or live)
//            check    deploy state: restored only if its VMs exist (apply step)
//            apply    settings: applied when this labber has none (or overwrite)
//            merge    reservations: missing ones are added
//            manual   needs a person (users, gateway, secrets)
//            skip     not restorable (unknown file, invalid content)
const fs = require('fs');
const path = require('path');
const { insideDir } = require('../safe-path');
const yaml = require('js-yaml');
const { validateTopology } = require('../lab-files');
const { RUNBOOKS_DIR, RUNS_DIR } = require('../runbooks/paths');
const { AUDIT_DIR } = require('../audit/log');

const LABS_DIR = process.env.LABS_DIR || '/labs';
const CONFIG_DIR = path.join(LABS_DIR, '.config');
const MGMT_DIR = path.join(LABS_DIR, '.mgmt-net');

const RULES = [
  [/^labs\/([A-Za-z0-9_-]+\.lab\.yml)$/, 'lab', (m) => insideDir(LABS_DIR, m[1])],
  [/^runbooks\/([a-z0-9][a-z0-9-]{1,62})\/(\d{1,4}\.\d{1,4}(?:\.meta\.json|\.yml))$/, 'runbook', (m) => insideDir(RUNBOOKS_DIR, m[1], m[2])],
  [/^activity\/(\d{4}-\d{2}-\d{2}\.jsonl)$/, 'activity', (m) => insideDir(AUDIT_DIR, m[1])],
  [/^runs\/([A-Za-z0-9-]{1,80}\.json)$/, 'run', (m) => insideDir(RUNS_DIR, m[1])],
  [/^state\/([A-Za-z0-9_-]+\.lab\.yml\.json)$/, 'state', (m) => insideDir(LABS_DIR, '.state', m[1])],
  [/^settings\/proxmox\.json$/, 'settings-proxmox', () => null],
  [/^settings\/api-settings\.json$/, 'settings-api', () => null],
  [/^settings\/mgmt-network\.json$/, 'settings-mgmt', () => path.join(CONFIG_DIR, 'mgmt-network.json')],
  [/^settings\/users\.json$/, 'users', () => null],
  [/^settings\/backup\.json$/, 'backup-settings', () => null],
  [/^mgmt-net\/reservations\.json$/, 'reservations', () => path.join(CONFIG_DIR, 'mgmt-reservations.json')],
  [/^mgmt-net\/gateway\.json$/, 'gateway', () => null],
  [/^mgmt-net\/events\.jsonl$/, 'events', () => path.join(MGMT_DIR, 'events.jsonl')],
  [/^mgmt-net\/migrations\/([A-Za-z0-9_-]+\.lab\.yml\.\d+\.bak)$/, 'migration', (m) => insideDir(MGMT_DIR, 'migrations', m[1])],
  [/^manifest\.json$/, 'manifest', () => null],
];

const NEVER_OVERWRITE = new Set(['activity', 'run', 'state', 'events', 'migration']);

function compare(target, content) {
  if (!fs.existsSync(target)) return 'new';
  return fs.readFileSync(target, 'utf-8') === content ? 'same' : 'differs';
}

function validLab(content) {
  try {
    validateTopology(yaml.load(content));
    return null;
  } catch (err) {
    return `not a valid lab file: ${err.message}`;
  }
}

function special(kind, content, { proxmoxConfigured }) {
  switch (kind) {
    case 'settings-proxmox': return proxmoxConfigured ? ['differs', 'this labber already has a Proxmox connection'] : ['apply', 'host, node, templates and storage -- re-enter the token and password'];
    case 'settings-api': return proxmoxConfigured ? ['differs', 'this labber already has its own public API / relay switches'] : ['apply', 'public API / relay switches'];
    case 'users': return ['manual', `re-add users (passwords are never in a backup): ${JSON.parse(content).map((u) => u.username || u).join(', ')}`];
    case 'backup-settings': return ['skip', 'this labber already has its backup settings (it is reading from them)'];
    case 'gateway': return ['manual', 'labber\'s SSH key is never backed up: delete the old labber-gw VM if it still exists, then deploy the gateway -- it gets every reservation'];
    case 'reservations': return ['merge', 'reservations not here yet are added (parked until their lab is deployed)'];
    case 'manifest': return ['skip', 'what this backup is'];
    default: return null;
  }
}

// -> { items: [{ path, kind, target, status, reason }], summary, manifest }
function plan(files, { overwrite = false, proxmoxConfigured = false } = {}) {
  const items = [];
  for (const [p, content] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    const rule = RULES.find(([re]) => re.test(p));
    if (!rule) {
      items.push({ path: p, kind: 'unknown', target: null, status: 'skip', reason: 'not a file labber restores' });
      continue;
    }
    const [re, kind, targetOf] = rule;
    const target = targetOf(re.exec(p));
    const fixed = special(kind, content, { proxmoxConfigured });
    if (fixed) {
      const overwritable = kind === 'settings-proxmox' || kind === 'settings-api';
      const [status, reason] = overwrite && overwritable && fixed[0] === 'differs' ? ['apply', 'overwrite: replaces these settings (never the secrets)'] : fixed;
      items.push({ path: p, kind, target, status, reason });
      continue;
    }
    if (kind === 'lab') {
      const invalid = validLab(content);
      if (invalid) {
        items.push({ path: p, kind, target, status: 'skip', reason: invalid });
        continue;
      }
    }
    let status = compare(target, content);
    let reason = '';
    if (kind === 'state') [status, reason] = status === 'new' ? ['check', 'restored only if its VMs still exist on this Proxmox with the same names'] : ['keep', 'this lab is deployed here already'];
    else if (status === 'differs' && NEVER_OVERWRITE.has(kind)) [status, reason] = ['keep', 'what is here is kept'];
    else if (status === 'differs') [status, reason] = overwrite ? ['replace', 'overwrite: the current copy is saved first'] : ['differs', 'kept -- tick "overwrite" to replace it'];
    items.push({ path: p, kind, target, status, reason });
  }
  const summary = {};
  for (const i of items) summary[i.status] = (summary[i.status] || 0) + 1;
  let manifest = null;
  try { manifest = files['manifest.json'] ? JSON.parse(files['manifest.json']) : null; } catch (e) { manifest = null; }
  return { items, summary, manifest };
}

module.exports = { plan, RULES };
