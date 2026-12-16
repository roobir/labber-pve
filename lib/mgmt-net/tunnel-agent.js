// HTTP(S) agents that reach lab nodes on the managed lab network through the
// gateway's SSH connection (ssh2 forwardOut), for the three places labber
// itself talks to a node: web rp (lib/gui-proxy.js), the API relay
// (lib/api-relay.js) and runbook http steps (lib/runbooks/http-client.js).
//
// agentFor() returns null unless the feature is ready AND the address is
// inside the managed lab subnet -- every other target keeps using exactly
// the agent it used before this feature existed.
const http = require('http');
const https = require('https');
const tls = require('tls');
const ssh = require('./ssh-connection');
const mgmtSettings = require('./settings');
const addr = require('./addressing');
const { APPLIANCE_CIPHERS } = require('../appliance-tls');

// http.ClientRequest calls these on its socket; an SSH channel is a plain
// Duplex without them. Timeouts are still enforced by the request itself.
function asSocket(stream) {
  for (const method of ['setTimeout', 'setNoDelay', 'setKeepAlive', 'ref', 'unref']) {
    if (typeof stream[method] !== 'function') stream[method] = () => stream;
  }
  return stream;
}

function tunnelled(BaseAgent, wrap) {
  return class extends BaseAgent {
    constructor(target, options) {
      super(options);
      this.target = target;
    }

    createConnection(options, onCreate) {
      ssh.forwardOut(this.target, options.host, Number(options.port))
        .then((stream) => onCreate(null, wrap(asSocket(stream), options)))
        .catch(onCreate);
    }
  };
}

const HttpTunnelAgent = tunnelled(http.Agent, (stream) => stream);
const HttpsTunnelAgent = tunnelled(https.Agent, (stream, options) =>
  // nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification -- lab appliances use self-signed certificates; Proxmox is pinned by fingerprint when verification is off (lib/proxmox-tls.js)
  tls.connect({ socket: stream, rejectUnauthorized: false, ciphers: APPLIANCE_CIPHERS, servername: addr.isIpv4(options.host) ? undefined : options.host }));

// Pool settings mirror gui-proxy's direct agent (maxSockets 6, keep-alive):
// heavy vendor GUIs fire dozens of parallel requests per page.
const POOL = { keepAlive: true, maxSockets: 6 };
let cache = { key: null, http: null, https: null };

// A broken mgmt-network settings file must never take down web rp or the
// relay for labs that don't use the managed network, so it is logged and
// treated as "not managed" here.
function readinessOrNull() {
  try {
    return mgmtSettings.readiness();
  } catch (err) {
    console.error(`mgmt-net: cannot read lab management network settings (${err.message}) -- not tunnelling`);
    return { ready: false };
  }
}

function agentFor(ip, scheme = 'https') {
  const state = readinessOrNull();
  if (!state.ready || !addr.inSubnet(ip, state.settings.lab.ip, state.settings.lab.prefix)) return null;
  const target = { host: state.settings.upstream.ip, hostKey: state.gateway.hostKey };
  const key = `${target.host}|${target.hostKey}`;
  if (cache.key !== key) {
    for (const old of [cache.http, cache.https]) if (old) old.destroy();
    // nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification -- lab appliances use self-signed certificates; Proxmox is pinned by fingerprint when verification is off (lib/proxmox-tls.js)
    cache = { key, http: new HttpTunnelAgent(target, POOL), https: new HttpsTunnelAgent(target, { ...POOL, rejectUnauthorized: false }) };
  }
  return scheme === 'http' ? cache.http : cache.https;
}

// Extra http-proxy options for a target: { agent } when tunnelled, {} otherwise.
function proxyOptions(ip, scheme = 'https') {
  const agent = agentFor(ip, scheme);
  return agent ? { agent } : {};
}

module.exports = { agentFor, proxyOptions };
