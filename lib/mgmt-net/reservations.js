// labber's own record of who gets which lab-management address: the source of
// truth the gateway is synced from (lib/mgmt-net/gateway-sync.js). Stored at
// LABS_DIR/.config/mgmt-reservations.json, so a rebuilt gateway gets every
// reservation back on its first sync.
//
// A lab node's entry is keyed "<lab>/<node>/<interface>" and keeps its IP
// after the lab is destroyed (active: false), so a redeploy -- with the same
// pinned MAC or a new one -- lands on the same address and the same forwarded
// ports. Manual entries ("manual/<name>") cover devices labber didn't deploy.
//
// The same MAC in two labs (one licensed node cloned into several lab files,
// with only one of them running at a time) shares ONE address: the gateway's
// DHCP server holds a single entry per MAC, so they can only get the same IP.
// Each entry lists the other keys it shares with; never running both at once
// is the user's job. Manual entries keep their MAC to themselves.
const fs = require('fs');
const path = require('path');
const { writeFileAtomic } = require('../atomic-write');
const { toDnsSafeName } = require('../dns-safe-name');
const addr = require('./addressing');
const { MAC_RE } = require('./openwrt-config');

const FILE = path.join(process.env.LABS_DIR || '/labs', '.config', 'mgmt-reservations.json');

function readAll() {
  if (!fs.existsSync(FILE)) return {};
  return JSON.parse(fs.readFileSync(FILE, 'utf-8')).entries || {}; // corrupt: throw, never reset
}

function writeAll(entries) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true, mode: 0o700 });
  writeFileAtomic(FILE, JSON.stringify({ entries }, null, 2), { mode: 0o600 });
}

const hostnameFor = (name) => toDnsSafeName(name).replace(/\./g, '-');

function list() {
  return Object.values(readAll()).sort((a, b) => addr.ipToInt(a.ip) - addr.ipToInt(b.ip));
}

function assertMacFree(entries, mac, key) { // manual entries: strict, never shared
  const other = Object.values(entries).find((e) => e.mac === mac && e.key !== key);
  if (other) throw new Error(`MAC ${mac} is already reserved for ${other.key} (${other.ip}) -- remove that reservation first`);
}

// Other lab-node entries with the same MAC (see the header). A manual entry
// with that MAC is a real clash and is refused.
function twinsOf(entries, mac, key) {
  const others = Object.values(entries).filter((e) => e.mac === mac && e.key !== key), manual = others.find((e) => e.manual);
  if (manual) throw new Error(`MAC ${mac} is reserved by hand as ${manual.key} (${manual.ip}) -- remove that manual reservation first`);
  return others;
}

function pickIp(entries, key, lab, mac) {
  const twin = mac && Object.values(entries).find((e) => e.mac === mac && e.key !== key);
  if (twin) return twin.ip;
  const existing = entries[key];
  const inReserved = (ip) => {
    const offset = addr.offsetOf(ip, lab.ip, lab.prefix);
    return addr.inSubnet(ip, lab.ip, lab.prefix) && offset >= lab.reservedStart && offset < lab.reservedStart + lab.reservedLimit;
  };
  if (existing && inReserved(existing.ip)) return existing.ip;
  const taken = new Set(Object.values(entries).filter((e) => e.key !== key && (!mac || e.mac !== mac)).map((e) => e.ip));
  taken.add(lab.ip);
  const ip = addr.firstFree(lab.ip, lab.prefix, lab.reservedStart, lab.reservedLimit, taken);
  if (!ip) throw new Error(`the reserved range is full (${lab.reservedLimit} addresses) -- widen it in Settings -> Lab management network`);
  return ip;
}

// Reserve (or re-activate) the address for one lab node's management NIC.
function reserveNode({ lab, node, iface, mac }, settings) {
  const key = `${lab}/${node}/${iface}`;
  const normalized = String(mac || '').toLowerCase();
  if (!MAC_RE.test(normalized)) throw new Error(`${key}: cannot reserve without a valid MAC (got "${mac}")`);
  const entries = readAll();
  const twins = twinsOf(entries, normalized, key);
  const ip = pickIp(entries, key, settings.lab, normalized);
  const sharedWith = twins.map((t) => t.key);
  entries[key] = { key, lab, node, iface, mac: normalized, ip, hostname: hostnameFor(`${lab}-${node}`), active: true, ...(sharedWith.length ? { sharedWith } : {}), updatedAt: new Date().toISOString() };
  for (const t of twins) t.sharedWith = [...new Set([...(t.sharedWith || []), key])];
  writeAll(entries);
  return { ...entries[key], activeTwins: twins.filter((t) => t.active).map((t) => t.key) };
}

// The addresses reserveNode() would hand out for these keys, without saving.
// `macs` ({ key: mac }) lets a shared MAC preview its twin's address.
function preview(keys, settings, macs = {}) {
  const entries = readAll();
  const result = {};
  for (const key of keys) {
    const mac = macs[key] ? String(macs[key]).toLowerCase() : undefined;
    const ip = pickIp(entries, key, settings.lab, mac);
    result[key] = ip;
    entries[key] = { ...(entries[key] || {}), key, ip, ...(mac ? { mac } : {}) };
  }
  return result;
}

function setLabActive(lab, active) {
  const entries = readAll();
  let changed = 0;
  for (const e of Object.values(entries)) {
    if (e.lab === lab && !e.manual && e.active !== active) {
      e.active = active;
      changed++;
    }
  }
  if (changed) writeAll(entries);
  return changed;
}

// Parks one entry: off the gateway, address remembered for that node.
function park(key) {
  const entries = readAll();
  if (!entries[key] || !entries[key].active) return false;
  entries[key].active = false;
  writeAll(entries);
  return true;
}

function addManual({ name, mac, ip }, settings) {
  const key = `manual/${hostnameFor(name)}`;
  const normalized = String(mac || '').toLowerCase();
  if (!MAC_RE.test(normalized)) throw new Error('MAC must look like aa:bb:cc:dd:ee:ff');
  if (!addr.inSubnet(ip, settings.lab.ip, settings.lab.prefix) || ip === settings.lab.ip) {
    throw new Error(`${ip} is not a usable address in ${settings.lab.ip}/${settings.lab.prefix}`);
  }
  const entries = readAll();
  assertMacFree(entries, normalized, key);
  const clash = Object.values(entries).find((e) => e.ip === ip && e.key !== key);
  if (clash) throw new Error(`${ip} is already reserved for ${clash.key}`);
  entries[key] = { key, manual: true, mac: normalized, ip, hostname: hostnameFor(name), active: true, updatedAt: new Date().toISOString() };
  writeAll(entries);
  return entries[key];
}

function remove(key) {
  const entries = readAll();
  if (!entries[key]) throw Object.assign(new Error(`no reservation "${key}"`), { status: 404 });
  if (!entries[key].manual && entries[key].active) throw Object.assign(new Error(`${key} belongs to a deployed lab node -- destroy the lab (or move the node off the managed network) first`), { status: 409 });
  delete entries[key];
  for (const e of Object.values(entries)) if (e.sharedWith) e.sharedWith = e.sharedWith.filter((k) => k !== key);
  writeAll(entries);
}

function forLab(lab) {
  return list().filter((e) => e.lab === lab);
}

module.exports = { list, reserveNode, preview, setLabActive, park, addManual, remove, forLab, FILE };
