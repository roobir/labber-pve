// TLS for every labber connection to the Proxmox API: API calls and uploads
// (proxmox-request.js), console logins (proxmox-console.js), the console
// websocket (console-session.js) and the setup wizard's admin login.
//
// - "verify TLS" on: the normal CA check.
// - off, with a fingerprint: the certificate the person confirmed in the setup
//   wizard is the only one accepted. Each connection does a full handshake
//   (no session resumption: a resumed session carries no peer certificate) and
//   is handed over only after its SHA-256 fingerprint matched, so nothing --
//   not a token, ticket or password -- is sent to any other server.
// - off, without a fingerprint (a connection typed in by hand): any
//   certificate, as before the wizard existed.
const net = require('net');
const tls = require('tls');
const { Agent, buildConnector } = require('undici');

const FINGERPRINT_RE = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

function mismatch(expected, seen) {
  return new Error(`Proxmox certificate changed: expected ${expected}, got ${seen}. If Proxmox has a new certificate on purpose, run Settings -> Connection -> setup wizard again (or turn "verify TLS" on with a trusted certificate).`);
}

// undici dispatcher for request()/fetch-style calls.
function proxmoxDispatcher({ verifyTls, fingerprint }) {
  if (verifyTls) return new Agent({ connect: { rejectUnauthorized: true } });
  // nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification -- only when the admin turned verification off; the fingerprint pin is checked instead
  if (!fingerprint) return new Agent({ connect: { rejectUnauthorized: false } });
  // nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification -- only when the admin turned verification off; the fingerprint pin is checked instead
  const base = buildConnector({ rejectUnauthorized: false, maxCachedSessions: 0 });
  const connect = (opts, callback) => base(opts, (err, socket) => {
    if (err) return callback(err);
    const seen = socket.getPeerCertificate().fingerprint256;
    if (seen !== fingerprint) {
      socket.destroy();
      return callback(mismatch(fingerprint, seen));
    }
    return callback(null, socket);
  });
  return new Agent({ connect });
}

// Options for the `ws` client (and anything built on https.request): a
// createConnection that calls back only once the fingerprint matched, so the
// upgrade request -- which carries the console ticket -- is never written to
// another server. Same servername rule as ws's own tlsConnect.
function websocketTlsOptions({ verifyTls, fingerprint }) {
  if (verifyTls || !fingerprint) return { rejectUnauthorized: !!verifyTls };
  const createConnection = (opts, oncreate) => {
    const servername = opts.servername || opts.servername === '' ? opts.servername : (net.isIP(opts.host) ? '' : opts.host);
    // nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification -- only when the admin turned verification off; the fingerprint pin is checked instead
    const socket = tls.connect({ ...opts, path: undefined, servername, rejectUnauthorized: false });
    const onError = (err) => oncreate(err);
    socket.once('error', onError);
    socket.once('secureConnect', () => {
      socket.removeListener('error', onError);
      const seen = socket.getPeerCertificate().fingerprint256;
      if (seen !== fingerprint) {
        socket.destroy();
        return oncreate(mismatch(fingerprint, seen));
      }
      return oncreate(null, socket);
    });
  };
  // nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification -- only when the admin turned verification off; the fingerprint pin is checked instead
  return { rejectUnauthorized: false, createConnection };
}

module.exports = { proxmoxDispatcher, websocketTlsOptions, FINGERPRINT_RE };
