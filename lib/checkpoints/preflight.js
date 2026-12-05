const pve = require('../proxmox-client');
const configStore = require('../config-store');
const { readState } = require('../lab-files');
const store = require('./store');
const { diskProblems, memoryMb } = require('./disks');
const { MODES, SOFT_LIMIT_PER_LAB, nameProblem } = require('./names');
const { excludedDisks, backupStorageCheck } = require('./backup-preflight');

// Everything checked BEFORE a checkpoint touches a VM, so most failures are
// caught up front instead of half way through a lab: the name, permissions,
// that every disk can be snapshotted, and that the storage has room for the
// RAM copies. The Checkpoints window shows this answer before you press go;
// create.js runs it again and refuses on any blocker.
//
// Result: { nodes: [{ node, vmid, kind, running, memoryMb, problems, excluded }],
//           blockers, warnings, estimateBytes, availBytes, storage }
// plus, for a backup checkpoint, storages (where the archives can go) and
// vzMode. A backup's estimate is the lab's last backup (null: none yet).
const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

// skipNameCheck: a retry (it removes its own leftover), or a name labber
// already reports as taken by one of its checkpoints (said once, not per node).
// A backup makes no snapshot: neither the disk format nor the name matters.
async function inspectNode(node, vmid, kind, storageTypes, name, skipNameCheck, backup) {
  const row = { node, vmid, kind, running: false, memoryMb: 0, problems: [], excluded: [] };
  try {
    const [config, status, snapshots] = await Promise.all([
      pve.getVmConfig(vmid), pve.getVmStatus(vmid), pve.listSnapshots(vmid),
    ]);
    row.running = status.status === 'running';
    row.memoryMb = memoryMb(config);
    if (backup) {
      row.excluded = excludedDisks(config);
      return row;
    }
    row.problems.push(...diskProblems(config, storageTypes));
    if (!skipNameCheck && snapshots.some((s) => s.name === name)) row.problems.push(`already has a Proxmox snapshot called "${name}"`);
  } catch (err) {
    row.problems.push(`cannot read VM ${vmid}: ${err.message}`);
  }
  return row;
}

async function storageCheck(estimateBytes, blockers, warnings) {
  const storage = configStore.get().diskStorage;
  let availBytes = null;
  try {
    availBytes = (await pve.getStorageStatus(storage)).avail;
  } catch (err) {
    warnings.push(`could not read free space on "${storage}": ${err.message}`);
    return { storage, availBytes };
  }
  if (availBytes < estimateBytes + 5 * GIB) {
    blockers.push(`"${storage}" has ${(availBytes / GIB).toFixed(1)} GB free; the RAM copies alone need about ${(estimateBytes / GIB).toFixed(1)} GB plus room to work`);
  } else if (availBytes - estimateBytes < 50 * GIB) {
    warnings.push(`"${storage}" will have under 50 GB free: an upgrade writes several GB per node into the snapshot, and a full storage pauses every VM on it`);
  }
  return { storage, availBytes };
}

async function permissionCheck(firstVmid, blockers) {
  try {
    const perms = await pve.ownPermissions(`/vms/${firstVmid}`);
    if (!perms['VM.Snapshot']) blockers.push('labber\'s Proxmox token lacks VM.Snapshot -- run Settings -> Connection -> setup wizard again to add it');
  } catch (err) {
    blockers.push(`could not read labber's own Proxmox permissions: ${err.message}`);
  }
}

// A stopped VM has no RAM to save: exact and clean both take a plain disk
// snapshot of it (consistent, it is off), and a rollback leaves it stopped.
function stoppedNodeNotes(mode, nodes, warnings) {
  const stopped = nodes.filter((r) => !r.running).map((r) => r.node);
  if (!stopped.length || mode !== 'exact') return;
  if (stopped.length === nodes.length) warnings.push('every node is stopped, so this is a clean (disks only) checkpoint whichever mode you pick; a rollback leaves the nodes stopped');
  else warnings.push(`${stopped.join(', ')} ${stopped.length > 1 ? 'are' : 'is'} stopped: disks only, and stopped again after a rollback`);
}

// retry: only the nodes of an existing partial checkpoint that are not done.
async function checkpointPreflight(lab, { name, mode, retry = false, storage, vzMode = 'snapshot' }) {
  const blockers = [];
  const warnings = [];
  const state = readState(lab);
  if (!state) return { nodes: [], blockers: [`"${lab}" is not deployed`], warnings, estimateBytes: 0 };

  const record = store.get(lab, name);
  let entries = Object.entries(state.nodes || {});
  if (retry) {
    if (!record) return { nodes: [], blockers: [`"${lab}" has no checkpoint called "${name}"`], warnings, estimateBytes: 0 };
    mode = record.mode;
    if (record.backup) ({ storage, vzMode } = record.backup);
    entries = entries.filter(([node]) => record.nodes[node] && record.nodes[node].status !== 'ok');
  } else {
    const problem = nameProblem(name);
    if (problem) blockers.push(problem);
    if (!MODES.includes(mode)) blockers.push('mode must be "exact", "clean" or "backup"');
    if (record) blockers.push(`"${lab}" already has a checkpoint called "${name}"`);
    const count = store.list(lab).length;
    if (count >= SOFT_LIMIT_PER_LAB) warnings.push(`this lab already has ${count} checkpoints, each holding disk space -- delete the ones you no longer need in the Checkpoints window`);
  }
  if (!entries.length) blockers.push('no nodes to checkpoint');

  const storageTypes = Object.fromEntries((await pve.listStorages()).map((s) => [s.storage, s.type]));
  const backup = mode === 'backup';
  const nodes = await Promise.all(entries.map(([node, n]) => inspectNode(node, n.vmid, n.kind, storageTypes, name, retry || !!record, backup)));
  for (const row of nodes) for (const p of row.problems) blockers.push(`${row.node}: ${p}`);
  for (const row of nodes.filter((r) => r.excluded.length)) {
    warnings.push(`${row.node}: ${row.excluded.join(', ')} ${row.excluded.length > 1 ? 'are' : 'is'} marked "no backup" in Proxmox, so a rollback would not bring ${row.excluded.length > 1 ? 'them' : 'it'} back`);
  }
  if (backup) {
    const firstVmid = entries.length ? entries[0][1].vmid : undefined;
    const target = await backupStorageCheck(lab, { storage, vzMode, firstVmid }, blockers, warnings);
    if (vzMode === 'stop' && nodes.some((r) => r.running)) warnings.push('each running node is shut down for its backup and booted again: appliances take minutes to boot');
    return { mode, vzMode, nodes, blockers, warnings, ...target };
  }

  // Only a running VM has RAM to save; a stopped one is snapshotted as is.
  const estimateBytes = mode === 'exact' ? nodes.filter((r) => r.running).reduce((sum, r) => sum + r.memoryMb * MIB, 0) : 0;
  if (entries.length) await permissionCheck(entries[0][1].vmid, blockers);
  const space = await storageCheck(estimateBytes, blockers, warnings);
  if (mode === 'clean' && nodes.some((r) => r.running)) warnings.push('clean mode shuts each running node down, then starts it again: appliances take minutes to boot');
  stoppedNodeNotes(mode, nodes, warnings);
  return { mode, nodes, blockers, warnings, estimateBytes, availBytes: space.availBytes, storage: space.storage };
}

module.exports = { checkpointPreflight };
