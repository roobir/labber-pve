// "Your API tokens" in the api & tokens window: list, create and revoke the
// signed-in user's personal tokens (routes/api-v1.js). A new token is shown
// once, with a ready-to-paste example; the list never holds a secret.
(function () {
  const list = document.getElementById('mytokens-list');
  const form = document.getElementById('mytokens-form');
  const shown = document.getElementById('mytokens-new');
  const message = document.getElementById('mytokens-message');
  const openBtn = document.getElementById('apihelp-btn');
  if (!list || !form || !openBtn) return;

  const say = (text, isError) => { message.textContent = text || ''; message.style.color = isError ? 'var(--danger)' : 'var(--dim)'; };
  const day = (iso) => (iso ? new Date(iso).toLocaleDateString() : 'never');
  async function call(method, url, body) {
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `${method} ${url} failed`);
    return data;
  }

  async function load() {
    try {
      const { tokens, maxDays } = await call('GET', '/api/tokens');
      const max = window.Role.me.source === 'radius' ? maxDays.radius : maxDays.local;
      document.getElementById('mytokens-max').textContent = String(max);
      const days = document.getElementById('mytokens-days');
      days.max = String(max);
      if (!days.value) days.value = String(max);
      list.replaceChildren(...(tokens.length ? tokens.map((t) => {
        const row = Object.assign(document.createElement('div'), { className: 'users-list-row' });
        const text = Object.assign(document.createElement('span'), { textContent: `${t.label} · ${t.expired ? 'expired' : `expires ${day(t.expiresAt)}`} · last used ${day(t.lastUsedAt)}` });
        const revoke = Object.assign(document.createElement('button'), { type: 'button', className: 'danger', textContent: 'revoke' });
        revoke.addEventListener('click', async () => {
          if (!window.confirm(`Revoke "${t.label}"? Anything using it stops working.`)) return;
          try { await call('DELETE', `/api/tokens/${t.id}`); say('revoked'); load(); } catch (err) { say(err.message, true); }
        });
        row.append(text, revoke);
        return row;
      }) : [Object.assign(document.createElement('div'), { className: 'users-list-empty', textContent: 'no tokens yet' })]));
    } catch (err) {
      say(err.message, true);
    }
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const made = await call('POST', '/api/tokens', { label: document.getElementById('mytokens-label').value.trim(), days: Number(document.getElementById('mytokens-days').value) });
      shown.textContent = `${made.token}\n\n# shown once -- copy it now. Example:\ncurl -H "Authorization: Bearer ${made.token}" ${location.origin}/api/labs`;
      shown.classList.remove('hidden');
      document.getElementById('mytokens-label').value = '';
      say(`created "${made.label}", expires ${day(made.expiresAt)}`);
      load();
    } catch (err) {
      say(err.message, true);
    }
  });

  openBtn.addEventListener('click', () => { shown.classList.add('hidden'); load(); });
})();
