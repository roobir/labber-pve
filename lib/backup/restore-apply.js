// Carries out a restore plan (lib/backup/restore-plan.js): writes the files
// marked new / replace, applies settings marked apply, then hands deploy
// state and reservations to restore-state.js. Every file it replaces is saved
// first under LABS_DIR/.restore-backup/<time>/, so a restore can be undone by
// hand. Secrets are never written: the backup has none.
const fs = require('fs');
const path = require('path');
const { insideDir } = require('../safe-path');
const { writeFileAtomic } = require('../atomic-write');
const configStore = require('../config-store');
const apiSettings = require('../api-settings');
const mgmtSettings = require('../mgmt-net/settings');
const restoreState = require('./restore-state');

const LABS_DIR = process.env.LABS_DIR || '/labs';
const FILE_KINDS = new Set(['lab', 'runbook', 'activity', 'run', 'events', 'migration']);
const PROXMOX_FIELDS = ['host', 'node', 'tokenId', 'pveUsername', 'verifyTls', 'diskStorage', 'templateVmidStart', 'templateVmidEnd', 'templates', 'templateVersions', 'uploadRateLimitMbps', 'guiDomain'];

function writeFile(item, content, savedDir) {
  if (item.status === 'replace' && fs.existsSync(item.target)) {
    const copy = insideDir(savedDir, path.relative(LABS_DIR, item.target));
    fs.mkdirSync(path.dirname(copy), { recursive: true, mode: 0o700 });
    fs.copyFileSync(item.target, copy);
  }
  fs.mkdirSync(path.dirname(item.target), { recursive: true, mode: 0o700 });
  writeFileAtomic(item.target, content, item.kind === 'lab' ? 'utf-8' : { mode: 0o600 });
}

// Only the non-secret fields; the token and console password are re-entered.
function applyProxmox(content) {
  const saved = JSON.parse(content);
  const partial = Object.fromEntries(PROXMOX_FIELDS.filter((k) => saved[k] !== undefined).map((k) => [k, saved[k]]));
  configStore.save(partial);
  for (const [vmid, hw] of Object.entries(saved.templateHw || {})) configStore.setTemplateHw(vmid, hw);
  return `Proxmox host ${saved.host || '(none)'}, node ${saved.node || '(none)'}, ${Object.keys(saved.templates || {}).length} template kinds -- now enter the token and password in Settings -> Connection`;
}

function applySettings(item, content) {
  if (item.kind === 'settings-proxmox') return applyProxmox(content);
  if (item.kind === 'settings-api') {
    apiSettings.saveSettings(JSON.parse(content));
    return 'public API / relay switches restored';
  }
  if (item.kind === 'settings-mgmt') {
    mgmtSettings.save(JSON.parse(content)); // validates; refuses locked changes while a gateway is deployed here
    return 'lab management network settings restored';
  }
  return null;
}

// -> { results: [{ path, outcome: done|skipped|failed|manual, message }], savedDir }
async function apply({ items, files }, progress = () => {}) {
  const savedDir = path.join(LABS_DIR, '.restore-backup', new Date().toISOString().replace(/[:.]/g, '-'));
  const results = [];
  const record = (item, outcome, message) => {
    results.push({ path: item.path, outcome, message });
    if (outcome !== 'skipped') progress(`${outcome === 'failed' ? 'FAILED ' : ''}${item.path}: ${message}`);
  };
  for (const item of items) {
    try {
      if ((item.status === 'new' || item.status === 'replace') && FILE_KINDS.has(item.kind)) {
        writeFile(item, files[item.path], savedDir);
        record(item, 'done', item.status === 'replace' ? 'replaced (previous copy saved)' : 'added');
      } else if (item.status === 'apply' || ((item.status === 'new' || item.status === 'replace') && item.kind === 'settings-mgmt')) {
        record(item, 'done', applySettings(item, files[item.path]));
      } else if (item.status === 'manual') {
        record(item, 'manual', item.reason);
      } else if (!['check', 'merge'].includes(item.status)) {
        record(item, 'skipped', item.reason || item.status);
      }
    } catch (err) {
      record(item, 'failed', err.message);
    }
  }
  // After the lab files and settings: deploy state needs the labs, and
  // reservations need to know which labs are deployed.
  for (const r of await restoreState.apply({ items, files }, progress)) results.push(r);
  return { results, savedDir };
}

module.exports = { apply };
