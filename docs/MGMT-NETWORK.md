# Lab management network (labber gateway)

**Status: new in 0.5.0, DRAFT — under test.** The feature is off by default. With it off,
labber behaves exactly as before.

## What it is

Today, a lab node's `net0` usually sits on the Proxmox management bridge (`external: true`,
`bridge: vmbr0`) and takes a lease from whatever DHCP server lives there. Someone else owns
that server.

The managed lab network replaces this with **one small OpenWrt VM, the labber gateway**:

```
                 Proxmox management network (e.g. 10.20.30.0/24)
   ──────────────┬──────────────────────────────┬─────────────────────
                 │ Proxmox host                 │ net1 = OpenWrt "wan", ONE static IP
                                                │ (e.g. 10.20.30.250)
                                         ┌──────┴───────┐
   labber-pve ── SSH (key only, pinned) ─▶│  labber-gw   │  DHCP + port forwards
                                         └──────┬───────┘
                                                │ net0 = OpenWrt "lan", e.g. 10.99.0.1/20
   ─────────────┬──────────────┬────────────────┴── isolated lab bridge (no physical ports)
             f5:net0       pa-fw1:net0     ...       each gets a reserved address
```

- **Upstream:** the only address the gateway uses on the shared network is its own static
  one. It runs no DHCP client there, serves no DHCP there, and does no NAT from the lab
  side.
- **Lab side:** the gateway serves DHCP on an isolated bridge. labber reserves each node's
  address *before* the node boots (MAC → IP), so the card, web rp, the relay and runbooks
  know the address straight away.
- **labber's access:** labber reaches the gateway over SSH, with labber's own key and the
  gateway's host key pinned. It runs `uci` / `ubus` there, and tunnels web rp, the API
  relay and runbook HTTP steps through the same connection. The pod needs no route, VPN or
  NET_ADMIN.
- **Team access (optional):** port forwards on the gateway's single IP (see
  [Reaching nodes](#reaching-nodes-many-devices-one-ip)).

## Safety design

| Risk | What prevents it |
|---|---|
| The gateway hands out DHCP on the shared network | **Three layers.** dnsmasq is bound to `lan` with `notinterface wan` and `dhcp.wan.ignore=1`. The firewall rule `labber-no-dhcp-on-wan` drops UDP 67/68 towards the upstream side. The upstream side is static, so there is no DHCP client either. |
| A half-configured gateway goes live upstream | net1 is created **link-down**. The first-boot runbook configures the gateway over the **serial console** and proves the result (`GWCHECK static 1 wan wan-0 fwd0 nodhcp1`). Only then does labber raise the link. If the SSH self-test fails afterwards, labber drops the link again. |
| The lab bridge is accidentally a real network | Deploy refuses a lab bridge that has physical ports. |
| Another box impersonates the gateway | The host key is read off the console and pinned before the first SSH connection. A mismatch is refused and logged as an error event. |
| Anyone else SSHes to the gateway | Key only (`PasswordAuth off`). The firewall accepts port 22 on `wan` only from "networks labber connects from" and rejects it from the lab side (`labber-no-ssh-from-lab`). |
| The gateway is used to reach the office network | `labber-no-new-out-wan` rejects new connections from the gateway itself. There is no blanket lan→wan forwarding. Lab nodes get out only through opt-in **outbound NAT**, and only to its allow-list. |
| A sync cuts labber off | Syncs touch only `lbr_*` sections (reservations and forwards) and the LAN range. A failed `uci batch` is reverted, and every sync is read back to confirm it took. Upstream settings can't be changed live; change them by redeploying. |
| A reused VMID makes destroy delete the wrong VM | Destroy requires the VM's name `labber-gw` **and** the `labber-pve:gateway` marker in its description. |
| Labs that don't use the feature are affected | Every hook returns before touching the gateway unless the lab has (or had) a managed link. A broken settings file degrades to "not managed"; web rp and the relay keep working. |

## Setup

1. **Download** OpenWrt x86-64 from <https://downloads.openwrt.org/releases/> (current
   stable series 25.12): `targets/x86/64/openwrt-<version>-x86-64-generic-ext4-combined.img.gz`
   and that folder's `sha256sums`. Check the hash, then gunzip. A "trailing garbage"
   warning is normal. Keep the `.img`, so an offline site can be rebuilt.
2. **Templates → build**, kind **OpenWrt (labber gateway)**, upload the `.img`.
3. **Settings → Lab mgmt network:** fill in the following, tick *switched on*, save.
   - the upstream bridge, a free static IP on it, its prefix and gateway
   - the networks labber connects from
   - the lab bridge (created for you if missing)
   - the lab subnet and ranges, and optionally port forwards
4. **Deploy gateway.** Follow the log in the panel. The console part runs live in the
   **Runs** window as `labber-gateway-first-boot`.
5. **Test.** All checks should be `ok`.

## Lab YAML

```yaml
links:
  - name: mgmt
    managed: true          # use the gateway's lab bridge; no `bridge:` here
    switchMode: restart    # optional, only matters for `update` (see below)
    endpoints:
      - { node: f5, interface: net0 }
      - { node: pa-fw1, interface: net0 }
```

While the gateway is ready, every lab made in the **new-lab wizard** starts with this managed
`mgmt` link: one `net0` endpoint per node, kept in step as you add, remove or rename nodes
(the interface you pick on a row stays with that node). Editing its endpoints by hand, or
unticking "managed lab network" on it, ends that sync and makes it an ordinary link. Switch
the default off in Settings -> Lab mgmt network -> settings ("new labs start on this
network"). Labs written by hand or imported are not changed.

Rules:
- A lab has at most one managed link.
- A node has at most one interface on it.
- A managed link can't also be `external`.
- A managed link with a single endpoint is fine.

On **deploy**, labber does the following:
1. Clones and wires the nodes as usual.
2. Reads each managed NIC's MAC and reserves an address for it.
3. Pushes the reservation to the gateway.
4. Starts the nodes.

If the gateway isn't ready, deploy stops **before anything is cloned**.

On **destroy**, the lab's reservations are *parked*: they're removed from the gateway, but
labber remembers each node's address, so a redeploy gets the same IP and ports.

## Reaching nodes (many devices, one IP)

| Who | How |
|---|---|
| labber itself (web rp, API relay, runbook HTTP steps) | Automatic, through the SSH tunnel. Nothing to set up. |
| Engineers, from their desks | Port forwards on the gateway's upstream IP, only from the source networks you allow. |

Port scheme: a node's *offset* is its address minus the lab network address
(`10.99.0.12` in `10.99.0.0/20` → 12). Its outside ports are:

| Service | Outside port | `10.99.0.12` | `10.99.1.5` (offset 261) |
|---|---|---|---|
| ssh 22 | 20000 + offset | `gw:20012` | `gw:20261` |
| https 443 | 30000 + offset | `gw:30012` | `gw:30261` |
| http 80 | 40000 + offset | `gw:40012` | `gw:40261` |

- The last digits always match the node's own address.
- The node card lists these addresses, and **web ui** opens the https forward.
- Settings → *nodes & access* lists every node's addresses.
- Offsets must stay below 10000, which validation enforces when forwards are on.
- Forwards need the node's default gateway to be the gateway's lab IP. DHCP gives that
  automatically; statically addressed nodes (Gaia) must set it themselves.

## Outbound NAT (optional, off by default)

**Off:** lab nodes can't start any connection beyond the lab subnet. Replies to
inbound traffic (web rp, the relay, port forwards) still work.

**On** (Settings → *Outbound NAT*), lab nodes can reach only the
**destinations** you list, and their traffic leaves as the gateway's upstream
IP (SNAT). Typical destinations are NTP, a licence server, syslog/SIEM, or a
Panorama/FMC on another network; `0.0.0.0/0` means anywhere.

**DNS servers** listed there are handed to lab nodes by DHCP. Each one must sit
inside a destination, or lookups would hang.

On the gateway this is two labber-owned sections, pushed and verified by the
normal sync:
- `firewall.lbr_out_fwd`: an allow rule from lan to wan, with `dest_ip` set to
  your destinations
- `firewall.lbr_out_snat`: SNAT of the lab subnet to the upstream IP

After each sync, labber checks that the gateway's firewall really loaded both,
and records an error event if not. Switching the option off removes them. The
self-test reports `outbound NAT for lab nodes: on/off`.

## Moving an existing lab onto it (licence-safe)

Use Settings → *move a lab onto it*:
1. Pick the lab, the link (usually its `mgmt` link on the office bridge) and the mode.
2. Run the **dry run** and read the plan: every NIC with its MAC (kept), model, bridge
   before → after, old IP → new IP, and its forwards.
3. Click **migrate**. This does the following:
   1. Saves a copy of the lab file to `LABS_DIR/.mgmt-net/migrations/`.
   2. Pins each endpoint's current **MAC** (and the **UUID** if it isn't pinned yet) into
      the lab file, so this move and every later redeploy keep them.
   3. Rewrites the link to `managed: true` with the chosen `switchMode`.
   4. Runs a normal **update**. Only the NIC's bridge changes, and the NIC slot, model
      and MAC stay the same.
   5. Re-reads every NIC from Proxmox and fails loudly if the MAC, model or UUID changed.

The migration refuses to start if the lab file already pins a MAC or UUID that differs from
the live VM. Fix the pin (anchor) first, because migrating then would *change* the identity.

### Moving a lab back off it

In *move a lab onto it*, choose direction **back to an external bridge**, the
lab's managed link and the bridge to move to (e.g. the one it came from). The
safety steps are the same as moving onto the managed network: backup, MAC and
UUID pinned, dry run first, post-check.

Afterwards:
- The link becomes `external: true` on that bridge.
- The lab's reservations are **parked**, not deleted, so moving back onto the
  managed network later gives the same addresses.
- labber clears the nodes' 10.99.x.x management address. They take whatever
  that network hands out; set it on each card, or let a first-boot runbook
  detect it. Statically addressed appliances keep their static IP.
- The lab file as it was before the move is in
  `LABS_DIR/.mgmt-net/migrations/`.

### The same licensed node in several labs (shared MACs)

When two labs pin the same MAC (the same licensed F5 cloned into two lab
files), they **share one address**: the gateway's DHCP server holds one entry
per MAC, so both get the same IP and the same forward ports.

- The deploy/migrate log and the event feed name the other lab, and warn if
  it's deployed too.
- Destroying one lab keeps the gateway entry while the other still uses it.
- Manual reservations never share their MAC.
- **Never run both labs at once.** Two VMs with one MAC on the same bridge
  break each other's networking, and labber does not stop you.

With a `switchMode` set, `update` and the migration **never start a stopped
node**: its NIC is changed and it stays stopped, so migrating the idle copy of
a lab doesn't boot a twin of the running one.

### `switchMode`: live or restart

| Mode | What happens to a running node |
|---|---|
| (unset) | As before: the change is applied, and the node restarts at the end of the update. |
| `restart` | The node shuts down gracefully, the NIC is changed, then the node starts. |
| `live` | The NIC is re-pointed while the node runs, with its link held down until the reservation is on the gateway, then brought back up. The guest sees a cable re-plug and asks DHCP again, finding its reserved address. No restart. |

Use `live` for appliances that renew DHCP on link up (most do). Use `restart` when in doubt.
Other unapplied edits to the lab may still restart a node.

**Also fixed in 0.5.0:** before this release, `update` rewrote an *unpinned* NIC without
its MAC whenever its bridge changed, so Proxmox generated a new one. An existing NIC now
always keeps its live MAC unless the lab pins another one.

## Watching it: events

Settings → *events* is a live feed of everything the network does: deploy steps, SSH
connects and drops, host-key mismatches, new, moved and expired leases, unreserved devices,
syncs, and migration steps. It's kept in `LABS_DIR/.mgmt-net/events.jsonl` (last 1000).

Every change made through the UI or API is also in the activity log as `mgmtnet.*`. The
lease poll (every 15 s, `MGMT_LEASE_POLL_MS`) doubles as the gateway health check shown on
the status line.

## Operations

- **Leases:** *DHCP leases* lists every lease and who it belongs to. **release** forgets a
  dynamic lease: dnsmasq stops, the line is removed, dnsmasq starts. The device keeps the
  address until it renews.
- **Manual reservations:** for devices labber didn't deploy (name, MAC, IP).
- **Growing the subnet or changing ranges:** edit and save while deployed. The LAN mask,
  range and lease time are pushed live; upstream, labber's SSH path, is untouched. The
  subnet can grow, never shrink, while deployed.
- **Redeploying the gateway:** destroy, then deploy. Destroy refuses while deployed labs
  use the network. Reservations stay in labber and are pushed to the new gateway.

## Files

| Path (under `LABS_DIR`) | What |
|---|---|
| `.config/mgmt-network.json` | settings |
| `.config/mgmt-gateway.json` | deployed gateway: VMID, pinned host key, console root password (0600, never sent to the browser) |
| `.config/mgmt-gateway-key` | labber's SSH private key (0600) |
| `.config/mgmt-reservations.json` | reservations, labber's source of truth |
| `.mgmt-net/events.jsonl` | event feed |
| `.mgmt-net/migrations/` | lab files as they were before each migration |

## Known limits (to verify while testing)

- These are untested on real OpenWrt and need checking:
  - `ubus` output
  - serial-console prompts on OpenWrt 25.12
- `release` edits `/tmp/dhcp.leases` directly, because dnsmasq has no release command.
- ICMP, UDP and SNMP to lab nodes aren't tunnelled; only TCP (HTTP/HTTPS) goes through
  labber. A WireGuard option is a later idea.
- Check Point Gaia keeps a static management IP. Set it to the reserved address with
  `checkpoint-set-mgmt-ip`, with the gateway's lab IP as the default gateway.
