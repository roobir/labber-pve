# labber-pve

A YAML-defined network/security lab builder for **Proxmox VE** — clone
golden VM templates (Palo Alto PAN-OS/Panorama, Check Point, F5, FortiOS,
Cisco, and more), wire them together with auto-provisioned Linux bridges,
and get a browser-based console + live status dashboard. Everything runs
through Proxmox's own REST API — no libvirt, no host socket mount, no
privileged container.

<p align="center">
  <img src="docs/media/new-lab.gif" alt="Building a three-node lab in the new-lab wizard and deploying it" width="900">
</p>

## A quick tour

Recorded against labber's demo harness ([demo/](demo/)): an in-memory
Proxmox with invented labs, vmids, MACs and documentation-range addresses,
running labber's real code. `cd demo && npm install && npm run record`
re-records every animation.

### Build a lab, deploy it

Pick node kinds and versions, wire interfaces into links, **create**, then
**deploy**: labber clones each node from its golden template, creates the
lab's bridges, wires every NIC and boots the lab, streaming each step. Every
lab is also a plain YAML file you can edit.

### See how it is wired

<img src="docs/media/topology.gif" alt="The topology window drawing two labs" width="900">

### Open a device's own web UI inside labber

**Access → web ui** opens the appliance's own GUI in a labber window,
through labber's reverse proxy, so you need no route to the lab network.
Recorded on a real labber with a real F5 BIG-IP. See
[Reaching a node's web UI](#reaching-a-nodes-web-ui).

<img src="docs/media/reverse-proxy.gif" alt="An F5 BIG-IP's own web UI open inside a labber window, browsing to the virtual server list" width="900">

### Snapshot a lab, upgrade, roll back

**Lab checkpoints** snapshot every node under one name. Run your upgrade
pipeline, roll the whole lab back, and run it again. **exact** keeps each
node's RAM, so a rollback resumes every node running in seconds. **clean**
shuts the nodes down first and snapshots only the disks. Everything is
checked before a VM is touched. See [docs/LAB-CHECKPOINTS.md](docs/LAB-CHECKPOINTS.md).

<img src="docs/media/checkpoints.gif" alt="Taking an exact checkpoint of a three-node lab and rolling back to it" width="900">

**backup** mode takes a zstd vzdump backup of every node instead of a
snapshot. It works with any disk format, can live on another storage (a
NAS), and survives destroying and redeploying the lab.

<img src="docs/media/checkpoint-backup.gif" alt="Taking a backup checkpoint to a NAS storage, shutting each node down first" width="900">

### A managed lab network (labber gateway)

One small OpenWrt VM serves DHCP to an isolated lab management bridge.
Labs opt in with `managed: true`. Every node gets a reserved address and
optional port forwards (ssh, https) on the gateway, and you can test the
gateway, watch leases and events, and run diagnostics from Settings. See
[docs/MGMT-NETWORK.md](docs/MGMT-NETWORK.md).

<img src="docs/media/labber-mgmt.gif" alt="The lab management network settings: gateway test, DHCP leases, events, and node access" width="900">

### Runbooks

Versioned automation made of serial-console, REST / XML-API and lab steps,
with built-ins for first boot, licensing and HA on each vendor. The **Store**
holds passwords, per-node licences and saved configs. See
[docs/RUNBOOKS.md](docs/RUNBOOKS.md).

<img src="docs/media/runbooks.gif" alt="Searching the runbook library, then the Store and Runs tabs" width="900">

### Golden templates

One template per vendor and version. Build them in the browser from a
vendor's qcow2, raw, vmdk or ISO, and pick a version per node in a lab.

<img src="docs/media/templates.gif" alt="The templates window listing golden templates per vendor and version" width="900">

### Set Proxmox up in a minute

The **setup wizard** signs in to Proxmox once as an admin (kept in memory
for at most 15 minutes, never saved), checks the environment, shows a dry
run, then creates labber's own least-privilege user, roles, token and
storage. See [docs/SETUP-WIZARD.md](docs/SETUP-WIZARD.md).

<img src="docs/media/setup-wizard.gif" alt="The setup wizard: certificate check, admin sign-in, dry-run plan, apply" width="900">

### Every change on record

The activity log records who changed what, when, from where and how it
ended: deploys, consoles, runbook runs, settings and sign-ins. It never
records values or secrets.

<img src="docs/media/activity.gif" alt="Settings, Activity: the activity log" width="900">

## Why

- **Console access and per-VM status come from Proxmox itself** (its
  `termproxy`/`vncwebsocket` endpoints — the same ones its own web UI
  uses), not a custom noVNC/SSH bridge.
- **Cloning is Proxmox's own linked-clone feature**, not hand-managed
  qcow2 overlay files.
- **A plain HTTPS API client.** Runs anywhere with network access to
  your Proxmox node — Docker, Podman, k3s/k8s, or OpenShift — without
  being tied to the hypervisor itself.
- **Build templates straight from the browser.** Upload a vendor's
  qcow2/raw/vmdk (or ISO) and the app builds + registers the Proxmox
  template for you, no SSH or host filesystem access needed.
- **Runbooks: repeatable device setup.** First boot, passwords, static
  IPs, licenses, module provisioning and config load/export for the
  vendors above, driven over each device's serial console and management
  API, versioned and shareable between engineers — and runnable
  automatically right after a lab is deployed.

## More, recorded on real labs

| | |
|---|---|
| ![Deploying an F5 lab with runbooks](docs/screenshots/deploy-f5-bootstrap.gif) Deploy an F5 lab and bootstrap it with runbooks: first boot, licence, module provisioning, config load | ![Browser console](docs/screenshots/console-palo-alto.gif) Console access straight from Proxmox's own termproxy: no SSH, no separate VNC client |
| ![API relay](docs/screenshots/api-relay.gif) Reach a lab node's real management API through labber, for your own automation | |

## Quick start

Only two secrets are required to boot the app — everything else
(Proxmox connection, template VMIDs, disk storage) is configured
**after** first boot, from the in-app Settings page, and takes effect
immediately with no restart.

```bash
# 1. Generate the two required secrets (no local Node.js needed)
podman run --rm ghcr.io/roobir/labber-pve:0.7.0 \
  node -e "console.log(require('bcryptjs').hashSync('yourpassword', 10))"   # DASHBOARD_PASSWORD_HASH
openssl rand -hex 32                                                         # SESSION_SECRET

# 2. Run it (Docker or Podman)
docker build -t labber-pve .
docker run -e DASHBOARD_PASSWORD_HASH=... -e SESSION_SECRET=... \
  -p 8080:8080 -v ./labs:/labs labber-pve
```

Or run the published image (built by this repo's GitHub Actions workflow
for amd64 and arm64) instead of building it yourself:

```bash
podman run -d --name labber-pve \
  -e DASHBOARD_PASSWORD_HASH=... -e SESSION_SECRET=... \
  -p 8080:8080 -p 8081:8081 -v labber-labs:/labs \
  ghcr.io/roobir/labber-pve:latest
```

Everything the app creates (settings, users, the Store, runbooks, lab
state) lives under `/labs`, so keep that volume across upgrades. To
update, pull the new image and recreate the container. Pin a version tag
(`:0.7.0`) rather than `:latest` for anything you depend on.

k3s/OpenShift: `kubectl apply -f k8s/pvc.yaml`, fill in
`k8s/secret-example.yaml` with real values and apply it as a Secret
(don't commit the filled-in version), then
`kubectl apply -f k8s/deployment.yaml`.

<img src="docs/media/login.gif" alt="Signing in to labber" width="640">

Then log in, open **Settings -> Connection** and run the **setup wizard**.
It signs in to Proxmox once as root or an admin. That login is kept in memory
for at most 15 minutes and never saved. The wizard checks the environment, asks
what it needs to know, shows a dry-run plan, and then creates labber's own
least-privilege user, roles, API token, console password and disk storage, and
fills in the settings. See [docs/SETUP-WIZARD.md](docs/SETUP-WIZARD.md). You can
also fill the fields in by hand (`.env.example` has the `pveum` commands). After
either, add golden template VMIDs for the device kinds you'll use. On a labber
that is already set up (by the wizard or by hand), the wizard's **verify current
setup** button checks that labber works with it -- token, effective permissions,
storage, golden templates, console sign-in -- and reports what is missing,
without changing anything.

## Lab YAML schema

```yaml
nodes:
  panorama1:
    kind: paloalto_panorama   # must match a key in lib/vendor-profiles.js
  pa-fw1:
    kind: paloalto_panos
    cores: 8                  # optional -- overrides just this node's clone (default: its template version's size)
    memory: 16384              # optional, MB
    full: true                  # optional -- full clone instead of linked clone

links:
  - name: mgmt
    external: true             # reuse an existing bridge instead of provisioning one
    bridge: vmbr0
    endpoints:
      - { node: panorama1, interface: net0 }
      - { node: pa-fw1, interface: net0 }

  - name: inside                # no `external:` -> auto-provisioned isolated bridge
    endpoints:
      - { node: pa-fw1, interface: net1 }
      - { node: pa-fw2, interface: net1 }
```

Any NIC a node has that isn't referenced by a link is left explicitly
disconnected at deploy time (see the wizard's "Interface map" panel for
a live preview before deploying). See `labs/pa-panorama-test.lab.yml`
for a full example, or use the **+ new lab** wizard instead of
hand-writing YAML.

## Runbooks

The **runbooks** window holds reusable, versioned automation that runs
against a deployed node: type into its serial console (`expect`/`send`,
or paste a whole config), call its REST/XML API (with polling and
retries), save its management IP back onto the dashboard card, or
read/write the **Store**. Steps are declarative YAML — no scripting — so
a shared runbook can only do what those steps allow.

- **Store** — named passwords, text blobs and per-node licenses
  (registration key, license text, the UUID + MAC it was issued for).
  Runbooks reference entries by name, never by value, and the license
  runbook checks the node's identity before using one up.
- **Versions** — a runbook is a draft until you lock it; a locked
  version can't be edited or deleted in the app, and every locked
  version stays runnable. New versions and copies start as drafts.
- **Lab bootstrap** — list runbooks per node in the lab file and they
  run right after deploy, nodes in parallel. A failed build is rolled
  back; a failed bootstrap leaves the lab up so you can fix the cause
  and resume from where it stopped. `vars:` let one lab file be copied
  and re-pointed (bridges, license names).
- **Shipped runbooks** (drafts — run them on your own templates, then
  lock them): first boot (DHCP or static IP), license, provisioning and
  config load/export for F5 BIG-IP; first boot and config load for
  FortiGate/FortiManager, PAN-OS/Panorama, Nexus 9000v, Catalyst
  8000V, and Cisco FTD/FMC. See [docs/RUNBOOKS.md](docs/RUNBOOKS.md).

## Working as a team

- **Console lock** — while a runbook is typing on a node's console,
  opening that console shows who started it and offers an explicit
  take-over, so a person and a script never type into one console at
  once.
- **Presence** — the header shows who else is logged in and which node
  console they're on.
- **Lab reservations** — one click puts a "Reserved by … until …"
  banner on a lab. It is a notice, not a lock: nothing is blocked, and
  anyone can extend, take over or release it.

### Exporting and importing a lab

In the **labs** window, **duplicate** saves a copy of a lab as a new lab
(without node uuid / mac pins and management IPs, so both can run side by
side), and **export** downloads the saved lab file: an **exact copy** (a
backup, or the lab moved to another labber) or a **clean copy** without
each node's uuid / mac pins and management IP, so a second copy can run
next to the original. **import lab** adds a lab from a `.lab.yml` file. It
never replaces an existing lab; a taken name asks for another one. The
file is checked like any save and kept as written. Anything the lab needs
that this labber doesn't have yet is listed after the import: templates,
runbooks or runbook versions, and Store entries (licenses, passwords,
saved configs).

### Telling labs apart

Every lab gets a fixed colour, worked out from its name, so it is the same
everywhere and never changes while the lab exists. The colour shows on the
lab's dashboard header and the stripe on each of its node cards. It also
shows on the title bar of the lab's console and **web rp** windows, on
their taskbar chips when minimized, and in the labs and topology lists.
Each card and window also names its lab, so two labs that both have a
`node1` can't be confused. A lab's header (name, nodes running, node
types, reservation and the lab-wide buttons) stays pinned while you scroll
through its cards.

In Proxmox, every lab VM is tagged `labber` and `lab-<name>`. Filter or
colour by tag in the Proxmox UI (Datacenter → Options → Tag Style) to see
a lab's VMs together. Tags already on the VM are kept. Labs deployed before
this feature get their tags on their next **update**.

## Reaching a node's web UI

Once a node has a management IP (auto-detected via the QEMU guest
agent where supported, or entered by hand on its dashboard card), two
options appear:

- **web ui** — opens `https://<ip>:<port>/` directly in a new tab. No
  further setup.
- **web rp** — embeds the same UI in an in-dashboard `<iframe>`.
  Requires one-time setup (a wildcard DNS record + reverse-proxy rule
  pointing at this app's second HTTP listener, `lib/gui-proxy.js`) —
  see [docs/ADVANCED.md](docs/ADVANCED.md#web-rp-setup) for the full
  walkthrough.

## Security model (read before exposing this to a network)

This app holds Proxmox API credentials and brokers access to lab
appliance management interfaces:

- **Every `/api/*` route, deploy/destroy, console, and websocket
  endpoints require a session** from a bcrypt-verified account.
  Failed logins are throttled per source IP. Changes and websockets
  sent from another site's page (including a lab appliance's own web UI
  under the web rp domain) are refused, so a page can't act with your
  session cookie.
- **Three roles: read-only, operator, admin.** Read-only users view
  labs, topology and runs and open consoles and appliance web UIs.
  Operators also build, power, deploy, destroy and delete labs, take
  and roll back checkpoints, write and run runbooks, use the Store, and
  add operator or read-only users. Admins also change settings,
  templates, the mgmt gateway, backup and authentication, change roles
  and remove users; at least one admin always remains. The server
  checks every `/api` route in one place (`lib/access/policy.js`;
  `test/access-policy.expected.txt` pins the role of every route), and
  the page only hides what a role can't use. Accounts saved before roles
  existed are admins.
- **Sign-in through RADIUS (Radish), optional** (Settings ->
  Authentication). Radish is asked first; the accepting profile returns
  the role in `Class` (`labber-admin`, `labber-operator`,
  `labber-readonly`, values configurable), and an accept without one is
  refused. Up to three servers, tried in order. Replies without a valid
  Message-Authenticator are refused (Blast-RADIUS). Local accounts stay
  as a fallback: when Radish rejects or doesn't answer, only when it
  doesn't answer, or never. RADIUS roles hold for the session (12h);
  local role changes and removals apply on the next request. Radish
  ships a `labber-pve` device type with the three profiles and a guide.
- **The embedded-GUI reverse proxy (`web rp`) is deliberately
  unauthenticated** — it can't check a session, because the browser
  loads it from a different hostname than the dashboard's own cookie
  is scoped to. Anyone who can reach that port and resolve that
  hostname gets the appliance's own login page (not this app's data).
  Treat it like any other lab-management surface: internal network,
  VPN, or an authenticating reverse proxy in front of it. Leave the
  GUI domain setting empty and the listener never starts.
- **Every change is recorded in an activity log** (Settings ->
  Activity): who, when, from which address and how it ended. This
  covers lab saves, deploys, destroys and bootstraps, node power,
  consoles opened and for how long, runbook runs and edits, Store,
  settings, user and token changes, changes sent through the API relay
  (under the token's label), and sign-ins. Values are never logged, so
  no passwords or secrets appear, and nothing typed in a console is
  recorded. Entries can't be edited or deleted from the app. They are
  kept in `<LABS_DIR>/.audit/` for `AUDIT_RETENTION_DAYS` (default 90)
  and also printed to stdout as `audit {...}` lines, so the container
  log keeps its own copy. Admins can also forward every entry to a
  syslog server or SIEM (Settings -> Activity: UDP, TCP or TLS, RFC 5424
  or JSON), in the same shape Radish uses. The labs window shows each lab's last few
  changes and who made them, and **most active** charts changes per
  user for the last 7 days, 30 days or all time.
- **The optional stats API and automation relay are off by default**,
  each behind their own explicit opt-in (see
  [docs/ADVANCED.md](docs/ADVANCED.md)).
- **Credentials at rest** (Proxmox tokens, user password hashes, relay
  token hashes, the RADIUS shared secret) live in `0600`/`0700`-permission JSON files, not
  encrypted, never echoed back to the browser once saved. The **Store**
  holds device passwords and license text the same way: plain JSON,
  `0600`, readable in the UI by any logged-in user (a deliberate
  trade-off for a lab tool — protect the host and the `/labs` volume
  accordingly). Secrets are masked in runbook logs and run history.
- **Runbooks run commands on your devices** with the credentials you
  point them at. Every logged-in user can run, edit and lock runbooks;
  there are no per-user roles.
- **TLS to lab appliances is not verified** (`rejectUnauthorized:
  false`) — self-signed certs are the norm on appliance management
  interfaces.

## Further reading

- [docs/API.md](docs/API.md) — personal API tokens, lab operations,
  console commands and every route scripts and AI agents use.
- [docs/ADVANCED.md](docs/ADVANCED.md) — remote stats API, the
  automation relay, building templates from a qcow2/ISO, disk storage
  setup, and the full `web rp` walkthrough.
- [docs/RUNBOOKS.md](docs/RUNBOOKS.md) — runbooks, the Store, versions
  and locking, lab bootstrap, and the shipped vendor runbooks.
- [docs/CHECKPOINT.md](docs/CHECKPOINT.md) — Check Point labs end to
  end: one Gaia template, then standalone, management-only, gateway-only,
  gateway + SMS or cluster setups from runbooks, with sample lab files.
- [docs/MGMT-NETWORK.md](docs/MGMT-NETWORK.md) — optional labber gateway: one
  small OpenWrt VM serving DHCP to an isolated lab management bridge, with
  reservations, port forwards, outbound NAT, an event feed and licence-safe
  migration of existing labs (`managed: true` links).
- [docs/LAB-CHECKPOINTS.md](docs/LAB-CHECKPOINTS.md) — snapshot a whole
  lab, run an upgrade, roll back and run it again: exact (with RAM), clean
  or backup (vzdump) checkpoints, partial/retry, and a window to clean up
  old ones.
- [docs/BACKUP.md](docs/BACKUP.md) — monthly / manual backups of
  labs, runbooks, the activity log and settings (never the Store or
  secrets) to a GitHub, GitHub Enterprise or Forgejo / Gitea repository,
  and how to restore.
- [docs/SETUP-WIZARD.md](docs/SETUP-WIZARD.md) — first-install Proxmox
  setup: what the wizard creates (scoped roles, no grant on `/`), the
  checks it runs and how the admin login is protected.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — module layout and
  known limitations.
- [demo/README.md](demo/README.md) — the demo harness: try the UI against
  an in-memory Proxmox, and re-record the animations above.

## Portability (Docker / Podman / k3s / OpenShift)

The Dockerfile avoids assuming a fixed UID — OpenShift's default
restricted SCC runs containers as an arbitrary, cluster-assigned
non-root UID (always in group `0`). `chgrp -R 0` + `chmod -R g=u` on
the app and labs directories at build time is what makes that work,
not the `USER 1001` line itself (Docker/Podman/k3s honor it as-is;
OpenShift overrides it but keeps the group-writable permissions).
Config is entirely env-var driven for the same reason — maps
identically onto `docker run -e`, `podman run -e`, and k8s/OpenShift
Secrets.

## License

MIT — see [LICENSE](LICENSE).
