const { pve } = require('./proxmox-request');
const { waitForTask } = require('./proxmox-tasks');

// Proxmox VM snapshot calls behind lab checkpoints (lib/checkpoints/*). A
// checkpoint is one snapshot of the same name on every VM of a lab; these
// are the single-VM building blocks. Every call that changes something is a
// Proxmox task, waited on until it ends.
//
// Saving RAM (vmstate) writes the guest's whole memory to storage, so a big
// Panorama or Check Point SMS can take several minutes: the task timeout is
// 30 minutes rather than the usual 10.
const SNAPSHOT_TASK_TIMEOUT_MS = 30 * 60 * 1000;

// Proxmox lists the running state as a pseudo snapshot called "current".
async function listSnapshots(vmid) {
  const list = await pve('GET', `/nodes/{node}/qemu/${vmid}/snapshot`);
  return (list || []).filter((s) => s.name !== 'current');
}

async function createSnapshot(vmid, name, { vmstate = false, description = '' } = {}) {
  const upid = await pve('POST', `/nodes/{node}/qemu/${vmid}/snapshot`, {
    snapname: name,
    vmstate: vmstate ? 1 : 0,
    description,
  });
  return waitForTask(upid, { timeoutMs: SNAPSHOT_TASK_TIMEOUT_MS });
}

// Proxmox stops a running VM itself before rolling it back. A snapshot that
// holds RAM comes back running, exactly where it was; one without RAM comes
// back stopped (the caller starts it). The `start` option of newer Proxmox
// versions is deliberately not used, so this works on PVE 7 as well.
async function rollbackSnapshot(vmid, name) {
  const upid = await pve('POST', `/nodes/{node}/qemu/${vmid}/snapshot/${encodeURIComponent(name)}/rollback`);
  return waitForTask(upid, { timeoutMs: SNAPSHOT_TASK_TIMEOUT_MS });
}

async function deleteSnapshot(vmid, name) {
  const upid = await pve('DELETE', `/nodes/{node}/qemu/${vmid}/snapshot/${encodeURIComponent(name)}`);
  return waitForTask(upid, { timeoutMs: SNAPSHOT_TASK_TIMEOUT_MS });
}

// The labber token's own effective privileges on one path, e.g. /vms/105.
async function ownPermissions(path) {
  const answer = await pve('GET', '/access/permissions', { path });
  return (answer && answer[path]) || {};
}

module.exports = { listSnapshots, createSnapshot, rollbackSnapshot, deleteSnapshot, ownPermissions };
