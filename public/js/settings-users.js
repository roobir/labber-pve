// Dashboard login accounts (Settings -> Users panel). Operators see the list
// and add operator / read-only users; admins also get a role picker on each
// row and a remove button (never on their own row). The server enforces the
// same rules (routes/users.js, lib/access/policy.js).
(function () {
  const settingsBtn = document.getElementById('settings-btn');
  const listEl = document.getElementById('users-list');
  const addForm = document.getElementById('users-add-form');
  const usernameEl = document.getElementById('user-add-username');
  const passwordEl = document.getElementById('user-add-password');
  const roleEl = document.getElementById('user-add-role');
  const messageEl = document.getElementById('users-message');
  const { me, LABELS } = window.Role;

  function setMessage(text, isError) {
    messageEl.textContent = text || '';
    messageEl.style.color = isError ? 'var(--danger)' : 'var(--dim)';
  }

  async function call(method, url, body) {
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `${method} ${url} failed`);
    return data;
  }

  function roleCell({ username, role }) {
    if (me.role !== 'admin' || username === me.username) {
      return Object.assign(document.createElement('span'), { className: 'dim', textContent: LABELS[role] || role });
    }
    const select = document.createElement('select');
    select.setAttribute('aria-label', `role of ${username}`);
    for (const value of ['readonly', 'operator', 'admin']) select.append(new Option(LABELS[value], value));
    select.value = role;
    select.addEventListener('change', async () => {
      setMessage('changing role...');
      try {
        await call('PUT', `/api/users/${encodeURIComponent(username)}`, { role: select.value });
        setMessage(`${username} is now ${LABELS[select.value]}`);
      } catch (err) {
        select.value = role;
        setMessage(err.message, true);
      }
    });
    return select;
  }

  async function load() {
    await window.Role.ready;
    if (!window.Role.atLeast('operator')) return;
    // Safari ignores display:none on <option>, so roles this user can't give are removed.
    for (const option of [...roleEl.options]) if (!me.canAssign.includes(option.value)) option.remove();
    listEl.innerHTML = '';
    let users;
    try {
      users = await call('GET', '/api/users');
    } catch (err) {
      listEl.innerHTML = '<div class="users-list-empty">failed to load users</div>';
      return;
    }
    if (users.length === 0) {
      listEl.innerHTML = '<div class="users-list-empty">no users</div>';
      return;
    }
    for (const user of users) {
      const row = document.createElement('div');
      row.className = 'users-list-row';
      const nameEl = document.createElement('span');
      nameEl.textContent = user.username === me.username ? `${user.username} (you)` : user.username;
      row.append(nameEl, roleCell(user));
      if (me.role === 'admin' && user.username !== me.username) {
        const removeBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'danger', textContent: 'remove' });
        removeBtn.addEventListener('click', () => removeUser(user.username));
        row.appendChild(removeBtn);
      }
      listEl.appendChild(row);
    }
  }

  async function removeUser(username) {
    if (!window.confirm(`Remove user "${username}"? They'll no longer be able to log in.`)) return;
    setMessage('removing...');
    try {
      await call('DELETE', `/api/users/${encodeURIComponent(username)}`);
      setMessage('removed');
      await load();
    } catch (err) {
      setMessage(err.message, true);
    }
  }

  addForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    setMessage('adding...');
    try {
      const body = await call('POST', '/api/users', { username: usernameEl.value.trim(), password: passwordEl.value, role: roleEl.value });
      setMessage(`added "${body.username}" as ${LABELS[body.role]}`);
      usernameEl.value = '';
      passwordEl.value = '';
      await load();
    } catch (err) {
      setMessage(err.message, true);
    }
  });

  settingsBtn.addEventListener('click', load);
})();
