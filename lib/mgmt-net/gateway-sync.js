// Pushes labber's reservations and port forwards to the gateway, and the
// LAN/DHCP range when it changes. One sync at a time (async lock), each one:
//   1. reads the gateway's current lbr_ sections (uci show)
//   2. computes the smallest uci batch that makes them match (openwrt-config)
//   3. applies it; if the batch fails, `uci revert` drops the staged changes
//      so the gateway is left exactly as it was
//   4. commits, reloads only the services whose config changed
//   5. reads back and fails loudly if anything still differs
//   6. counts the forwards fw4 actually loaded into nftables -- fw4 skips a
//      section it dislikes without failing the reload, so a matching uci
//      config alone does not prove the forwards work
// Only lbr_ sections and the LAN range options are ever written: the
// gateway's upstream side and its first-boot firewall rules stay untouched,
// so a sync can never cut labber's own SSH path.
const { withLock } = require('../async-lock');
const mgmtSettings = require('./settings');
const reservations = require('./reservations');
const config = require('./openwrt-config');
const ubus = require('./ubus');
const ssh = require('./ssh-connection');
const { netmaskOf } = require('./addressing');
const events = require('./events');

const LOCK = 'mgmt-gateway-sync';

function requireReady() {
  const state = mgmtSettings.readiness();
  if (!state.ready) throw Object.assign(new Error(state.reason), { status: 409 });
  return { settings: state.settings, target: { host: state.settings.upstream.ip, hostKey: state.gateway.hostKey } };
}

async function readOwned(target) {
  return config.parseUciShow(await ubus.run(target, 'uci show dhcp; uci show firewall'));
}

async function applyBatch(target, batch) {
  const result = await ssh.exec(target, 'uci batch', { stdin: batch });
  if (result.code !== 0 || /uci: /i.test(result.stderr + result.stdout)) {
    await ubus.run(target, 'uci revert dhcp; uci revert firewall').catch(() => {});
    throw new Error(`gateway rejected the change and it was reverted: ${(result.stderr || result.stdout).trim().slice(0, 200)}`);
  }
}

async function syncNow(reason) {
  const { settings, target } = requireReady();
  const desired = config.desiredSections(reservations.list(), settings);
  const diff = config.diffBatch(await readOwned(target), desired);
  if (!diff.batch) return { changed: false };

  await applyBatch(target, diff.batch);
  const touched = [...diff.added, ...diff.removed, ...diff.changed];
  const dhcpTouched = touched.some((k) => k.startsWith('dhcp.'));
  const firewallTouched = touched.some((k) => k.startsWith('firewall.'));
  const steps = [dhcpTouched && 'uci commit dhcp', firewallTouched && 'uci commit firewall',
    dhcpTouched && '/etc/init.d/dnsmasq reload', firewallTouched && '/etc/init.d/firewall reload'].filter(Boolean);
  await ubus.run(target, steps.join(' && '), { timeoutMs: 60000 });

  const after = config.diffBatch(await readOwned(target), desired);
  if (after.batch) {
    events.record('sync.mismatch', 'the gateway does not match labber after a sync -- check Events and run "sync now" again', { level: 'error', detail: { pending: after.added.length + after.changed.length + after.removed.length } });
    throw new Error('the gateway still differs from labber after the sync');
  }
  await checkFirewallLoaded(target, desired);
  events.record('sync.applied', `gateway updated (${reason}): ${diff.added.length} added, ${diff.changed.length} changed, ${diff.removed.length} removed`, {
    detail: { added: diff.added, changed: diff.changed, removed: diff.removed },
  });
  return { changed: true, added: diff.added, modified: diff.changed, removed: diff.removed };
}

// fw4 names each nftables rule after its uci section ("!fw4: lbr-...").
const LOADED_PROBE = [
  'echo',
  `"dnat=$(nft list chain inet fw4 dstnat_wan 2>/dev/null | grep -c '!fw4: lbr-')"`,
  `"snat=$(nft list chain inet fw4 srcnat_wan 2>/dev/null | grep -c '!fw4: lbr-outbound-snat')"`,
  `"out=$(nft list chain inet fw4 forward_lan 2>/dev/null | grep -c '!fw4: lbr-outbound')"`,
].join(' ');

async function checkFirewallLoaded(target, desired) {
  const loaded = Object.fromEntries((await ubus.run(target, LOADED_PROBE)).trim().split(/\s+/).map((p) => p.split('=')).map(([k, v]) => [k, Number(v) || 0]));
  const forwards = Object.keys(desired).filter((key) => key.startsWith('firewall.lbr_f_')).length;
  if (loaded.dnat !== forwards) {
    events.record('sync.forwards-not-loaded', `the gateway firewall loaded ${loaded.dnat} of ${forwards} port forward(s) -- run diagnostics and check the firewall log`, { level: 'error' });
  }
  const outbound = desired['firewall.lbr_out_snat'] ? 1 : 0;
  if (Math.min(loaded.snat, 1) !== outbound || Math.min(loaded.out, 1) !== outbound) {
    events.record('sync.outbound-mismatch', `outbound NAT should be ${outbound ? 'on' : 'off'} but the gateway firewall has snat=${loaded.snat} allow=${loaded.out} -- run diagnostics`, { level: 'error' });
  }
  return loaded;
}

function sync(reason = 'manual') {
  return withLock(LOCK, () => syncNow(reason));
}

// LAN side only: subnet mask (grow only, enforced by settings.save), dynamic
// range and lease time. The gateway's own lab IP never changes here.
function applyLan(reason = 'settings changed') {
  return withLock(LOCK, async () => {
    const { settings, target } = requireReady();
    const { lab } = settings;
    const { outbound } = settings;
    const dns = outbound.enabled && outbound.dns.length ? [`add_list dhcp.lan.dhcp_option='6,${outbound.dns.join(',')}'`] : [];
    await ubus.run(target, 'uci -q delete dhcp.lan.dhcp_option; true'); // DNS option rebuilt below (or left off)
    const batch = [
      `set network.lan.netmask='${netmaskOf(lab.prefix)}'`,
      `set dhcp.lan.start='${lab.dhcpStart}'`,
      `set dhcp.lan.limit='${lab.dhcpLimit}'`,
      `set dhcp.lan.leasetime='${lab.leaseTime}'`,
      ...dns,
    ].join('\n');
    await applyBatch(target, `${batch}\n`);
    await ubus.run(target, 'uci commit network && uci commit dhcp && /etc/init.d/network reload && /etc/init.d/dnsmasq reload', { timeoutMs: 60000 });
    events.record('lan.applied', `gateway LAN updated (${reason}): /${lab.prefix}, dynamic ${lab.dhcpStart}+${lab.dhcpLimit}, lease ${lab.leaseTime}, DNS for lab nodes ${dns.length ? outbound.dns.join(', ') : 'none'}`);
  });
}

// Forgets one dynamic lease (dnsmasq has no "release" command): stop dnsmasq,
// drop the MAC's line from the lease file, start it again. The device keeps
// using its address until it renews; a reserved MAC gets its reservation back.
function releaseLease(mac) {
  const normalized = String(mac || '').toLowerCase();
  if (!config.MAC_RE.test(normalized)) throw Object.assign(new Error('MAC must look like aa:bb:cc:dd:ee:ff'), { status: 400 });
  return withLock(LOCK, async () => {
    const { target } = requireReady();
    await ubus.run(target, `/etc/init.d/dnsmasq stop; sed -i '/ ${normalized} /d' /tmp/dhcp.leases; /etc/init.d/dnsmasq start`, { timeoutMs: 60000 });
    events.record('lease.released', `lease for ${normalized} released on the gateway`, { level: 'warn' });
  });
}

module.exports = { sync, applyLan, releaseLease, requireReady };
