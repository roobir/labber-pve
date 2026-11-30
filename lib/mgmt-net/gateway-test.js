// "Test" for the deployed gateway, run over the pinned SSH connection: is it
// the box labber configured, is it still safe towards upstream, is DHCP up.
// Used by the Settings button, by deploy (before declaring it ready -- a
// failure there drops the upstream link again) and by the health poller.
const ubus = require('./ubus');

const SAFETY_PROBE = [
  'echo',
  '"proto=$(uci -q get network.wan.proto)"',
  '"wanignore=$(uci -q get dhcp.wan.ignore)"',
  '"nodhcp=$(uci show firewall | grep -c labber-no-dhcp-on-wan)"',
  '"forwarding=$(uci show firewall | grep -c =forwarding)"',
  '"dnsmasq=$(pidof dnsmasq >/dev/null && echo up || echo down)"',
  '"leases=$(wc -l < /tmp/dhcp.leases 2>/dev/null || echo 0)"',
  '"outnat=$(uci show firewall | grep -c \'^firewall.lbr_out_snat=\')"',
].join(' ');

function parseProbe(text) {
  return Object.fromEntries(String(text).trim().split(/\s+/).map((pair) => pair.split('=')));
}

// -> { ok, checks: [{ name, ok, detail }], board }
async function run(target) {
  const checks = [];
  let board = null;
  try {
    board = await ubus.call(target, 'system', 'board');
    checks.push({ name: 'SSH with the pinned host key', ok: true, detail: `${board.hostname || '?'} -- ${board.release?.description || board.model || 'OpenWrt'}` });
  } catch (err) {
    checks.push({ name: 'SSH with the pinned host key', ok: false, detail: err.message });
    return { ok: false, checks, board };
  }
  const probe = parseProbe(await ubus.run(target, SAFETY_PROBE));
  checks.push({ name: 'upstream side is static (no DHCP client)', ok: probe.proto === 'static', detail: `network.wan.proto=${probe.proto || '(unset)'}` });
  checks.push({ name: 'no DHCP served on upstream', ok: probe.wanignore === '1', detail: `dhcp.wan.ignore=${probe.wanignore || '(unset)'}` });
  checks.push({ name: 'DHCP blocked towards upstream (firewall)', ok: probe.nodhcp === '1', detail: `labber-no-dhcp-on-wan rules: ${probe.nodhcp}` });
  checks.push({ name: 'no blanket lab -> upstream forwarding', ok: probe.forwarding === '0', detail: `forwarding sections: ${probe.forwarding}` });
  checks.push({ name: 'outbound NAT for lab nodes', ok: true, detail: probe.outnat === '1' ? 'on (only to the allow-list in Settings)' : 'off' });
  checks.push({ name: 'DHCP server running (lab side)', ok: probe.dnsmasq === 'up', detail: `dnsmasq ${probe.dnsmasq}, ${probe.leases} lease(s)` });
  return { ok: checks.every((c) => c.ok), checks, board };
}

module.exports = { run, parseProbe };
