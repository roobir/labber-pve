// Pure checkpoint rules: which disks Proxmox can snapshot, checkpoint names,
// cold-start order, and that the snapshot privileges are optional in the
// setup wizard's verify (a setup without them still "works").
const test = require('node:test');
const assert = require('node:assert/strict');
const { diskProblems, vmDisks } = require('../lib/checkpoints/disks');
const { nameProblem, startOrder } = require('../lib/checkpoints/names');
const { permissionGaps } = require('../lib/setup-wizard/verify-expected');

const TYPES = { labber: 'dir', thin: 'lvmthin', thick: 'lvm', tank: 'zfspool', nas: 'nfs' };

test('a linked clone on a directory storage (qcow2 overlay) can be snapshotted', () => {
  assert.deepEqual(diskProblems({ scsi0: 'labber:base-900-disk-0/101/vm-101-disk-0.qcow2,size=60G' }, TYPES), []);
});

test('raw and vmdk files on file storages cannot', () => {
  assert.match(diskProblems({ scsi0: 'labber:101/vm-101-disk-0.raw,size=8G' }, TYPES)[0], /raw file/);
  assert.match(diskProblems({ virtio1: 'nas:101/vm-101-disk-1.vmdk' }, TYPES)[0], /vmdk file/);
});

test('LVM-thin and ZFS can, thick LVM cannot', () => {
  assert.deepEqual(diskProblems({ scsi0: 'thin:vm-101-disk-0', efidisk0: 'tank:vm-101-disk-1,size=1M' }, TYPES), []);
  assert.match(diskProblems({ scsi0: 'thick:vm-101-disk-0' }, TYPES)[0], /cannot take snapshots/);
});

test('CD-ROMs, empty drives and cloud-init drives are not disks', () => {
  const config = { ide2: 'local:iso/a.iso,media=cdrom', ide0: 'none,media=cdrom', ide3: 'labber:vm-101-cloudinit.qcow2', net0: 'virtio,bridge=vmbr0' };
  assert.deepEqual(vmDisks(config), []);
});

test('checkpoint names follow the Proxmox snapshot name rules', () => {
  assert.equal(nameProblem('pre-upgrade_11'), null);
  assert.ok(nameProblem('1st'));
  assert.ok(nameProblem('has space'));
  assert.ok(nameProblem('x'));
  assert.ok(nameProblem('a'.repeat(41)));
  assert.match(nameProblem('current'), /reserved/);
});

test('managers start first: Panorama, FortiManager, and a Gaia node named like an SMS', () => {
  const order = startOrder([['fw1', { kind: 'paloalto_panos' }], ['cp-sms', { kind: 'checkpoint_gaia' }],
    ['gw1', { kind: 'checkpoint_gaia' }], ['pano', { kind: 'paloalto_panorama' }], ['fmg', { kind: 'fortimanager' }]]);
  assert.deepEqual(order.map(([n]) => n), ['cp-sms', 'pano', 'fmg', 'fw1', 'gw1']);
});

test('missing snapshot privileges are reported apart from the ones labber needs', () => {
  const env = { knownPrivileges: ['VM.Allocate', 'VM.Clone', 'VM.Snapshot', 'VM.Snapshot.Rollback'] };
  const expected = { acls: [{ path: '/vms', role: 'LabberVM' }] };
  const perms = { '/vms': { 'VM.Allocate': 1, 'VM.Clone': 1 } };
  assert.deepEqual(permissionGaps(perms, env, expected), []);
  assert.deepEqual(permissionGaps(perms, env, expected, { optional: true }), ['VM.Snapshot, VM.Snapshot.Rollback on /vms (lab checkpoints)']);
});
