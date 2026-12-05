const pve = require('../proxmox-client');
const configStore = require('../config-store');
const store = require('./store');
const { VZ_MODES } = require('./backup');

// The part of the checkpoint preflight (preflight.js) only a backup
// checkpoint needs: which storage the archives go to, that labber may write
// there, that there is room, and which disks a backup would leave out.
//
// No disk-format check: vzdump backs up raw and qcow2 alike.
const GIB = 1024 ** 3;

// Disks marked "backup=0" in Proxmox (Hardware -> Disk -> Advanced -> Backup)
// are skipped by vzdump, so a rollback would not bring them back.
function excludedDisks(config) {
  return Object.entries(config || {})
    .filter(([key, value]) => /^(scsi|virtio|sata|ide)\d+$/.test(key) && typeof value === 'string')
    .filter(([, value]) => /(^|,)backup=0(,|$)/.test(value) && !/media=cdrom/.test(value))
    .map(([key]) => key);
}

// The archives of the lab's newest complete backup checkpoint: the best guess
// of how much the next one needs. null when there is none yet.
function lastBackupBytes(lab) {
  const done = store.list(lab).filter((r) => r.mode === 'backup' && r.status === 'complete')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (!done.length) return null;
  return Object.values(done[0].nodes).reduce((sum, n) => sum + (n.sizeBytes || 0), 0);
}

// Picks the storage (asked for, labber's own if it takes backups, else the
// first) and checks it. Returns what the form shows.
async function backupStorageCheck(lab, { storage, vzMode, firstVmid }, blockers, warnings) {
  if (!VZ_MODES.includes(vzMode)) blockers.push('backup mode must be "snapshot" (live) or "stop" (shut down first)');
  let storages = [];
  try {
    storages = (await pve.listBackupStorages()).filter((s) => s.active !== 0);
  } catch (err) {
    blockers.push(`could not list the storages that accept backups: ${err.message}`);
  }
  const choices = storages.map((s) => ({ storage: s.storage, type: s.type, availBytes: s.avail, totalBytes: s.total }));
  if (!choices.length) {
    blockers.push('no storage on this node accepts backups: in Proxmox, Datacenter -> Storage -> pick one -> Content, add "Backup"');
    return { storage: storage || null, availBytes: null, estimateBytes: null, storages: choices };
  }
  const own = configStore.get().diskStorage;
  const chosen = choices.find((s) => s.storage === storage)
    || (!storage && (choices.find((s) => s.storage === own) || choices[0]));
  if (!chosen) {
    blockers.push(`"${storage}" does not accept backups (or is not active on this node)`);
    return { storage, availBytes: null, estimateBytes: null, storages: choices };
  }
  await permissionCheck(chosen.storage, firstVmid, blockers);
  const estimateBytes = lastBackupBytes(lab);
  spaceCheck(chosen, estimateBytes, blockers, warnings);
  return { storage: chosen.storage, availBytes: chosen.availBytes, estimateBytes, storages: choices };
}

async function permissionCheck(storage, firstVmid, blockers) {
  const rerun = 'run Settings -> Connection -> setup wizard again to add it';
  try {
    if (firstVmid !== undefined) {
      const vm = await pve.ownPermissions(`/vms/${firstVmid}`);
      if (!vm['VM.Backup']) blockers.push(`labber's Proxmox token lacks VM.Backup -- ${rerun}`);
    }
    const st = await pve.ownPermissions(`/storage/${storage}`);
    if (!st['Datastore.AllocateSpace']) {
      blockers.push(`labber's Proxmox token may not write to "${storage}": grant it Datastore.AllocateSpace and Datastore.Audit there (Datacenter -> Permissions, path /storage/${storage}, role LabberStorageUse)`);
    }
  } catch (err) {
    blockers.push(`could not read labber's own Proxmox permissions: ${err.message}`);
  }
}

function spaceCheck(chosen, estimateBytes, blockers, warnings) {
  const avail = chosen.availBytes;
  if (avail === undefined || avail === null) return;
  const name = chosen.storage;
  if (avail < (estimateBytes || 0) + 5 * GIB) {
    blockers.push(`"${name}" has ${(avail / GIB).toFixed(1)} GB free${estimateBytes ? `; this lab's last backup checkpoint took ${(estimateBytes / GIB).toFixed(1)} GB` : ''}`);
  } else if (estimateBytes === null && avail < 50 * GIB) {
    warnings.push(`"${name}" has under 50 GB free: a backup holds every used block of every disk (zstd compressed)`);
  } else if (estimateBytes !== null && avail - estimateBytes < 20 * GIB) {
    warnings.push(`"${name}" will have under 20 GB free after this backup`);
  }
}

module.exports = { excludedDisks, lastBackupBytes, backupStorageCheck };
