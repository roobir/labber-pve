// The `deps` the runbook engine gets while deploying the gateway: the gateway
// VM is not a lab node, so instead of the lab lookups (lib/runbooks/
// lab-deps.js) this exposes exactly one target -- GATEWAY_LAB/GATEWAY_NODE
// -> the gateway VMID -- plus pinHostKey, which the first-boot runbook's
// last step calls. The run still shows up live in the Runs window.
const store = require('../runbooks/store');
const { openConsoleSession } = require('../console-session');
const keys = require('./keys');
const mgmtSettings = require('./settings');
const { KIND } = require('./gateway-vm');

const GATEWAY_LAB = '_labber-gateway';
const GATEWAY_NODE = 'gw';

function build(vmid) {
  const isGateway = (lab, node) => lab === GATEWAY_LAB && node === GATEWAY_NODE;
  return {
    labs: {
      getNode: (lab, node) => (isGateway(lab, node) ? { vmid, kind: KIND, ip: null, port: 22 } : null),
      setMgmtIp: () => { throw new Error('the gateway has no lab mgmt IP to save'); },
      getIdentity: () => { throw new Error('identity checks do not apply to the gateway'); },
      listTargets: () => [],
      pinHostKey: async (target, key) => {
        if (!isGateway(target.lab, target.node)) throw new Error('pinHostKey: not the gateway');
        const record = mgmtSettings.getGateway();
        if (!record || Number(record.vmid) !== Number(vmid)) throw new Error('pinHostKey: no gateway deploy in progress for this VM');
        mgmtSettings.setGateway({ ...record, hostKey: keys.normalizeHostKey(key) });
      },
    },
    store: { get: store.get, resolveAll: store.resolveAll, upsert: store.upsert },
    openConsole: openConsoleSession,
  };
}

module.exports = { build, GATEWAY_LAB, GATEWAY_NODE };
