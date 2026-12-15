// In-process RADIUS server for tests. It decodes the PAP password the same
// way a real server does and answers like FreeRADIUS 3.2.5+ (Message-
// Authenticator on every reply). `users` maps name -> { password, reply: [[type, value]] }.
// Options: secret, omitMessageAuthenticator, silent (never answers).
const crypto = require('crypto');
const dgram = require('dgram');

const md5 = (...parts) => crypto.createHash('md5').update(Buffer.concat(parts)).digest();

function readAttributes(packet) {
  const out = [];
  for (let at = 20; at < packet.readUInt16BE(2); at += packet[at + 1]) out.push([packet[at], packet.subarray(at + 2, at + packet[at + 1])]);
  return out;
}

function revealPassword(hidden, secret, authenticator) {
  const out = Buffer.alloc(hidden.length);
  let previous = authenticator;
  for (let offset = 0; offset < hidden.length; offset += 16) {
    const key = md5(Buffer.from(secret), previous);
    for (let i = 0; i < 16; i += 1) out[offset + i] = hidden[offset + i] ^ key[i];
    previous = hidden.subarray(offset, offset + 16);
  }
  return out.toString('utf8').replace(/\0+$/, '');
}

function reply(request, secret, code, attributes, withMac) {
  const parts = attributes.map(([type, value]) => {
    const data = Buffer.from(String(value));
    return Buffer.concat([Buffer.from([type, data.length + 2]), data]);
  });
  if (withMac) parts.push(Buffer.from([80, 18, ...Buffer.alloc(16)]));
  const packet = Buffer.concat([Buffer.from([code, request[1], 0, 0]), request.subarray(4, 20), ...parts]);
  packet.writeUInt16BE(packet.length, 2);
  if (withMac) crypto.createHmac('md5', secret).update(packet).digest().copy(packet, packet.length - 16);
  md5(packet.subarray(0, 4), request.subarray(4, 20), packet.subarray(20), Buffer.from(secret)).copy(packet, 4);
  return packet;
}

function startFakeRadius({ secret = 'testing123', users = {}, omitMessageAuthenticator = false, silent = false } = {}) {
  const socket = dgram.createSocket('udp4');
  const requests = [];
  socket.on('message', (packet, from) => {
    const attributes = readAttributes(packet);
    const get = (type) => (attributes.find(([t]) => t === type) || [])[1];
    const username = String(get(1) || '');
    const password = get(2) ? revealPassword(get(2), secret, packet.subarray(4, 20)) : '';
    requests.push({ username, password, nasIdentifier: String(get(32) || ''), hasMac: Boolean(get(80)) });
    if (silent) return;
    const user = users[username];
    const ok = user && user.password === password;
    const answer = reply(packet, secret, ok ? 2 : 3, ok ? user.reply || [] : [[18, 'Access denied']], !omitMessageAuthenticator);
    socket.send(answer, from.port, from.address);
  });
  return new Promise((resolve) => socket.bind(0, '127.0.0.1', () => {
    resolve({ server: `127.0.0.1:${socket.address().port}`, requests, close: () => socket.close() });
  }));
}

module.exports = { startFakeRadius };
