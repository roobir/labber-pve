const pve = require('../proxmox-client');
const { readState } = require('../lab-files');
const store = require('./store');
const { startOrder } = require('./names');
const { archivesOn, restoreNode } = require('./backup');

// Puts every node of a lab back to a checkpoint: disks, VM config (NICs,
// cores, memory as they were then) and, for an exact checkpoint, RAM -- the
// software version, licence and HA state all come back with the disk.
//
// Only a complete checkpoint can be rolled back to. The whole lab goes down
// first (hard stop: whatever it did since is being thrown away anyway), then
// each node is rolled back. An exact node comes back running by itself; a
// clean one is cold-started, managers first, if it was running when the
// checkpoint was taken.
//
// Nodes added to the lab after the checkpoint have no snapshot and are left
// exactly as they are. Proxmox restores the VM config from the snapshot, so if
// the lab file was edited since (a NIC moved, say) the nodes return to the old
// wiring; the preflight warns, and an `update` re-applies the current lab.
//
// A backup checkpoint is restored instead (backup.js): each archive over the
// node's CURRENT VM, so it also works after a redeploy, and every node
// cold-boots. Restoring replaces the VMs' disks, and their snapshots with them.
function restoreWarnings(lab, record, nodes, warnings) {
  const moved = nodes.filter((r) => r.vmid !== record.nodes[r.node].vmid).map((r) => r.node);
  if (moved.length) warnings.push(`${moved.join(', ')} ${moved.length > 1 ? 'were' : 'was'} redeployed since: the backup is restored over the new VM`);
  const snapshots = store.list(lab).filter((r) => r.mode !== 'backup').map((r) => `"${r.name}"`);
  if (snapshots.length) warnings.push(`restoring replaces the disks, and their snapshots with them: the snapshot checkpoint${snapshots.length > 1 ? 's' : ''} ${snapshots.join(', ')} will be lost on the restored nodes`);
}

async function backupNodeCheck(row, n, archives) {
  if (!n.volid) row.problems.push('has no archive recorded');
  else if (archives && !archives.has(n.volid)) row.problems.push(`its archive ${n.volid} is gone (deleted in Proxmox?)`);
}

async function snapshotNodeCheck(row, n, name, now) {
  if (now.vmid !== n.vmid) row.problems.push(`was redeployed (vmid ${n.vmid} -> ${now.vmid}), so its snapshot went with the old VM`);
  else {
      const snaps = await pve.listSnapshots(n.vmid).catch((err) => row.problems.push(`cannot list snapshots: ${err.message}`));
      if (Array.isArray(snaps) && !snaps.some((s) => s.name === name)) row.problems.push(`has no snapshot "${name}" any more (deleted in Proxmox?)`);
  }
}

async function rollbackPreflight(lab, name) {
  const blockers = [];
  const warnings = [];
  const record = store.get(lab, name);
  const state = readState(lab);
  if (!record) return { blockers: [`"${lab}" has no checkpoint called "${name}"`], warnings, nodes: [] };
  const backup = record.mode === 'backup';
  if (!state) {
    const why = backup ? 'deploy it first, then roll back: each archive is restored over the new VM' : 'so its VMs (and their snapshots) are gone';
    return { blockers: [`"${lab}" is not deployed, ${why}`], warnings, nodes: [] };
  }
  if (record.status !== 'complete') blockers.push(`checkpoint "${name}" is ${record.status}: retry the failed nodes first, or delete it`);

  const archives = backup ? await archivesOn(record.backup.storage) : null;
  if (backup && !archives) warnings.push(`could not list the archives on "${record.backup.storage}"`);
  const nodes = await Promise.all(Object.entries(record.nodes).map(async ([node, n]) => {
    const now = state.nodes[node];
    const row = { node, vmid: now ? now.vmid : n.vmid, problems: [] };
    if (!now) row.problems.push('is no longer in the deployed lab');
    else if (backup) await backupNodeCheck(row, n, archives);
    else await snapshotNodeCheck(row, n, name, now);
    return row;
  }));
  for (const row of nodes) for (const p of row.problems) blockers.push(`${row.node}: ${p}`);
  if (backup) restoreWarnings(lab, record, nodes.filter((r) => state.nodes[r.node]), warnings);

  const extra = Object.keys(state.nodes).filter((node) => !record.nodes[node]);
  if (extra.length) warnings.push(`${extra.join(', ')} joined the lab after this checkpoint and will be left as they are`);
  if (record.labHash && record.labHash !== store.labHash(lab)) {
    warnings.push('the lab file changed since this checkpoint: NICs and hardware go back to how they were then -- run update afterwards to re-apply the current lab');
  }
  return { blockers, warnings, nodes, mode: record.mode };
}

async function rollbackCheckpoint(lab, { name }, onProgress) {
  onProgress(`checking ${lab} before rolling back to "${name}"...`);
  const check = await rollbackPreflight(lab, name);
  for (const w of check.warnings) onProgress(`warning: ${w}`);
  if (check.blockers.length) {
    for (const b of check.blockers) onProgress(`blocked: ${b}`);
    throw new Error('rollback not started: nothing was changed');
  }
  const record = store.get(lab, name);
  // The node's current VM: the same one for a snapshot (checked above), maybe
  // a redeployed one for a backup.
  const state = readState(lab);
  const entries = startOrder(Object.entries(record.nodes)).map(([node, n]) => [node, { ...n, vmid: state.nodes[node].vmid }]);

  onProgress('stopping the lab (hard stop: the state since the checkpoint is discarded)...');
  await Promise.all(entries.map(async ([node, n]) => {
    if ((await pve.getVmStatus(n.vmid)).status !== 'stopped') await pve.stopVm(n.vmid, { graceful: false });
    onProgress(`  ${node}: stopped`);
  }));

  const failed = [];
  for (const [node, n] of entries) {
    try {
      if (record.mode === 'backup') await restoreNode(record, node, n.vmid, onProgress);
      else {
        onProgress(`  ${node} (vmid ${n.vmid}): rolling back${record.mode === 'exact' && n.wasRunning ? ' and resuming from saved RAM' : ''}...`);
        await pve.rollbackSnapshot(n.vmid, name);
      }
      const status = (await pve.getVmStatus(n.vmid)).status;
      if (n.wasRunning && status === 'stopped') {
        onProgress(`  ${node}: starting (cold boot)...`);
        await pve.startVm(n.vmid);
      }
      onProgress(`  ${node}: done`);
    } catch (err) {
      failed.push(node);
      onProgress(`  ${node}: FAILED -- ${err.message}`);
    }
  }
  if (failed.length) throw new Error(`rollback to "${name}" failed on ${failed.join(', ')} -- the other nodes were rolled back; roll back again to retry`);
  // Shown on the checkpoint's row: handy when the same checkpoint is the
  // starting point of many test runs.
  store.save(lab, { ...record, rollbacks: (record.rollbacks || 0) + 1, lastRollbackAt: new Date().toISOString() });
  onProgress(`rolled back to "${name}"${record.mode !== 'exact' ? ' -- appliances are cold-booting, give them a few minutes' : ''}`);
}

module.exports = { rollbackPreflight, rollbackCheckpoint };
