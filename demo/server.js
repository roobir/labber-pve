// labber against a made-up Proxmox, for trying the UI and recording the
// README animations: `npm start` here, then http://localhost:8199, login
// demo / labberdemo. Every start begins from a clean world in demo/.data: three
// labs (two deployed for real through labber's own deploy code), golden
// templates for six vendors, and a checkpoint taken earlier.
//
// Not part of the image; listens on localhost only.
const fs = require('fs');
const path = require('path');
const net = require('net');

const DATA = path.join(__dirname, '.data');
fs.rmSync(DATA, { recursive: true, force: true });
fs.mkdirSync(DATA, { recursive: true });
Object.assign(process.env, {
  LABS_DIR: DATA,
  PORT: process.env.PORT || '8199',
  GUI_PROXY_PORT: process.env.GUI_PROXY_PORT || '8181',
  SESSION_SECRET: 'labber-demo-only',
  AUDIT_STDOUT: 'off',
  PROXMOX_DISK_STORAGE: 'labber',
  DEMO_SPEED: '50', // the seed runs fast
});

// labber listens on every interface; the demo, with its well-known login,
// only on this machine.
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (port, ...rest) {
  return typeof port === 'number' || /^\d+$/.test(String(port)) ? listen.call(this, Number(port), '127.0.0.1', ...rest.filter((a) => typeof a === 'function')) : listen.call(this, port, ...rest);
};

// The setup wizard really connects to a Proxmox over HTTPS: the wizard tests'
// fake one (test/fake-pve.js) on 8006, reached as pve.example.test.
const dns = require('dns');
const lookup = dns.lookup;
dns.lookup = (host, ...rest) => lookup.call(dns, host === 'pve.example.test' ? '127.0.0.1' : host, ...rest);

const { installDemoPve } = require('./fake-proxmox');
const { installFakeGateway } = require('./fake-gateway');
const seed = require('./seed');
const audit = require('../lib/audit/log');

async function main() {
  const fake = installDemoPve(seed.TEMPLATES);
  installFakeGateway(DATA);
  // The gateway VM itself, running, on the upstream bridge and the lab bridge.
  fake.vms[120] = { config: { memory: '256', cores: 1, net0: 'virtio=02:00:00:00:78:00,bridge=vmbr1', net1: 'virtio=02:00:00:00:78:01,bridge=lbrmgmt' }, status: 'running', snaps: [] };
  fake.names[120] = 'labber-gateway';
  fake.tags[120] = 'labber-gateway';
  fake.bridges.push('lbrmgmt');
  seed.writeLabs(DATA);
  seed.writeConfig();
  seed.writeUser('demo', 'labberdemo');

  const labs = require('../lib/lab-deploy');
  const { runCheckpointAction } = require('../lib/checkpoints/actions');
  for (const lab of ['upgrade-pipeline.lab.yml', 'edge-f5-ha.lab.yml']) {
    await labs.deploy(lab, () => {});
    audit.record({ user: 'demo', ip: '127.0.0.1', action: 'lab.deploy', target: lab, result: 'ok' });
  }
  await runCheckpointAction('checkpoint', 'edge-f5-ha.lab.yml', { name: 'baseline-17-1-2', mode: 'exact' }, 'demo', () => {});
  audit.record({ user: 'demo', ip: '127.0.0.1', action: 'lab.checkpoint', target: 'edge-f5-ha.lab.yml', result: 'ok', detail: { name: 'baseline-17-1-2' } });

  await require('../test/fake-pve').createFakePve().listen(8006);

  process.env.DEMO_SPEED = process.env.RECORD_SPEED || '1';
  require('../server.js');
}

main().catch((err) => {
  console.error(`demo seed failed: ${err.stack || err.message}`);
  process.exit(1);
});
