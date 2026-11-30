// The two restore steps that depend on the live system (lib/backup/
// restore-apply.js runs them after files and settings):
//
//   deploy state   written only if its lab file exists and EVERY VM it names
//                  still exists on this Proxmox under the name labber gave it
//                  (labber-pve-<lab>-<node>). Otherwise labber would adopt
//                  someone else's VM -- and a later destroy would delete it.
//   reservations   entries not here yet are added; active only when their lab
//                  is deployed here, otherwise parked. Never replaces an entry,
//                  never takes a MAC or IP another entry already holds.
const fs = require('fs');
const path = require('path');
const pve = require('../proxmox-client');
const { toDnsSafeName } = require('../dns-safe-name');
const { writeFileAtomic } = require('../atomic-write');
const { listLabs, readState, writeState } = require('../lab-files');
const reservations = require('../mgmt-net/reservations');

async function checkState(labFile, state) {
  if (!listLabs().includes(labFile)) return `its lab file ${labFile} is not here`;
  const labName = labFile.replace(/\.lab\.yml$/, '');
  for (const [node, n] of Object.entries(state.nodes || {})) {
    let cfg;
    try {
      cfg = await pve.getVmConfig(n.vmid);
    } catch (err) {
      return /not configured/i.test(err.message) ? 'Proxmox is not connected yet -- enter the token, then restore again to bring deploy state back' : `VM ${n.vmid} (${node}) is not on this Proxmox`;
    }
    const expected = toDnsSafeName(`labber-pve-${labName}-${node}`);
    if (cfg.name !== expected) return `VM ${n.vmid} is "${cfg.name}", not ${expected}`;
  }
  return null;
}

async function applyStates(items, files, results, progress) {
  for (const item of items.filter((i) => i.kind === 'state' && i.status === 'check')) {
    const labFile = item.path.replace(/^state\//, '').replace(/\.json$/, '');
    try {
      const state = JSON.parse(files[item.path]);
      const problem = await checkState(labFile, state);
      if (problem) {
        results.push({ path: item.path, outcome: 'manual', message: `not restored (${problem}) -- deploy the lab again` });
        progress(`${item.path}: not restored -- ${problem}`);
        continue;
      }
      if (readState(labFile)) throw new Error('deployed here meanwhile');
      writeState(labFile, state);
      results.push({ path: item.path, outcome: 'done', message: 'deploy state restored (its VMs are all here)' });
      progress(`${item.path}: deploy state restored`);
    } catch (err) {
      results.push({ path: item.path, outcome: 'failed', message: err.message });
    }
  }
}

function mergeReservations(items, files, results, progress) {
  const item = items.find((i) => i.kind === 'reservations' && i.status === 'merge');
  if (!item) return;
  try {
    const incoming = JSON.parse(files[item.path]).entries || {};
    const current = fs.existsSync(reservations.FILE) ? JSON.parse(fs.readFileSync(reservations.FILE, 'utf-8')).entries || {} : {};
    const holders = Object.values(current);
    let added = 0;
    const refused = [];
    for (const [key, entry] of Object.entries(incoming)) {
      if (current[key]) continue;
      const macClash = holders.find((e) => e.mac === entry.mac && (e.manual || entry.manual || e.ip !== entry.ip));
      const ipClash = holders.find((e) => e.ip === entry.ip && e.mac !== entry.mac);
      if (macClash || ipClash) {
        refused.push(`${key} (${macClash ? `MAC held by ${macClash.key}` : `IP held by ${ipClash.key}`})`);
        continue;
      }
      const deployed = entry.lab && readState(`${entry.lab}.lab.yml`);
      current[key] = { ...entry, active: !!deployed, updatedAt: new Date().toISOString() };
      holders.push(current[key]);
      added++;
    }
    fs.mkdirSync(path.dirname(reservations.FILE), { recursive: true, mode: 0o700 });
    writeFileAtomic(reservations.FILE, JSON.stringify({ entries: current }, null, 2), { mode: 0o600 });
    const message = `${added} reservation(s) added${refused.length ? `; not added: ${refused.join(', ')}` : ''} -- press "sync now" once the gateway is up`;
    results.push({ path: item.path, outcome: refused.length ? 'manual' : 'done', message });
    progress(`${item.path}: ${message}`);
  } catch (err) {
    results.push({ path: item.path, outcome: 'failed', message: err.message });
  }
}

async function apply({ items, files }, progress = () => {}) {
  const results = [];
  await applyStates(items, files, results, progress);
  mergeReservations(items, files, results, progress);
  return results;
}

module.exports = { apply, checkState };
