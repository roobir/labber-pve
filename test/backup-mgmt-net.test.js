// The lab management network's files are in the backup -- settings,
// reservations, the gateway record, events, migration backups -- and its
// secrets (SSH private key, gateway root password) never are.
const { freshLabsDir } = require('./helpers');

const dir = freshLabsDir();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { collectMgmtNet } = require('../lib/backup/collect-mgmt-net');

test('nothing to add when the feature was never used', () => {
  assert.deepEqual(collectMgmtNet(), []);
});

test('settings, reservations, gateway (no password), events and migration backups are collected', () => {
  const config = path.join(dir, '.config');
  const mgmt = path.join(dir, '.mgmt-net', 'migrations');
  fs.mkdirSync(config, { recursive: true });
  fs.mkdirSync(mgmt, { recursive: true });
  fs.writeFileSync(path.join(config, 'mgmt-network.json'), '{"enabled":true}');
  fs.writeFileSync(path.join(config, 'mgmt-reservations.json'), '{"entries":{}}');
  fs.writeFileSync(path.join(config, 'mgmt-gateway.json'), JSON.stringify({ vmid: 8999, phase: 'ready', hostKey: 'ssh-ed25519 AAAA', rootPassword: 'do-not-back-up' }));
  fs.writeFileSync(path.join(config, 'mgmt-gateway-key'), '-----BEGIN OPENSSH PRIVATE KEY-----');
  fs.writeFileSync(path.join(dir, '.mgmt-net', 'events.jsonl'), '{"id":1}\n');
  fs.writeFileSync(path.join(mgmt, 'f5-prod-test.lab.yml.1796022680146.bak'), 'nodes: {}\n');

  const files = collectMgmtNet();
  assert.deepEqual(files.map((f) => f.path), [
    'settings/mgmt-network.json', 'mgmt-net/reservations.json', 'mgmt-net/gateway.json', 'mgmt-net/events.jsonl',
    'mgmt-net/migrations/f5-prod-test.lab.yml.1796022680146.bak',
  ]);
  const everything = files.map((f) => f.content).join('\n');
  assert.doesNotMatch(everything, /do-not-back-up/);
  assert.doesNotMatch(everything, /PRIVATE KEY/);
  assert.deepEqual(JSON.parse(files[2].content), { vmid: 8999, phase: 'ready', hostKey: 'ssh-ed25519 AAAA' });
});
