const pve = require('../proxmox-client');
const { readState } = require('../lab-files');
const store = require('./store');
const { startOrder } = require('./names');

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
async function rollbackPreflight(lab, name) {
  const blockers = [];
  const warnings = [];
  const record = store.get(lab, name);
  const state = readState(lab);
  if (!record) return { blockers: [`"${lab}" has no checkpoint called "${name}"`], warnings, nodes: [] };
  if (!state) return { blockers: [`"${lab}" is not deployed, so its VMs (and their snapshots) are gone`], warnings, nodes: [] };
  if (record.status !== 'complete') blockers.push(`checkpoint "${name}" is ${record.status}: retry the failed nodes first, or delete it`);

  const nodes = await Promise.all(Object.entries(record.nodes).map(async ([node, n]) => {
    const row = { node, vmid: n.vmid, problems: [] };
    const now = state.nodes[node];
    if (!now) row.problems.push('is no longer in the deployed lab');
    else if (now.vmid !== n.vmid) row.problems.push(`was redeployed (vmid ${n.vmid} -> ${now.vmid}), so its snapshot went with the old VM`);
    else {
      const snaps = await pve.listSnapshots(n.vmid).catch((err) => row.problems.push(`cannot list snapshots: ${err.message}`));
      if (Array.isArray(snaps) && !snaps.some((s) => s.name === name)) row.problems.push(`has no snapshot "${name}" any more (deleted in Proxmox?)`);
    }
    return row;
  }));
  for (const row of nodes) for (const p of row.problems) blockers.push(`${row.node}: ${p}`);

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
  const entries = startOrder(Object.entries(record.nodes));

  onProgress('stopping the lab (hard stop: the state since the checkpoint is discarded)...');
  await Promise.all(entries.map(async ([node, n]) => {
    if ((await pve.getVmStatus(n.vmid)).status !== 'stopped') await pve.stopVm(n.vmid, { graceful: false });
    onProgress(`  ${node}: stopped`);
  }));

  const failed = [];
  for (const [node, n] of entries) {
    try {
      onProgress(`  ${node} (vmid ${n.vmid}): rolling back${record.mode === 'exact' && n.wasRunning ? ' and resuming from saved RAM' : ''}...`);
      await pve.rollbackSnapshot(n.vmid, name);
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
  onProgress(`rolled back to "${name}"${record.mode === 'clean' ? ' -- appliances are cold-booting, give them a few minutes' : ''}`);
}

module.exports = { rollbackPreflight, rollbackCheckpoint };
