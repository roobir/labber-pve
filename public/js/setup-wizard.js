// Settings -> Connection -> "setup wizard": the flow for a first install.
// 1. check the certificate and sign in as root / an admin
//    (setup-wizard-login.js); 2. answer the questions this Proxmox raises
//    (setup-wizard-questions.js); 3. review the dry-run plan and type the node
//    name to apply (setup-wizard-plan.js); 4. results. On a configured
//    labber, "verify" reports on the existing setup instead and changes
//    nothing (setup-wizard-verify.js). Server side: routes/setup-wizard.js.
(function () {
  const $ = (id) => document.getElementById(id);
  const overlay = $('setupwiz-overlay');
  const steps = { login: $('setupwiz-step-login'), questions: $('setupwiz-step-questions'), plan: $('setupwiz-step-plan'), result: $('setupwiz-step-result'), verify: $('setupwiz-step-verify') };
  const form = $('setupwiz-form');
  const Login = window.SetupWizardLogin;
  let plan = null; // the plan on screen, applied only if still current
  let configured = false;

  function message(text, isError) {
    $('setupwiz-message').textContent = text || '';
    $('setupwiz-message').style.color = isError ? 'var(--danger)' : 'var(--dim)';
  }
  function show(...names) {
    for (const [name, node] of Object.entries(steps)) node.classList.toggle('hidden', !names.includes(name));
  }
  // A failed apply still answers with its step results (500): return those.
  async function call(method, url, body) {
    const res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok && !(data && data.results)) throw new Error(data.error || `${method} ${url} failed (${res.status})`);
    return data;
  }
  async function busy(button, fn) {
    button.disabled = true;
    try { await fn(); } catch (err) { message(err.message, true); } finally { button.disabled = false; }
  }
  function sessionLine(s) {
    $('setupwiz-session').textContent = s && s.active
      ? `Admin session: ${s.identity} on ${s.host} (opened by ${s.owner}), forgotten at ${new Date(s.expiresAt).toLocaleTimeString()} at the latest`
      : 'No admin session.';
  }
  function resetLogin() {
    plan = null;
    Login.reset();
    show('login');
  }

  async function open() {
    overlay.classList.remove('hidden');
    message('');
    const s = await call('GET', '/api/setup-wizard').catch(() => ({}));
    configured = !!s.configured;
    sessionLine(s);
    if (!$('setupwiz-host').value) $('setupwiz-host').value = s.currentHost || '';
    $('setupwiz-verifytls').checked = s.currentHost ? !!s.currentVerifyTls : false;
    if (s.active) await loadQuestions().catch((err) => { resetLogin(); message(err.message, true); });
    else resetLogin();
  }

  async function probe() {
    const warning = await Login.probe(call);
    message(warning, !!warning);
  }

  async function login() {
    const s = await Login.login(call);
    if (s.needTfa) return message('Enter the second-factor code for this account.');
    sessionLine(s);
    return loadQuestions();
  }

  async function loadQuestions(node) {
    message('looking at this Proxmox...');
    const env = await call('GET', `/api/setup-wizard/discover${node ? `?node=${encodeURIComponent(node)}` : ''}`);
    window.SetupWizardQuestions.render(form, $('setupwiz-env'), env, { configured, onNodeChange: (n) => loadQuestions(n).catch((err) => message(err.message, true)) });
    plan = null;
    $('setupwiz-verify-callout').classList.toggle('hidden', !configured);
    show('questions');
    message('');
  }

  async function verify() {
    message('checking the current setup (read only)...');
    const report = await call('POST', '/api/setup-wizard/verify');
    window.SetupWizardVerify.render({ summaryBox: $('setupwiz-verify-summary'), reportBox: $('setupwiz-verify-report') }, report);
    show('questions', 'verify');
    steps.verify.scrollIntoView({ block: 'start' });
    message('');
  }

  async function review() {
    plan = await call('POST', '/api/setup-wizard/plan', { answers: window.SetupWizardQuestions.collect(form) });
    window.SetupWizardQuestions.markQuestions(form, plan.checks);
    const ready = window.SetupWizardPlan.renderPlan({ checksBox: $('setupwiz-checks'), stepsList: $('setupwiz-steps'), confirmBox: $('setupwiz-confirm') }, plan);
    $('setupwiz-confirm-input').value = '';
    show('questions', 'plan');
    steps.plan.scrollIntoView({ block: 'start' });
    message(ready ? 'Review every line, then type the node name to apply.' : 'Answer the outlined questions or fix what blocks, then review again.', !ready);
  }

  async function apply() {
    if (!plan) throw new Error('Review the plan first');
    message('applying -- do not close this window...');
    const outcome = await call('POST', '/api/setup-wizard/apply', { answers: plan.answers, digest: plan.digest, confirm: $('setupwiz-confirm-input').value.trim() });
    window.SetupWizardPlan.renderResults($('setupwiz-results'), outcome);
    show('result');
    steps.result.scrollIntoView({ block: 'start' });
    message('');
    if (outcome.ok) {
      sessionLine({ active: false });
      // Re-opening Settings on Connection reloads the form with what was saved.
      if (window.SettingsNav) window.SettingsNav.open('connection');
    }
  }

  async function cancel() {
    sessionLine(await call('DELETE', '/api/setup-wizard'));
    resetLogin();
    message('Admin session ended; nothing about it is kept.');
  }

  // Any edit after a review makes the shown plan stale.
  form.addEventListener('input', () => { $('setupwiz-confirm').classList.add('hidden'); });
  $('setupwiz-open-btn').addEventListener('click', () => open().catch((err) => message(err.message, true)));
  $('setupwiz-close').addEventListener('click', () => overlay.classList.add('hidden'));
  $('setupwiz-probe-btn').addEventListener('click', (e) => busy(e.target, probe));
  $('setupwiz-login-btn').addEventListener('click', (e) => busy(e.target, login));
  $('setupwiz-plan-btn').addEventListener('click', (e) => busy(e.target, review));
  $('setupwiz-verify-btn').addEventListener('click', (e) => busy(e.target, verify));
  $('setupwiz-verify-copy-btn').addEventListener('click', (e) => busy(e.target, async () => { await window.SetupWizardVerify.copy(); message('Report copied.'); }));
  $('setupwiz-apply-btn').addEventListener('click', (e) => busy(e.target, apply));
  $('setupwiz-cancel-btn').addEventListener('click', (e) => busy(e.target, cancel));
  $('setupwiz-host').addEventListener('input', resetLogin);
  $('setupwiz-verifytls').addEventListener('change', () => { if (Login.hasProbed()) probe().catch((err) => message(err.message, true)); });
})();
