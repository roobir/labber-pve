const { pve } = require('./proxmox-request');
const { waitForTaskWithLog, maybeWaitForTask } = require('./proxmox-tasks');

// Proxmox backup (vzdump) calls behind backup checkpoints
// (lib/checkpoints/backup.js). A backup checkpoint is one zstd vzdump archive
// per VM of a lab on a storage that accepts backups; a rollback restores each
// archive over its VM. These are the single-VM building blocks.
//
// A backup copies every used block of every disk, so a big lab on a NAS can
// take a while: the task timeout is 3 hours.
const BACKUP_TASK_TIMEOUT_MS = 3 * 60 * 60 * 1000;

// Storages of this node that accept backups, with their free space:
// [{ storage, type, avail, total, active, ... }].
async function listBackupStorages() {
  return (await pve('GET', '/nodes/{node}/storage', { content: 'backup', enabled: 1 })) || [];
}

// mode: 'snapshot' backs the VM up while it runs (crash consistent, no
// downtime); 'stop' shuts it down gracefully, starts the backup and boots it
// again straight away (consistent; downtime is one shutdown and boot).
// `remove: 0` matters: without it the storage's retention settings may prune
// older backups -- other checkpoints -- to make room for this one.
async function backupVm(vmid, { storage, mode = 'snapshot', notes = '' }, onLogLine) {
  const upid = await pve('POST', '/nodes/{node}/vzdump', {
    vmid, storage, mode, compress: 'zstd', remove: 0, 'notes-template': notes,
  });
  return waitForTaskWithLog(upid, onLogLine, { timeoutMs: BACKUP_TASK_TIMEOUT_MS, intervalMs: 3000 });
}

// [{ volid, ctime, size, notes, vmid, ... }] of the backups of one VM.
async function listBackups(storage, vmid) {
  const params = { content: 'backup' };
  if (vmid !== undefined) params.vmid = vmid;
  return (await pve('GET', `/nodes/{node}/storage/${encodeURIComponent(storage)}/content`, params)) || [];
}

// Restores an archive over an existing VM (force): its disks and config are
// replaced by the backup's, and the VM's own snapshots go with the old disks.
// The VM must be stopped; it comes back stopped. MAC addresses are kept.
async function restoreVm(vmid, volid, onLogLine) {
  const upid = await pve('POST', '/nodes/{node}/qemu', { vmid, archive: volid, force: 1 });
  return waitForTaskWithLog(upid, onLogLine, { timeoutMs: BACKUP_TASK_TIMEOUT_MS, intervalMs: 3000 });
}

// Newer Proxmox versions run this as a task, older ones answer straight away.
async function deleteBackup(storage, volid) {
  const result = await pve('DELETE', `/nodes/{node}/storage/${encodeURIComponent(storage)}/content/${encodeURIComponent(volid)}`);
  return maybeWaitForTask(result, { timeoutMs: 10 * 60 * 1000 });
}

module.exports = { listBackupStorages, backupVm, listBackups, restoreVm, deleteBackup };
