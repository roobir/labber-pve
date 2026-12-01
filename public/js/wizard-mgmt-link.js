// The new-lab wizard's default management link. While the labber gateway is
// ready and Settings -> Lab mgmt network keeps "new labs start on it" on, a
// new lab opens with a managed `mgmt` link that has one endpoint per node
// (net0 unless changed) and follows the node list as nodes are added, removed
// or renamed. Editing its endpoints by hand, or unticking "managed", ends the
// sync (wizard-links.js) and it becomes an ordinary link the person owns.
// Exposes window.WizardMgmtLink; labs-wizard.js and wizard-nodes.js call it.
(function () {
  const { els, state, renderNicSummary } = window.WizardView;

  const autoBlock = () => els.linksListEl.querySelector('.wizard-link-block[data-auto-mgmt="1"]');

  function start() {
    if (!(state.managed && state.managed.firstLink)) return;
    const block = window.WizardLinks.add({ managed: true });
    block.dataset.autoMgmt = '1';
    sync();
  }

  // Rebuilt from the node rows; each endpoint remembers its node row's key, so
  // a renamed node keeps its endpoint and the interface chosen on it, and
  // removing a node never shifts another node's interface.
  function sync() {
    const block = autoBlock();
    if (!block) return;
    const endpointsEl = block.querySelector('.wizard-endpoints');
    const ifaceByKey = {};
    for (const erow of endpointsEl.children) ifaceByKey[erow.dataset.nodeKey] = erow.querySelector('.wizard-endpoint-iface').value;
    endpointsEl.replaceChildren();
    for (const row of els.nodesListEl.children) {
      const name = row.querySelector('.wizard-node-name').value.trim();
      if (!name) continue;
      block.addEndpoint(name, ifaceByKey[row.dataset.nodeKey] || 'net0').dataset.nodeKey = row.dataset.nodeKey;
    }
    renderNicSummary();
  }

  window.WizardMgmtLink = { start, sync };
})();
