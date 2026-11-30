// Read-only diagnostics for Settings -> Lab mgmt network -> "diagnostics":
// a fixed list of view-only commands run on the gateway over labber's pinned
// SSH connection, so problems (a forward that refuses, a lease that never
// arrives) can be seen without a shell on the gateway -- it only accepts
// labber's key and its console password is never shown. Nothing here takes
// input from the request, and nothing changes the gateway.
const ssh = require('./ssh-connection');

const SECTIONS = [
  ['labber port forwards (uci)', "uci show firewall | grep '^firewall\\.lbr_' || echo '(none)'"],
  ['labber DHCP reservations (uci)', "uci show dhcp | grep '^dhcp\\.lbr_' || echo '(none)'"],
  ['active port-forward rules (nftables dstnat)', 'nft list chain inet fw4 dstnat_wan 2>/dev/null || nft list chain inet fw4 dstnat 2>&1'],
  ['firewall rules for wan input', 'nft list chain inet fw4 input_wan 2>&1'],
  ['addresses', 'ip -4 -br addr'],
  ['routes', 'ip -4 route'],
  ['DHCP leases', "cat /tmp/dhcp.leases 2>/dev/null || echo '(none)'"],
  ['recent log', 'logread 2>/dev/null | tail -n 40'],
];

// -> [{ title, output }] -- each command's own failure is shown, not thrown.
async function run(target) {
  const results = [];
  for (const [title, command] of SECTIONS) {
    try {
      const { stdout, stderr, code } = await ssh.exec(target, command, { timeoutMs: 20000 });
      results.push({ title, output: `${stdout}${stderr}`.trim() || `(no output, exit ${code})` });
    } catch (err) {
      results.push({ title, output: `failed: ${err.message}` });
    }
  }
  return results;
}

module.exports = { run };
