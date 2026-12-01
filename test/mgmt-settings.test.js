// Settings -> Lab management network: validation rules and the locks that
// stop a live edit from cutting labber off from a deployed gateway.
const { freshLabsDir } = require('./helpers');

freshLabsDir();
const test = require('node:test');
const assert = require('node:assert/strict');
const schema = require('../lib/mgmt-net/settings-schema');
const mgmtSettings = require('../lib/mgmt-net/settings');

const good = () => ({
  enabled: true,
  upstream: { bridge: 'vmbr0', ip: '10.20.30.250', prefix: 24, gateway: '10.20.30.1' },
  lab: { bridge: 'vmbr9999', ip: '10.99.0.1', prefix: 20 },
  labberSources: ['192.168.20.0/24'],
});

test('a complete setup validates', () => {
  assert.deepEqual(schema.validate(good()), []);
});

test('overlapping lab and upstream subnets are refused', () => {
  const s = good();
  s.lab.ip = '10.20.30.1';
  s.lab.prefix = 24;
  assert.match(schema.validate(s).join(';'), /overlaps the upstream subnet/);
});

test('same bridge for both sides is refused', () => {
  const s = good();
  s.lab.bridge = 'vmbr0';
  assert.match(schema.validate(s).join(';'), /must be different bridges/);
});

test('ranges must fit, must not overlap each other or the gateway IP', () => {
  const s = good();
  s.lab = { ...s.lab, reservedStart: 1, reservedLimit: 5 };
  assert.match(schema.validate(s).join(';'), /start must be 2 or more/);
  s.lab = { ...good().lab, dhcpStart: 100, dhcpLimit: 50 };
  assert.match(schema.validate(s).join(';'), /overlap/);
  s.lab = { ...good().lab, prefix: 24 };
  assert.match(schema.validate(s).join(';'), /does not fit in a \/24/);
});

test('port forwards need allowed sources and offsets below 10000', () => {
  const s = good();
  s.forwards = { enabled: true, services: [22, 443, 80], allowedSources: [] };
  assert.match(schema.validate(s).join(';'), /at least one allowed source/);
  s.forwards.allowedSources = ['192.168.20.0/24'];
  s.forwards.services = [8443];
  assert.match(schema.validate(s).join(';'), /support only 22, 80, 443/);
  s.forwards.services = [22];
  s.lab = { ...s.lab, prefix: 16, reservedStart: 10, reservedLimit: 12000, dhcpStart: 20000, dhcpLimit: 100 };
  assert.match(schema.validate(s).join(';'), /offset 9999 or below/);
});

test('outbound NAT needs destinations, and DNS servers must be reachable through them', () => {
  const s = good();
  s.outbound = { enabled: true, destinations: [], dns: [] };
  assert.match(schema.validate(s).join(';'), /at least one destination/);
  s.outbound = { enabled: true, destinations: ['192.168.10.0/24'], dns: ['1.1.1.1'] };
  assert.match(schema.validate(s).join(';'), /1\.1\.1\.1 is not inside any outbound destination/);
  s.outbound = { enabled: true, destinations: ['192.168.10.0/24', '1.1.1.1/32'], dns: ['1.1.1.1'] };
  assert.deepEqual(schema.validate(s), []);
});

test('labber sources are required (only they may SSH to the gateway)', () => {
  const s = good();
  s.labberSources = [];
  assert.match(schema.validate(s).join(';'), /at least one network labber-pve connects from/);
});

test('while a gateway is deployed, its baked-in fields are locked; ranges and growth are not', () => {
  mgmtSettings.save(good());
  mgmtSettings.setGateway({ vmid: 8999, hostKey: 'ssh-ed25519 AAAA' });
  assert.throws(() => mgmtSettings.save({ upstream: { ...good().upstream, ip: '10.20.30.251' } }), /destroy and redeploy the gateway to change: upstream ip/);
  assert.throws(() => mgmtSettings.save({ lab: { ...good().lab, prefix: 21 } }), /can grow while deployed, not shrink/);
  const { lanChanged, settings } = mgmtSettings.save({ lab: { ...good().lab, prefix: 19, dhcpLimit: 3000 } });
  assert.equal(lanChanged, true);
  assert.equal(settings.lab.prefix, 19);
  mgmtSettings.setGateway(null);
});

test('the wizard first-link default is on unless switched off, and survives a save', () => {
  assert.equal(schema.withDefaults({}).wizardFirstLinkManaged, true);
  assert.equal(schema.withDefaults({ wizardFirstLinkManaged: false }).wizardFirstLinkManaged, false);
  assert.equal(mgmtSettings.save({ wizardFirstLinkManaged: false }).settings.wizardFirstLinkManaged, false);
  assert.equal(mgmtSettings.get().wizardFirstLinkManaged, false);
  assert.equal(mgmtSettings.save({ wizardFirstLinkManaged: true }).settings.wizardFirstLinkManaged, true);
});

test('readiness explains what is missing', () => {
  mgmtSettings.save({ ...good(), enabled: false });
  assert.match(mgmtSettings.readiness().reason, /switched off/);
  mgmtSettings.save(good());
  assert.match(mgmtSettings.readiness().reason, /not deployed yet/);
});
