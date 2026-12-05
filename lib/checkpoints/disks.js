// Can this VM be snapshotted? Pure checks on a VM's Proxmox config and the
// storage types, used by the checkpoint preflight (preflight.js).
//
// What Proxmox can snapshot depends on where each disk lives:
//   - file storages (dir, NFS, CIFS, ...): only qcow2 files. labber's linked
//     clones on a directory storage are always qcow2 overlays, so they work;
//     a FULL clone takes the storage's default format, which may be raw.
//   - LVM-thin, ZFS, Ceph RBD, BTRFS: always.
//   - thick LVM, iSCSI direct: never.
const FILE_STORAGE_TYPES = new Set(['dir', 'nfs', 'cifs', 'cephfs', 'glusterfs']);
const SNAPSHOT_STORAGE_TYPES = new Set(['lvmthin', 'zfspool', 'zfs', 'rbd', 'btrfs']);
const DISK_KEY = /^(scsi|virtio|sata|ide)\d+$|^efidisk0$|^tpmstate0$/;

// [{ key, volume }] for every real disk: CD-ROMs, empty drives and the
// cloud-init drive (Proxmox regenerates it) are not part of a snapshot.
function vmDisks(config) {
  const disks = [];
  for (const [key, value] of Object.entries(config || {})) {
    if (!DISK_KEY.test(key) || typeof value !== 'string') continue;
    if (/(^|,)media=cdrom(,|$)/.test(value) || value.startsWith('none') || value.includes('cloudinit')) continue;
    disks.push({ key, volume: value.split(',')[0] });
  }
  return disks;
}

// null when the disk can be snapshotted, else why not (for the user).
function diskProblem({ key, volume }, storageTypes) {
  const [storeId, file = ''] = volume.split(':');
  const type = storageTypes[storeId];
  if (/\.qcow2$/i.test(file)) return null;
  const ext = (file.match(/\.([a-z0-9]+)$/i) || [])[1];
  if (FILE_STORAGE_TYPES.has(type) || ext) {
    return `${key} is a ${ext || 'raw'} file on "${storeId}": only qcow2 disks can be snapshotted on a directory storage (Proxmox -> VM -> Hardware -> Disk Action -> Move Storage, format qcow2)`;
  }
  if (SNAPSHOT_STORAGE_TYPES.has(type)) return null;
  if (!type) return `${key} is on storage "${storeId}", which labber cannot see`;
  return `${key} is on "${storeId}" (${type}), which cannot take snapshots`;
}

function diskProblems(config, storageTypes) {
  return vmDisks(config).map((d) => diskProblem(d, storageTypes)).filter(Boolean);
}

// Proxmox defaults to 512 MB when a VM's config has no memory line.
function memoryMb(config) {
  return Number((config || {}).memory) || 512;
}

module.exports = { vmDisks, diskProblem, diskProblems, memoryMb };
