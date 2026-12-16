const fs = require('fs');
const path = require('path');
const { insideDir } = require('../safe-path');
const crypto = require('crypto');
const { writeFileAtomic, readJsonOrDefault } = require('../atomic-write');
const { readLab } = require('../lab-files');

// labber's record of each lab's checkpoints, one JSON file per lab under
// <LABS_DIR>/.checkpoints/. The snapshots themselves live in Proxmox; this
// remembers what labber needs on top: the mode, who took it and when, how
// far it got per node (so a partial one can be retried or discarded), which
// nodes were running (a clean rollback starts only those), and a hash of the
// lab file (a rollback warns when the lab was edited since).
//
// Record: { name, mode, createdAt, createdBy, labHash, status, nodes }
//   status: running | complete | partial
//   nodes:  { <node>: { vmid, kind, status: pending|ok|failed, wasRunning, error, memoryMb } }
const DIR = path.join(process.env.LABS_DIR || '/labs', '.checkpoints');

function fileFor(lab) {
  if (/[/\\\0]/.test(String(lab))) throw new Error(`Invalid lab name: ${lab}`);
  return insideDir(DIR, `${lab}.json`);
}

function list(lab) {
  return readJsonOrDefault(fileFor(lab), () => ({ checkpoints: [] })).checkpoints;
}

function get(lab, name) {
  return list(lab).find((c) => c.name === name) || null;
}

function writeAll(lab, checkpoints) {
  fs.mkdirSync(DIR, { recursive: true });
  if (!checkpoints.length) return fs.rmSync(fileFor(lab), { force: true });
  writeFileAtomic(fileFor(lab), JSON.stringify({ checkpoints }, null, 2), 'utf-8');
}

// Insert or replace by name.
function save(lab, record) {
  const others = list(lab).filter((c) => c.name !== record.name);
  writeAll(lab, [...others, record].sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
}

function remove(lab, name) {
  writeAll(lab, list(lab).filter((c) => c.name !== name));
}

// Every lab that has records, so the Checkpoints window can also show
// leftovers of a lab that has since been destroyed.
function labsWithRecords() {
  try {
    return fs.readdirSync(DIR).filter((f) => f.endsWith('.json') && !f.endsWith('.history.json')).map((f) => f.slice(0, -5));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

function labHash(lab) {
  try {
    return crypto.createHash('sha256').update(readLab(lab)).digest('hex').slice(0, 16);
  } catch (err) {
    return null;
  }
}

module.exports = { list, get, save, remove, labsWithRecords, labHash };
