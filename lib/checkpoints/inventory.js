const pve = require('../proxmox-client');
const configStore = require('../config-store');
const { listLabs, readState } = require('../lab-files');
const store = require('./store');
const { SOFT_LIMIT_PER_LAB } = require('./names');

// What the Checkpoints window lists: per lab, labber's checkpoints merged with
// what Proxmox really has (a snapshot deleted in Proxmox shows as missing),
// plus every OTHER snapshot on the lab's VMs -- taken by hand in Proxmox, or
// left behind -- so all of them can be cleaned up from one place.
//
// Proxmox does not report how much disk a qcow2 snapshot holds, so the size
// shown is the RAM copy only (exact checkpoints): the memory of each node that
// was running. The storage's free space is shown alongside.
const MIB = 1024 ** 2;

async function snapshotsByVmid(vmids) {
  const out = {};
  await Promise.all(vmids.map(async (vmid) => {
    out[vmid] = await pve.listSnapshots(vmid).catch(() => null); // null: could not ask
  }));
  return out;
}

function describeCheckpoint(record, snaps, currentHash) {
  const nodes = Object.entries(record.nodes).map(([node, n]) => ({
    node, vmid: n.vmid, kind: n.kind, status: n.status, error: n.error || null,
    present: Array.isArray(snaps[n.vmid]) ? snaps[n.vmid].some((s) => s.name === record.name) : null,
  }));
  const ramBytes = record.mode === 'exact'
    ? Object.values(record.nodes).filter((n) => n.wasRunning && n.status === 'ok').reduce((sum, n) => sum + (n.memoryMb || 0) * MIB, 0)
    : 0;
  return {
    name: record.name, mode: record.mode, createdAt: record.createdAt, createdBy: record.createdBy,
    status: record.status, ramBytes, nodes, rollbacks: record.rollbacks || 0, lastRollbackAt: record.lastRollbackAt || null,
    missing: nodes.filter((n) => n.status === 'ok' && n.present === false).map((n) => n.node),
    labChanged: !!(record.labHash && currentHash && record.labHash !== currentHash),
  };
}

// Snapshots on the lab's VMs that are not a labber checkpoint, grouped by name.
function otherSnapshots(state, snaps, known) {
  const byName = new Map();
  for (const [node, n] of Object.entries((state && state.nodes) || {})) {
    for (const s of snaps[n.vmid] || []) {
      if (known.has(s.name)) continue;
      const entry = byName.get(s.name) || { name: s.name, nodes: [], withRam: false, takenAt: null, description: s.description || '' };
      entry.nodes.push(node);
      entry.withRam = entry.withRam || !!s.vmstate;
      if (s.snaptime) entry.takenAt = new Date(s.snaptime * 1000).toISOString();
      byName.set(s.name, entry);
    }
  }
  return [...byName.values()];
}

async function labEntry(lab, busyOf) {
  const state = readState(lab);
  const records = store.list(lab);
  const vmids = new Set(Object.values((state && state.nodes) || {}).map((n) => n.vmid));
  for (const r of records) for (const n of Object.values(r.nodes)) vmids.add(n.vmid);
  const snaps = await snapshotsByVmid([...vmids]);
  const currentHash = store.labHash(lab);
  return {
    lab,
    deployed: !!state,
    busy: busyOf(lab),
    checkpoints: records.map((r) => describeCheckpoint(r, snaps, currentHash)),
    other: otherSnapshots(state, snaps, new Set(records.map((r) => r.name))),
  };
}

// busyOf(lab) -> the running lab operation's action, or null (lab-bridge.js).
async function inventory(busyOf = () => null) {
  const labs = [...new Set([...listLabs().filter((l) => readState(l)), ...store.labsWithRecords()])].sort();
  const entries = await Promise.all(labs.map((lab) => labEntry(lab, busyOf)));
  const storage = configStore.get().diskStorage;
  let space = null;
  try {
    const s = await pve.getStorageStatus(storage);
    space = { availBytes: s.avail, totalBytes: s.total };
  } catch (err) {
    space = { error: err.message };
  }
  return { labs: entries, storage, space, softLimit: SOFT_LIMIT_PER_LAB };
}

module.exports = { inventory, describeCheckpoint, otherSnapshots };
