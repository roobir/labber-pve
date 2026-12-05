// An in-memory Proxmox node for the demo: golden templates, lab VMs with
// config, power, tags, snapshots and backups, bridges and node stats, patched
// onto lib/proxmox-client's exports (every labber module calls through that
// object). Builds on test/checkpoints-fake.js and adds what the dashboard,
// deploy, destroy and templates need. Long operations sleep a little so a
// recording shows them happening.
//
// Everything here is made up: vmids from 9001, MACs 02:00:00:..., UUIDs of
// zeros, the host pve.example.test.
const pve = require('../lib/proxmox-client');
const { installFakePve } = require('../test/checkpoints-fake');

// DEMO_SPEED is read on every call: the seed runs fast, the recording at 1.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms / Number(process.env.DEMO_SPEED || 1)));
const hex = (n) => n.toString(16).padStart(2, '0');
// Proxmox gives a NIC written without a MAC ("virtio,bridge=x") a new one.
const withMac = (value, mac) => {
  const [model, ...rest] = value.split(',');
  return model.includes('=') ? value : [`${model}=${mac}`, ...rest].join(',');
};
const fakeMac = (vmid, nic) => `02:00:00:${hex((vmid >> 8) & 255)}:${hex(vmid & 255)}:${hex(nic)}`;

function installDemoPve(templates) {
  const fake = installFakePve();
  fake.perms = { ...fake.perms, 'VM.Backup': 1, 'Datastore.AllocateSpace': 1 };
  fake.backupStorages.unshift({ storage: 'labber', type: 'dir', active: 1, avail: 1310 * 1024 ** 3, total: 1800 * 1024 ** 3 });
  fake.names = {};
  fake.tags = {};
  fake.bridges = ['vmbr0', 'vmbr1'];

  for (const t of templates) {
    fake.vms[t.vmid] = { config: { memory: String(t.memory), cores: t.cores, scsi0: `labber:base-${t.vmid}-disk-0.qcow2,size=${t.disk || 60}G`, net0: `virtio=${fakeMac(t.vmid, 0)},bridge=vmbr1` }, status: 'stopped', snaps: [], template: 1 };
    fake.names[t.vmid] = t.name;
    fake.tags[t.vmid] = t.tags || '';
  }

  const slow = (ms, fn) => async (...a) => { await sleep(ms); return fn(...a); };
  const vm = (vmid) => {
    if (!fake.vms[vmid]) throw new Error(`Configuration file 'nodes/pve/qemu-server/${vmid}.conf' does not exist`);
    return fake.vms[vmid];
  };
  const usage = (vmid, v) => (v.status === 'running' ? 0.04 + ((vmid * 37) % 23) / 100 : 0);

  Object.assign(pve, {
    currentConfig: () => ({ host: 'pve.example.test', node: 'pve' }),
    testConnection: async () => ({ version: '9.1.2', release: '9.1' }),
    listVms: async () => Object.entries(fake.vms).map(([id, v]) => {
      const vmid = Number(id);
      return {
        vmid, name: fake.names[vmid] || `vm-${vmid}`, status: v.status, template: v.template ? 1 : 0, tags: fake.tags[vmid] || '',
        maxmem: Number(v.config.memory) * 1024 ** 2, mem: v.status === 'running' ? Number(v.config.memory) * 0.7 * 1024 ** 2 : 0,
        cpu: usage(vmid, v), cpus: Number(v.config.cores || 2), uptime: v.status === 'running' ? 3600 + vmid : 0,
      };
    }),
    listContainers: async () => [],
    getNodeStatus: async () => ({ cpu: 0.18, memory: { used: 141 * 1024 ** 3, total: 251 * 1024 ** 3 }, cpuinfo: { cpus: 48 }, uptime: 864000 }),
    getStorageStatus: async () => ({ avail: 1310 * 1024 ** 3, total: 1800 * 1024 ** 3, used: 490 * 1024 ** 3 }),
    listStorages: async () => [{ storage: 'labber', type: 'dir', content: 'images,iso,import,backup', path: '/mnt/fast/labber' }, { storage: 'local', type: 'dir', content: 'iso,vztmpl,backup', path: '/var/lib/vz' }],
    getAgentInterfaces: async () => { throw new Error('QEMU guest agent is not running'); },
    listNetworkInterfaces: async () => fake.bridges.map((iface) => ({ iface, type: 'bridge', active: 1 })),
    createBridge: slow(150, async (iface) => { fake.bridges.push(iface); }),
    deleteBridge: slow(100, async (iface) => { fake.bridges = fake.bridges.filter((b) => b !== iface); }),
    applyNetworkChanges: slow(600, async () => null),
    findFreeVmidInRange: async (start, end) => {
      for (let id = start; id <= end; id += 1) if (!fake.vms[id]) return id;
      throw new Error('no free vmid');
    },
    cloneVm: slow(900, async ({ templateId, newId, name }) => {
      const t = vm(templateId);
      const config = { ...t.config, scsi0: `labber:base-${templateId}-disk-0/${newId}/vm-${newId}-disk-0.qcow2,size=60G` };
      for (const k of Object.keys(config)) if (/^net\d+$/.test(k)) config[k] = config[k].replace(/virtio=[^,]+/, `virtio=${fakeMac(newId, Number(k.slice(3)))}`);
      fake.vms[newId] = { config, status: 'stopped', snaps: [] };
      fake.names[newId] = name;
      fake.tags[newId] = fake.tags[templateId] || '';
    }),
    setVmConfig: slow(120, async (vmid, changes) => {
      const v = vm(vmid);
      for (const [k, val] of Object.entries(changes)) {
        if (k === 'delete') for (const d of String(val).split(',')) delete v.config[d];
        else if (k === 'tags') fake.tags[vmid] = val;
        else v.config[k] = /^net\d+$/.test(k) ? withMac(String(val), fakeMac(vmid, Number(k.slice(3)))) : String(val);
      }
    }),
    deleteVm: slow(500, async (vmid) => { vm(vmid); delete fake.vms[vmid]; }),
  });
  for (const k of ['startVm', 'stopVm', 'createSnapshot', 'rollbackSnapshot', 'deleteSnapshot', 'backupVm', 'restoreVm', 'deleteBackup']) {
    pve[k] = slow(k === 'backupVm' || k === 'restoreVm' ? 1600 : 500, pve[k]);
  }
  return fake;
}

module.exports = { installDemoPve, fakeMac, sleep };
