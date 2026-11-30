// Builds the shell commands labber sends to the OpenWrt gateway, and the
// helpers that run them and decode their output. Every value that ends up in
// a command is validated by its caller AND single-quoted here, so nothing a
// lab file or form contains can break out of its argument.
//
// ubus is OpenWrt's system bus; `ubus call <object> <method> '<json>'`
// prints JSON, which is why labber uses it (over SSH) instead of scraping
// human-readable command output.
const ssh = require('./ssh-connection');

const UBUS_NAME_RE = /^[a-zA-Z0-9_.-]+$/;

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function ubusCommand(object, method, args = {}) {
  if (!UBUS_NAME_RE.test(object) || !UBUS_NAME_RE.test(method)) throw new Error(`invalid ubus call ${object} ${method}`);
  return `ubus call ${object} ${method} ${shellQuote(JSON.stringify(args))}`;
}

// Runs a command and throws (naming it) unless it exits 0.
async function run(target, command, options) {
  const result = await ssh.exec(target, command, options);
  if (result.code !== 0) {
    const why = (result.stderr || result.stdout).trim().split('\n').slice(-3).join(' | ') || `exit code ${result.code}`;
    throw new Error(`gateway command failed (${command.split(' ').slice(0, 3).join(' ')}): ${why}`);
  }
  return result.stdout;
}

async function call(target, object, method, args) {
  const stdout = await run(target, ubusCommand(object, method, args));
  try {
    return stdout.trim() ? JSON.parse(stdout) : {};
  } catch (err) {
    throw new Error(`gateway: ubus ${object} ${method} did not return JSON: ${stdout.slice(0, 120)}`);
  }
}

// /tmp/dhcp.leases, one lease per line: "<expiry epoch> <mac> <ip> <hostname> <client id>".
// Parsed directly rather than via luci-rpc so it works without LuCI installed.
function parseLeases(text) {
  const leases = [];
  for (const line of String(text || '').split('\n')) {
    const [expiry, mac, ip, hostname] = line.trim().split(/\s+/);
    if (!mac || !ip || !/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(mac)) continue;
    const expires = Number(expiry);
    leases.push({ mac: mac.toLowerCase(), ip, hostname: hostname && hostname !== '*' ? hostname : '', expiresAt: expires > 0 ? new Date(expires * 1000).toISOString() : null });
  }
  return leases;
}

async function readLeases(target) {
  return parseLeases(await run(target, 'cat /tmp/dhcp.leases 2>/dev/null || true'));
}

module.exports = { shellQuote, ubusCommand, run, call, parseLeases, readLeases };
