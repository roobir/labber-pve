// An in-memory Proxmox for the checkpoint tests: VMs with a config, a power
// state and a snapshot list, patched onto lib/proxmox-client's exports (the
// checkpoint modules call through that object, so patching it is enough).
// Also writes a deployed lab (lab file + state) into the test's LABS_DIR.
// Backups (vzdump archives) live in fake.backups; a restore puts the
// archive's config back and drops the VM's snapshots, like Proxmox.
const fs = require('fs');
const path = require('path');
const pve = require('../lib/proxmox-client');
const { writeState } = require('../lib/lab-files');

function installFakePve({ storages = [{ storage: 'labber', type: 'dir' }], availBytes = 500 * 1024 ** 3, perms = { 'VM.Snapshot': 1, 'VM.Snapshot.Rollback': 1 } } = {}) {
  const fake = { vms: {}, calls: [], failCreate: new Set(), failStop: new Set(), failDelete: new Set(), failBackup: new Set(), availBytes, perms, backups: [], seq: 0 };
  fake.backupStorages = [{ storage: 'nas', type: 'nfs', active: 1, avail: 2000 * 1024 ** 3, total: 4000 * 1024 ** 3 }];
  const vm = (vmid) => {
    if (!fake.vms[vmid]) throw new Error(`VM ${vmid} does not exist`);
    return fake.vms[vmid];
  };
  Object.assign(pve, {
    listStorages: async () => storages,
    getStorageStatus: async () => ({ avail: fake.availBytes, total: 1000 * 1024 ** 3 }),
    ownPermissions: async () => fake.perms,
    listVms: async () => Object.entries(fake.vms).map(([vmid, v]) => ({ vmid: Number(vmid), status: v.status })),
    getVmConfig: async (vmid) => vm(vmid).config,
    getVmStatus: async (vmid) => ({ status: vm(vmid).status }),
    listSnapshots: async (vmid) => vm(vmid).snaps.map((s) => ({ ...s })),
    startVm: async (vmid) => { fake.calls.push(['start', vmid]); vm(vmid).status = 'running'; },
    stopVm: async (vmid, { graceful = true } = {}) => {
      fake.calls.push([graceful ? 'shutdown' : 'stop', vmid]);
      if (graceful && fake.failStop.has(vmid)) throw new Error('shutdown timed out');
      vm(vmid).status = 'stopped';
    },
    createSnapshot: async (vmid, name, { vmstate, description }) => {
      fake.calls.push(['snapshot', vmid, name, vmstate ? 'ram' : 'disk']);
      if (fake.failCreate.has(vmid)) {
        vm(vmid).snaps.push({ name, snaptime: 1, vmstate: 0 }); // a half-made leftover
        throw new Error('qemu-img: write failed');
      }
      vm(vmid).snaps.push({ name, snaptime: 1, vmstate: vmstate ? 1 : 0, description });
    },
    deleteSnapshot: async (vmid, name) => {
      fake.calls.push(['delete', vmid, name]);
      if (fake.failDelete.has(vmid)) throw new Error('storage busy');
      vm(vmid).snaps = vm(vmid).snaps.filter((s) => s.name !== name);
    },
    rollbackSnapshot: async (vmid, name) => {
      fake.calls.push(['rollback', vmid, name]);
      const snap = vm(vmid).snaps.find((s) => s.name === name);
      if (!snap) throw new Error(`snapshot '${name}' does not exist`);
      vm(vmid).status = snap.vmstate ? 'running' : 'stopped'; // RAM snapshots resume running
    },
  });
  installFakeBackups(fake, vm);
  return fake;
}

function installFakeBackups(fake, vm) {
  Object.assign(pve, {
    listBackupStorages: async () => fake.backupStorages,
    backupVm: async (vmid, { storage, mode, notes }, onLogLine) => {
      fake.calls.push(['backup', vmid, storage, mode]);
      if (fake.failBackup.has(vmid)) throw new Error('vzdump: backup write error');
      for (const pct of [3, 9, 15, 50, 100]) onLogLine(`INFO:  ${pct}% (x GiB of 60 GiB)`);
      fake.seq += 1;
      fake.backups.push({ volid: `${storage}:backup/vzdump-qemu-${vmid}-${fake.seq}.vma.zst`, vmid, storage, notes, size: 2 * 1024 ** 3, ctime: Math.floor(Date.now() / 1000), config: { ...vm(vmid).config } });
    },
    listBackups: async (storage, vmid) => fake.backups.filter((b) => b.storage === storage && (vmid === undefined || b.vmid === vmid)).map(({ config, ...b }) => b),
    restoreVm: async (vmid, volid) => {
      fake.calls.push(['restore', vmid, volid]);
      const archive = fake.backups.find((b) => b.volid === volid);
      if (!archive) throw new Error(`no such volume '${volid}'`);
      if (vm(vmid).status !== 'stopped') throw new Error('VM is running');
      Object.assign(vm(vmid), { config: { ...archive.config }, snaps: [] });
    },
    deleteBackup: async (storage, volid) => {
      fake.calls.push(['delete-backup', volid]);
      fake.backups = fake.backups.filter((b) => b.volid !== volid);
    },
  });
}

const QCOW = (vmid) => `labber:base-900-disk-0/${vmid}/vm-${vmid}-disk-0.qcow2,size=60G`;

// nodes: { name: { vmid, kind, memory, status, disk } }
function deployLab(fake, lab, nodes) {
  const labsDir = process.env.LABS_DIR;
  const yaml = Object.entries(nodes).map(([n, d]) => `  ${n}:\n    kind: ${d.kind}`).join('\n');
  fs.writeFileSync(path.join(labsDir, lab), `nodes:\n${yaml}\nlinks: []\n`);
  const state = { nodes: {} };
  for (const [name, d] of Object.entries(nodes)) {
    state.nodes[name] = { vmid: d.vmid, kind: d.kind };
    fake.vms[d.vmid] = {
      config: { memory: String(d.memory || 4096), scsi0: d.disk || QCOW(d.vmid), ide2: 'local:iso/x.iso,media=cdrom' },
      status: d.status || 'running',
      snaps: [],
    };
  }
  writeState(lab, state);
  return state;
}

module.exports = { installFakePve, deployLab, QCOW };
