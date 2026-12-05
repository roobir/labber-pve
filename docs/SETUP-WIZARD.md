# Proxmox setup wizard

**Settings → Connection → setup wizard** prepares a Proxmox VE environment for
labber on a new install. You sign in once as `root@pam` (or another full
administrator). Labber looks at the environment and asks what it needs to know.
It shows a dry-run plan. Once you confirm, it creates its own limited account and
fills in the Connection, Storage and console settings for you.

## What it creates

| Object | Default | Why |
|---|---|---|
| User | `labber-pve@pve` | labber's own account, in the Proxmox VE realm |
| API token | `labber-pve@pve!labber` (no privilege separation); on a re-run a new one under the next free name (`labber-2`, ...) | every API call labber makes |
| Console password | random, 32 characters, on that user | consoles and runbook console steps (Proxmox does not accept tokens for termproxy, bugzilla #6079) |
| Disk storage | an existing storage, or a new folder storage `labber` under an existing directory storage | golden templates, uploads, lab disks |
| Roles + ACLs | see below | nothing is granted on `/` |

| Role | Path | Privileges |
|---|---|---|
| `LabberVM` | `/vms` | VM.Allocate, Audit, Clone, Console, PowerMgmt, Config.* (CDROM, CPU, Cloudinit, Disk, HWType, Memory, Network, Options), GuestAgent.Audit (VM.Monitor on PVE 8), Snapshot, Snapshot.Rollback, Backup (lab checkpoints; verify only warns when they are missing) |
| `LabberNode` | `/nodes/<node>` | Sys.Audit, Sys.Modify (create and apply lab bridges) |
| `LabberStorage` | `/storage/<labber storage>` | Datastore.Allocate, AllocateSpace, AllocateTemplate, Audit |
| `LabberStorageList` | `/storage` | Datastore.Audit (storage picker) |
| `LabberStorageUse` | `/storage/<id>` per storage that already holds templates | Datastore.AllocateSpace, Audit (linked clones land next to their template) |
| `LabberSDN` | `/sdn/zones/localnetwork` | SDN.Use (PVE 8+ checks it when a NIC is attached to a bridge) |
| `LabberStorageAdmin` | `/storage`, opt-in only | Datastore.Allocate, Audit (lets labber create storages later from Settings → Storage) |

Privilege names are checked against the ones the server knows, so the same
wizard works on PVE 8 and 9. Note: on PVE 9 the built-in `PVEAdmin` role no
longer has `Sys.Modify`, so the older "PVEAdmin on /" advice can't create lab
bridges there.

## Checks and questions

The plan lists checks as **blocks** (must be fixed or answered), **check**
(look at this), **note** and **ok**. Questions only show up when they apply to
your environment:

- **Node**: picked automatically when only one node is online. The wizard blocks
  if the node is offline or the cluster has lost quorum.
- **Pending network changes** on the node: labber applies the node's network
  when it creates lab bridges, so it would push these changes live too. Apply or
  revert them in Proxmox first, or confirm they are safe.
- **Existing user or token**: an existing user is reused. A token's secret can't
  be read back, so labber always gets a **new** token (under the next free name)
  and deletes the old one, and the one labber uses today on that Proxmox, only
  after the new one has passed its check and been saved. Anything else using the
  old token stops working then, which is why you have to tick this.
- **Grants on `/` held by labber's own account or its tokens** (for example
  PVEAdmin from an earlier hand-made setup): they reach every path and the new
  token inherits them, so labber would not be limited to the roles below. The
  wizard offers to remove them (ticked by default); if the run fails they are put
  back.
- **Storage**: content types it lacks (`images`, `import`, `iso`) can be added on
  request. It warns about a storage type that can't hold uploads (LVM-thin, ZFS)
  and about low free space. Taken IDs or paths are refused.
- **Storages that already hold templates**: offered so linked clones work.
- **Template VMID range** must not overlap the lab clone range 9000-9999.
- **Replacing an existing connection**: you have to confirm it.
- **Old broad grants of other labber accounts**, such as an earlier
  `labber-pve@pam` with Administrator on `/`, are pointed out but never removed.
  Remove them yourself once the new account works.
- **Admin rights**: the account you signed in with needs Permissions.Modify,
  User.Modify, Realm.AllocateUser, Sys.Audit and Datastore.Allocate on `/`.

## How the admin login is protected

- **https only.** Credentials in the URL are refused.
- **Certificate.** If the certificate is not CA-trusted, the wizard shows its
  SHA-256 fingerprint. Compare it with **node → System → Certificates** (or
  `pvenode cert info`) and confirm. Every admin call is then pinned to that
  fingerprint, with no TLS session reuse. If the certificate changes, the call is
  refused before a password is sent. The fingerprint is **saved** with the
  connection, so after setup every labber call to Proxmox (API, uploads, console
  login and console websocket) stays pinned to it; Settings -> Connection shows
  it. Changing the host or turning "verify TLS" on drops it. After a planned
  certificate change, run the wizard again.
- **Memory only.** The admin login is never written to disk, logged, backed up
  or sent back to the browser. A password login keeps the session ticket. It also
  keeps the password, but only so it can confirm a password change on an existing
  user.
- **15 minutes.** The session ends after at most 15 minutes (activity does not
  extend it). It also ends on success, on **end session**, or on a restart.
- **One owner.** Only the labber user who opened the session can use it. Others
  see who holds it and until when.
- **Failed logins.** After 5 failed admin logins in 15 minutes, the wizard pauses
  logins for all users. Certificate checks have a budget too (30 per 15 minutes),
  since each one makes labber connect to the host and port typed in.
- **TOTP and recovery codes** work for accounts with two-factor authentication.
- **Dry run first.** Applying needs the same plan you reviewed (the server
  rebuilds it from a fresh look at Proxmox and compares) and the node name typed
  as confirmation.
- **Rollback.** If any step before the save fails, what this run created or
  changed is undone in reverse order, nothing is saved in labber, and labber keeps
  working with the token it had. One change can't be undone: a new console
  password on an **existing** user (the old one is unknown). It is set only after
  the new token has passed its check, and if a later step fails the results say
  so, so you can set a password by hand. Deleting the old token happens after the
  save; if that fails, labber already runs on the new token and the results tell
  you to delete the old one by hand.
- **Final check before saving.** The new token signs in and must hold VM.Clone on
  `/vms`, Sys.Modify on the node and AllocateSpace on the storage. The console
  password must sign in too. Only then are the settings saved.
- **Activity log.** It records `setup-wizard.login` (who signed in as which admin)
  and `setup-wizard.apply` (node, user, token name, storage). It never records a
  secret.

## Verify an existing setup (read only)

On a labber that already has a Proxmox connection, step 2 of the wizard offers
**verify current setup (read only)**. Sign in to the same Proxmox labber uses
(the same way as for setup), then press it. Labber compares Proxmox with its
saved connection and reports each line as **ok**, **warn**, **fail** or
**info**, in these sections.

It answers one question first: **does labber work with this setup?** That is
judged by the token's *effective* permissions on every path labber needs, which
Proxmox works out including inherited grants. A setup made another way, for
example by hand with one broad role on `/`, is not reported as broken when the
token can do everything: its differences from the wizard's scoped layout
(missing `Labber*` roles or grants) show as **warn**, under a note that labber
works. **fail** means something labber needs is really missing.

| Section | What it checks |
|---|---|
| Connection saved in labber | host and node, and that the wizard is signed in to that same host; certificate checked by a CA or pinned to a fingerprint |
| This Proxmox | the wizard's own environment checks with the saved settings as answers: node online, quorum, version, disk storage active with the right content types and enough space, template VMID range; unapplied network changes are a **warn** (labber's next bridge would push them live) |
| Labber account | the token's user exists and is enabled, the saved token still exists, other tokens on that user, grants on `/` that make labber broader than its roles, the console account |
| Roles | every `Labber*` role exists and has exactly the privileges the wizard gives it (missing ones fail, extra ones warn) |
| Grants | every grant from the table above is in place |
| Golden templates | each template labber is set up to use (every kind's default and named versions) is on the node, is a template, and sits on a storage where the token can allocate space -- otherwise linked clones of it fail. Other templates on the node are not labber's and are not checked |
| Labber's own sign-in | the saved token signs in and its effective permissions cover what every role gives on every path; the console account signs in |

Template storages and storage admin are read back from the grants that exist,
since labber does not save those answers.

**What it touches:** the admin session only reads (`GET` calls). Labber's own
token only reads too (its version, then its effective permissions, one path at
a time), and the console account signs in once, which issues a ticket that
nothing keeps. Nothing is created, changed or deleted in Proxmox
or in labber's settings, and verify is not written to the activity log. To fix
what it reports, answer the questions and review the plan as for a new setup:
the plan shows the missing pieces as `create` / `update` and keeps the rest
(a re-run always gets a new token, see "Existing user or token" above).
**copy report as text** puts the report on the clipboard, for a note or ticket
(also on a labber opened over plain http).

## Verify against your own Proxmox

The flow is tested against a fake Proxmox (`test/fake-pve.js`). Its API calls
follow PVE's documented shapes. As with `docs/ARCHITECTURE.md`'s known
limitations, check these on your first real run:

- On PVE 8.2+, setting the password of an **existing** user sends
  `confirmation-password`. A token-based admin login can't do that, and the
  wizard asks you to sign in with a password instead.
- Pending network changes are read from the `changes` attribute that
  `GET /nodes/<node>/network` returns next to `data`.
