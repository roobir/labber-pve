// The wizard's bridge picker: existing bridges from /api/bridges, and the
// inline "+ new bridge" form. Exposes window.WizardBridges.
(function () {
  const { state, renderNicSummary } = window.WizardView;

  // Existing bridges (vmbr2/vmbr4/.../vmbr7...) discovered via /api/bridges
  // (network-manager.js's listBridges(), filtered from the node's full
  // interface list) -- backs every link block's bridge picker so a node
  // with 9-10 already hand-built bridges can be selected by name+comment
  // instead of typed blind into a text box.
  async function loadBridges() {
    try {
      const list = await (await fetch('/api/bridges')).json();
      state.bridges = Array.isArray(list) ? list : []; // an error reply (Proxmox unreachable) is not a list
    } catch (err) {
      state.bridges = [];
    }
    for (const sel of document.querySelectorAll('.wizard-link-bridge-select')) refreshBridgeSelect(sel);
    await loadManaged();
  }

  // The "managed lab network" choice is only offered once the labber gateway
  // is deployed and ready (Settings -> Lab mgmt network); otherwise a lab
  // using it could not deploy anyway. firstLink: that settings page's "new
  // labs start on this network" switch (wizard-mgmt-link.js).
  async function loadManaged() {
    try {
      const view = await (await fetch('/api/mgmt-net')).json();
      state.managed = view.readiness && view.readiness.ready
        ? { bridge: view.settings.lab.bridge, subnet: `${view.settings.lab.ip}/${view.settings.lab.prefix}`, firstLink: view.settings.wizardFirstLinkManaged !== false }
        : null;
    } catch (err) {
      state.managed = null;
    }
    for (const wrap of document.querySelectorAll('.wizard-link-managed-wrap')) {
      wrap.classList.toggle('hidden', !state.managed);
      if (state.managed) wrap.title = `DHCP-reserved addresses in ${state.managed.subnet} on ${state.managed.bridge}, served by the labber gateway`;
    }
  }

  function refreshBridgeSelect(sel) {
    const prev = sel.value;
    sel.innerHTML = '';
    for (const b of state.bridges) {
      const opt = document.createElement('option');
      opt.value = b.iface;
      opt.textContent = b.comments ? `${b.iface} -- ${b.comments}` : b.iface;
      sel.appendChild(opt);
    }
    if (state.bridges.some((b) => b.iface === prev)) sel.value = prev;
  }

  async function createBridgeFromWizard(block) {
    const iface = block.querySelector('.wizard-link-bridge-new-iface').value.trim();
    const comments = block.querySelector('.wizard-link-bridge-new-comment').value.trim();
    const msgEl = block.querySelector('.wizard-link-bridge-create-msg');
    msgEl.textContent = 'creating...';
    try {
      const res = await fetch('/api/bridges', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ iface, comments }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'failed to create bridge');
      await loadBridges();
      block.querySelector('.wizard-link-bridge-select').value = iface;
      block.querySelector('.wizard-link-bridge-create').classList.add('hidden');
      msgEl.textContent = '';
      renderNicSummary();
    } catch (err) {
      msgEl.textContent = err.message;
    }
  }

  window.WizardBridges = { load: loadBridges, refreshSelect: refreshBridgeSelect, createFromWizard: createBridgeFromWizard };
})();
