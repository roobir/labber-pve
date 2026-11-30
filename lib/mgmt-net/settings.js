// Stores Settings -> Lab management network (LABS_DIR/.config/mgmt-network.json)
// and the deployed gateway's record (mgmt-gateway.json: VMID, pinned SSH host
// key, when). Same 0600 atomic-write convention as the other settings files.
//
// Once a gateway is deployed, the fields baked into it by its first-boot
// runbook (upstream address, lab bridge, gateway lab IP, VMID) are locked:
// changing them means destroying and redeploying the gateway, never a live
// edit that could cut labber off from it. The DHCP ranges, lease time and a
// larger lab subnet (smaller prefix) can still change while it runs.
const fs = require('fs');
const path = require('path');
const { writeFileAtomic } = require('../atomic-write');
const schema = require('./settings-schema');

const CONFIG_DIR = path.join(process.env.LABS_DIR || '/labs', '.config');
const SETTINGS_PATH = path.join(CONFIG_DIR, 'mgmt-network.json');
const GATEWAY_PATH = path.join(CONFIG_DIR, 'mgmt-gateway.json');

function readJson(file) {
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf-8')); // corrupt file: throw, never silently reset
}

function writeJson(file, value) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  writeFileAtomic(file, JSON.stringify(value, null, 2), { mode: 0o600 });
}

function get() {
  return schema.withDefaults(readJson(SETTINGS_PATH) || {});
}

function getGateway() {
  return readJson(GATEWAY_PATH);
}

function setGateway(record) {
  if (record === null) {
    fs.rmSync(GATEWAY_PATH, { force: true });
    return null;
  }
  writeJson(GATEWAY_PATH, record);
  return record;
}

const LOCKED_WHILE_DEPLOYED = [
  ['upstream', 'bridge'], ['upstream', 'ip'], ['upstream', 'prefix'], ['upstream', 'gateway'],
  ['lab', 'bridge'], ['lab', 'ip'], ['gateway', 'vmid'],
];

function lockedChanges(current, next) {
  const changed = LOCKED_WHILE_DEPLOYED.filter(([group, key]) => String(current[group][key]) !== String(next[group][key]));
  const messages = changed.map(([group, key]) => `${group} ${key}`);
  if (Number(next.lab.prefix) > Number(current.lab.prefix)) messages.push('lab prefix (the lab subnet can grow while deployed, not shrink)');
  return messages;
}

// Normalises numbers/lists from a form post, validates, enforces the locks,
// and saves. -> { settings, lanChanged } where lanChanged means the running
// gateway's LAN/DHCP config (incl. DNS for lab nodes) needs pushing and
// firewallChanged that forwards/outbound NAT need a sync.
function save(input) {
  const current = get();
  const next = schema.withDefaults({ ...current, ...input });
  for (const key of ['vmid', 'cores', 'memory']) next.gateway[key] = Number(next.gateway[key]);
  next.upstream.prefix = Number(next.upstream.prefix);
  for (const key of ['prefix', 'reservedStart', 'reservedLimit', 'dhcpStart', 'dhcpLimit']) next.lab[key] = Number(next.lab[key]);
  next.forwards.services = next.forwards.services.map(Number);
  next.forwards.enabled = !!next.forwards.enabled;
  next.outbound.enabled = !!next.outbound.enabled;
  if (getGateway()) {
    const locked = lockedChanges(current, next);
    if (locked.length) {
      throw Object.assign(new Error(`destroy and redeploy the gateway to change: ${locked.join(', ')}`), { status: 409 });
    }
  }
  const errors = next.enabled || getGateway() ? schema.validate(next) : [];
  if (errors.length) throw Object.assign(new Error(errors.join('; ')), { status: 400, errors });
  const lanKeys = ['prefix', 'reservedStart', 'reservedLimit', 'dhcpStart', 'dhcpLimit', 'leaseTime'];
  const dnsOf = (s) => (s.outbound.enabled ? s.outbound.dns.join(',') : '');
  const lanChanged = lanKeys.some((key) => String(current.lab[key]) !== String(next.lab[key])) || dnsOf(current) !== dnsOf(next);
  const firewallChanged = JSON.stringify([current.forwards, current.outbound]) !== JSON.stringify([next.forwards, next.outbound]);
  writeJson(SETTINGS_PATH, next);
  return { settings: next, lanChanged, firewallChanged };
}

// Ready = switched on, valid, and a gateway is deployed with a pinned key.
function readiness() {
  const settings = get();
  const gateway = getGateway();
  if (!settings.enabled) return { ready: false, reason: 'the lab management network is switched off in Settings' };
  const errors = schema.validate(settings);
  if (errors.length) return { ready: false, reason: `Settings -> Lab management network is incomplete: ${errors[0]}` };
  if (!gateway || !gateway.hostKey) return { ready: false, reason: 'the labber gateway is not deployed yet (Settings -> Lab management network -> deploy)' };
  if (gateway.phase !== 'ready') return { ready: false, reason: `the labber gateway is still being set up (${gateway.phase}) -- wait for its deploy to finish, or destroy and redeploy it` };
  return { ready: true, settings, gateway };
}

module.exports = { get, save, getGateway, setGateway, readiness, SETTINGS_PATH, GATEWAY_PATH };
