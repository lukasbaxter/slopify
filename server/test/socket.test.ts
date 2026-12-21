import assert from 'node:assert/strict';
import test from 'node:test';
import { testServer } from './helpers.ts';

/** A device on the live connection: what it was sent, and a way to wait for a message. */
function device(url: string) {
  const ws = new WebSocket(url);
  const got: any[] = [];
  const waiting: { want: (m: any) => boolean; done: (m: any) => void }[] = [];
  ws.onmessage = (event) => {
    const message = JSON.parse(String(event.data));
    got.push(message);
    for (const w of [...waiting]) {
      if (w.want(message)) {
        waiting.splice(waiting.indexOf(w), 1);
        w.done(message);
      }
    }
  };
  /** The first message that fits, among those not handed out yet or still to come. */
  let from = 0;
  const next = (want: (m: any) => boolean) =>
    new Promise<any>((resolve, reject) => {
      const i = got.findIndex((m, n) => n >= from && want(m));
      if (i >= 0) {
        from = i + 1;
        return resolve(got[i]);
      }
      const timer = setTimeout(() => reject(new Error(`nothing came; got ${JSON.stringify(got.map((m) => m.type))}`)), 3000);
      waiting.push({ want, done: (m) => (clearTimeout(timer), (from = got.length), resolve(m)) });
    });
  const opened = new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error('could not connect'));
  });
  const closed = new Promise<number>((resolve) => (ws.onclose = (event) => resolve(event.code)));
  return { ws, got, next, opened, closed, say: (m: object) => ws.send(JSON.stringify(m)) };
}

async function setup() {
  const s = await testServer();
  s.music.add('Band/LP/01 a.mp3', { artists: ['Band'], album: 'LP', title: 'a', trackNo: 1 });
  s.music.add('Band/LP/02 b.mp3', { artists: ['Band'], album: 'LP', title: 'b', trackNo: 2 });
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  await s.app.listen({ port: 0, host: '127.0.0.1' });
  const port = (s.app.server.address() as { port: number }).port;
  const ticket = async () => (await s.call('POST', '/stream/ticket', { token })).body.ticket as string;
  const url = async () => `ws://127.0.0.1:${port}/api/v1/session/socket?t=${encodeURIComponent(await ticket())}`;
  const albumId = s.services.db.get<{ id: string }>('SELECT id FROM albums')!.id;
  return { ...s, token, port, url, albumId };
}

test('the live connection: hello, the session as it changes, reports, other changes, devices', async (t) => {
  const s = await setup();
  t.after(() => s.app.close());
  const phone = device(await s.url());
  await phone.opened;
  phone.say({ type: 'hello', device: { id: 'p', name: 'Phone', kind: 'phone', canPlay: true } });
  const first = await phone.next((m) => m.type === 'session');
  assert.equal(first.session.current, null);
  assert.deepEqual((await phone.next((m) => m.type === 'devices')).devices.map((d: any) => d.name), ['Phone']);

  // A second device arrives: the first hears of it.
  const laptop = device(await s.url());
  await laptop.opened;
  const two = phone.next((m) => m.type === 'devices' && m.devices.length === 2);
  laptop.say({ type: 'hello', device: { id: 'l', name: 'Laptop', kind: 'web', canPlay: true } });
  await two;

  // The laptop starts an album on the phone: both are told.
  const onPhone = phone.next((m) => m.type === 'session' && m.session.playing);
  const onLaptop = laptop.next((m) => m.type === 'session' && m.session.playing);
  const played = await s.call('POST', '/session/play', { token: s.token, body: { source: { kind: 'album', id: s.albumId }, deviceId: 'p' } });
  assert.equal(played.status, 200);
  const told = await onPhone;
  assert.equal(told.session.current.track.title, 'a');
  assert.equal(told.session.device.id, 'p');
  assert.equal((await onLaptop).session.rev, told.session.rev);

  // The phone reports that it went on to the next song; the laptop sees it.
  const moved = laptop.next((m) => m.type === 'session' && m.session.current?.track.title === 'b');
  phone.say({ type: 'state', entryId: told.session.upNext[0].id, positionMs: 1200, playing: true, controlSeq: told.session.controlSeq });
  assert.equal((await moved).session.positionMs, 1200);

  // Something else of the account's changes: every device is told to read it again.
  const change = phone.next((m) => m.type === 'change');
  const trackId = told.session.current.track.id;
  await s.app.inject({ method: 'PUT', url: `/api/v1/likes/tracks/${trackId}`, headers: { authorization: `Bearer ${s.token}`, 'x-change-id': 'abc' } });
  assert.deepEqual(await change, { type: 'change', topic: 'likes', changeId: 'abc' });

  // Ping, for the clocks.
  const pong = phone.next((m) => m.type === 'pong');
  phone.say({ type: 'ping' });
  assert.equal((await pong).serverTime, s.clock.now);

  // Nonsense gets an error back and breaks nothing.
  const error = phone.next((m) => m.type === 'error');
  phone.ws.send('{not json');
  await error;
  const error2 = phone.next((m) => m.type === 'error');
  phone.say({ type: 'state', entryId: 5 });
  await error2;
  assert.equal((await s.call('GET', '/health')).status, 200);

  // The phone leaves: the laptop sees one device, and the phone marked as not there.
  const one = laptop.next((m) => m.type === 'devices' && m.devices.length === 1);
  phone.ws.close();
  await one;
  const session = (await s.call('GET', '/session', { token: s.token })).body;
  assert.deepEqual([session.device.id, session.device.online, session.playing], ['p', false, true]);
  laptop.ws.close();
  await laptop.closed;
});

test('the live connection needs a sign-in, and hello before anything else', async (t) => {
  const s = await setup();
  t.after(() => s.app.close());
  const stranger = device(`ws://127.0.0.1:${s.port}/api/v1/session/socket?t=made.up.ticket`);
  assert.equal(await stranger.closed, 4401);
  assert.equal(stranger.got[0]?.type, 'error');

  const early = device(await s.url());
  await early.opened;
  const error = early.next((m) => m.type === 'error');
  early.say({ type: 'state', entryId: null, positionMs: 0, playing: false });
  assert.match((await error).message, /hello/);
  early.ws.close();
  await early.closed;
});
