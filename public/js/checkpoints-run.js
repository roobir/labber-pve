// Runs a checkpoint operation (take, retry, roll back, delete) as a lab
// operation over /ws/lab (labs-stream.js) and shows its live output in the
// Checkpoints window's log pane. Operations on different labs can run at the
// same time (each line is prefixed with its lab); the server allows one per
// lab and shows a second request the running one's output instead.
//
//   CheckpointsRun.start(lab, action, options, { onDone(lab, msg) })
//   CheckpointsRun.attach(lab, { onDone })  -- follow one already running
//   CheckpointsRun.show(title, lab, lines)  -- replace the pane with a saved run's output
window.CheckpointsRun = (function () {
  const logEl = document.getElementById('checkpoints-log');
  const streams = new Map(); // lab -> stream

  function write(lab, text) {
    logEl.classList.remove('hidden');
    const prefix = `[${window.LabColor.labName(lab)}] `;
    const lines = text.replace(/\n$/, '').split('\n').map((l) => `${prefix}${l}`).join('\n');
    logEl.textContent += `${lines}\n`;
    logEl.scrollTop = logEl.scrollHeight;
  }

  function open(lab, action, options, { onDone }) {
    if (streams.has(lab)) streams.get(lab).close();
    const stream = window.LabsStream.open({
      lab,
      action,
      options,
      quietIfNone: !action,
      write: (text) => write(lab, text),
      clear: () => {},
      status: (text, isError) => write(lab, isError ? `!! ${text}` : text),
      done: (msg, live) => {
        streams.delete(lab);
        if (!msg) return;
        const failed = msg.exitCode !== 0;
        if (live) write(lab, `${msg.action} ${failed ? `FAILED: ${msg.error || 'see above'}` : 'finished'}`);
        if (live && window.WindowManager.isMinimized('checkpoints')) {
          window.WindowManager.notify('checkpoints', `${window.LabColor.labName(lab)}: ${msg.action} ${failed ? 'failed' : 'finished'}`, failed);
        }
        if (onDone) onDone(lab, msg);
      },
    });
    streams.set(lab, stream);
  }

  function show(title, lab, lines) {
    logEl.textContent = `== ${title} ==\n`;
    write(lab, (lines || []).join('\n'));
    logEl.scrollTop = 0;
  }

  return {
    show,
    start: (lab, action, options, handlers) => open(lab, action, options, handlers),
    attach: (lab, handlers) => { if (!streams.has(lab)) open(lab, null, null, handlers); },
    isFollowing: (lab) => streams.has(lab),
  };
})();
