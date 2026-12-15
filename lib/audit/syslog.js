// Sends every activity-log entry (lib/audit/log.js) on to a syslog server or
// SIEM: UDP, TCP or TLS, as RFC 5424 with the entry as structured data, or as
// one JSON object per line. Same shape as Radish's forwarder, so both land in
// a SIEM the same way. Failures are counted, never thrown: a syslog outage
// must not stop a deploy or a sign-in. Settings (Settings > Activity, admin)
// are saved in LABS_DIR/.config/syslog.json.
const fs = require('fs');
const os = require('os');
const net = require('net');
const tls = require('tls');
const path = require('path');
const dgram = require('dgram');
const { writeFileAtomic, readJsonOrDefault } = require('../atomic-write');

const FILE = path.join(process.env.LABS_DIR || '/labs', '.config', 'syslog.json');
const DEFAULTS = { enabled: false, host: '', port: 514, protocol: 'udp', format: 'rfc5424' };
const FACILITY_LOCAL0 = 16;
const SEVERITY = { ok: 6, started: 6, failed: 4, denied: 4, aborted: 4 };
const quote = (value) => `"${String(value ?? '').replace(/["\\\]]/g, '\\$&')}"`;

function format(entry, as = 'rfc5424', hostname = os.hostname()) {
  if (as === 'json') return JSON.stringify({ app: 'labber-pve', ...entry });
  const fields = { user: entry.user, ip: entry.ip, action: entry.action, target: entry.target, result: entry.result, detail: entry.detail ? JSON.stringify(entry.detail) : '' };
  const data = Object.entries(fields).map(([k, v]) => `${k}=${quote(v)}`).join(' ');
  const priority = FACILITY_LOCAL0 * 8 + (SEVERITY[entry.result] ?? 6);
  return `<${priority}>1 ${entry.time} ${hostname} labber-pve - ${entry.action} [labber@32473 ${data}] ${entry.user} ${entry.action} ${entry.target || ''} ${entry.result}`.trim();
}

let settings = { ...DEFAULTS, ...(readJsonOrDefault(FILE, () => ({})) || {}) };
let stream = null;
const stats = { sent: 0, failed: 0, lastError: '' };
const udp = dgram.createSocket('udp4');
udp.on('error', (err) => { stats.failed += 1; stats.lastError = err.message; });
udp.unref();

function connect() {
  const target = { host: settings.host, port: settings.port };
  const socket = settings.protocol === 'tls' ? tls.connect({ ...target, servername: net.isIP(settings.host) ? undefined : settings.host }) : net.connect(target);
  socket.on('error', (err) => { stats.failed += 1; stats.lastError = err.message; socket.destroy(); stream = null; });
  socket.on('close', () => { stream = null; });
  socket.unref();
  return socket;
}

function forward(entry) {
  if (!settings.enabled || !settings.host) return;
  const line = format(entry, settings.format);
  try {
    if (settings.protocol === 'udp') udp.send(Buffer.from(line), settings.port, settings.host);
    else {
      stream = stream || connect();
      stream.write(`${Buffer.byteLength(line)} ${line}`); // RFC 6587 octet counting
    }
    stats.sent += 1;
  } catch (err) {
    stats.failed += 1;
    stats.lastError = err.message;
  }
}

function save(body) {
  const next = { ...DEFAULTS, ...settings, ...(body || {}) };
  next.enabled = next.enabled === true;
  next.port = Number(next.port);
  next.host = String(next.host || '').trim();
  if (!['udp', 'tcp', 'tls'].includes(next.protocol)) throw new Error('protocol must be udp, tcp or tls');
  if (!['rfc5424', 'json'].includes(next.format)) throw new Error('format must be rfc5424 or json');
  if (!Number.isInteger(next.port) || next.port < 1 || next.port > 65535) throw new Error('port must be 1-65535');
  if (next.enabled && !/^[A-Za-z0-9.:-]{1,253}$/.test(next.host)) throw new Error('host must be a host name or IP address');
  fs.mkdirSync(path.dirname(FILE), { recursive: true, mode: 0o700 });
  writeFileAtomic(FILE, JSON.stringify(next, null, 2), { mode: 0o600 });
  settings = next;
  if (stream) stream.destroy();
  stream = null;
  return view();
}

const view = () => ({ ...settings, stats: { ...stats } });

module.exports = { forward, format, save, view };
