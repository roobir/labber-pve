// The wizard's checks: what in this Proxmox environment stops the setup
// (block), needs an answer first (block + question), deserves a second look
// (warn), or is just worth knowing (info). Pure -- reads the env from
// discover.js and the person's answers, so it is unit tested without a PVE.

const { ADMIN_NEEDS } = require('./privileges');
const { broadGrants, tokenPlan } = require('./plan-access');

const GiB = 1024 ** 3;
const LAB_VMIDS = [9000, 9999]; // lib/deploy/vmid.js
const FILE_STORAGE_TYPES = new Set(['dir', 'nfs', 'cifs', 'btrfs', 'cephfs']);
const NEEDED_CONTENT = ['images', 'import', 'iso'];

function nodeChecks(env, a, add) {
  if (!a.node) return add('block', 'node', 'Pick the Proxmox node labber should use', 'node');
  const found = env.nodes.find((n) => n.node === a.node);
  if (!found) return add('block', 'node', `Node "${a.node}" is not in this Proxmox`, 'node');
  if (found.status !== 'online') add('block', 'node', `Node "${a.node}" is ${found.status}`, 'node');
  if (env.cluster && !env.cluster.quorate) add('block', 'cluster', `Cluster "${env.cluster.name}" has no quorum -- permission changes would fail`);
  if (env.cluster) add('info', 'cluster', `Cluster "${env.cluster.name}" with ${env.nodes.length} nodes: labber works on "${a.node}" only; its roles and user are cluster-wide`);
  const major = parseFloat(env.version.release || env.version.version);
  if (major < 8.1) add('warn', 'version', `Proxmox VE ${env.version.version}: building templates from uploads needs 8.1+ ("import" content)`);
  else add('ok', 'version', `Proxmox VE ${env.version.version}`);
  if (env.pendingNetworkChanges && !a.acknowledgePendingNetwork) {
    add('block', 'network', `"${a.node}" has network changes that are saved but not applied. Labber applies the node's network when it creates lab bridges, which would apply these too. Apply or revert them in Proxmox (node -> Network), or confirm they are safe to go live.`, 'acknowledgePendingNetwork');
  }
}

function adminChecks(env, a, ctx, add) {
  const missing = ADMIN_NEEDS.filter((p) => !env.admin.privileges.includes(p));
  if (missing.length) add('block', 'admin', `${env.admin.identity} lacks ${missing.join(', ')} on / -- sign in with root@pam or a full administrator`);
  else add('ok', 'admin', `${env.admin.identity} can create users, roles and permissions`);
  if (!ctx.verifyTls) add('info', 'tls', 'Certificate checks are off: labber saves the fingerprint you confirmed and checks every later connection to Proxmox against it');
  if (ctx.configured && !a.replaceConnection) {
    add('block', 'replace', 'Labber already has a Proxmox connection. Applying replaces host, node, token, console account and disk storage.', 'replaceConnection');
  }
}

function identityChecks(env, a, ctx, add) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,59}$/.test(a.userName || '') || a.userName === 'root') {
    return add('block', 'user', 'User name: letters, digits, . _ - (not root)', 'userName');
  }
  if (!/^[A-Za-z][A-Za-z0-9._-]{1,59}$/.test(a.tokenName || '')) return add('block', 'token', 'Token name: start with a letter, then letters, digits, . _ - (at most 60)', 'tokenName');
  if (!env.realms.includes('pve')) return add('block', 'realm', 'The Proxmox VE realm "pve" is missing; labber\'s user lives there');
  const userid = `${a.userName}@pve`;
  const user = env.users[userid];
  if (user) {
    if (user.enable === 0) add('block', 'user', `${userid} exists but is disabled -- enable it in Proxmox or choose another name`, 'userName');
    else add('info', 'user', `${userid} exists and will be reused (its grants below / are kept)`);
    const { retire } = tokenPlan(env, a, ctx, userid);
    if (retire.length && !a.rotateToken) {
      add('block', 'token', `${retire.map((t) => `${userid}!${t}`).join(', ')} exists. A token secret can't be read back, so labber gets a new token and deletes the old one once the new one works -- anything else using it then stops working.`, 'rotateToken');
    }
    const broad = broadGrants(env, userid);
    if (broad.length) {
      const list = broad.map((g) => `${g.roleid} for ${g.ugid}`).join(', ');
      if (a.removeBroadGrants) add('info', 'broad-grant', `These grants on / will be removed: ${list}`);
      else add('warn', 'broad-grant', `${list} on /: these reach every path and the new token inherits them, so labber would not be limited to the roles below. Tick "remove" to take them away.`, 'removeBroadGrants');
    }
    if (a.consoleAccess === 'labber-user' && env.admin.isToken) {
      add('block', 'console', `Setting ${userid}'s password needs a password sign-in, not an API token. Sign in as root@pam, or keep the current console account.`, 'consoleAccess');
    }
  }
  for (const acl of env.acls) {
    const broad = acl.path === '/' && /^(Administrator|PVEAdmin)$/.test(acl.roleid) && /labber/i.test(acl.ugid) && !acl.ugid.startsWith(`${userid}!`) && acl.ugid !== userid;
    if (broad) add('warn', 'old-grant', `${acl.ugid} has ${acl.roleid} on /. Once labber uses ${userid}, remove that grant (Datacenter -> Permissions); the wizard leaves it alone.`);
  }
}

function storageChecks(env, a, add) {
  const s = a.storage || {};
  if (s.mode === 'create') {
    if (!/^[A-Za-z][A-Za-z0-9_-]{1,30}$/.test(s.id || '')) return add('block', 'storage', 'New storage ID: start with a letter, then letters, digits, _ -', 'storage');
    if (env.storages.some((x) => x.storage.toLowerCase() === s.id.toLowerCase())) return add('block', 'storage', `Storage "${s.id}" already exists -- pick it as an existing storage or choose another ID`, 'storage');
    if (!/^[A-Za-z0-9_-]+$/.test(s.subfolder || '')) return add('block', 'storage', 'Subfolder: letters, digits, _ -', 'storage');
    const parent = env.storages.find((x) => x.storage === s.parent && x.path && FILE_STORAGE_TYPES.has(x.type));
    if (!parent) return add('block', 'storage', 'Parent must be a directory-type storage on this node', 'storage');
    const fullPath = `${parent.path.replace(/\/+$/, '')}/${s.subfolder}`;
    if (env.storages.some((x) => x.path === fullPath)) return add('block', 'storage', `${fullPath} is already storage "${env.storages.find((x) => x.path === fullPath).storage}"`, 'storage');
    spaceCheck(parent, add);
    return add('ok', 'storage', `New directory storage "${s.id}" at ${fullPath}, only on ${a.node}`);
  }
  const existing = env.storages.find((x) => x.storage === s.id);
  if (!existing) return add('block', 'storage', 'Pick the storage for golden templates and lab disks', 'storage');
  if (!existing.active) add('block', 'storage', `Storage "${existing.storage}" is not active on ${a.node}`, 'storage');
  const content = existing.content.split(',');
  const lacking = NEEDED_CONTENT.filter((c) => !content.includes(c));
  const canHoldFiles = FILE_STORAGE_TYPES.has(existing.type);
  if (!canHoldFiles) add('warn', 'storage', `"${existing.storage}" (${existing.type}) can hold lab disks but not uploaded images or ISOs; building templates from uploads needs a directory-type storage`);
  const addable = lacking.filter((c) => c === 'images' || canHoldFiles);
  if (addable.length && !a.addContentTypes) {
    const level = addable.includes('images') ? 'block' : 'warn';
    add(level, 'storage-content', `"${existing.storage}" does not allow ${addable.join(', ')}. Allow them on it? (changes that storage's content types for everyone)`, 'addContentTypes');
  }
  spaceCheck(existing, add);
}

function spaceCheck(storage, add) {
  if (storage.avail === null) return;
  const free = storage.avail / GiB;
  if (free < 50) add('warn', 'space', `Only ${free.toFixed(0)} GiB free on "${storage.storage}" -- one vendor image is often 5-60 GiB`);
  else add('ok', 'space', `${free.toFixed(0)} GiB free on "${storage.storage}"`);
}

function vmidChecks(env, a, add) {
  const start = Number(a.templateVmidStart);
  const end = Number(a.templateVmidEnd);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 100 || end <= start) {
    return add('block', 'vmid', 'Template VMID range: two whole numbers, start >= 100, end > start', 'templateVmid');
  }
  if (start <= LAB_VMIDS[1] && end >= LAB_VMIDS[0]) return add('block', 'vmid', `Template range must not overlap labber's lab clone range ${LAB_VMIDS.join('-')}`, 'templateVmid');
  const inRange = (g, lo, hi) => g.vmid >= lo && g.vmid <= hi;
  const labUsed = env.guests.filter((g) => inRange(g, ...LAB_VMIDS));
  if (labUsed.length) add('info', 'vmid', `${labUsed.length} guest(s) already use ${LAB_VMIDS.join('-')} (lab clones, or other VMs labber will step around): ${labUsed.slice(0, 5).map((g) => `${g.vmid} ${g.name}`).join(', ')}`);
  const tplUsed = env.guests.filter((g) => inRange(g, start, end));
  if (tplUsed.length > (end - start) / 2) add('warn', 'vmid', `${tplUsed.length} of ${end - start + 1} template VMIDs are taken; consider another range`);
}

function runChecks(env, answers, ctx) {
  const checks = [];
  const add = (level, id, message, question) => { checks.push({ level, id, message, ...(question ? { question } : {}) }); };
  nodeChecks(env, answers, add);
  adminChecks(env, answers, ctx, add);
  identityChecks(env, answers, ctx, add);
  storageChecks(env, answers, add);
  vmidChecks(env, answers, add);
  if (answers.allowStorageCreate) add('warn', 'storage-admin', 'Labber may create and remove storages (Datastore.Allocate on all storages). Leave off unless you use Settings -> Storage -> create.');
  return checks;
}

module.exports = { runChecks, NEEDED_CONTENT, FILE_STORAGE_TYPES };
