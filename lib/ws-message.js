// Shared guard for the browser websocket bridges (/ws/lab, /ws/console,
// /ws/runbook). A message handler runs inside ws's own event emitter: a throw
// there is an uncaught exception and a rejected async handler is an unhandled
// rejection, and either one ends the whole Node process (every console,
// runbook run, lab operation and in-memory session with it). So every bridge
// takes its messages through guarded(): only a JSON object reaches the
// handler (`null`, numbers and arrays are valid JSON too), and anything the
// handler throws is logged and reported to that one client instead. And every
// socket gets an 'error' listener (watchErrors): ws reports a frame over
// maxPayload, a malformed frame or invalid UTF-8 as an 'error' event, which
// with no listener is thrown and ends the process the same way.

function parseMessage(raw) {
  try {
    const msg = JSON.parse(raw);
    return msg && typeof msg === 'object' && !Array.isArray(msg) ? msg : null;
  } catch (e) {
    return null;
  }
}

function report(ws, bridge, err) {
  console.error(`${bridge}: message handler failed -- ${err && err.stack ? err.stack : err}`);
  try {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'error', message: 'the server could not handle that message' }));
  } catch (e) {
    // the socket is going away; nothing more to tell it
  }
}

// -> a ws 'message' listener that calls handler(msg) for JSON objects only and
// never lets a throw or a rejection escape.
function guarded(ws, bridge, handler) {
  return (raw) => {
    const msg = parseMessage(raw);
    if (!msg) return;
    try {
      const result = handler(msg);
      if (result && typeof result.catch === 'function') result.catch((err) => report(ws, bridge, err));
    } catch (err) {
      report(ws, bridge, err);
    }
  };
}

// The socket is already being closed by ws (1009 too big, 1002 protocol, 1007
// bad UTF-8); this only keeps the error from being thrown, and logs it.
function watchErrors(ws, label) {
  ws.on('error', (err) => console.warn(`${label}: websocket closed after a bad frame -- ${err.message}`));
}

module.exports = { guarded, parseMessage, watchErrors };
