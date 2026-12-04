// Setup wizard, step 1: check the Proxmox host's certificate and sign in as
// root / an admin. Without CA trust the person must confirm the SHA-256
// fingerprint before any password is sent; the server pins every admin call
// to it. Password, token secret and TOTP code are cleared from the page as
// soon as they are sent. setup-wizard.js owns the flow and passes `call`.
(function () {
  const $ = (id) => document.getElementById(id);
  let probed = null;

  function clearSecrets() {
    for (const id of ['setupwiz-password', 'setupwiz-tokensecret', 'setupwiz-tfa-code']) $(id).value = '';
  }

  function reset() {
    probed = null;
    clearSecrets();
    for (const id of ['setupwiz-cert', 'setupwiz-auth', 'setupwiz-tfa']) $(id).classList.add('hidden');
  }

  // Returns a warning to show, or '' when the certificate fits the choice.
  async function probe(call) {
    const cert = await call('POST', '/api/setup-wizard/probe', { host: $('setupwiz-host').value.trim() });
    probed = cert;
    const { el } = window.SetupWizardQuestions;
    const verify = $('setupwiz-verifytls').checked;
    const trustText = cert.trusted ? `trusted CA (${cert.issuer})` : `not CA-trusted (${cert.trustError || 'self-signed'}), issuer ${cert.issuer}`;
    $('setupwiz-cert').replaceChildren(...[
      el('div', { class: 'dim', style: 'font-size:var(--text-md)', text: `${cert.host} -- ${cert.subject || 'no CN'}, ${trustText}, valid to ${cert.validTo}` }),
      el('div', { class: 'setupwiz-fingerprint', text: `SHA-256 ${cert.fingerprint}` }),
      verify ? null : el('label', { class: 'checkbox-label' }, el('input', { type: 'checkbox', id: 'setupwiz-fp-ok' }),
        document.createTextNode('I compared this with Proxmox (node -> System -> Certificates, or `pvenode cert info`) and it matches')),
    ].filter(Boolean));
    $('setupwiz-cert').classList.remove('hidden');
    $('setupwiz-auth').classList.remove('hidden');
    return verify && !cert.trusted ? 'This certificate is not CA-trusted: untick "verify TLS" and compare the fingerprint instead.' : '';
  }

  // Resolves to the session status once signed in, or { needTfa: true }.
  async function login(call) {
    const verifyTls = $('setupwiz-verifytls').checked;
    if (!probed || probed.host !== new URL($('setupwiz-host').value.trim()).origin) throw new Error('Check the certificate first');
    if (!verifyTls && !($('setupwiz-fp-ok') && $('setupwiz-fp-ok').checked)) throw new Error('Confirm that the fingerprint matches before signing in');
    if (!$('setupwiz-tfa').classList.contains('hidden')) {
      const s = await call('POST', '/api/setup-wizard/tfa', { code: $('setupwiz-tfa-code').value.trim() }).finally(clearSecrets);
      $('setupwiz-tfa').classList.add('hidden');
      return s;
    }
    const authType = document.querySelector('input[name="setupwiz-authtype"]:checked').value;
    const body = { host: probed.host, verifyTls, fingerprint: probed.fingerprint, authType };
    if (authType === 'token') Object.assign(body, { tokenId: $('setupwiz-tokenid').value.trim(), tokenSecret: $('setupwiz-tokensecret').value });
    else Object.assign(body, { username: $('setupwiz-username').value.trim(), password: $('setupwiz-password').value });
    const s = await call('POST', '/api/setup-wizard/login', body).finally(clearSecrets);
    if (s.needTfa) {
      $('setupwiz-tfa').classList.remove('hidden');
      $('setupwiz-tfa-code').focus();
    }
    return s;
  }

  for (const r of document.querySelectorAll('input[name="setupwiz-authtype"]')) {
    r.addEventListener('change', () => {
      const token = r.value === 'token' && r.checked;
      $('setupwiz-auth-password').classList.toggle('hidden', token);
      $('setupwiz-auth-token').classList.toggle('hidden', !token);
    });
  }

  window.SetupWizardLogin = { probe, login, reset, hasProbed: () => !!probed };
})();
