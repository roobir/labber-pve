// The demo's made-up world, written into a fresh LABS_DIR before labber
// starts: golden templates per vendor, a few labs, and the demo login.
// Nothing here is real: names, vmids, MACs and addresses are invented
// (192.0.2.0/24 and 198.51.100.0/24 are documentation ranges).
const fs = require('fs');
const path = require('path');

const TEMPLATES = [
  { vmid: 101, kind: 'paloalto_panos', label: '11.2.4', name: 'tmpl-panos-11-2-4', memory: 7168, cores: 4 },
  { vmid: 102, kind: 'paloalto_panorama', label: '11.2.4', name: 'tmpl-panorama-11-2-4', memory: 16384, cores: 4, disk: 224 },
  { vmid: 103, kind: 'f5_bigip_ve', label: '17.1.2', name: 'tmpl-bigip-17-1-2', memory: 8192, cores: 4, disk: 82 },
  { vmid: 104, kind: 'checkpoint_gaia', label: 'R82', name: 'tmpl-gaia-r82', memory: 8192, cores: 4, disk: 100 },
  { vmid: 105, kind: 'fortios', label: '7.6.1', name: 'tmpl-fortios-7-6-1', memory: 2048, cores: 2, disk: 2 },
  { vmid: 107, kind: 'openwrt_gateway', label: '24.10.4', name: 'tmpl-labber-gateway-24-10-4', memory: 256, cores: 1, disk: 1 },
  { vmid: 106, kind: 'fortimanager', label: '7.6.1', name: 'tmpl-fortimanager-7-6-1', memory: 8192, cores: 4, disk: 80 },
];

const LABS = {
  'upgrade-pipeline.lab.yml': `# PAN-OS upgrade pipeline: Panorama and an HA pair of firewalls.
nodes:
  panorama:
    kind: paloalto_panorama
  fw-a:
    kind: paloalto_panos
  fw-b:
    kind: paloalto_panos

links:
  - name: mgmt
    managed: true
    endpoints:
      - { node: panorama, interface: net0 }
      - { node: fw-a, interface: net0 }
      - { node: fw-b, interface: net0 }
  - name: ha
    endpoints:
      - { node: fw-a, interface: net1 }
      - { node: fw-b, interface: net1 }
  - name: inside
    endpoints:
      - { node: fw-a, interface: net2 }
      - { node: fw-b, interface: net2 }
`,
  'edge-f5-ha.lab.yml': `# BIG-IP HA pair with client and server networks.
nodes:
  bigip-a:
    kind: f5_bigip_ve
  bigip-b:
    kind: f5_bigip_ve

links:
  - name: mgmt
    managed: true
    endpoints:
      - { node: bigip-a, interface: net0 }
      - { node: bigip-b, interface: net0 }
  - name: ha
    endpoints:
      - { node: bigip-a, interface: net1 }
      - { node: bigip-b, interface: net1 }
  - name: client
    endpoints:
      - { node: bigip-a, interface: net2 }
      - { node: bigip-b, interface: net2 }
`,
  'multi-vendor.lab.yml': `# Check Point SMS + gateway behind a FortiGate, managed by FortiManager.
nodes:
  cp-sms:
    kind: checkpoint_gaia
  cp-gw:
    kind: checkpoint_gaia
  fortigate:
    kind: fortios
  fortimanager:
    kind: fortimanager

links:
  - name: mgmt
    managed: true
    endpoints:
      - { node: cp-sms, interface: net0 }
      - { node: cp-gw, interface: net0 }
      - { node: fortigate, interface: net0 }
      - { node: fortimanager, interface: net0 }
  - name: transit
    endpoints:
      - { node: cp-gw, interface: net1 }
      - { node: fortigate, interface: net1 }
`,
};

function writeLabs(labsDir) {
  for (const [file, yaml] of Object.entries(LABS)) fs.writeFileSync(path.join(labsDir, file), yaml);
}

// Proxmox connection and templates, through labber's own config store, so
// the Settings and Templates pages read them as if a real setup had run.
function writeConfig() {
  const configStore = require('../lib/config-store');
  configStore.save({ host: 'https://pve.example.test:8006', node: 'pve', tokenId: 'labber@pve!labber', tokenSecret: 'demo-not-a-secret', diskStorage: 'labber', verifyTls: false });
  for (const t of TEMPLATES) configStore.saveTemplateVersion(t.kind, t.label, t.vmid);
}

// The first login, the way a real install bootstraps it (env, bcrypt hash).
function writeUser(username, password) {
  process.env.DASHBOARD_USERNAME = username;
  process.env.DASHBOARD_PASSWORD_HASH = require('bcryptjs').hashSync(password, 10);
}

module.exports = { TEMPLATES, LABS, writeLabs, writeConfig, writeUser };
