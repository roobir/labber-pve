// labber's own SSH identity for the gateway, and host-key pinning.
//
// The private key is generated here (ed25519, never leaves LABS_DIR/.config,
// 0600) and its public half is typed into the gateway by the first-boot
// runbook over the serial console. The gateway's host key is read back over
// that same console and pinned, so the very first SSH connection is already
// verified -- there is no trust-on-first-use window where another box on
// the upstream network could pose as the gateway.
const fs = require('fs');
const path = require('path');
const { utils } = require('ssh2');

const CONFIG_DIR = path.join(process.env.LABS_DIR || '/labs', '.config');
const KEY_PATH = path.join(CONFIG_DIR, 'mgmt-gateway-key');

function loadOrCreate() {
  if (fs.existsSync(KEY_PATH)) {
    const privateKey = fs.readFileSync(KEY_PATH, 'utf-8');
    const parsed = utils.parseKey(privateKey);
    if (parsed instanceof Error) throw new Error(`${KEY_PATH} is not a usable SSH key (${parsed.message}) -- delete it and redeploy the gateway`);
    return { privateKey, publicKey: `${parsed.type} ${parsed.getPublicSSH().toString('base64')} labber-pve` };
  }
  const pair = utils.generateKeyPairSync('ed25519', { comment: 'labber-pve' });
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(KEY_PATH, pair.private, { mode: 0o600 });
  return { privateKey: pair.private, publicKey: pair.public.trim() };
}

// "ssh-ed25519 AAAA... comment" -> "ssh-ed25519 AAAA..." with the base64 blob
// validated, so a capture with console noise can't be pinned by mistake.
function normalizeHostKey(line) {
  const [type, blob] = String(line || '').trim().split(/\s+/);
  if (type !== 'ssh-ed25519' || !/^[A-Za-z0-9+/]+={0,2}$/.test(blob || '')) {
    throw new Error(`"${String(line).slice(0, 60)}" is not an ssh-ed25519 public key`);
  }
  const parsed = utils.parseKey(`${type} ${blob}`);
  if (parsed instanceof Error) throw new Error(`host key does not parse: ${parsed.message}`);
  return `${type} ${blob}`;
}

// ssh2's hostVerifier receives the raw key blob; compare it byte-for-byte to
// the pinned one.
function matchesPinned(pinned, presentedBlob) {
  const blob = Buffer.from(String(pinned).split(/\s+/)[1] || '', 'base64');
  return blob.length > 0 && Buffer.isBuffer(presentedBlob) && blob.equals(presentedBlob);
}

module.exports = { loadOrCreate, normalizeHostKey, matchesPinned, KEY_PATH };
