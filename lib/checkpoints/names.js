// Checkpoint names, modes and start order: the small rules shared by the
// checkpoint modules and their tests.
//
// The name becomes the Proxmox snapshot name on every VM of the lab, so it
// follows Proxmox's rules: starts with a letter, then letters, digits, - or _,
// at most 40 characters. "current" is Proxmox's own name for the live state.
const NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{1,39}$/;
const RESERVED = new Set(['current', 'vzdump']);

// exact: snapshot every node live WITH its RAM; a rollback resumes each node
//        running, exactly where it was.
// clean: shut each running node down first, snapshot the disks only, start it
//        again; a rollback cold-boots the nodes.
// backup: no snapshot -- a zstd vzdump archive of every node on a backup
//        storage (backup.js); a rollback restores them and cold-boots.
const MODES = ['exact', 'clean', 'backup'];

// More checkpoints than this per lab only gets a warning: each one keeps
// disk space (RAM copies, and every block changed since it was taken).
const SOFT_LIMIT_PER_LAB = 3;

function nameProblem(name) {
  if (typeof name !== 'string' || !NAME_RE.test(name)) {
    return 'a checkpoint name starts with a letter, then letters, digits, - or _ (2 to 40 characters)';
  }
  if (RESERVED.has(name.toLowerCase())) return `"${name}" is reserved by Proxmox`;
  return null;
}

// Proxmox shows this on every snapshot, so a checkpoint is recognisable
// there too.
function snapshotDescription(lab, mode, user) {
  return `labber checkpoint of ${lab} (${mode}) by ${user || 'unknown'}`;
}

// Managers come up first on a cold start, so the devices they manage find
// them when they boot. Everything else keeps the lab's own order. A Check
// Point SMS is the same checkpoint_gaia kind as a gateway, so it is told
// apart by its node name (sms, mds, manager). entries: [[nodeName, { kind }]].
const MANAGER_KINDS = new Set(['paloalto_panorama', 'fortimanager', 'cisco_fmc']);

function startOrder(entries) {
  const isManager = ([name, n]) => MANAGER_KINDS.has(n.kind) || /sms|mds|manager/i.test(name);
  return [...entries.filter(isManager), ...entries.filter((e) => !isManager(e))];
}

module.exports = { MODES, SOFT_LIMIT_PER_LAB, nameProblem, snapshotDescription, startOrder };
