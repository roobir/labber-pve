// Settings -> Lab mgmt network: maps the form's fields to the settings object
// the API takes and back (fill / collect). Used by settings-mgmtnet.js.
(function () {
  const $ = (id) => document.getElementById(id);
  const list = (text) => String(text || '').split(',').map((s) => s.trim()).filter(Boolean);
  const checkedServices = () => [...document.querySelectorAll('.mgmt-fwd-svc')].filter((b) => b.checked).map((b) => Number(b.value));

  function fill(s) {
    $('mgmt-enabled').checked = s.enabled;
    $('mgmt-wizard-default').checked = s.wizardFirstLinkManaged;
    $('mgmt-up-bridge').value = s.upstream.bridge;
    $('mgmt-up-ip').value = s.upstream.ip;
    $('mgmt-up-prefix').value = s.upstream.prefix;
    $('mgmt-up-gw').value = s.upstream.gateway;
    $('mgmt-labber-src').value = s.labberSources.join(', ');
    $('mgmt-lab-bridge').value = s.lab.bridge;
    $('mgmt-lab-ip').value = s.lab.ip;
    $('mgmt-lab-prefix').value = s.lab.prefix;
    $('mgmt-lease').value = s.lab.leaseTime;
    $('mgmt-res-start').value = s.lab.reservedStart;
    $('mgmt-res-limit').value = s.lab.reservedLimit;
    $('mgmt-dhcp-start').value = s.lab.dhcpStart;
    $('mgmt-dhcp-limit').value = s.lab.dhcpLimit;
    $('mgmt-fwd-enabled').checked = s.forwards.enabled;
    for (const box of document.querySelectorAll('.mgmt-fwd-svc')) box.checked = s.forwards.services.includes(Number(box.value));
    $('mgmt-fwd-src').value = s.forwards.allowedSources.join(', ');
    $('mgmt-out-enabled').checked = s.outbound.enabled;
    $('mgmt-out-dest').value = s.outbound.destinations.join(', ');
    $('mgmt-out-dns').value = s.outbound.dns.join(', ');
    for (const [id, key] of [['mgmt-vmid', 'vmid'], ['mgmt-cores', 'cores'], ['mgmt-memory', 'memory'], ['mgmt-tpl-version', 'templateVersion']]) $(id).value = s.gateway[key];
  }

  function collect() {
    return {
      enabled: $('mgmt-enabled').checked,
      wizardFirstLinkManaged: $('mgmt-wizard-default').checked,
      upstream: { bridge: $('mgmt-up-bridge').value.trim(), ip: $('mgmt-up-ip').value.trim(), prefix: $('mgmt-up-prefix').value, gateway: $('mgmt-up-gw').value.trim() },
      labberSources: list($('mgmt-labber-src').value),
      lab: {
        bridge: $('mgmt-lab-bridge').value.trim(), ip: $('mgmt-lab-ip').value.trim(), prefix: $('mgmt-lab-prefix').value, leaseTime: $('mgmt-lease').value.trim(),
        reservedStart: $('mgmt-res-start').value, reservedLimit: $('mgmt-res-limit').value, dhcpStart: $('mgmt-dhcp-start').value, dhcpLimit: $('mgmt-dhcp-limit').value,
      },
      forwards: { enabled: $('mgmt-fwd-enabled').checked, services: checkedServices(), allowedSources: list($('mgmt-fwd-src').value) },
      outbound: { enabled: $('mgmt-out-enabled').checked, destinations: list($('mgmt-out-dest').value), dns: list($('mgmt-out-dns').value) },
      gateway: { vmid: $('mgmt-vmid').value, cores: $('mgmt-cores').value, memory: $('mgmt-memory').value, templateVersion: $('mgmt-tpl-version').value.trim() },
    };
  }

  window.MgmtNetForm = { fill, collect };
})();
