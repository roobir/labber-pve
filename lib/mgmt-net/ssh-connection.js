// One persistent SSH connection (ssh2) from labber-pve to the gateway's
// upstream IP. Everything labber does to the gateway goes through it:
// `exec` runs uci/ubus commands, `forwardOut` opens a TCP channel to a lab
// node for web rp, the API relay and runbook HTTP steps (lib/mgmt-net/
// tunnel-agent.js) -- so the labber pod needs no route, VPN or NET_ADMIN.
//
// The host key must match the one pinned at first boot, byte for byte; a
// mismatch is refused and reported as an error event, never accepted.
// Connects lazily on first use and again after a drop; concurrent callers
// share one connect attempt.
const { Client } = require('ssh2');
const keys = require('./keys');
const events = require('./events');

const READY_TIMEOUT_MS = 15000;
const EXEC_TIMEOUT_MS = 30000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
// Always 22 in real use; tests point it at a fake gateway (test/fake-openwrt.js).
const SSH_PORT = Number(process.env.MGMT_GATEWAY_SSH_PORT) || 22;

let current = null; // { client, target, ready: Promise<Client> }

function targetOf({ host, hostKey }) {
  return `${host}|${hostKey}`;
}

function connect({ host, hostKey }) {
  const client = new Client();
  const entry = { client, target: targetOf({ host, hostKey }) };
  entry.ready = new Promise((resolve, reject) => {
    let mismatch = false;
    client.on('ready', () => {
      events.record('ssh.connected', `SSH connected to the gateway at ${host}`);
      resolve(client);
    });
    client.on('error', (err) => {
      const message = mismatch
        ? `the gateway at ${host} presented a different SSH host key than the one pinned at deploy -- refusing to connect (redeploy the gateway if it was rebuilt)`
        : `SSH to the gateway at ${host} failed: ${err.message}`;
      events.record(mismatch ? 'ssh.hostkey-mismatch' : 'ssh.error', message, { level: 'error' });
      reject(new Error(message));
    });
    client.on('close', () => {
      if (current === entry) current = null;
      events.record('ssh.closed', `SSH connection to the gateway at ${host} closed`, { level: 'warn' });
    });
    client.connect({
      host,
      port: SSH_PORT,
      username: 'root',
      privateKey: keys.loadOrCreate().privateKey,
      readyTimeout: READY_TIMEOUT_MS,
      keepaliveInterval: 15000,
      keepaliveCountMax: 3,
      hostVerifier: (presented) => {
        mismatch = !keys.matchesPinned(hostKey, presented);
        return !mismatch;
      },
    });
  });
  entry.ready.catch(() => {
    if (current === entry) current = null;
  });
  return entry;
}

// -> Promise<Client> for `target` ({ host, hostKey }), reusing a live one.
function clientFor(target) {
  if (current && current.target !== targetOf(target)) close();
  if (!current) current = connect(target);
  return current.ready;
}

function close() {
  if (!current) return;
  const { client } = current;
  current = null;
  client.end();
}

// Runs one command. `stdin` (optional) is written then closed, which is how
// `uci batch` receives its script. Resolves { code, stdout, stderr } even on a
// non-zero exit -- callers decide what a failure means for their command.
async function exec(target, command, { stdin, timeoutMs = EXEC_TIMEOUT_MS } = {}) {
  const client = await clientFor(target);
  return new Promise((resolve, reject) => {
    client.exec(command, (err, stream) => {
      if (err) return reject(new Error(`gateway: could not run "${command.split(' ')[0]}": ${err.message}`));
      const out = { stdout: [], stderr: [], size: 0 };
      const timer = setTimeout(() => {
        stream.close();
        reject(new Error(`gateway: "${command.slice(0, 60)}" did not finish within ${timeoutMs / 1000}s`));
      }, timeoutMs);
      const collect = (list) => (chunk) => {
        out.size += chunk.length;
        if (out.size <= MAX_OUTPUT_BYTES) list.push(chunk);
      };
      stream.on('data', collect(out.stdout));
      stream.stderr.on('data', collect(out.stderr));
      stream.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, stdout: Buffer.concat(out.stdout).toString('utf-8'), stderr: Buffer.concat(out.stderr).toString('utf-8') });
      });
      if (stdin !== undefined) stream.end(stdin);
    });
  });
}

// -> Promise<Duplex> carrying a TCP connection from the gateway to ip:port.
async function forwardOut(target, ip, port) {
  const client = await clientFor(target);
  return new Promise((resolve, reject) => {
    client.forwardOut('127.0.0.1', 0, ip, port, (err, stream) => {
      if (err) return reject(new Error(`gateway could not open a tunnel to ${ip}:${port}: ${err.message}`));
      resolve(stream);
    });
  });
}

module.exports = { exec, forwardOut, close };
