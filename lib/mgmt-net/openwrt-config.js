// Turns labber's reservations into OpenWrt uci config, and works out the
// smallest `uci batch` that makes the gateway match. Pure: no SSH here, so
// the exact commands sent to the gateway are covered by node:test.
//
// labber only ever owns uci sections whose name starts with "lbr_":
//   dhcp.lbr_h_<mac>            one static lease (MAC -> IP + hostname)
//   firewall.lbr_f_<mac>_<port> one port forward (gateway:<outside> -> node:<port>)
//   firewall.lbr_fwd_src        the networks allowed to use the forwards (an
//                               fw4 ipset every forward matches: a redirect's
//                               own src_ip takes ONE network, and fw4 silently
//                               skips a redirect that lists several)
//   firewall.lbr_out_fwd        outbound NAT on: lab -> upstream allowed, only
//   firewall.lbr_out_snat       to the allow-list, SNAT'd to the upstream IP
// Anything else on the gateway (its base network, firewall zones, the
// first-boot rules) is never read for changes and never written, so a sync
// can't damage the gateway's own reachability.
const addr = require('./addressing');

const MAC_RE = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/;
const HOSTNAME_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const OWNED_RE = /^(dhcp|firewall)\.(lbr_[a-z0-9_]+)$/;
const FORWARD_SOURCES_SET = 'lbr_fwd_src';
// uci lists, even with one value -- per section type: a rule's dest_ip is a
// list, a redirect's is a single value.
const LIST_OPTIONS = { redirect: ['src_ip'], rule: ['dest_ip'], ipset: ['match', 'entry'] };

const macId = (mac) => mac.replace(/:/g, '');

function checkReservation(r) {
  if (!MAC_RE.test(r.mac)) throw new Error(`reservation ${r.key}: MAC "${r.mac}" must be lowercase aa:bb:cc:dd:ee:ff`);
  if (!addr.isIpv4(r.ip)) throw new Error(`reservation ${r.key}: "${r.ip}" is not an IPv4 address`);
  if (!HOSTNAME_RE.test(r.hostname)) throw new Error(`reservation ${r.key}: hostname "${r.hostname}" is not DNS-safe`);
}

// -> { "dhcp.lbr_h_x": { type, options }, "firewall.lbr_f_x_443": {...} }
function desiredSections(reservations, settings) {
  const sections = {};
  const { lab, forwards } = settings;
  const seenMacs = new Set(); // a shared MAC has one gateway entry (same IP for every lab using it)
  for (const r of reservations.filter((res) => res.active).sort((a, b) => a.key.localeCompare(b.key))) {
    checkReservation(r);
    if (seenMacs.has(r.mac)) continue;
    seenMacs.add(r.mac);
    sections[`dhcp.lbr_h_${macId(r.mac)}`] = { type: 'host', options: { name: r.hostname, mac: r.mac, ip: r.ip } };
    if (!forwards.enabled) continue;
    const ports = addr.forwardPorts(r.ip, lab.ip, lab.prefix, forwards.services);
    for (const [port, outside] of Object.entries(ports)) {
      sections[`firewall.lbr_f_${macId(r.mac)}_${port}`] = {
        type: 'redirect',
        options: {
          name: `lbr-${r.hostname}-${port}`.slice(0, 60),
          src: 'wan', src_dport: String(outside), dest: 'lan', dest_ip: r.ip, dest_port: String(port),
          proto: 'tcp', target: 'DNAT', family: 'ipv4', ipset: FORWARD_SOURCES_SET,
        },
      };
    }
  }
  if (Object.keys(sections).some((key) => key.startsWith('firewall.lbr_f_'))) {
    sections[`firewall.${FORWARD_SOURCES_SET}`] = {
      type: 'ipset',
      options: {
        name: FORWARD_SOURCES_SET, family: 'ipv4', match: ['src_net'],
        entry: forwards.allowedSources.map((c) => { addr.parseCidr(c); return c; }),
      },
    };
  }
  Object.assign(sections, outboundSections(settings));
  return sections;
}

function outboundSections({ outbound, lab, upstream }) {
  if (!outbound || !outbound.enabled) return {};
  const destinations = outbound.destinations.map((c) => { addr.parseCidr(c); return c; });
  const anywhere = destinations.some((c) => addr.parseCidr(c).prefix === 0);
  const { network } = addr.subnetOf(lab.ip, lab.prefix);
  return {
    'firewall.lbr_out_fwd': {
      type: 'rule',
      options: { name: 'lbr-outbound', src: 'lan', dest: 'wan', proto: 'all', family: 'ipv4', target: 'accept', ...(anywhere ? {} : { dest_ip: destinations }) },
    },
    'firewall.lbr_out_snat': {
      type: 'nat',
      options: { name: 'lbr-outbound-snat', src: 'wan', proto: 'all', family: 'ipv4', src_ip: `${addr.intToIp(network)}/${lab.prefix}`, target: 'snat', snat_ip: upstream.ip },
    },
  };
}

// Parses `uci show dhcp; uci show firewall` output, keeping only lbr_ sections.
// Lists print as `opt='a' 'b'`; labber's own values never contain quotes.
function parseUciShow(text) {
  const sections = {};
  for (const line of String(text || '').split('\n')) {
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq);
    const value = line.slice(eq + 1);
    const parts = key.split('.');
    const sectionKey = parts.slice(0, 2).join('.');
    if (!OWNED_RE.test(sectionKey)) continue;
    if (parts.length === 2) {
      sections[sectionKey] = sections[sectionKey] || { type: value, options: {} };
      sections[sectionKey].type = value;
    } else if (parts.length === 3 && sections[sectionKey]) {
      const values = [...value.matchAll(/'([^']*)'/g)].map((m) => m[1]);
      const listy = (LIST_OPTIONS[sections[sectionKey].type] || []).includes(parts[2]);
      sections[sectionKey].options[parts[2]] = values.length > 1 || listy ? values : values[0] || '';
    }
  }
  return sections;
}

const canonical = (section) => JSON.stringify({ type: section.type, options: Object.keys(section.options).sort().map((k) => [k, section.options[k]]) });
const q = (value) => `'${value}'`;

// -> { batch: "uci batch script" ('' when nothing differs), added, removed, changed }
function diffBatch(current, desired) {
  const lines = [];
  const summary = { added: [], removed: [], changed: [] };
  for (const key of Object.keys(current)) {
    if (!desired[key]) {
      lines.push(`delete ${key}`);
      summary.removed.push(key);
    }
  }
  for (const [key, section] of Object.entries(desired)) {
    if (current[key] && canonical(current[key]) === canonical(section)) continue;
    if (current[key]) {
      lines.push(`delete ${key}`);
      summary.changed.push(key);
    } else {
      summary.added.push(key);
    }
    lines.push(`set ${key}=${section.type}`);
    for (const [option, value] of Object.entries(section.options)) {
      if (Array.isArray(value)) value.forEach((v) => lines.push(`add_list ${key}.${option}=${q(v)}`));
      else lines.push(`set ${key}.${option}=${q(value)}`);
    }
  }
  return { batch: lines.length ? `${lines.join('\n')}\n` : '', ...summary };
}

module.exports = { MAC_RE, HOSTNAME_RE, FORWARD_SOURCES_SET, desiredSections, parseUciShow, diffBatch };
