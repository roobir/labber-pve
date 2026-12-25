# Changelog

## 0.7.4

### Fixed
- **labber stops cleanly.** It ignored the signal to stop, so every stop and
  update took 10 seconds or more and then ended labber in the middle of its
  work. It now stops at once when nothing runs. Otherwise it waits up to 8
  seconds for lab operations, runbooks, template builds, backups and uploads.
- A lab operation that is still cut short is now in the activity log as failed,
  with who started it. A runbook ends as aborted, with the reason.

### Added
- `STOP_WAIT_SECONDS`: how long to wait for running work. See
  [Stopping and updating while something runs](docs/ADVANCED.md#stopping-and-updating-while-something-runs).
- `SECURITY.md`: how to report a vulnerability privately.

### Upgrading
- Pull `:0.7.4` and restart. Existing data stays as it is.
- Kubernetes: the example manifest now gives labber a minute to stop, and
  replaces the pod instead of running two on one data volume for a moment.

## 0.7.3

### Security
- One malformed websocket message from a signed-in user (any role) could stop
  labber: every console, runbook run and lab operation ended, and everyone was
  signed out. Messages are now checked, and an error stays with the client that
  caused it. Console input is limited to 1 MiB per message.

### Fixed
- **labber starts on a new Docker or Podman volume.** The data folder in the
  image belonged to root, so the quick start in the README stopped with
  "EACCES: permission denied, mkdir '/labs/...'".

### Upgrading
- Pull `:0.7.3` and restart. Existing data stays as it is.
- If the quick start failed before, remove the volume that it left behind and
  start again: `docker rm -f labber-pve; docker volume rm labber-labs`. Only do
  this if labber never worked on that volume, because it deletes the data in it.

## 0.7.2

### Security
- A pattern written by a person (console API `expect`, runbook expect /
  failOn, HTTP match) now gets 250 ms to match. A catastrophic pattern such
  as `(a+)+$` could otherwise backtrack for hours and freeze labber for every
  user; it is now stopped and reported (400 on the console API, a failed
  step in a runbook), and the console lock is released.
- API tokens of RADIUS users last at most 7 days (was 30): labber cannot
  re-check their role without their password. Tokens made under the old
  limit end 7 days after they were made.

### Changed
- Stopping a node asks first, in the table view and in the card menu. The
  table's stop button is set apart and outlined red.
- The user menu names the protocol, not a product: "signed in · RADIUS", and
  "local account (RADIUS fallback)" for a break-glass login.
- Header controls share one height and the settings gear is an icon; the
  table hides the repeated lab column when grouped by lab; cards keep their
  meta on one line; the view toggle has no double border; the settings
  menu is lowercase; the login box is balanced.

### Fixed
- Chrome no longer autofills a saved username into "filter nodes".

## 0.7.1

### Security
- The image no longer contains npm, npx, corepack or yarn. labber never
  ran them, but the node base image ships them, and npm's bundled `tar`
  (7.5.22) carried 22 HIGH CVEs that image scanners such as Trivy and
  Sysdig reported against labber 0.7.0. The app itself was not affected.
- The console endpoint's `expect` pattern is limited to 200 characters.
- Findings from Semgrep, Trivy (filesystem) and gitleaks on 0.7.0, fixed or
  explained in place:
  - every file path built from a lab, runbook, run, checkpoint or backup name
    is resolved and refused if it leaves its folder;
  - patterns written by people (runbook expect / failOn / match) are capped
    at 500 characters; the access policy uses literal regexes;
  - runbook template lookups only follow own properties;
  - lab operation options are allow-listed and type-checked;
  - the session cookie has its own name (`labber.sid`) and an explicit path;
  - the GitHub workflow pins every action to a commit;
  - the healthcheck runs in exec form;
  - the k8s example has a namespace, resource limits and a pinned tag.
  By-design patterns (appliance TLS without CA checks, plain HTTP behind the
  ingress, same-origin guard instead of csurf) carry `nosemgrep` reasons.

### Upgrading
- Pull `:0.7.1`. Everyone signs in again once (the session cookie was renamed).

## 0.7.0

### Added
- **Roles: read-only, operator, admin.** Read-only users view labs and
  open consoles and appliance web UIs; operators build, run, power and
  delete labs, checkpoints, runbooks and the Store, and add operator or
  read-only users; admins also change settings, templates,
  authentication and roles, and remove users. Every API route is checked
  in one place, and the page only shows what a role can use.
- **Sign-in through RADIUS** (Settings -> Authentication), for example
  [Radish](https://github.com/roobir/radish), which ships a labber-pve
  device type: the role comes from the `Class` attribute
  (`labber-admin` / `labber-operator` / `labber-readonly`), up to three
  servers, replies without Message-Authenticator refused (Blast-RADIUS).
  Local accounts stay as a fallback: when RADIUS rejects or doesn't
  answer, only when it doesn't answer, or never.
- **Personal API tokens** (user menu -> api & tokens): `Authorization:
  Bearer lbp_...`, acting as you with your role. Up to 90 days for local
  accounts, 30 days for RADIUS users. See [docs/API.md](docs/API.md).
- **API for automation and AI agents:** start and follow deploy /
  destroy / update / bootstrap / checkpoint operations without a
  websocket, and **console commands** that type into a node's serial
  console and return the output (never over a person's session or a
  running runbook).
- **Syslog / SIEM forwarding** of the activity log (Settings ->
  Activity; UDP, TCP or TLS; RFC 5424 or JSON).
- **Table view** of the dashboard next to the cards, grouped by lab or
  flat, sortable, with a filter shared by both views.
- **About -> This server:** version, build commit and running since.

### Changed
- Dashboard and labs window polish: windows as tabs with one user menu,
  usage bars on the Proxmox tiles, a quieter lab row, console and web ui
  as direct buttons on each card (the rest under ⋯), grouped actions,
  line numbers and a status line in the editor.
- Node 24.24.0 in the image.

### Upgrading
- Existing accounts become **admins**; give others their roles under
  Settings -> Users.
- No settings change is needed; RADIUS, tokens and syslog are off until
  configured.

## 0.6.6

### Added
- **Backup checkpoints.** A third checkpoint mode next to exact and clean:
  instead of a snapshot, a zstd **vzdump backup** of every node on a
  storage that accepts backups (labber's own, or another such as a NAS).
  See [docs/LAB-CHECKPOINTS.md](docs/LAB-CHECKPOINTS.md#backup-mode).
  - **live** (vzdump snapshot mode): no downtime, the disks as they are
    at that moment; or **shut down first** (vzdump stop mode): each
    running node is shut down gracefully, its backup starts and it boots
    again straight away.
  - A rollback restores each backup over the node's current VM and
    cold-boots the nodes, managers first. It also works after the lab was
    destroyed and redeployed.
  - Any disk format works (raw full clones too), and the copy lives apart
    from the VMs' own disks.
  - Backups run with the storage's pruning off, so they never delete
    another checkpoint's backup. Partial checkpoints, retry, delete,
    history and the Checkpoints window work as for snapshots; the window
    shows each backup's real size.
  - Checked first: the storage, labber's permissions on it, and room (the
    lab's last backup checkpoint as the estimate).
- **README tour** with an animation per feature, and **demo/**: labber
  against an in-memory Proxmox with invented labs, used to record them
  (`cd demo && npm install && npm run record`). Not part of the image.

### Upgrading
- Backup checkpoints need `VM.Backup` on labber's token. Re-run the setup
  wizard (Settings -> Connection) to add it to the `LabberVM` role; a token
  with `PVEAdmin` already has it. Until then **verify** shows a warning and
  everything else keeps working.
- Restoring a backup replaces the VM's disks: the VM's own snapshots, so
  snapshot checkpoints of the same lab, are lost on the restored nodes
  (the check says so first). A restored linked clone becomes a full copy.

## 0.6.5

### Added
- **Lab checkpoints.** Snapshot every node of a lab under one name, run an
  upgrade (or anything else), then roll the whole lab back and run it
  again. A rollback brings back each node's disks, software version, boot
  volumes, licence and HA state. Made for testing upgrade pipelines over
  and over. See [docs/LAB-CHECKPOINTS.md](docs/LAB-CHECKPOINTS.md).
  - **exact** (default): taken live with each running node's RAM; a
    rollback resumes every node running, where it was, without a boot.
  - **clean**: each running node is shut down gracefully (never forced),
    snapshotted disk-only and started again; a rollback cold-boots the
    nodes, managers (Panorama, FortiManager, FMC, an SMS) first.
  - Stopped nodes get a plain disk snapshot either way and stay stopped
    after a rollback; a lab with every node stopped is recorded as clean.
  - **Checked before anything changes**: name, labber's permissions, that
    every disk can be snapshotted (qcow2 on directory storage), and room
    for the RAM copies. The form shows the result and stays disabled while
    there is a problem.
  - **A node that fails does not stop the others.** The checkpoint is then
    partial: **retry failed** redoes only the failed nodes, **delete**
    discards it. A partial checkpoint cannot be rolled back to.
  - A rollback warns when the lab file changed since the checkpoint (old
    NICs come back; run update afterwards) and refuses when a node was
    redeployed.
- **Checkpoints window** (top bar, and **checkpoints** on each lab header):
  every checkpoint of every lab, plus any other Proxmox snapshot on lab
  VMs, with age, size of the RAM part and the storage's free space. Tick
  several and delete them in one go, across labs. More than 3 checkpoints
  in a lab gets a warning.
- **History** of checkpoint operations per lab (last 50 runs, with their
  output), so a run's log survives closing the page or a restart. Each
  checkpoint shows how often it was rolled back to.

### Upgrading
- labber's Proxmox token needs `VM.Snapshot` and `VM.Snapshot.Rollback` on
  the lab VMs. Re-run the setup wizard (Settings -> Connection) to add them
  to the `LabberVM` role; a token with `PVEAdmin` already has both. Until
  then **verify** shows a warning ("optional features are off"), and
  everything else keeps working.
- Full clones (`full: true`) on a directory storage may be raw files, which
  Proxmox cannot snapshot; the checkpoint check names them and the fix.

## 0.6.2

### Added
- **Telling labs apart on the dashboard.** Every lab gets a fixed colour,
  worked out from its name, so it is the same in every window and never
  changes while the lab exists. The colour marks the lab's header, the
  stripe on each of its node cards, the title bar of its console and
  **web rp** windows, their taskbar chips when minimized, and the labs and
  topology lists. Cards and windows also name their lab, so two labs that
  both have a `node1` can no longer be confused
  (`node1 · f5-lab console`).
- **One-row lab header** on the dashboard: name, nodes running, node types,
  a short reservation badge (full text and note on hover) and the lab-wide
  buttons, now including **topology**, which opens the viewer straight on
  that lab. The header stays pinned at the top while you scroll through its
  cards, and wraps cleanly on narrow screens.
- **Labs that are not deployed** get their own list at the bottom, with
  reserve and editor buttons.
- **Proxmox tags**: every lab VM is tagged `labber` and `lab-<name>`, so the
  Proxmox UI can filter and colour a lab's VMs (Datacenter -> Options ->
  Tag Style). Tags already on the VM, for example copied from its template,
  are kept.

### Changed
- **One type scale** (`--text-xs` to `--text-xl`) replaces 13 slightly
  different font sizes across every window. All form controls use
  JetBrains Mono, and the one place that asked for an unloaded font weight
  (600) now uses bold.
- Dashboard styles moved out of `style.css` into `dashboard.css` and
  `card-panels.css`; window dragging moved into `window-drag.js`.

### Upgrading
- No settings or data changes. Labs that are already deployed get their
  Proxmox tags the next time you press **update** on them; new deploys are
  tagged straight away. Tagging uses the `VM.Config.Options` permission
  labber already needs.

## 0.6.1

### Security
- **`ws` 8.23.0** (was 8.21.1): CVE-2026-140009, HIGH -- a remote party
  could exhaust memory through unbounded automatic pong replies. `ws` carries
  the console, deploy and runbook websockets. Pinned exactly.

### Added
- **Verify an existing setup, read only** (Settings -> Connection -> setup
  wizard, step 2, on a labber that is already set up): checks whether labber
  works with the setup it has, made by the wizard or by hand, and changes
  nothing in Proxmox or in labber's settings. The report covers the saved
  connection (host, pinned or CA-checked certificate), this Proxmox (node,
  quorum, version, disk storage, content types, space, VMID range), labber's
  account and token, roles, grants, the golden templates labber is set up to
  use (on the node, a template, on a storage the token can allocate space
  on), and labber's own sign-ins (token and console account). **copy report
  as text** puts it on the clipboard, also over plain http.
- The verdict is judged by the token's *effective* permissions on every path
  labber needs, as Proxmox works them out including inherited grants. A
  working setup made another way (for example one broad role on `/`) shows
  its differences from the wizard's scoped layout as warnings under "labber
  works"; **fail** means something labber needs is really missing -- such as
  PVEAdmin on Proxmox VE 9, which lacks Sys.Modify for lab bridges.

### Upgrading
- From 0.6.0: pull `ghcr.io/roobir/labber-pve:0.6.1` and restart. Nothing to
  migrate. A good first step on an existing setup is **verify**: it only
  reads.
- Rollback: run `:0.6.0` again; nothing 0.6.1 adds is stored.

## 0.6.0

### Added
- **Proxmox setup wizard** (Settings -> Connection -> setup wizard): sign in
  once as `root@pam` or another administrator (password with optional TOTP,
  or an admin API token). labber looks at the environment, asks only the
  questions that apply, shows a dry-run plan and, once you type the node
  name, creates its own limited account: user `labber-pve@pve`, an API
  token, a random console password, a disk storage (existing, or a new
  folder storage), and scoped roles on `/vms`, `/nodes/<node>`,
  `/storage/...` and `/sdn/zones/localnetwork` -- nothing on `/`. The new
  token must pass a permission check before anything is saved; if a step
  fails, the run is undone and labber keeps the connection it had. See
  docs/SETUP-WIZARD.md.
- The admin login stays in this labber's memory only, for at most 15
  minutes, one owner at a time, with a cap on failed logins; it is never
  written to disk, logged or sent back to the browser.
- Running the wizard again over an existing setup: grants on `/` held by
  labber's own account or its tokens (for example PVEAdmin from a hand-made
  setup) are listed and, ticked by default, removed. A new token is created
  under the next free name and the old one is deleted only after the new one
  has been checked and saved.
- **Pinned Proxmox certificate**: with "verify TLS" off, the SHA-256
  fingerprint you confirm in the wizard is saved, and every later call to
  Proxmox -- API, uploads, console login and console websocket -- is
  refused if the certificate changes. Settings -> Connection shows it;
  changing the host or turning "verify TLS" on drops it.

### Changed
- **New labs start on the managed network**: while the labber gateway is
  ready, the new-lab wizard opens with a managed `mgmt` link with one
  endpoint per node (net0) that follows nodes as they are added, removed or
  renamed. Edit its endpoints, or untick "managed", to make it an ordinary
  link; switch the default off in Settings -> Lab mgmt network ("new labs
  start on this network"). Existing and hand-written labs are not changed.
- `.env.example` no longer suggests PVEAdmin on `/`: it is broader than
  needed and, on Proxmox VE 9, lacks the Sys.Modify that creating lab
  bridges needs. Use the wizard, or the roles listed in docs/SETUP-WIZARD.md.

### Upgrading
- From 0.5.x: pull `ghcr.io/roobir/labber-pve:0.6.0` and restart. Nothing
  to migrate; your current Proxmox connection keeps working. The wizard is
  optional -- run it to move to the scoped account (it offers to remove an
  old broad grant on `/`).
- A Proxmox behind a reverse proxy: enter its URL without a port
  (`https://proxmox.example.com` means 443); Proxmox itself is on `:8006`.
- Not yet tested against every real Proxmox write path: on the first run,
  check that the new token works and consoles still open. See "Verify
  against your own Proxmox" in docs/SETUP-WIZARD.md.
- Rollback: run `:0.5.1` again. It ignores the saved certificate
  fingerprint; Proxmox objects the wizard created stay and keep working.

## 0.5.1

### Added
- **Lab management network (labber gateway), optional and off by default**:
  one small OpenWrt VM gives lab nodes their management addresses on an
  isolated bridge, so labs no longer need someone else's DHCP. labber
  deploys it over the serial console with its upstream link unplugged and
  only plugs it in after proving the upstream side is safe (static, no DHCP
  served, DHCP blocked). It then manages it over SSH with a host key pinned
  before the first connection. Opt in per lab with a `managed: true` link
  (or the wizard's *managed lab network* option): each node's address is
  reserved from its MAC before it boots, shown on its card, and web rp, the
  API relay and runbook HTTP steps reach it through the gateway. Optional
  port forwards (`gateway:20000/30000/40000 + n` for ssh/https/http),
  opt-in outbound NAT to an allow-list, DHCP leases and reservations, a live
  event feed and read-only diagnostics. See docs/MGMT-NETWORK.md.
- **Move a deployed lab onto the managed network and back**, licence-safe:
  MAC, NIC slot, model and UUID are pinned first and verified after, with a
  dry run first and a copy of the lab file. Live (link held down until the
  address is reserved) or shut down / change / start. Labs that share a
  licensed node's MAC share its address.
- **Restore from the backup repository** (Settings -> Backup): list the
  backups, dry-run one, restore it. Additive unless "overwrite" is ticked
  (replaced files are saved first); deploy state comes back only when its
  VMs still exist under labber's names; secrets are never in a backup.
- Backups now include the managed network (settings, reservations, events)
  -- never the gateway's SSH key or console password.
- Dashboard: per lab, "n of m running", **start all**, **stop all** and
  **open in editor**.
- New built-in runbook `labber-gateway-first-boot` and device kind
  *OpenWrt (labber gateway)*.

### Fixed
- `update` no longer gives an unpinned NIC a new random MAC when its bridge
  changes -- that could cost a MAC-bound licence.
- With a `switchMode` set, `update` never starts a node that was stopped.

### Changed
- One **Templates** window: the golden templates list and hardware editor
  moved there from Settings -> Templates, above "build a new version".
- Accessibility: Escape closes a window (never while typing in a field), a
  visible keyboard focus ring, keyboard-operable settings navigation and
  labs list, labelled close / minimize buttons and status dots, status
  messages announced. Buttons, inputs and tabs have a visible outline
  (3.1:1); no text below 12 px.
- The UI font is served by labber-pve itself (no Google Fonts request), so
  it also looks right with no internet.

### Container image
- Node.js 24.22.3 (security release). ssh2's optional native add-ons are
  not installed and its bundled test keys are removed; the build refuses any
  private key left in `node_modules`.
- k8s example: no service-account token, `runAsNonRoot`, seccomp
  `RuntimeDefault`, read-only root filesystem.

### Upgrading
- From 0.4.x: pull `ghcr.io/roobir/labber-pve:0.5.1` and restart. No
  migration and nothing to configure; existing labs work unchanged and the
  managed network stays off until switched on in Settings.
- Read-only root filesystem: if you copy the new k8s example, the app still
  writes only to `/labs`.
- Rollback: run `:0.4.2` again. Files 0.5.1 adds under `/labs` (managed
  network settings, reservations) are ignored by 0.4.2.

## 0.4.2

### Added
- **Per-template size for the generic kinds**: Generic Linux (qcow2) and
  Generic Linux (ISO install) ask for cores and memory when building a
  template version (blank keeps 2 cores / 2048 MB), so a large and a small
  appliance can share one kind. Settings -> Templates shows each version's
  size, and the new-lab wizard's hints follow the version a node picks.
  Vendor kinds keep their fixed profile; set their size per node in the lab.
- A template's own size (built, edited with "edit hw", or added by hand from
  Proxmox) is now what its clones get and what `update` compares against.

### Fixed
- `update` no longer puts a vendor profile's cores/memory back on clones of
  a template whose hardware was changed with "edit hw". Templates edited
  before 0.4.2: open "edit hw" and save once so labber-pve records the size.
- web rp: the F5 home page no longer shows the whole GUI nested inside its
  own content area. Logging in through the embedded view is unchanged.
- Finishing an ISO-installed template now deletes the installer ISO that
  labber-pve uploaded for it (only that file; a failed delete is a warning).
- `TEMPLATE_ID_SONIC_VS` is read at first start like the other kinds.

### Security
- Changes and websockets sent from another site's page (including a lab
  appliance's own web UI under the web rp domain, which is the same site)
  are refused, so a page can't act with a signed-in user's session cookie.
  Scripts and curl (no `Origin` header) are unaffected.
- The client address used for the login lockout, the public-stats IP
  allow-list and the activity log is read from `X-Real-IP` /
  `X-Forwarded-For` only when the connection comes from a private or
  loopback address (a reverse proxy or ingress) or `TRUST_PROXY` is set.
  Behind a proxy nothing changes; a client connecting from a public address
  can no longer pick its own IP.
- Dependencies updated (undici TLS-validation bypass, multer, body-parser,
  qs, follow-redirects): `npm audit` reports 0 vulnerabilities.

### Changed
- Settings, users, API tokens, lab files and lab state are written to a temp
  file and renamed into place, so a crash or full disk can't leave them
  half-written. A damaged `proxmox.json`, `users.json` or
  `api-tokens.json` now stops with a clear error instead of being replaced
  by defaults on the next save (which could wipe every user).
- The terminal (xterm) and topology (cytoscape) libraries are served by
  labber-pve itself, pinned in `package.json`, instead of from a CDN:
  consoles and the topology view work on a network without internet access.
- API relay: a token that passed is remembered for a minute (by its hash), so
  a burst of relay calls pays for the bcrypt check once; revoking a token
  takes effect immediately.
- UI: native controls (number boxes, file pickers, date pickers) follow the
  dark theme; labs that aren't deployed are one line each on the dashboard;
  long lab names wrap after a hyphen; destroy and delete are red.

### Upgrading
- No settings or `/labs` volume changes: pull `:0.4.2` and recreate the
  container. Signed-in users are signed out by the restart, as before.
- A file in `/labs/.config` that is not valid JSON now prevents sign-in or
  Proxmox access with an error naming the file, instead of being silently
  reset. Restore it from a backup (Settings -> Backup) or fix it by hand.
- Behind a reverse proxy on a *public* address, set `TRUST_PROXY=1` so the
  real client address is still used.

## 0.4.1

### Security
- Node.js pinned to 24.22.1 (`node:24.22.1-alpine`) for a Node.js security
  fix. Images up to 0.4.0 used the moving `node:24-alpine` tag and were
  built on Node 24.21.0. Check a running container with `node -v`.

### Upgrading
- No changes to the app, settings or the `/labs` volume: pull `:0.4.1` and
  recreate the container.

## 0.4.0

### Added
- **Activity log** (Settings -> Activity): every change made in the app --
  who, when, from which address, and how it ended (ok / failed / denied /
  aborted). Lab saves, deploys, destroys, bootstraps and updates; node power,
  mgmt IP and identity; consoles opened and for how long; runbook runs,
  aborts and edits; Store, settings, template, user and token changes;
  changes sent through the API relay (under the token's label); sign-ins,
  failed sign-ins and lockouts. Values are never logged (no passwords or
  secrets, nothing typed in a console), and nothing in the app can edit or
  delete an entry. Filter by text, user, kind and date; export to CSV.
  - Kept as one file per day in `<LABS_DIR>/.audit/` for
    `AUDIT_RETENTION_DAYS` (default 90), and printed to stdout as
    `audit {...}` lines so the container log keeps its own copy
    (`AUDIT_STDOUT=off` to stop that).
  - **most active**: changes per user as a chart -- labs, runbooks, consoles
    and other changes -- for the last 7 days, 30 days, all time or all three,
    with a table view.
  - The labs window shows each lab's last few changes and who made them,
    with a link to its full activity.
- **Backups to a Git repository** (Settings -> Backup): labs, every runbook
  version, the activity log and settings without their secrets, committed to
  a folder of a GitHub, GitHub Enterprise Server or Forgejo / Gitea
  repository -- one commit per backup, so the repository's history is the
  backup history. Monthly by default (or weekly), plus "back up now".
  - Never included: the Store, the Proxmox token / password, password and
    API-token hashes, the backup token.
  - The server type is detected; no user name is needed. A self-signed
    server can be trusted by pasting its certificate, or TLS verification
    can be switched off.
  - The dashboard warns when the last backup failed, or when there has been
    no good backup for 40 days (monthly) / 10 days (weekly).
  - docs/BACKUP.md, including how to restore.
- **Lab export, import and duplicate** (labs window): export the saved lab
  file as an exact copy, or a clean copy without node uuid / mac pins and
  management IPs; import a `.lab.yml` as a new lab, with a list of the
  templates, runbooks and Store entries it needs that this labber lacks;
  duplicate a lab as a new, clean copy. None of them ever replaces a lab.
- `npm test`: the first tests in the repository (`test/`, Node's built-in
  runner, no new dependencies). They are not part of the container image.

### Changed
- **Runbook library**: one card per runbook, showing its default version
  (the one a lab or run uses when it names none: highest locked, else highest
  draft) and any newer drafts; older versions fold away and stay runnable.
  Hover a version's description for its changelog.
- `f5-load-config` 1.3: waits for the F5 to answer again after applying the
  configuration, and retries the save. A config that restarts the F5's REST
  service while it loads got "HTTP 502 Proxy Error" from 1.2's save.

### Upgrading
- Nothing to do: no new settings are required, and existing labs, runbooks,
  Store entries, users and settings are read as they are. An upgrade from
  0.3.3 and a rollback to 0.3.3 were both tested on the same data volume.
- New optional environment variables: `AUDIT_RETENTION_DAYS`,
  `AUDIT_STDOUT`.
- Bootstrap entries that name no version now get `f5-load-config` 1.3 (unless
  you locked an older version).
- The volume gains `.audit/` (the activity log) and, once backups are set up,
  `.config/backup.json`.

## 0.3.3

### Added
- **Rebuild an F5 HA pair to the state it was in.** Export each member of a
  working sync-failover pair, destroy the lab, and its lab file brings the
  pair back -- configs, encrypted values, device trust, device group, sync --
  with no manual steps. Verified on BIG-IP 17.5.1.5 with LTM + ASM. See
  docs/RUNBOOKS.md "Rebuilding an F5 HA pair" and
  `labs/f5-ha-pair-restore-example.lab.yml`.
  - `f5-set-master-key` (new): gives a fresh BIG-IP the master key saved by
    the export, so encrypted values (monitor passwords, key passphrases, ASM
    bot-signature data) load as they are. Run it before provisioning ASM.
  - `f5-cluster-pair` (new, 1.3): names each device after its hostname, sets
    the config-sync / failover / mirror addresses, builds device trust
    (reset, retry while F5's device management restarts, confirm), creates
    the sync-failover group, syncs, and waits until both nodes read In Sync
    and one is ACTIVE, the other STANDBY. Safe to run again.
  - `f5-export-config` 1.3: cluster members export cleanly (folder
    device-group lines, datasync and ASM device-sync objects left out),
    optional master-key capture into a secret Store entry, the source's
    cluster settings recorded as comments.
  - `f5-load-config` 1.2: tidies the same cluster-only references on the F5
    before checking the file, so configs exported earlier load too.
- **Bootstrap `waitFor: <node>`**: an entry waits until other nodes have
  finished their bootstrap (loops are refused when the lab file is checked).
  A second node input takes a node name: `inputs: { peer: f5-2 }`.
- Template filter `| sha512crypt` (a salted `$6$` password hash, masked in
  logs like the secret itself).
- Store writes from runbooks can be `type: secret` (only replacing a secret
  in the runbook's own group); http `extract` rules can be `secret: true`.

### Fixed
- **Check Point `checkpoint-first-time-config` 1.4** now configures a fresh
  Gaia clone end to end (verified on R82): the expert password is set with
  `set expert-password-hash` and saved; while waiting for the expert prompt
  it presses Enter (Gaia loses the Enter sent with the password); answers the
  reboot confirmation. `config_system` uses its documented long options;
  `install_ppak` is gone. `checkpoint-sms-add-gateway` / `-cluster` 1.2 get
  the same expert-login fix.

### Upgrading
- Built-in runbooks are seeded as new versions; your existing versions are
  never overwritten. If you locked an older version, "latest" keeps using it
  until you lock the new one -- or pin `version:` in the lab file.

## 0.3.2

### Fixed
- **Runbooks could store a value cut off mid-arrival** from the console: output
  arrives in pieces, so an expect with `as:` could keep `192.0.2.1` while the
  rest of `192.0.2.147` was still on its way (seen with a DHCP management IP),
  or a return code of `1` instead of `127`. A capture that ends at the last
  character received is now only accepted once the output pauses (1.5 s); the
  line's own newline normally settles it at once. Fixes every runbook,
  built-in or your own, with no new runbook versions. Expects without `as:`
  are unchanged.

## 0.3.1

### Fixed
- **web rp behind nginx / NPMplus returned 502** for F5, Palo Alto and Panorama:
  pages the proxy edits were sent with both `Content-Length` and
  `Transfer-Encoding`, which nginx rejects (HAProxy and Traefik tolerate it).
  Replies are now framed cleanly, with no hop-by-hop headers from the device.
- A device dropping the connection mid-reply no longer leaves the browser
  waiting: the frame shows an error page, or the reply ends at once.
- The web rp's cache of edited PAN-OS files no longer stores `Set-Cookie`, so
  a cookie meant for one user is never served to another.

### Docs
- nginx / NPMplus settings for the web rp host (header buffers, timeout).

## 0.3.0

### Changed
- **Node 24** (was Node 20, now end-of-life). Measured on the same workload:
  API ~15% faster, static files ~2x, same start-up. Connections to lab
  appliances keep Node 20's TLS tolerance (1024-bit DH still works).
- **web rp is a more transparent proxy**: the device's own origin is sent as
  Origin (requests and websockets), redirects to the device's own address stay
  on the proxy, cookies become host-only. Readable error pages inside the frame.
  New maximize and pop-out buttons on the embedded window.
- Large files split along their features (deploy, lab state, dashboard cards,
  new-lab wizard, web rp proxy) with no change in behavior.

### Added
- **Template editor** (Settings -> Templates): every kind's versions, the
  default, which labs use each; add a template built by hand in Proxmox, make
  default, rename, remove (mapping only), check it suits its kind, edit hw.
- **Template uploads check first**: file type for the kind, version conflict,
  storage content types, free space, VMID -- before any multi-GB upload.
- **Check Point** from one Gaia template: runbooks to move a clone off the
  install-time IP, set interfaces, run the first-time configuration as
  standalone / gateway / cluster member / management server, and have the
  management server add gateways and ClusterXL clusters. Guide and five sample
  labs in docs/CHECKPOINT.md (runbooks are drafts until run on your Gaia).
- `GET /healthz` and a container HEALTHCHECK; a dashboard banner when Proxmox
  can't be reached or isn't configured.
- Runbook engine: `fail` step, `when` lists (all must hold), templated `equals`.

### Fixed
- Staged template images are removed from Proxmox after import (they stayed
  forever); concurrent template builds no longer pick the same VMID; ISO
  templates no longer keep the installer ISO attached (finalize refuses while
  the VM is still running).
- "edit hw" failed for templates without a SCSI controller (e.g. Nexus 9000v).
- Removed or renamed template versions could reappear after a restart.
- Higher-contrast dim text; README: the web rp listener answers 404 (it always
  starts) when no GUI domain is set.

### Upgrading
- No data migration: keep the /labs volume. Back it up first, pin `:0.3.0`,
  keep `:0.2.2` to roll back to (it reads everything 0.3.0 writes; only the new
  Check Point runbooks wouldn't run there).
- The container image stays two-stage and arm64-safe; all dependencies are
  pure JavaScript.

## 0.2.2

### Fixed
- **The live deploy / bootstrap log no longer freezes behind a reverse
  proxy.** A long quiet runbook step (an appliance still booting) let the
  proxy drop the log's WebSocket while the work carried on. The server now
  pings every WebSocket every 25 s, bootstrap prints `still running "<step>"`
  once a minute during a long step, and a connection that still drops
  reconnects and is replayed everything it missed. Selecting a lab also shows
  its latest operation's log.
- **`f5-first-boot` read the DHCP address only once** and failed when the
  network service was still restarting after the login. It now waits up to two
  minutes for the address. The same fix ships as `f5-first-boot-dhcp`, a new
  runbook name, so an existing library gets it without editing `f5-first-boot`.
- Library seeding never overwrites an existing runbook version, so edit your
  copy of `f5-first-boot` (replace the "Read the management IP" step) or use
  `f5-first-boot-dhcp`.

### Added
- `f5-first-boot-finish`: finishes a first boot that stopped after the
  password change (reads the IP, saves, stores it on the node). Running
  `f5-first-boot` again cannot work at that point.
- `docs/RUNBOOKS.md`: how resume works (progress is the count of finished
  entries in a node's `bootstrap:` list, so an entry can be swapped in place).

### Changed
- **Much less load on Proxmox and the browser.** One Proxmox call per
  dashboard refresh instead of one per node (shared for 2 s between the status
  and stats endpoints and every open tab); Proxmox connections are pooled;
  the Runs tab re-reads only changed run files; lab files are parsed once per
  change; hidden browser tabs stop polling; responses are gzip-compressed; the
  lab log terminal is built only when there is output to show.
- Dependency security updates (`npm audit` is clean): express, multer,
  js-yaml, undici, qs and proxy-addr, within the same version ranges.

### Container image
- The two-stage, arm64-safe Dockerfile from 0.2.1 is unchanged. The new
  dependency (`compression`) and the updated ones are pure JavaScript, like the
  rest, so the build still installs them on the build machine and copies the
  result; nothing runs under QEMU emulation. Keep that Dockerfile as it is.

## 0.2.1

### Fixed
- The container image failed to build for arm64 on GitHub Actions: Node
  crashed with "Illegal instruction" while installing packages under
  emulation. The Dockerfile is now a two-stage build that installs the
  (pure JavaScript) dependencies on the build machine and copies the result,
  so no step runs under emulation. 0.2.0 has the same code but no published
  image; use 0.2.1.

## 0.2.0

### Added
- **Runbooks** — reusable, versioned device automation: serial-console
  steps (`expect`/`send`/`paste`), REST/XML API steps with polling, retries
  and chunked uploads, steps that save a node's management IP or write to
  the Store. Draft / locked versions, "new version" and "copy as", and a
  live run view with the node's console. See `docs/RUNBOOKS.md`.
- **Store** — named passwords, text and per-node licenses (registration
  key, license text, UUID + MAC), with edit history and usage checks.
- **Lab bootstrap** — per-node runbooks in the lab file run after deploy
  (nodes in parallel), with resume-after-failure, rollback of failed
  builds, and lab `vars:` for copy-and-repoint labs.
- **Shipped runbooks** (drafts): F5 BIG-IP first boot (DHCP or static),
  web password change, Setup Utility, license, module provisioning, config
  export and load; FortiGate, FortiManager, PAN-OS/Panorama, Nexus 9000v,
  Catalyst 8000V and Cisco FTD/FMC first boot and config load.
- **Console lock** between runbooks and people, with explicit take-over.
- **Presence** indicator and **lab reservations** (non-blocking notices).
- Settings → About panel; `tools/scf-repair.py` for stored F5 configs.

### Changed
- Terminal panes are bottom-aligned and refit when their container
  resizes (no more half-clipped last line).
- Request bodies up to 10 MB; Store values up to 5 MB.

### Fixed
- Web-rp hostnames are matched case-insensitively (labs with capitals).
