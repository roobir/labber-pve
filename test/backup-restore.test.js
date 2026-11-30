// Restore from the backup repository, end to end against the GitHub and
// Forgejo fakes: back up, damage the local data, then list / dry-run /
// restore. Additive by default; overwrite saves what it replaces; deploy
// state only with its VMs present; reservations merged; secrets never.
const { freshLabsDir } = require('./helpers');

const dir = freshLabsDir();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createFakeGitHub } = require('./fake-github');
const { createFakeForgejo } = require('./fake-forgejo');
const settings = require('../lib/backup/settings');
const backup = require('../lib/backup/run');
const restore = require('../lib/backup/restore');

const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
const read = (rel) => fs.readFileSync(path.join(dir, rel), 'utf-8');
const LAB_A = 'nodes:\n  n1: { kind: f5_bigip_ve }\n';
const LAB_B = 'nodes:\n  n1: { kind: fortios }\n';

async function finished() {
  for (let i = 0; i < 200 && restore.currentJob().status === 'running'; i++) await new Promise((r) => setTimeout(r, 10));
  return restore.currentJob();
}

for (const [server, create] of [['GitHub', createFakeGitHub], ['Forgejo', createFakeForgejo]]) {
  test(`restore from ${server}: list, dry run, additive restore, then overwrite`, async () => {
    const fake = create();
    const repoUrl = await fake.listen();
    write('lab-a.lab.yml', LAB_A);
    write('lab-b.lab.yml', LAB_B);
    write('.runbooks/my-rb/1.0.yml', 'title: x\n');
    write('.runbooks/my-rb/1.0.meta.json', '{"status":"draft"}');
    write('.state/lab-a.lab.yml.json', JSON.stringify({ nodes: { n1: { vmid: 9100, kind: 'f5_bigip_ve' } }, bridges: {} }));
    write('.config/mgmt-reservations.json', JSON.stringify({ entries: { 'lab-a/n1/net0': { key: 'lab-a/n1/net0', lab: 'lab-a', node: 'n1', iface: 'net0', mac: 'bc:24:11:00:00:01', ip: '10.99.0.10', hostname: 'lab-a-n1', active: true } } }));
    settings.save({ repoUrl, token: 'good-token', branch: 'main', folder: 'labber', serverType: server === 'GitHub' ? 'github' : 'forgejo' });
    const last = await backup.run({ trigger: 'manual', user: 'nico' });
    assert.ok(last.ok, last.error);

    // Damage: a lab and a runbook lost, another lab edited, state and reservations gone.
    fs.rmSync(path.join(dir, 'lab-a.lab.yml'));
    fs.rmSync(path.join(dir, '.runbooks'), { recursive: true });
    write('lab-b.lab.yml', `${LAB_B}# edited after the backup\n`);
    fs.rmSync(path.join(dir, '.state', 'lab-a.lab.yml.json'));
    fs.rmSync(path.join(dir, '.config', 'mgmt-reservations.json'));

    const { backups } = await restore.commits();
    assert.ok(backups.length >= 1);
    const commit = backups[0].sha;
    const planned = await restore.dryRun({ commit });
    const status = Object.fromEntries(planned.items.map((i) => [i.path, i.status]));
    assert.equal(status['labs/lab-a.lab.yml'], 'new');
    assert.equal(status['labs/lab-b.lab.yml'], 'differs');
    assert.equal(status['runbooks/my-rb/1.0.yml'], 'new');
    assert.equal(status['state/lab-a.lab.yml.json'], 'check');
    assert.equal(status['mgmt-net/reservations.json'], 'merge');
    assert.equal(status['settings/backup.json'], 'skip');
    assert.equal(status['settings/users.json'], 'manual');
    assert.equal(read('lab-b.lab.yml').includes('edited'), true, 'a dry run writes nothing');

    restore.start({ commit, overwrite: false, user: 'nico' });
    const job = await finished();
    assert.equal(job.status, 'ok', job.error || job.log.join('\n'));
    assert.equal(read('lab-a.lab.yml'), LAB_A, 'missing lab restored');
    assert.equal(read('.runbooks/my-rb/1.0.yml'), 'title: x\n');
    assert.ok(read('lab-b.lab.yml').includes('edited'), 'an edited lab is kept without overwrite');
    assert.equal(fs.existsSync(path.join(dir, '.state', 'lab-a.lab.yml.json')), false, 'no Proxmox to prove the VMs exist -> no state');
    assert.ok(job.results.some((r) => r.path === 'state/lab-a.lab.yml.json' && r.outcome === 'manual'));
    const entries = JSON.parse(read('.config/mgmt-reservations.json')).entries;
    assert.equal(entries['lab-a/n1/net0'].ip, '10.99.0.10');
    assert.equal(entries['lab-a/n1/net0'].active, false, 'parked: its lab is not deployed here');

    restore.start({ commit, overwrite: true, user: 'nico' });
    const again = await finished();
    assert.equal(again.status, 'ok', again.log.join('\n'));
    assert.equal(read('lab-b.lab.yml'), LAB_B, 'overwrite replaces it');
    const saved = again.log.find((l) => l.startsWith('replaced files were saved first under '));
    assert.ok(saved, 'says where the previous copy went');
    assert.ok(fs.readFileSync(path.join(saved.replace('replaced files were saved first under ', ''), 'lab-b.lab.yml'), 'utf-8').includes('edited'));
    fake.server.close();
  });
}

test('a tampered backup cannot write outside labber folders', () => {
  const { plan } = require('../lib/backup/restore-plan');
  const planned = plan({ 'labs/../../etc/passwd.lab.yml': 'x', 'runbooks/../x/1.0.yml': 'x', 'labs/evil.lab.yml': 'not: [valid' });
  assert.ok(planned.items.every((i) => i.status === 'skip'));
});

test('deploy state is restored only when every VM exists under the name labber gave it', async () => {
  const pve = require('../lib/proxmox-client');
  const { checkState } = require('../lib/backup/restore-state');
  write('lab-c.lab.yml', LAB_A);
  const state = { nodes: { n1: { vmid: 9100 }, n2: { vmid: 9101 } } };
  pve.getVmConfig = async (vmid) => ({ name: vmid === 9100 ? 'labber-pve-lab-c-n1' : 'labber-pve-lab-c-n2' });
  assert.equal(await checkState('lab-c.lab.yml', state), null);
  pve.getVmConfig = async (vmid) => ({ name: vmid === 9100 ? 'labber-pve-lab-c-n1' : 'someone-elses-vm' });
  assert.match(await checkState('lab-c.lab.yml', state), /VM 9101 is "someone-elses-vm"/);
  pve.getVmConfig = async () => { throw new Error('Configuration file does not exist'); };
  assert.match(await checkState('lab-c.lab.yml', state), /VM 9100 \(n1\) is not on this Proxmox/);
  assert.match(await checkState('lab-zzz.lab.yml', state), /lab file lab-zzz.lab.yml is not here/);
});
