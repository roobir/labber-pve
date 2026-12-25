# Advanced features

## Web rp setup

Once a node has a management IP, its dashboard card shows two ways to
reach its web UI. **web ui** opens `https://<ip>:<port>/` directly in a
new tab — no further setup. **web rp** ("web reverse proxy") embeds the
same UI in an in-dashboard `<iframe>`, only shown once a **GUI domain**
is configured (Settings → "Embedded GUI proxy"). This needs a bit more
setup, since embedding requires stripping `X-Frame-Options`/CSP headers
most vendor UIs send, and a raw-IP iframe can't get past a
self-signed-cert warning the way a new-tab navigation can:

1. A wildcard DNS record: `*.<GUI domain>` (e.g.
   `*.gui.labber.example.com`) → wherever your reverse proxy/Ingress
   lives.
2. A reverse-proxy/Ingress rule forwarding that same wildcard host to
   this app's `lib/gui-proxy.js` listener — a second HTTP server,
   separate from the main app port (`GUI_PROXY_PORT` env var, default
   `8081`). It Host-header-routes `<labName>--<nodeName>.<GUI domain>`
   to that node's live mgmt IP (resolved from deployed lab state on
   every request, not cached), strips the framing-blocking headers on
   the way back, and 404s for anything it doesn't recognize.
3. Attach/request a TLS cert covering `*.<GUI domain>` wherever that
   reverse proxy terminates TLS (the proxy itself speaks plain HTTP —
   whatever fronts it is assumed to be the real TLS termination point).
4. Set the **GUI domain** field in Settings to that same value.

### What the proxy changes (and nothing else)

The aim is that a device cannot tell it is being proxied and the browser
never needs to reach the device itself. For every vendor:

- **Host, Origin and Referer** are rewritten to the device's own address,
  so login CSRF checks and websocket origin checks pass as they would for a
  direct visit (requests and websocket upgrades alike).
- **Redirects** to the device's own absolute URL become relative, so the
  frame stays on `<lab>--<node>.<GUI domain>`. Redirects elsewhere (an SSO
  provider) are left alone.
- **Cookies** become `SameSite=None; Secure` (a framed page is cross-site)
  and host-only (`Domain=` dropped), which also keeps two nodes' sessions apart.
- **Framing headers** (`X-Frame-Options`, CSP, HSTS) are removed.
- Connections to the device are pooled (6 per node, what a browser uses).
- If the device can't be reached, the frame shows what to check instead of
  a bare 502. A device that drops the connection mid-reply ends the reply
  too, rather than leaving the browser waiting.
- Responses are re-framed for the proxy in front: no hop-by-hop headers from
  the device, and never `Content-Length` together with `Transfer-Encoding`
  (nginx and NPMplus answer that with a 502).

With nginx or NPMplus in front, F5 and PAN-OS send large headers, so give
the `*.<GUI domain>` host room for them (NPMplus: the proxy host's
Advanced tab), and enable websockets:

```nginx
proxy_buffer_size       64k;
proxy_buffers           8 64k;
proxy_busy_buffers_size 128k;
proxy_read_timeout      3600s;
```

Vendor-specific fixes live in `lib/gui-proxy/vendor-rewrites.js`: narrow,
literal patches for the frame-busting scripts F5 BIG-IP and PAN-OS/Panorama
ship (each documented with how it was found). If a new vendor's UI shows a
blank frame, open the browser console inside it and look for a `top.location`
/ `self != top` error -- that is the pattern to patch there.

The window's **maximize** button fills the screen, and **pop out** opens the
same proxied address in a normal tab (no iframe, so no frame-busting at all,
same session).

## Remote stats API (optional, for external dashboards)

Settings has a toggle for a read-only, **unauthenticated**
`GET /api/public/stats` endpoint, plus an optional comma-separated IP
allowlist. Off by default — with the toggle off the endpoint 404s, same
as if the route didn't exist. This is what lets an external site (e.g.
a homepage's lab-status widget) show lab stats without needing a login
of its own; logged-in users always see the identical data at
`GET /api/stats` regardless of the toggle — it also backs the
dashboard's own stats-bar CPU/mem/disk tiles.

```json
{
  "labs": [
    { "name": "pa-panorama-test", "file": "pa-panorama-test.lab.yml", "active": true, "runningNodes": 3, "totalNodes": 3 }
  ],
  "labsTotal": 4,
  "labsActive": 1,
  "vmsRunning": 3,
  "vmsTotal": 3,
  "host": {
    "cpu_count": 16,
    "cpu_percent": 4.2,
    "load": { "1m": 0.42, "5m": 0.31, "15m": 0.28 },
    "memory": { "total_mb": 65536, "available_mb": 40000, "used_mb": 25536, "used_pct": 39.0 },
    "disk": { "path": "Labber", "total_gb": 1863, "used_gb": 210, "free_gb": 1653, "used_pct": 11.3 }
  }
}
```

`labs[].active` is `true` when at least one node from that lab file is
currently `running`. `host.*` comes from the **Proxmox node's own API**
(`GET /nodes/{node}/status`), polled every 10s and cached. `host.disk`
is specifically the **configured disk storage's** usage, not the
node's root filesystem, so it reflects what lab clones/templates
actually consume; falls back to rootfs if no disk storage is
configured yet.

Settings are stored in `LABS_DIR/.config/api-settings.json`.

## API relay (automation gateway, optional)

Settings → Public API also has an **API relay** toggle: this lets your
own automation (curl, Ansible, a CI pipeline) reach a lab node's *real*
management API through this app, without needing a VPN/route into the
lab's own management network from wherever that automation runs.

```
curl -H "X-Labber-Relay-Token: lbr_...token..." \
  -H "Authorization: Bearer <fgt1's own API token>" \
  https://labber.example.com/api/relay/the-big-lab/fgt1/api/v2/cmdb/system/status
```

is forwarded, byte-for-byte (including that `Authorization` header,
meant for `fgt1` itself, not this app), to:

```
https://<fgt1's mgmt IP>:<fgt1's mgmt port>/api/v2/cmdb/system/status
```

Node lookup uses the exact same deployed-lab-state resolution as the
dashboard's own "web ui"/"web rp" buttons — a node needs a mgmt IP
saved on its dashboard card before its relay path resolves to
anything.

**Deliberately just a relay, not a full gateway with stored device
credentials.** This app does not know or store each device's own admin
username/password — your request needs to carry whatever auth the
device itself expects, exactly as if you were calling it directly.
That's also why the relay's own token rides in a dedicated
`X-Labber-Relay-Token` header rather than `Authorization`: many vendor
REST APIs (BIG-IP iControl, PAN-OS, FortiOS) expect `Authorization` for
their own credential.

This is a different code path from **web rp** deliberately: gui-proxy
exists to make a vendor's UI survive being embedded in a browser
iframe — none of that is meaningful, and some of it would be actively
wrong, for a scripted API client. The relay does zero header/body
rewriting; what you send is exactly what the device receives.

Setup:

1. Settings → Public API → check **enable API relay**, save.
2. Same panel, **create a token** — give it a label, and optionally a
   **lab scope** (restricts that token to one lab's nodes only). The
   raw token is shown exactly once at creation time — copy it
   immediately, it can't be recovered later, only revoked and
   reissued.
3. Send it as `X-Labber-Relay-Token: <token>` on every relay request.

Tokens are stored in `LABS_DIR/.config/api-tokens.json` (bcrypt-hashed).

**Not yet covered**: devices that are CLI/SSH-managed rather than
REST-API-managed (e.g. Cisco NX-OSv has no primary HTTPS API) can't be
reached through this relay — it's HTTP(S)-only.

## Disk storage + building templates from a qcow2

Golden templates don't have to be hand-built by installing an
OS/appliance once and running `qm template`. The **templates** button
in the header uploads a qcow2 (or raw/vmdk) straight from the browser
and turns it into a Proxmox template, entirely through the PVE API.

How it works (`lib/template-builder.js`):

0. Before anything is uploaded, the browser asks the server to check the
   build can work (`lib/template-preflight.js`): file type for the device
   kind (ISO-installed kinds need a `.iso`), version-label conflicts, a disk
   storage that exists and accepts `import` (or `iso`) content, free space
   there and on labber-pve's own volume, and a free VMID if you chose one.
   Problems are shown straight away instead of after a multi-GB upload.
1. The file is staged on the configured disk storage's `import`
   content type (`POST /nodes/{node}/storage/{storage}/upload`,
   `content=import`).
2. A bare VM is created with that device kind's hardware profile
   (bios, machine type, CPU, cores/memory, disk bus, scsi controller,
   NIC count) — see `vendor-profiles.js`'s `hw` blocks.
3. The staged image is attached as that VM's disk via
   `import-from=<storage>:import/<file>` — Proxmox itself does the
   qcow2 → target-format conversion during this step.
4. The staged upload is deleted from the storage's `import` content (the
   template has its own copy of the disk by then; it is also deleted if
   the build fails).
5. The VM is converted to a template and its vmid is saved as that
   kind's template on the Settings page.

Builds running at the same time never pick the same VMID, and uploads left
on labber-pve's volume by a restart mid-build are removed at start-up. For
an ISO-installed template, the ISO stays mounted for the whole install;
"finalize" (only accepted once the VM is shut down) then ejects it and sets
the VM to boot from its disk before templating, so clones never depend on
the ISO file.

### Sizing a generic template (cores / memory)

The two generic kinds (**Generic Linux (qcow2)** and **Generic Linux (ISO
install)**) cover very different boxes under one kind -- a Zabbix appliance
and a FreeRADIUS server need different sizes. For those kinds the templates
modal shows **cores** and **memory (MB)**: the VM is created with them, and
they become that version's own size. Leave either blank for the kind's
default (2 cores, 2048 MB). Vendor kinds keep their profile's size at build
time; size those per node in the lab instead (`cores:` / `memory:`).

A template's size is kept by labber-pve per template vmid (`templateHw` in
`.config/proxmox.json`), from the build, from **edit hw**, or read from
Proxmox when a hand-built template is added with **add version**. Each
version's size is shown in Settings -> Templates and as the lab wizard's
cores/memory placeholders. A node with no `cores:` / `memory:` gets its
template version's size, and **update** compares against that size rather
than the kind's default, so it no longer puts the profile's numbers back on
a template whose hardware was edited.

Two hardware-profile fields worth knowing about beyond the obvious
ones: `nicModel` (default `virtio`) — some appliances need `e1000`
specifically; and `scsihw` being optional — a SATA disk bus needs no
SCSI controller type at all.

### Managing templates (Settings -> Templates)

Every device kind lists its template versions (label -> Proxmox template vmid),
the default (what a lab node clones unless it names a `version:`), and how
many lab nodes use each. From there you can:

- **add version** -- pick any template that exists in Proxmox, e.g. one you
  built by hand after an upload or install went wrong, and optionally make it
  the default;
- **make default**, **rename** or **remove** a version -- only labber-pve's
  mapping changes, the template stays in Proxmox. Removing the default is
  refused until another version is the default, and renaming or removing a
  version that labs use asks first;
- **check** -- confirms the VM exists and is a template, and that its boot
  disk bus, BIOS, machine type and serial console suit the kind;
- **edit hw** -- cores, memory, CPU type, BIOS, machine, SCSI controller and
  serial console of that template.

### Building from an install ISO instead of a qcow2

Not every appliance ships a ready-to-boot qcow2 — some vendors are
built from an install ISO instead (`installFromIso: true` on their
profile). The **templates** modal accepts `.iso` alongside
qcow2/img/raw/vmdk; for an ISO-flagged kind, an extra "disk size (GB)"
field appears. The build creates a blank disk of that size, attaches
the ISO as a CD-ROM, sets boot order to disk-then-CD-ROM, and starts
the VM — then stops at an **awaiting-install** status instead of
auto-templating, since finishing an interactive installer over console
is a real manual step no upload alone can skip. Once you've completed
the installer and shut the VM down, click **finalize as template** in
the same modal to convert it.

Check Point Gaia: shut the VM down before the First Time Configuration
Wizard, so one template serves every role -- see "Check Point: one
template, three roles" in [RUNBOOKS.md](RUNBOOKS.md).

### Disk storage setup (one-time, in Proxmox)

Pick where template + lab disks should live via the Settings page's
**Disk storage** section:

- **Use an existing storage as-is** — just pick it from the dropdown.
- **Carve a new directory storage out of an existing mount** — pick a
  parent storage, type a name, and **create storage**. This calls
  Proxmox's own storage API (`POST /storage`, `type=dir`,
  `create-base-path=1`), which creates the subdirectory and registers
  the new storage for you.

One real constraint: the `import` content type used for staging
uploaded images only works on **directory-backed** storage
(dir/NFS/CIFS), not LVM-thin/ZFS block storage.

## Lab reservations

A **reserve** button sits under each lab's name on the dashboard and in the
Labs window. It puts up a banner — "Reserved by sam until Thu 14:30 (BGP
test)" — so other engineers know someone is working on the lab: 4 hours, 8, 24,
48 or a week, with an optional note. It is a notice, never a lock:

- Nothing is blocked. Anyone can still open consoles, deploy, run runbooks or
  destroy.
- Anyone can **extend** their own reservation, **reserve instead** (take over),
  or **release** someone else's.
- Deploy, update, destroy and bootstrap in the Labs window, and the runbook run
  form, mention another person's reservation before you go ahead.
- A reservation ends by itself when its time is up, and survives a destroy +
  redeploy (it is kept in `LABS_DIR/.config/reservations.json`, not in the lab
  file).

## Live logs behind a reverse proxy

The deploy / bootstrap log and the consoles are WebSockets. Most reverse
proxies close a connection that carries no data for a while (nginx's
`proxy_read_timeout` defaults to 60 s), and a runbook can legitimately be
quiet for minutes -- an appliance booting, services restarting.

Three things keep the log usable:

- the server pings every WebSocket every 25 s (`WS_HEARTBEAT_MS` to change),
  so the connection is never idle;
- bootstrap prints `still running "<step>" (3m)` once a minute during a long
  step (`BOOTSTRAP_HEARTBEAT_MS` to change);
- an operation belongs to the lab, not the browser connection. If the
  connection still drops, the page says "connection lost -- the operation keeps
  running on the server; reconnecting", reconnects, and is sent the whole log
  so far. Selecting a lab also shows its latest operation's log.

The log is kept in memory (last 5000 lines of each lab's latest operation), so
a restart of the app clears it; the Runs tab remains the permanent record. If
your proxy still cuts connections, raise its WebSocket timeout (nginx:
`proxy_read_timeout 3600s;`).

## Stopping and updating while something runs

When its container stops, labber takes no new work and waits up to 8 seconds
for what is running: lab operations, runbooks, template builds, backups and
uploads. With nothing running it stops at once.

What does not finish in time is cut short. The activity log names the lab
operations and who started them, the Runs tab names the runbooks. Press deploy
or bootstrap again to continue; an upload has to start over.

To give longer work a chance, raise both limits, the container's one highest:

| Runs on | labber waits | The container may take |
|---|---|---|
| Docker | `-e STOP_WAIT_SECONDS=50` | `--stop-timeout 60` |
| Podman | `-e STOP_WAIT_SECONDS=50` | `--stop-timeout 60` |
| Kubernetes | `STOP_WAIT_SECONDS: "50"` | `terminationGracePeriodSeconds: 60` |

A deploy with its runbooks can take many minutes, so it is still best to
update when no lab is being built.
