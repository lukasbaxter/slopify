import assert from 'node:assert/strict';
import test from 'node:test';
import { PNG, testServer } from './helpers.ts';

type Entry = { kind: string; playlist?: { name: string; id: string }; album?: { title: string; id: string }; artist?: { name: string; id: string }; folder?: { name: string; id: string; art: string | null }; items?: Entry[] };
const label = (e: Entry): string =>
  e.kind === 'folder' ? `[${e.folder!.name}: ${e.items!.map(label).join(' ')}]` : (e.playlist?.name ?? e.album?.title ?? e.artist?.name)!;

/** Saved, oldest to newest: album One, album Two, artist A, playlist Mix, playlist Road. */
async function setup() {
  const s = await testServer();
  s.music.add('A/One/01 Alpha.mp3', { artists: ['A'], album: 'One', title: 'Alpha' });
  s.music.add('B/Two/01 Gamma.mp3', { artists: ['B'], album: 'Two', title: 'Gamma' });
  await s.services.scanner.scan();
  const token = await s.login('admin', 'first-password');
  const me = (method: string, path: string, body?: unknown) => s.call(method, path, { token, body });
  const db = s.services.db;
  const ids = {
    one: db.get<{ id: string }>("SELECT id FROM albums WHERE title = 'One'")!.id,
    two: db.get<{ id: string }>("SELECT id FROM albums WHERE title = 'Two'")!.id,
    a: db.get<{ id: string }>("SELECT id FROM artists WHERE name = 'A'")!.id,
    mix: '', road: '',
  };
  const tick = () => (s.clock.now += 1000);
  await me('PUT', `/likes/albums/${ids.one}`); tick();
  await me('PUT', `/likes/albums/${ids.two}`); tick();
  await me('PUT', `/likes/artists/${ids.a}`); tick();
  ids.mix = (await me('POST', '/playlists', { name: 'Mix' })).body.id; tick();
  ids.road = (await me('POST', '/playlists', { name: 'Road' })).body.id; tick();
  const show = async () => ((await me('GET', '/your-library')).body.items as Entry[]).map(label).join(' | ');
  const arrange = async (items: unknown[]) => {
    const res = await me('PUT', '/your-library/order', { items });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return (res.body.items as Entry[]).map(label).join(' | ');
  };
  const ref = { one: { kind: 'album', id: ids.one }, two: { kind: 'album', id: ids.two }, a: { kind: 'artist', id: ids.a }, mix: { kind: 'playlist', id: ids.mix }, road: { kind: 'playlist', id: ids.road } };
  return { ...s, token, me, ids, ref, show, arrange, tick };
}

test('with no arrangement, the newest saved comes first', async () => {
  const s = await setup();
  assert.equal(await s.show(), 'Road | Mix | A | Two | One');
});

test('an arrangement is kept; something new goes on top of it', async () => {
  const s = await setup();
  const { one, two, a, mix, road } = s.ref;
  assert.equal(await s.arrange([one, road, a, two, mix]), 'One | Road | A | Two | Mix');
  const later = (await s.me('POST', '/playlists', { name: 'Later' })).body.id;
  assert.equal(await s.show(), 'Later | One | Road | A | Two | Mix');

  // Unsaved, then saved again: back on top like anything new, not in its old place.
  await s.me('DELETE', `/likes/albums/${s.ids.two}`);
  assert.equal(await s.show(), 'Later | One | Road | A | Mix');
  s.tick();
  await s.me('PUT', `/likes/albums/${s.ids.two}`);
  assert.equal(await s.show(), 'Two | Later | One | Road | A | Mix');
  await s.me('DELETE', `/playlists/${later}`);
  assert.equal(await s.show(), 'Two | One | Road | A | Mix');
});

test('folders hold things, and give them back when deleted', async () => {
  const s = await setup();
  const { one, two, a, mix, road } = s.ref;
  await s.arrange([one, road, a, two, mix]);
  const folder = (await s.me('POST', '/your-library/folders', { name: 'Trips' })).body;
  assert.deepEqual([folder.name, folder.art], ['Trips', null]);
  assert.equal(await s.show(), '[Trips: ] | One | Road | A | Two | Mix');

  assert.equal(await s.arrange([one, { kind: 'folder', id: folder.id, items: [road, two] }, a, mix]), 'One | [Trips: Road Two] | A | Mix');
  assert.equal((await s.me('PATCH', `/your-library/folders/${folder.id}`, { name: 'Journeys' })).body.name, 'Journeys');
  // A second folder goes on top and disturbs nothing.
  const second = (await s.me('POST', '/your-library/folders', { name: 'Empty' })).body;
  assert.equal(await s.show(), '[Empty: ] | One | [Journeys: Road Two] | A | Mix');

  assert.equal((await s.me('DELETE', `/your-library/folders/${folder.id}`)).status, 200);
  assert.equal(await s.show(), '[Empty: ] | One | Road | Two | A | Mix');
  assert.equal((await s.me('DELETE', `/your-library/folders/${folder.id}`)).status, 404);
  assert.equal((await s.me('DELETE', `/your-library/folders/${second.id}`)).status, 200);
  assert.equal(await s.show(), 'One | Road | Two | A | Mix');
  // Nothing that was in a folder was removed from the library.
  assert.equal((await s.me('GET', '/likes/albums')).body.length, 2);
});

test('an arrangement that does not fit is put right, not refused', async () => {
  const s = await setup();
  const { one, two, a, mix, road } = s.ref;
  const folder = (await s.me('POST', '/your-library/folders', { name: 'F' })).body.id;
  await s.arrange([{ kind: 'folder', id: folder, items: [mix] }, one, two, a, road]);

  // Named twice: the first place counts. Never saved: left out.
  assert.equal(
    await s.arrange([one, { kind: 'folder', id: folder, items: [one, two, two] }, { kind: 'album', id: 'never-saved' }, a, mix, road, a]),
    'One | [F: Two] | A | Mix | Road',
  );
  // A folder another device deleted meanwhile: what it held goes where it was.
  assert.equal(
    await s.arrange([a, { kind: 'folder', id: 'gone', items: [road, mix] }, one, { kind: 'folder', id: folder, items: [two] }]),
    'A | Road | Mix | One | [F: Two]',
  );
  // A folder the arrangement forgot keeps what it held and goes first.
  // Things it forgot have no place, so they show above everything, like anything new.
  assert.equal(await s.arrange([one, a]), 'Road | Mix | [F: Two] | One | A');
  assert.equal((await s.me('PUT', '/your-library/order', { items: [{ kind: 'song', id: 'x' }] })).status, 400);
});

test("a folder picture; and nobody sees someone else's library", async () => {
  const s = await setup();
  const folder = (await s.me('POST', '/your-library/folders', { name: 'F' })).body.id;
  const res = await s.app.inject({ method: 'PUT', url: `/api/v1/your-library/folders/${folder}/cover`, headers: { authorization: `Bearer ${s.token}`, 'content-type': 'image/png' }, payload: Buffer.from(PNG(5)) });
  assert.match(res.json().art, /^[0-9a-f]{64}$/);

  const made = await s.me('POST', '/users', { name: 'guest' });
  const guest = await s.login('guest', made.body.temporaryPassword);
  await s.call('POST', '/auth/password', { token: guest, body: { password: 'guest-password-1' } });
  assert.deepEqual((await s.call('GET', '/your-library', { token: guest })).body, { items: [] });
  assert.equal((await s.call('PATCH', `/your-library/folders/${folder}`, { token: guest, body: { name: 'x' } })).status, 404);
  // Their arrangement cannot pull in my folder or my playlists.
  const theirs = await s.call('PUT', '/your-library/order', { token: guest, body: { items: [{ kind: 'folder', id: folder, items: [s.ref.mix] }, s.ref.road] } });
  assert.deepEqual(theirs.body, { items: [] });
  assert.match(await s.show(), /^\[F: \] \| Road/);
});

test('folders inside folders, five levels deep and no deeper', async () => {
  const s = await setup();
  const folder = async (name: string, parent?: string) => {
    const res = await s.me('POST', '/your-library/folders', { name, ...(parent && { parent }) });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    s.tick();
    return res.body.id as string;
  };
  const years = await folder('Years');
  const y2016 = await folder('2016', years);
  const y2017 = await folder('2017', years);
  // A new folder is first in its parent.
  assert.equal(await s.show(), '[Years: [2017: ] [2016: ]] | Road | Mix | A | Two | One');

  const f = (id: string, items: unknown[]) => ({ kind: 'folder', id, items });
  assert.equal(
    await s.arrange([s.ref.road, f(years, [f(y2016, [s.ref.mix, s.ref.one]), s.ref.a, f(y2017, [s.ref.two])])]),
    'Road | [Years: [2016: Mix One] A [2017: Two]]',
  );
  // Read again, it is the same.
  assert.equal(await s.show(), 'Road | [Years: [2016: Mix One] A [2017: Two]]');

  // Deleting a folder in the middle: what it held goes where it was, one level up.
  await s.me('DELETE', `/your-library/folders/${y2016}`);
  assert.equal(await s.show(), 'Road | [Years: Mix One A [2017: Two]]');
  // Deleting the outer one: the inner folder comes out whole.
  await s.me('DELETE', `/your-library/folders/${years}`);
  assert.equal(await s.show(), 'Road | Mix | One | A | [2017: Two]');

  // Five levels, and the sixth is refused.
  let parent = y2017;
  for (const name of ['l2', 'l3', 'l4', 'l5']) parent = await folder(name, parent);
  assert.equal(await s.show(), 'Road | Mix | One | A | [2017: [l2: [l3: [l4: [l5: ]]]] Two]');
  const tooDeep = await s.me('POST', '/your-library/folders', { name: 'l6', parent });
  assert.equal(tooDeep.status, 400);
  assert.equal((await s.me('POST', '/your-library/folders', { name: 'x', parent: 'nope' })).status, 404);

  // An arrangement that goes deeper is put right: the folder that is too deep moves to the top.
  const extra = await folder('Extra');
  const tree = (await s.me('GET', '/your-library')).body.items as Entry[];
  const id = (name: string, list: Entry[] = tree): string =>
    list.flatMap((e) => (e.kind === 'folder' ? [e.folder!.name === name ? e.folder!.id : id(name, e.items), ''] : [])).find(Boolean) ?? '';
  const deep = f(y2017, [f(id('l2'), [f(id('l3'), [f(id('l4'), [f(id('l5'), [f(extra, [s.ref.mix])])])])])]);
  // (What the arrangement does not mention stays saved, and shows first.)
  assert.equal(await s.arrange([deep, s.ref.road]), 'A | Two | One | [2017: [l2: [l3: [l4: [l5: ]]]]] | [Extra: Mix] | Road');

  // A folder cannot be put inside itself: the first place counts.
  assert.equal(await s.arrange([f(extra, [f(extra, [s.ref.mix]), s.ref.road])]), 'A | Two | One | [2017: [l2: [l3: [l4: [l5: ]]]]] | [Extra: Mix Road]');
  // A folder the arrangement forgot keeps everything that was in it.
  assert.equal(await s.arrange([s.ref.one]), 'A | Two | [2017: [l2: [l3: [l4: [l5: ]]]]] | [Extra: Mix Road] | One');
});
