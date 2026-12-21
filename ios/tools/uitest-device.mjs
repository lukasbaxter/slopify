// A stand-in for another Slopify device (a browser in the living room), for the UI tests that
// move the sound elsewhere. It connects to the play session, and when it is made the output it
// "plays": it reports a moving position and obeys what the session says.
//   node uitest-device.mjs <server address> <user> <password>
const [address, username, password] = process.argv.slice(2);
const base = address + '/api/v1';
const me = { id: 'uitest-browser-1', name: 'Living Room Browser', kind: 'web', canPlay: true };
const headers = { 'content-type': 'application/json', 'x-device-id': me.id };

async function connect() {
  const signedIn = await (await fetch(base + '/auth/login', { method: 'POST', headers, body: JSON.stringify({ username, password, device: me.name, kind: 'web' }) })).json();
  if (!signedIn.token) throw new Error('could not sign in');
  const { ticket } = await (await fetch(base + '/stream/ticket', { method: 'POST', headers: { authorization: 'Bearer ' + signedIn.token, 'x-device-id': me.id } })).json();
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/session/socket?t=${encodeURIComponent(ticket)}`);
  let st = null; // { entryId, base, at, playing, seq, durationMs }
  const pos = () => (st.playing ? st.base + (Date.now() - st.at) : st.base);
  const send = (m) => ws.readyState === 1 && ws.send(JSON.stringify(m));
  const report = () => st && send({ type: 'state', entryId: st.entryId, positionMs: Math.round(Math.min(pos(), st.durationMs)), playing: st.playing, controlSeq: st.seq });
  ws.onopen = () => send({ type: 'hello', device: me });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.type !== 'session') return;
    const s = m.session;
    if (s.device?.id !== me.id || !s.current) { st = null; return; }
    if (!st || st.seq !== s.controlSeq || st.entryId !== s.current.id) {
      const p = s.playing ? s.positionMs + Math.max(0, s.serverTime - s.at) : s.positionMs;
      st = { entryId: s.current.id, base: p, at: Date.now(), playing: s.playing, seq: s.controlSeq, durationMs: s.current.track.durationMs };
      report();
    }
  };
  const tick = setInterval(report, 1000);
  const ping = setInterval(() => send({ type: 'ping' }), 20000);
  await new Promise((done) => { ws.onclose = done; ws.onerror = done; });
  clearInterval(tick); clearInterval(ping);
}

// A test may end this sign-in ("sign out everywhere else"): sign in again and carry on.
for (;;) {
  try { await connect(); } catch { /* the server is not up yet, or went away */ }
  await new Promise((r) => setTimeout(r, 1000));
}
