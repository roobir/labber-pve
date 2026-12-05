# Lab checkpoints: snapshot a lab, test, roll back

A **checkpoint** is one Proxmox snapshot of the same name on every VM of a
lab. Roll back to it and every node returns to that exact moment: software
version, boot volumes, config, licence and HA state included. It is made for
testing upgrade pipelines over and over: checkpoint, run the upgrade, roll
back, run it again.

Config backups (UCS, PAN-OS exports, FortiGate backups) restore the
configuration but not the software version, so they cannot undo an upgrade.
A disk snapshot can.

## Where

- **Lab header → checkpoints**: the Checkpoints window, filtered to that lab.
- **Top bar → checkpoints**: every lab's checkpoints in one list, plus any
  other Proxmox snapshot on lab VMs (taken by hand in Proxmox, or left
  behind). Tick several and **delete selected** to clean up across labs.

Everything is checked before a VM is touched: **+ new checkpoint** and
**roll back** each show the server's check first (per node state, RAM to
save, free space, problems) and stay disabled while there is a blocker.
Operations stream their output into the window's log, are kept on disk
(**history**: the last 50 runs per lab, with their output, so a log survives
closing the page or a restart), run one at a time per lab (never alongside a deploy, update or destroy) and are recorded in
the activity log.

## Three modes

| | exact (recommended) | clean | backup |
|---|---|---|---|
| What it is | a Proxmox snapshot with RAM | a Proxmox snapshot of the disks | a zstd **vzdump backup** per node, no snapshot |
| Taking it | live, each running node's RAM is saved with its disks | each running node is shut down (gracefully, never forced), snapshotted, started again | live, or shut down first (you choose) |
| Rolling back | nodes come back **running**, exactly where they were, in seconds | nodes are cold-booted, managers first | each backup is restored over its VM, nodes are cold-booted, managers first |
| Disk cost | the RAM of every running node, plus changed blocks | changed blocks only | every used block, compressed, on a backup storage |
| Time to take | minutes per big node (16 GB of RAM to write) | shutdown + boot time per node | the time to read every disk |
| Disk format | qcow2 on directory storage | qcow2 on directory storage | **any** (raw too) |

A stopped node has no RAM to save, so it gets a plain disk snapshot in both
modes (consistent: it is off) and stays stopped after a rollback. When every
node is stopped the form says so, and an exact checkpoint is recorded as
clean, which is what it is.

**Is exact safe while the nodes are running?** Yes. RAM and disk are
captured together, so each node resumes as if it had only been paused:
databases, commits and sessions are intact. What it does not give you is one
instant across the whole lab: nodes are snapshotted one after another, so
they are seconds to minutes apart. Do not checkpoint in the middle of a
commit, a Panorama push, a policy install or a config sync. After an exact
rollback each node's clock is behind until NTP corrects it.

A live snapshot *without* RAM is like pulling the power (fine for a
FortiGate, risky for an F5's mcpd, a Check Point SMS database or Panorama's
logs), so labber does not offer it.

### Backup mode

A backup checkpoint is the slow, independent one. Use it when a snapshot
cannot be taken (a raw full clone), when you want the copy away from the
VMs' own disks (a NAS storage), or when you want a starting point that
outlives the lab:

- **Where**: any storage of the node that accepts backups (Proxmox:
  Datacenter -> Storage -> Content: Backup). labber's own storage is picked
  when it accepts backups, else the first one; the form lets you choose.
- **How**: *live* (vzdump snapshot mode) backs each node up while it runs:
  no downtime, but the disks are captured as they are at that moment, as if
  the power had been cut (fine for a FortiGate, riskier for an F5's mcpd or
  an SMS database). *Shut down first* (vzdump stop mode) shuts each running
  node down gracefully, starts the backup and boots the node again straight
  away: consistent, downtime is one shutdown and boot.
- **It survives the lab**: a destroyed and redeployed lab can be rolled
  back: each archive is restored over the new VM. Deleting a backup
  checkpoint deletes exactly its archives, whether the VMs exist or not.
- **Rolling back replaces the disks**: the VM's snapshots go with them, so
  snapshot checkpoints of the same lab are lost on the restored nodes (the
  check says so). A restored disk is a full copy, so a linked clone becomes
  a full clone and takes its full size.
- **Retention**: labber runs vzdump with `remove 0`, so the storage's own
  pruning never deletes another checkpoint's archive to make room. Archives
  carry the note `labber checkpoint of <lab> (backup) by <user>: <name>`.
- **Space**: the check refuses when the storage cannot hold the lab's last
  backup checkpoint plus 5 GB, and warns when it gets low.

### Per vendor

| Node | Suggested mode | Notes |
|---|---|---|
| PAN-OS firewall | exact | HA pairs resume together; a brief HA re-election is normal |
| Panorama | exact, or clean if RAM is large | 16-32 GB of RAM to write on each checkpoint |
| F5 BIG-IP | exact | saves the 5-10 minute boot on every rollback; device trust and config sync resume |
| Check Point gateway | exact | |
| Check Point SMS | exact | the API takes ~10-15 min to come up after a cold boot, so exact saves the most time here |
| FortiGate | exact | small RAM, fast either way |
| FortiManager | exact | |

For a clean rollback, Panorama, FortiManager, FMC and any node whose name
contains `sms`, `mds` or `manager` start first.

## When a node fails

Nodes are snapshotted one after another. If one fails, **the others still
go ahead**, so one run shows every problem. The checkpoint is then
**partial**:

- **retry failed** snapshots (or backs up) only the nodes that failed, after
  removing any half-made leftover of the failed attempt;
- **delete** discards it: the snapshots (or archives) that were taken are
  deleted.

Nothing is deleted automatically. A partial checkpoint cannot be rolled
back to.

Most failures are caught before anything starts: a disk format that cannot
be snapshotted (use backup mode for those), a name already in use, missing permissions, or not enough
free space for the RAM copies.

## Rolling back

1. The whole lab is hard-stopped: everything since the checkpoint is being
   thrown away.
2. Each node is rolled back: disks, VM config and (exact) RAM.
3. Clean checkpoints: the nodes that were running are cold-started,
   managers first.

The check before a rollback warns or refuses when:

- **the lab file changed since** (warning): Proxmox restores the VM config
  from the snapshot, so NICs and hardware go back to how they were. Run
  **update** afterwards to re-apply the current lab;
- **a node joined the lab later** (warning): it has no snapshot and is left
  as it is;
- **a node was redeployed** (blocker): its snapshot went with the old VM.

Things outside the lab are not rolled back: Jenkins history, a pipeline's
own records ("already upgraded"), Git, NSMP. Reset those yourself if your
pipeline keeps state.

## Storage

Snapshots depend on where the disks live:

| Storage | Snapshots |
|---|---|
| Directory / NFS / CIFS | **qcow2 disks only**. labber's linked clones on a directory storage are qcow2 overlays, so they work. A *full* clone (`full: true`) takes the storage's default format, which may be raw |
| LVM-thin, ZFS, Ceph RBD, BTRFS | yes |
| Thick LVM | no |

A raw disk is reported by the check with the fix: Proxmox → VM → Hardware →
Disk Action → Move Storage, format qcow2. On ZFS, Proxmox can only roll back
to the newest snapshot.

**Disk space.** Each checkpoint holds the RAM copies plus every block written
since it was taken (an upgrade writes several GB per node). A full storage
pauses every VM on it, so the check refuses when the RAM copies would not
fit and warns below 50 GB free. Proxmox does not report how much a qcow2
snapshot holds, so the window shows the RAM size and the storage's free
space. More than 3 checkpoints in a lab gets a warning: delete what you no
longer need.

## Permissions

labber's token needs `VM.Snapshot` (take, delete) and `VM.Snapshot.Rollback`
(roll back) on the lab VMs, and `VM.Backup` for backup checkpoints. A backup
storage other than labber's own also needs `Datastore.AllocateSpace` and
`Datastore.Audit` for the token there (Datacenter -> Permissions, path
`/storage/<id>`, role `LabberStorageUse`); the check names it when missing. Setups made by the setup wizard before this
feature lack them. Run the wizard again to add them to the `LabberVM` role.
**Verify** reports them as a warning ("optional features are off"), not as
a failure: everything else keeps working. A token with `PVEAdmin` already
has both.

## Files

- `lib/checkpoints/`: preflight, create/retry, rollback, delete, inventory,
  per-lab records in `<LABS_DIR>/.checkpoints/<lab>.json` (the snapshots
  themselves live in Proxmox)
- `lib/checkpoints/backup*.js`: backup mode (vzdump, restore, its checks)
- `lib/proxmox-snapshots.js`, `lib/proxmox-backups.js`: the Proxmox
  snapshot and vzdump / restore API calls
- `routes/checkpoints.js`: the window's read-only API. Changes run as lab
  operations over `/ws/lab`: `checkpoint`, `checkpoint-retry`,
  `checkpoint-rollback`, `checkpoint-delete`
- `public/js/checkpoints*.js`, `public/css/checkpoints.css`: the window
