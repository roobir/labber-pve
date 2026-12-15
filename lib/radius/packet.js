// RADIUS Access-Request client codec (RFC 2865), for dashboard sign-in
// against Radish or any RADIUS server. Ported from Radish's own
// src/radius/packet.js, trimmed to PAP Access-Request. Blast-RADIUS
// (CVE-2024-3596) hardening both ways: every request carries
// Message-Authenticator, and a reply without a valid one is refused
// (FreeRADIUS 3.2.5+ always sends it on Access-Accept/Reject).
const crypto = require('crypto');

const CODE = { ACCESS_REQUEST: 1, ACCESS_ACCEPT: 2, ACCESS_REJECT: 3, ACCESS_CHALLENGE: 11 };
const ATTR = { 'User-Name': 1, 'User-Password': 2, 'NAS-IP-Address': 4, 'Service-Type': 6, 'Filter-Id': 11, 'Reply-Message': 18, Class: 25, 'NAS-Identifier': 32, 'Calling-Station-Id': 31, 'Message-Authenticator': 80 };
const NAMES = Object.fromEntries(Object.entries(ATTR).map(([name, type]) => [type, name]));
const INTEGER = new Set([6]);
const MESSAGE_AUTHENTICATOR = 80;

const md5 = (...parts) => crypto.createHash('md5').update(Buffer.concat(parts)).digest();

// RFC 2865 5.2: the password is padded to 16-byte blocks and XORed with a
// chain of MD5(secret + previous block), starting from the request authenticator.
function hidePassword(password, secret, authenticator) {
  const plain = Buffer.from(password);
  if (plain.length > 128) throw new Error('RADIUS passwords are limited to 128 bytes');
  const padded = Buffer.alloc(Math.max(16, Math.ceil(plain.length / 16) * 16));
  plain.copy(padded);
  const out = Buffer.alloc(padded.length);
  let previous = authenticator;
  for (let offset = 0; offset < padded.length; offset += 16) {
    const key = md5(Buffer.from(secret), previous);
    for (let i = 0; i < 16; i += 1) out[offset + i] = padded[offset + i] ^ key[i];
    previous = out.subarray(offset, offset + 16);
  }
  return out;
}

function attribute(type, data) {
  if (data.length > 253) throw new Error(`RADIUS attribute ${NAMES[type] || type} is longer than 253 bytes`);
  return Buffer.concat([Buffer.from([type, data.length + 2]), data]);
}

// attributes: [[name, value]]. Returns the packet and its request authenticator.
function encodeAccessRequest({ id, secret, attributes }) {
  const requestAuth = crypto.randomBytes(16);
  const parts = [attribute(MESSAGE_AUTHENTICATOR, Buffer.alloc(16))];
  for (const [name, value] of attributes) {
    const type = ATTR[name];
    if (!type) throw new Error(`unknown RADIUS attribute '${name}'`);
    let data;
    if (type === 2) data = hidePassword(value, secret, requestAuth);
    else if (INTEGER.has(type)) { data = Buffer.alloc(4); data.writeUInt32BE(Number(value)); }
    else if (type === 4) data = Buffer.from(String(value).split('.').map(Number));
    else data = Buffer.from(String(value));
    parts.push(attribute(type, data));
  }
  const packet = Buffer.concat([Buffer.from([CODE.ACCESS_REQUEST, id, 0, 0]), requestAuth, ...parts]);
  packet.writeUInt16BE(packet.length, 2);
  crypto.createHmac('md5', secret).update(packet).digest().copy(packet, 22); // Message-Authenticator value, first attribute
  return { packet, requestAuth };
}

function readAttributes(packet, length) {
  const found = [];
  for (let at = 20; at < length;) {
    const size = packet[at + 1];
    if (at + 2 > length || size < 2 || at + size > length) throw new Error('malformed RADIUS reply (attribute length)');
    found.push({ type: packet[at], at, raw: packet.subarray(at + 2, at + size) });
    at += size;
  }
  return found;
}

// Verifies the response authenticator and the Message-Authenticator against
// the request, then returns { code, attributes: [{ name, value }] }.
function decodeReply(packet, secret, requestAuth) {
  if (packet.length < 20) throw new Error('RADIUS reply too short');
  const length = packet.readUInt16BE(2);
  if (length < 20 || length > packet.length) throw new Error('malformed RADIUS reply (length)');
  const expected = md5(packet.subarray(0, 4), requestAuth, packet.subarray(20, length), Buffer.from(secret));
  if (!crypto.timingSafeEqual(expected, packet.subarray(4, 20))) throw new Error('RADIUS reply failed verification -- check the shared secret');
  const found = readAttributes(packet, length);
  const mac = found.find((a) => a.type === MESSAGE_AUTHENTICATOR && a.raw.length === 16);
  if (!mac) throw new Error('RADIUS reply has no Message-Authenticator -- refused (Blast-RADIUS); update the RADIUS server');
  const copy = Buffer.from(packet.subarray(0, length));
  requestAuth.copy(copy, 4);
  copy.fill(0, mac.at + 2, mac.at + 18);
  const check = crypto.createHmac('md5', secret).update(copy).digest();
  if (!crypto.timingSafeEqual(check, mac.raw)) throw new Error('RADIUS reply Message-Authenticator is wrong -- check the shared secret');
  const attributes = found.filter((a) => a.type !== MESSAGE_AUTHENTICATOR).map((a) => ({
    name: NAMES[a.type] || `Attr-${a.type}`,
    value: INTEGER.has(a.type) && a.raw.length === 4 ? a.raw.readUInt32BE(0) : a.raw.toString('utf8'),
  }));
  return { code: packet[0], attributes };
}

module.exports = { CODE, ATTR, encodeAccessRequest, decodeReply, hidePassword };
