// Deploy / destroy of the labber gateway, as background jobs the Settings
// panel follows. Deploy order, chosen so the office network is never exposed
// to a half-configured box:
//   1. validate settings + Proxmox preflight (template, VMID, bridges)
//   2. create the isolated lab bridge if missing (no physical ports)
//   3. full-clone the OpenWrt template; net1 (upstream) LINK DOWN
//   4. boot; run labber-gateway-first-boot over the serial console, which
//      proves the upstream side is safe and pins the SSH host key
//   5. only then raise the upstream link
//   6. SSH self-test; if any check fails the link is dropped again
//   7. push every reservation / port forward labber holds
const crypto = require('crypto');
const pve = require('../proxmox-client');
const net = require('../network-manager');
const runs = require('../runbooks/runs');
const mgmtSettings = require('./settings');
const schema = require('./settings-schema');
const keys = require('./keys');
const vm = require('./gateway-vm');
const runbookDeps = require('./gateway-runbook-deps');
const gatewayTest = require('./gateway-test');
const gatewaySync = require('./gateway-sync');
const reservations = require('./reservations');
const ssh = require('./ssh-connection');
const jobs = require('./jobs');

const RUNBOOK = 'labber-gateway-first-boot';
const LOCK = 'mgmt-gateway-lifecycle';
async function testUntilReady(target, progress) {
  for (let attempt = 1; attempt <= 12; attempt++) {
    const result = await gatewayTest.run(target).catch((err) => ({ ok: false, checks: [{ name: 'SSH', ok: false, detail: err.message }] }));
    if (result.ok) return result;
    const failed = result.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`).join('; ');
    if (attempt === 12) throw new Error(`self-test failed: ${failed}`);
    progress(`  self-test not passing yet (${failed}) -- retrying in 10s`);
    await new Promise((resolve) => setTimeout(resolve, 10000));
  }
  throw new Error('self-test did not run');
}

async function runFirstBoot(settings, vmid, rootPassword, user, progress) {
  const run = runs.start({
    name: RUNBOOK,
    user: `${user} (gateway deploy)`,
    deps: runbookDeps.build(vmid),
    inputs: {
      target: { lab: runbookDeps.GATEWAY_LAB, node: runbookDeps.GATEWAY_NODE },
      root_password: rootPassword,
      up_ip: settings.upstream.ip, up_prefix: settings.upstream.prefix, up_gateway: settings.upstream.gateway,
      lab_ip: settings.lab.ip, lab_prefix: settings.lab.prefix,
      dhcp_start: settings.lab.dhcpStart, dhcp_limit: settings.lab.dhcpLimit, lease_time: settings.lab.leaseTime,
      labber_src: settings.labberSources.join(' '),
      labber_pubkey: keys.loadOrCreate().publicKey,
      pin_host_key: 'yes',
    },
  });
  progress(`running ${RUNBOOK} on the serial console (run ${run.id.slice(0, 8)} -- watch it live in the Runs window)`);
  const result = await runs.finished(run.id);
  if (result.state !== 'ok') throw new Error(`${RUNBOOK} ${result.state}: ${result.error || 'see the run log'} -- the upstream link stays down`);
}

async function deployWork(user, progress) {
  const settings = mgmtSettings.get();
  if (!settings.enabled) throw new Error('switch the lab management network on in Settings first');
  const errors = schema.validate(settings);
  if (errors.length) throw new Error(errors.join('; '));
  if (mgmtSettings.getGateway()) throw new Error('a gateway is already deployed -- destroy it first to redeploy');

  progress('preflight: template, VMID, bridges...');
  const check = await vm.preflight(settings);
  if (check.errors.length) throw new Error(check.errors.join('; '));
  if (check.createLabBridge) {
    progress(`creating isolated lab bridge ${settings.lab.bridge} (no physical ports)...`);
    await net.createNamedBridge(settings.lab.bridge, 'labber-pve:mgmt-lab-network');
  }
  const rootPassword = crypto.randomBytes(18).toString('base64url');
  const vmid = await vm.create(settings, check.profile, progress);
  mgmtSettings.setGateway({ vmid, hostKey: null, rootPassword, phase: 'configuring', deployedAt: new Date().toISOString(), deployedBy: user });
  progress(`starting gateway VM ${vmid}...`);
  await pve.startVm(vmid);
  await runFirstBoot(settings, vmid, rootPassword, user, progress);

  const record = mgmtSettings.getGateway();
  if (!record || !record.hostKey) throw new Error('the first-boot runbook finished without pinning a host key -- the upstream link stays down');
  if (!(await vm.upstreamLinkIsDown(vmid))) throw new Error(`net1 on VM ${vmid} is not link-down as expected -- stopping before touching the upstream network`);
  progress(`console checks passed; raising the upstream link on ${settings.upstream.bridge}...`);
  await vm.setUpstreamLink(vmid, true);
  const target = { host: settings.upstream.ip, hostKey: record.hostKey };
  try {
    const result = await testUntilReady(target, progress);
    result.checks.forEach((c) => progress(`  ok: ${c.name} (${c.detail})`));
  } catch (err) {
    progress('self-test failed -- dropping the upstream link again', 'error');
    await vm.setUpstreamLink(vmid, false);
    throw err;
  }
  mgmtSettings.setGateway({ ...mgmtSettings.getGateway(), phase: 'ready', readyAt: new Date().toISOString() });
  const synced = await gatewaySync.sync('gateway deployed');
  progress(synced.changed ? `pushed ${synced.added.length} reservation/forward section(s)` : 'no reservations to push yet');
}

async function destroyWork(user, progress, { force }) {
  const record = mgmtSettings.getGateway();
  if (!record) throw new Error('no gateway is deployed');
  const inUse = reservations.list().filter((r) => r.active && !r.manual);
  if (inUse.length && !force) {
    throw new Error(`${inUse.length} deployed lab node(s) use the managed network (${inUse.slice(0, 3).map((r) => r.key).join(', ')}...) -- destroy those labs first`);
  }
  ssh.close();
  await vm.setUpstreamLink(record.vmid, false).then(() => progress('upstream link dropped')).catch((err) => progress(`could not drop the upstream link first: ${err.message}`, 'warn'));
  try {
    await vm.destroy(record.vmid, progress);
  } catch (err) {
    if (!/does not exist/i.test(err.message)) throw err;
    progress(`gateway VM ${record.vmid} no longer exists in Proxmox -- clearing labber's record of it`, 'warn');
  }
  mgmtSettings.setGateway(null);
  progress('gateway removed; labber keeps every reservation and pushes them to the next gateway');
}

const deploy = (user) => jobs.start('gateway', { action: 'gateway deploy', user, lock: LOCK }, (progress) => deployWork(user, progress));
const destroy = (user, options = {}) => jobs.start('gateway', { action: 'gateway destroy', user, lock: LOCK }, (progress) => destroyWork(user, progress, options));
const currentJob = () => jobs.get('gateway');

module.exports = { deploy, destroy, currentJob, RUNBOOK };
