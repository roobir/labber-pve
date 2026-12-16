// Reads the Proxmox host's TLS certificate before any credentials are sent,
// so the wizard can show its SHA-256 fingerprint and whether a public / known
// CA trusts it. The person compares the fingerprint with the one Proxmox shows
// (node -> System -> Certificates, or `pvenode cert info` on the host) and
// confirms it; admin-client.js then pins every call to that fingerprint.
const tls = require('tls');

// Only https:// URLs with a host part; plain http would send a root password
// in clear text, so it is refused outright rather than warned about. No port
// means 443, exactly as for every later call to that URL (a Proxmox behind a
// reverse proxy); Proxmox itself listens on 8006, which must then be typed.
function parseHost(host) {
  let url;
  try {
    url = new URL(String(host || '').trim());
  } catch (e) {
    throw new Error('Proxmox host must be a URL like https://192.168.1.10:8006');
  }
  if (url.protocol !== 'https:') throw new Error('Proxmox host must use https:// -- admin credentials are never sent over plain http');
  if (url.username || url.password) throw new Error('Put credentials in the wizard fields, not in the URL');
  return { origin: url.origin, hostname: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port) || 443 };
}

const portHint = (port) => (port === 443 ? ' (Proxmox itself listens on 8006: add :8006 unless this is a reverse proxy)' : '');

function probeCertificate(host, { timeoutMs = 8000 } = {}) {
  const { origin, hostname, port } = parseHost(host);
  return new Promise((resolve, reject) => {
    // nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification -- reads the certificate so the admin can compare its fingerprint before trusting it
    const socket = tls.connect({
      host: hostname,
      port,
      servername: /^[\d.:]+$/.test(hostname) ? undefined : hostname,
      rejectUnauthorized: false,
    });
    socket.setTimeout(timeoutMs, () => {
      socket.destroy();
      reject(new Error(`No TLS answer from ${hostname}:${port} within ${timeoutMs / 1000}s -- check the address and that port ${port} is reachable from labber${portHint(port)}`));
    });
    socket.once('error', (err) => reject(new Error(`Could not reach ${hostname}:${port}: ${err.message}${portHint(port)}`)));
    socket.once('secureConnect', () => {
      const cert = socket.getPeerCertificate();
      resolve({
        host: origin,
        fingerprint: cert.fingerprint256,
        subject: cert.subject ? cert.subject.CN : '',
        issuer: cert.issuer ? (cert.issuer.CN || cert.issuer.O || '') : '',
        validTo: cert.valid_to,
        trusted: socket.authorized,
        trustError: socket.authorized ? null : String(socket.authorizationError || ''),
      });
      socket.end();
    });
  });
}

module.exports = { probeCertificate, parseHost };
