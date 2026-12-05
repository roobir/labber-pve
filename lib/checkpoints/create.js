const pve = require('../proxmox-client');
const store = require('./store');
const { checkpointPreflight } = require('./preflight');
const { snapshotDescription, startOrder } = require('./names');
const { backupNode } = require('./backup');

// Takes a checkpoint: one Proxmox snapshot of the same name on every VM of a
// lab. Runs inside the lab's lock (actions.js), so no deploy, update or other
// checkpoint can change the lab meanwhile.
//
// Nodes are snapshotted one after another. When one fails, the others still
// go ahead, so one run shows every problem; the checkpoint is then "partial":
// retryCheckpoint() redoes only the failed nodes, and deleting it (remove.js)
// discards the snapshots that were taken. A partial checkpoint cannot be
// rolled back to. Nothing is deleted automatically -- the snapshots that did
// work may be what you want to keep while you fix the one that did not.
//
// A backup checkpoint runs the same way, with a vzdump archive per node
// instead of a snapshot (backup.js).
async function snapshotNode(lab, record, node, onProgress) {
  if (record.mode === 'backup') return backupNode(lab, record, node, onProgress);
  const entry = record.nodes[node];
  const { vmid } = entry;
  const running = (await pve.getVmStatus(vmid)).status === 'running';
  // A failed earlier attempt can leave a snapshot of this name behind.
  if ((await pve.listSnapshots(vmid)).some((s) => s.name === record.name)) {
    onProgress(`  ${node}: removing the leftover "${record.name}" of an earlier attempt...`);
    await pve.deleteSnapshot(vmid, record.name);
  }
  entry.wasRunning = running;
  const description = snapshotDescription(lab, record.mode, record.createdBy);
  if (record.mode === 'clean' && running) {
    onProgress(`  ${node}: shutting down (graceful)...`);
    // Never forced off: pulling the power is what clean mode exists to avoid.
    await pve.stopVm(vmid, { graceful: true }).catch((err) => {
      throw new Error(`did not shut down cleanly (${err.message}) -- shut it down from its console, then retry`);
    });
  }
  const withRam = record.mode === 'exact' && running;
  onProgress(`  ${node} (vmid ${vmid}): snapshot ${withRam ? `with RAM (${entry.memoryMb} MB to save)` : 'of the disks'}...`);
  await pve.createSnapshot(vmid, record.name, { vmstate: withRam, description });
}

// Clean mode: start again, managers first, the nodes of this run that were
// running and are now stopped (one that failed to shut down still runs).
async function restartAfterClean(record, names, onProgress) {
  const toStart = startOrder(names.map((node) => [node, record.nodes[node]])).filter(([, n]) => n.wasRunning);
  for (const [node, n] of toStart) {
    if ((await pve.getVmStatus(n.vmid).catch(() => ({}))).status !== 'stopped') continue;
    onProgress(`  starting ${node}...`);
    await pve.startVm(n.vmid).catch((err) => onProgress(`  ${node}: did not start (${err.message}) -- start it from the dashboard`));
  }
}

async function runNodes(lab, record, names, onProgress) {
  for (const node of names) {
    const entry = record.nodes[node];
    try {
      await snapshotNode(lab, record, node, onProgress);
      Object.assign(entry, { status: 'ok', error: null, at: new Date().toISOString() });
      onProgress(`  ${node}: done`);
    } catch (err) {
      Object.assign(entry, { status: 'failed', error: err.message });
      onProgress(`  ${node}: FAILED -- ${err.message}`);
    }
    store.save(lab, record);
  }
  if (record.mode === 'clean') await restartAfterClean(record, names, onProgress);
  // An exact checkpoint of a lab whose nodes were all stopped saved no RAM: it
  // IS a clean one, and is labelled so (a rollback cold-boots nothing, the
  // nodes stay stopped).
  if (record.mode === 'exact' && !Object.values(record.nodes).some((n) => n.wasRunning)) record.mode = 'clean';
  const failed = Object.entries(record.nodes).filter(([, n]) => n.status !== 'ok').map(([node]) => node);
  record.status = failed.length ? 'partial' : 'complete';
  store.save(lab, record);
  if (failed.length) {
    throw new Error(`checkpoint "${record.name}" is partial: ${failed.join(', ')} failed -- retry the failed nodes, or delete the checkpoint to discard it`);
  }
  onProgress(`checkpoint "${record.name}" complete: ${names.length} node(s)`);
}

function refuseOnBlockers(check, onProgress) {
  for (const w of check.warnings) onProgress(`warning: ${w}`);
  if (!check.blockers.length) return;
  for (const b of check.blockers) onProgress(`blocked: ${b}`);
  throw new Error(`checkpoint not started: ${check.blockers.length} problem(s) found before touching any VM`);
}

async function createCheckpoint(lab, { name, mode, user, storage, vzMode }, onProgress) {
  onProgress(`checking ${lab} before checkpoint "${name}" (${mode})...`);
  const check = await checkpointPreflight(lab, { name, mode, storage, vzMode });
  refuseOnBlockers(check, onProgress);
  const nodes = {};
  for (const row of check.nodes) nodes[row.node] = { vmid: row.vmid, kind: row.kind, memoryMb: row.memoryMb, status: 'pending' };
  const record = { name, mode, createdAt: new Date().toISOString(), createdBy: user || 'unknown', labHash: store.labHash(lab), status: 'running', nodes };
  if (mode === 'backup') record.backup = { storage: check.storage, vzMode: check.vzMode };
  store.save(lab, record);
  await runNodes(lab, record, Object.keys(nodes), onProgress);
}

async function retryCheckpoint(lab, { name }, onProgress) {
  onProgress(`checking the failed nodes of checkpoint "${name}"...`);
  const check = await checkpointPreflight(lab, { name, retry: true });
  refuseOnBlockers(check, onProgress);
  const record = store.get(lab, name);
  record.status = 'running';
  await runNodes(lab, record, check.nodes.map((r) => r.node), onProgress);
}

module.exports = { createCheckpoint, retryCheckpoint };
