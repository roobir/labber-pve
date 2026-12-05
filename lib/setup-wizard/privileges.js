// What labber-pve needs from Proxmox, as roles bound to the narrowest paths
// that work: the setup wizard (Settings -> Connection -> setup wizard) turns
// this into roles + ACLs instead of the old "PVEAdmin on /" advice. PVEAdmin
// is both too broad (users, pools, backups) and, on PVE 9, too narrow: it no
// longer carries Sys.Modify, which creating lab bridges needs.
//
// Each privilege is checked against the privilege names the server knows
// (the Administrator role lists them all), so one catalogue covers PVE 8 and
// 9. Where a privilege was renamed, the entry lists alternatives, newest
// first: VM.Monitor (PVE 8) became VM.GuestAgent.Audit (PVE 9) for reading a
// guest's IP through the QEMU agent.
//
// Why each one, by API call (lib/proxmox-*.js):
//   VM.Allocate     create, template and delete VMs, clone target ids
//   VM.Clone        clone golden templates
//   VM.Config.*     NICs, disks, size, CD-ROM, boot order, cloud-init, hw edit
//   VM.PowerMgmt    start / stop / shutdown
//   VM.Console      termproxy / vncwebsocket (console and runbook steps)
//   VM.Snapshot     lab checkpoints: take and delete snapshots
//   VM.Snapshot.Rollback  roll a lab back to a checkpoint
//   VM.Backup       backup checkpoints: vzdump a VM, restore over it
//   Sys.Audit       node status and network list
//   Sys.Modify      create / delete / apply lab bridges
//   SDN.Use         attach a NIC to a bridge (PVE 8+ checks localnetwork)
//   Datastore.*     upload images / ISOs, import disks, clone onto storage

const ROLES = {
  LabberVM: {
    purpose: 'clone, configure, power and delete lab VMs and templates',
    privileges: [
      'VM.Allocate', 'VM.Audit', 'VM.Clone', 'VM.Console', 'VM.PowerMgmt',
      'VM.Config.CDROM', 'VM.Config.CPU', 'VM.Config.Cloudinit', 'VM.Config.Disk',
      'VM.Config.HWType', 'VM.Config.Memory', 'VM.Config.Network', 'VM.Config.Options',
      ['VM.GuestAgent.Audit', 'VM.Monitor'],
      'VM.Snapshot', 'VM.Snapshot.Rollback', 'VM.Backup',
    ],
  },
  LabberNode: {
    purpose: 'read node status, create and apply lab bridges',
    privileges: ['Sys.Audit', 'Sys.Modify'],
  },
  LabberStorage: {
    purpose: 'labber\'s own disk storage: uploads, imports, clone disks, cleanup',
    privileges: ['Datastore.Allocate', 'Datastore.AllocateSpace', 'Datastore.AllocateTemplate', 'Datastore.Audit'],
  },
  LabberStorageUse: {
    purpose: 'linked clones of templates that already live on another storage',
    privileges: ['Datastore.AllocateSpace', 'Datastore.Audit'],
  },
  LabberStorageList: {
    purpose: 'list storages for the Settings storage picker',
    privileges: ['Datastore.Audit'],
  },
  LabberStorageAdmin: {
    purpose: 'create new storages later from Settings -> Storage (opt-in)',
    privileges: ['Datastore.Allocate', 'Datastore.Audit'],
  },
  LabberSDN: {
    purpose: 'use Linux bridges for VM NICs (PVE 8+ SDN permission check)',
    privileges: ['SDN.Use'],
  },
};

// Privileges only one optional feature needs: without them labber works, so
// verify warns instead of failing (an existing setup must not suddenly read
// as broken because a feature was added). Value: the feature, for the message.
const OPTIONAL_PRIVILEGES = { 'VM.Snapshot': 'lab checkpoints', 'VM.Snapshot.Rollback': 'lab checkpoints', 'VM.Backup': 'backup checkpoints' };

// Built-in roles are never created or changed by the wizard.
const BUILTIN_ROLE = /^(PVE|Administrator$|NoAccess$)/;

// { privs: 'A,B,C', missing: [names labber wanted that this PVE lacks] }.
// A missing privilege is not fatal on its own: SDN.Use does not exist before
// PVE 8, where bridges need no SDN permission. The plan shows what was left
// out so a surprising gap is visible.
function resolveRole(roleId, knownPrivileges) {
  const known = new Set(knownPrivileges);
  const chosen = [];
  const missing = [];
  for (const entry of ROLES[roleId].privileges) {
    const options = Array.isArray(entry) ? entry : [entry];
    const found = options.find((p) => known.has(p));
    if (found) chosen.push(found);
    else missing.push(options.join(' / '));
  }
  return { privs: chosen.join(','), missing };
}

// The (path, role) pairs for one answered wizard. Paths propagate, so the
// node-level SDN grant also covers bridges created after setup.
function aclPlan({ node, storage, templateStorages = [], allowStorageCreate = false, knownPrivileges }) {
  const acls = [
    { path: '/vms', role: 'LabberVM' },
    { path: `/nodes/${node}`, role: 'LabberNode' },
    { path: '/storage', role: allowStorageCreate ? 'LabberStorageAdmin' : 'LabberStorageList' },
    { path: `/storage/${storage}`, role: 'LabberStorage' },
  ];
  for (const id of templateStorages) {
    if (id !== storage) acls.push({ path: `/storage/${id}`, role: 'LabberStorageUse' });
  }
  if (new Set(knownPrivileges).has('SDN.Use')) acls.push({ path: '/sdn/zones/localnetwork', role: 'LabberSDN' });
  return acls;
}

// What the admin account itself needs at / to carry out the plan.
const ADMIN_NEEDS = ['Permissions.Modify', 'User.Modify', 'Realm.AllocateUser', 'Sys.Audit', 'Datastore.Allocate'];

// Effective token permissions the final check expects, per path.
function expectedTokenAccess({ node, storage }) {
  return [
    { path: '/vms', privilege: 'VM.Clone' },
    { path: `/nodes/${node}`, privilege: 'Sys.Modify' },
    { path: `/storage/${storage}`, privilege: 'Datastore.AllocateSpace' },
  ];
}

module.exports = { ROLES, OPTIONAL_PRIVILEGES, BUILTIN_ROLE, ADMIN_NEEDS, resolveRole, aclPlan, expectedTokenAccess };
