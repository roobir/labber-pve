const pve = require('../proxmox-client');
const { snapshotDescription } = require('./names');

// Backup checkpoints: instead of a snapshot, one zstd vzdump archive per VM
// on a storage that accepts backups (lib/proxmox-backups.js). Slower to take
// and to roll back than a snapshot, but:
//   - any disk format works (raw full clones too), and nothing piles up on
//     the VMs' own disks;
//   - the archive lives apart from the VM, on another storage if you like,
//     and survives a destroy or a redeploy: deploy the lab again, then roll
//     back, and each archive is restored over the new VM.
//
// A rollback restores each archive over its VM: disks and config come back,
// the VM boots cold. The VM's snapshots are lost with its old disks, so
// snapshot checkpoints of the same lab do not survive it (the preflight says
// so). Restored disks are full copies: a linked clone becomes a full one.
const VZ_MODES = ['snapshot', 'stop'];

// Proxmox shows this on the archive; labber also finds the archive by it.
const backupNotes = (lab, record) => `${snapshotDescription(lab, 'backup', record.createdBy)}: ${record.name}`;

// vzdump and restores log a line per percent: pass on every 10% and the
// lines that matter, not all of them.
function progressFilter(onProgress) {
  let shown = -10;
  return (line) => {
    const text = String(line).replace(/^INFO:\s*/, '').trim();
    const pct = text.match(/(\d+)%/);
    if (pct && !/error/i.test(text)) {
      if (Number(pct[1]) < shown + 10 && Number(pct[1]) !== 100) return;
      shown = Number(pct[1]);
      onProgress(`    ${text}`);
    } else if (/error|warn|archive file size|backup is sparse|transferred|total bytes read/i.test(text)) {
      onProgress(`    ${text}`);
    }
  };
}

// The archive this backup just wrote: matched by its notes, or (Proxmox
// before 7.2, no notes) the newest backup of the VM since the run started.
async function findArchive(storage, vmid, notes, sinceSec) {
  const mine = (await pve.listBackups(storage, vmid))
    .filter((b) => Number(b.vmid) === Number(vmid))
    .filter((b) => (b.notes ? String(b.notes).trim() === notes : b.ctime >= sinceSec))
    .sort((a, b) => b.ctime - a.ctime);
  return mine[0] || null;
}

async function backupNode(lab, record, node, onProgress) {
  const entry = record.nodes[node];
  const { storage, vzMode } = record.backup;
  if (entry.volid) {
    onProgress(`  ${node}: removing the archive of an earlier attempt...`);
    await pve.deleteBackup(storage, entry.volid).catch(() => {});
    entry.volid = null;
  }
  const running = (await pve.getVmStatus(entry.vmid)).status === 'running';
  entry.wasRunning = running;
  const how = !running ? 'stopped' : vzMode === 'stop' ? 'shut down first, booted again once the backup starts' : 'live';
  onProgress(`  ${node} (vmid ${entry.vmid}): backup to "${storage}" (${how})...`);
  const notes = backupNotes(lab, record);
  const since = Math.floor(Date.now() / 1000) - 60;
  await pve.backupVm(entry.vmid, { storage, mode: vzMode, notes }, progressFilter(onProgress));
  const archive = await findArchive(storage, entry.vmid, notes, since);
  if (!archive) throw new Error(`the backup finished, but labber cannot find its archive on "${storage}"`);
  Object.assign(entry, { volid: archive.volid, sizeBytes: Number(archive.size) || 0 });
}

// Restores one node's archive over vmid (its current VM, which may be a
// redeployed one). The VM must be stopped; it comes back stopped.
async function restoreNode(record, node, vmid, onProgress) {
  const n = record.nodes[node];
  const size = n.sizeBytes ? ` (${(n.sizeBytes / 1024 ** 3).toFixed(1)} GB)` : '';
  onProgress(`  ${node} (vmid ${vmid}): restoring the backup${size}...`);
  await pve.restoreVm(vmid, n.volid, progressFilter(onProgress));
}

// { volid: archive } of everything on the storage, or null if unreadable.
async function archivesOn(storage) {
  try {
    return new Map((await pve.listBackups(storage)).map((b) => [b.volid, b]));
  } catch {
    return null;
  }
}

// Deletes a backup checkpoint's archives; an archive already gone is fine.
// Returns the nodes whose archive could not be deleted.
async function deleteArchives(record, onProgress) {
  const { storage } = record.backup;
  const existing = await archivesOn(storage);
  const failed = [];
  for (const [node, n] of Object.entries(record.nodes)) {
    if (!n.volid || (existing && !existing.has(n.volid))) continue;
    try {
      onProgress(`  ${node}: deleting ${n.volid}...`);
      await pve.deleteBackup(storage, n.volid);
    } catch (err) {
      failed.push(node);
      onProgress(`  ${node}: FAILED -- ${err.message}`);
    }
  }
  return failed;
}

module.exports = { VZ_MODES, backupNotes, progressFilter, findArchive, backupNode, restoreNode, archivesOn, deleteArchives };
