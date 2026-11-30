// A stand-in OpenWrt gateway for tests: a real SSH server (ssh2's Server)
// that accepts only labber's public key, understands the handful of
// commands labber sends (uci show / uci batch / commits / leases / ubus
// system board) against an in-memory uci store, and answers direct-tcpip
// tunnel requests by connecting to a local test port. Records every
// command so tests can assert exactly what labber did.
const net = require('net');
const { Server, utils } = require('ssh2');

function applyBatch(store, script) {
  for (const line of script.split('\n').filter(Boolean)) {
    const [verb, rest] = [line.slice(0, line.indexOf(' ')), line.slice(line.indexOf(' ') + 1)];
    const eq = rest.indexOf('=');
    const key = eq === -1 ? rest : rest.slice(0, eq);
    const value = eq === -1 ? '' : rest.slice(eq + 1).replace(/^'|'$/g, '');
    if (verb === 'delete') {
      for (const k of Object.keys(store)) if (k === key || k.startsWith(`${key}.`)) delete store[k];
    } else if (verb === 'set') {
      store[key] = value;
    } else if (verb === 'add_list') {
      store[key] = [...[].concat(store[key] || []), value];
    } else {
      return `uci: Invalid argument (${verb})`;
    }
  }
  return null;
}

function show(store) {
  return Object.entries(store).map(([k, v]) => `${k}=${Array.isArray(v) ? v.map((x) => `'${x}'`).join(' ') : k.split('.').length === 2 ? v : `'${v}'`}`).join('\n');
}

function handle(gw, command, stdin) {
  gw.commands.push(command);
  if (command === 'uci show dhcp; uci show firewall') return { out: `${show(gw.store)}\n` };
  if (command === 'uci batch') {
    const error = applyBatch(gw.store, stdin);
    return error ? { err: error, code: 1 } : { out: '' };
  }
  if (/^uci commit|^\/etc\/init\.d\//.test(command)) return { out: '' };
  if (command.startsWith('cat /tmp/dhcp.leases')) return { out: gw.leases };
  if (command.startsWith('echo "dnat=')) {
    // What fw4 would load: one dstnat rule per redirect that references the
    // ipset, and the outbound rule + SNAT when their sections exist.
    const dnat = Object.keys(gw.store).filter((k) => /^firewall\.lbr_f_\w+$/.test(k) && gw.store[`${k}.ipset`]).length;
    const out = gw.store['firewall.lbr_out_snat'] === 'nat' ? 1 : 0;
    return { out: `dnat=${dnat} snat=${out} out=${out}\n` };
  }
  if (command === 'uci -q delete dhcp.lan.dhcp_option; true') return { out: '' };
  if (command.startsWith('ubus call system board')) return { out: JSON.stringify({ hostname: 'labber-gw', release: { description: 'OpenWrt (fake)' } }) };
  return { err: `fake-openwrt: unknown command ${command}`, code: 127 };
}

// -> { port, hostKey ("ssh-ed25519 AAAA..."), store, commands, leases, close() }
function startFakeOpenwrt({ authorizedKey, tunnelPort }) {
  const hostPair = utils.generateKeyPairSync('ed25519');
  const allowed = utils.parseKey(authorizedKey).getPublicSSH();
  const gw = { store: {}, commands: [], leases: '', hostKey: hostPair.public.split(' ').slice(0, 2).join(' ') };
  const server = new Server({ hostKeys: [hostPair.private] }, (client) => {
    // A refused host key ends the handshake from labber's side: expected, recorded.
    client.on('error', (err) => gw.commands.push(`client error: ${err.message}`));
    client.on('authentication', (ctx) => {
      if (ctx.method === 'publickey' && ctx.key.data.equals(allowed)) return ctx.accept();
      ctx.reject(['publickey']);
    });
    client.on('ready', () => {
      client.on('tcpip', (accept, reject, info) => {
        const channel = accept();
        const socket = net.connect(tunnelPort, '127.0.0.1');
        gw.commands.push(`tunnel ${info.destIP}:${info.destPort}`);
        channel.pipe(socket).pipe(channel);
      });
      client.on('session', (acceptSession) => {
        const session = acceptSession();
        session.on('exec', (accept, reject, info) => {
          const stream = accept();
          let stdin = '';
          const finish = () => {
            const { out = '', err = '', code = 0 } = handle(gw, info.command, stdin);
            if (out) stream.write(out);
            if (err) stream.stderr.write(err);
            stream.exit(code);
            stream.end();
          };
          if (info.command === 'uci batch') {
            stream.on('data', (d) => { stdin += d; });
            stream.on('end', finish);
          } else {
            finish();
          }
        });
      });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ ...gw, gw, port: server.address().port, close: () => server.close() }));
  });
}

module.exports = { startFakeOpenwrt };
