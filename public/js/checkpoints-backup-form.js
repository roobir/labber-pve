// The extra fields of "new checkpoint" when the mode is backup: which storage
// the archives go to (the storages that accept backups, from the server's
// preflight) and how a running node is backed up -- live, or shut down first.
// Hidden for exact and clean.
//
//   const extra = CheckpointsBackupForm.create(onChange)
//   extra.el                 the fields, to put in the form
//   extra.show(isBackup)     show or hide them
//   extra.values()           { storage, vzMode } for the preflight and the run
//   extra.update(check)      fill the storage list from a preflight answer
window.CheckpointsBackupForm = (function () {
  const { el, gb } = window.CheckpointsFormat;

  const VZ_MODES = {
    snapshot: 'live: no downtime, the disks as they are at that moment (like a power cut, for the appliance)',
    stop: 'shut down first: consistent, each node is booted again as soon as its backup starts',
  };

  function create(onChange) {
    const box = el('div', 'cp-backup hidden');
    const storage = el('select', 'cp-input');
    storage.setAttribute('aria-label', 'backup storage');
    const storageRow = el('label', 'cp-backup-row');
    storageRow.append(el('span', 'dim', 'archives go to '), storage);
    const modes = el('div', 'cp-modes');
    for (const [id, hint] of Object.entries(VZ_MODES)) {
      const label = el('label', 'cp-mode');
      const radio = Object.assign(el('input'), { type: 'radio', name: 'cp-vzmode', value: id, checked: id === 'snapshot' });
      label.append(radio, el('span', '', ` ${hint}`));
      modes.append(label);
    }
    box.append(storageRow, modes);
    storage.addEventListener('change', onChange);
    modes.addEventListener('change', onChange);

    let filled = false;
    return {
      el: box,
      show(isBackup) { box.classList.toggle('hidden', !isBackup); },
      values() {
        return { storage: storage.value || undefined, vzMode: (modes.querySelector('input:checked') || {}).value || 'snapshot' };
      },
      // The list is filled once, with the server's pick selected; after that
      // the user's choice is kept.
      update(check) {
        if (filled || !Array.isArray(check.storages) || !check.storages.length) return;
        storage.replaceChildren(...check.storages.map((s) => {
          const option = el('option', '', `${s.storage} (${s.type}, ${gb(s.availBytes)} free)`);
          option.value = s.storage;
          option.selected = s.storage === check.storage;
          return option;
        }));
        filled = true;
      },
    };
  }

  return { create };
})();
