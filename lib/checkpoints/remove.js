const pve = require('../proxmox-client');
const { readState } = require('../lab-files');
const store = require('./store');
const { deleteArchives } = require('./backup');

// Deletes checkpoints (and any other Proxmox snapshot on the lab's VMs, by
// name) from the Checkpoints window. One name means: that snapshot on every
// VM of the lab that has it, then labber's record. Discarding a partial
// checkpoint is the same delete.
//
// A VM that already lacks the snapshot is fine (deleted in Proxmox, or never
// taken), and so is a VM that no longer exists (the lab was destroyed or a
// node redeployed: its snapshots went with it). A real failure keeps the
// record, so the window still shows what is left; deleting again retries.
//
// Proxmox reuses VM ids. A VM that is not one of the lab's CURRENT nodes
// (only named by an old record) may by now belong to another lab, so a
// snapshot there is only deleted when its description says it is this lab's
// labber checkpoint.
//
// A backup checkpoint is its archives (backup.js): exactly the ones its
// record names are deleted, whether or not the lab's VMs still exist.
const ownedBy = (snap, lab) => String(snap.description || '').startsWith(`labber checkpoint of ${lab} `);

async function deleteOne(lab, name, { current, recorded }, onProgress) {
  const failed = [];
  const existing = new Set((await pve.listVms()).map((vm) => Number(vm.vmid)));
  for (const vmid of [...new Set([...current, ...recorded])]) {
    if (!existing.has(Number(vmid))) continue;
    try {
      const snap = (await pve.listSnapshots(vmid)).find((s) => s.name === name);
      if (!snap) continue;
      if (!current.includes(vmid) && !ownedBy(snap, lab)) {
        onProgress(`  vmid ${vmid}: left alone -- no longer in ${lab}, and its "${name}" is not this lab's checkpoint`);
        continue;
      }
      onProgress(`  vmid ${vmid}: deleting snapshot "${name}"...`);
      await pve.deleteSnapshot(vmid, name);
    } catch (err) {
      failed.push(vmid);
      onProgress(`  vmid ${vmid}: FAILED -- ${err.message}`);
    }
  }
  if (!failed.length) store.remove(lab, name);
  return failed;
}

// The VMs to look at: the lab's current nodes, and the ones the record names.
function vmidsFor(lab, name) {
  const state = readState(lab);
  const record = store.get(lab, name);
  return {
    current: Object.values((state && state.nodes) || {}).map((n) => n.vmid),
    recorded: record ? Object.values(record.nodes).map((n) => n.vmid) : [],
  };
}

async function deleteCheckpoints(lab, { names }, onProgress) {
  if (!Array.isArray(names) || !names.length) throw new Error('no checkpoint names given');
  const problems = [];
  for (const name of names) {
    onProgress(`deleting "${name}" from ${lab}...`);
    const record = store.get(lab, name);
    let failed;
    if (record && record.mode === 'backup') {
      failed = await deleteArchives(record, onProgress);
      if (!failed.length) store.remove(lab, name);
    } else failed = (await deleteOne(lab, name, vmidsFor(lab, name), onProgress)).map((vmid) => `vmid ${vmid}`);
    if (failed.length) problems.push(`${name} (${failed.join(', ')})`);
    else onProgress(`  "${name}" deleted`);
  }
  if (problems.length) throw new Error(`could not delete everything: ${problems.join('; ')} -- delete again to retry`);
}

module.exports = { deleteCheckpoints };
