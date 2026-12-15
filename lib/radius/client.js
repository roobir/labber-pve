// Sends one Access-Request over UDP and waits for a verified reply, trying
// each configured server in order (primary, then secondary). Retries a server
// once on silence before moving on. A reply that fails verification ends the
// attempt on that server: it means a wrong secret or a forged packet, and
// neither gets better by resending.
const crypto = require('crypto');
const dgram = require('dgram');
const { encodeAccessRequest, decodeReply } = require('./packet');

// "radius.example:1812, 10.0.0.5" -> [{ host, port }]. IPv6 in brackets: [fd00::5]:1812.
function parseServers(text) {
  return String(text || '').split(',').map((item) => item.trim()).filter(Boolean).map((item) => {
    const match = /^\[([^\]]+)\](?::(\d+))?$/.exec(item) || /^([^:]+)(?::(\d+))?$/.exec(item);
    if (!match) throw new Error(`RADIUS server "${item}" is not host or host:port`);
    const port = match[2] ? Number(match[2]) : 1812;
    if (!(port > 0 && port < 65536)) throw new Error(`RADIUS server "${item}" has an invalid port`);
    return { host: match[1], port };
  });
}

function askOne({ host, port }, { secret, attributes, timeoutMs, retries }) {
  const id = crypto.randomInt(256);
  const { packet, requestAuth } = encodeAccessRequest({ id, secret, attributes });
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket(host.includes(':') ? 'udp6' : 'udp4');
    let attempts = 0;
    let timer;
    let done = false;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.close();
      fn(value);
    };
    const attempt = () => {
      attempts += 1;
      socket.send(packet, port, host, (error) => { if (error) finish(reject, error); });
      timer = setTimeout(() => (attempts > retries ? finish(reject, new Error(`no reply from ${host}:${port} (is it up, is labber added there as a device, and is the shared secret right? RADIUS servers drop packets with a wrong secret)`)) : attempt()), timeoutMs);
    };
    socket.on('message', (message, from) => {
      if (message.length < 20 || message[1] !== id || from.port !== port) return;
      try { finish(resolve, decodeReply(message, secret, requestAuth)); } catch (error) { finish(reject, error); }
    });
    socket.on('error', (error) => finish(reject, error));
    attempt();
  });
}

// Resolves with the first server's verified reply; rejects with every
// server's error when none answered.
async function accessRequest({ servers, secret, attributes, timeoutMs = 3000, retries = 1 }) {
  const targets = parseServers(servers);
  if (!targets.length) throw new Error('no RADIUS server configured');
  if (!secret) throw new Error('no RADIUS shared secret configured');
  const errors = [];
  for (const target of targets) {
    try {
      return { server: `${target.host}:${target.port}`, ...(await askOne(target, { secret, attributes, timeoutMs, retries })) };
    } catch (error) {
      errors.push(`${target.host}:${target.port}: ${error.message}`);
    }
  }
  throw new Error(errors.join('; '));
}

module.exports = { accessRequest, parseServers };
