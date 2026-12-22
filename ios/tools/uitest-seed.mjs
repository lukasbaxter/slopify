// Gives the UI tests' fixture server the account state every suite counts on.
//   node uitest-seed.mjs <server address> <admin password> <second user> <second password>
// Admin: playlists (Road Trip, Morning Coffee, Empty One, and Gym Mix inside the folder
// Workouts), liked songs, a saved album, a followed artist, and plays over the last months
// and last year (Home's mixes, Listening history, Your Top Songs). A second account with a
// playlist and a like of its own. One song ("Low Water") with lyrics timed word by word.
const [address, adminPassword, secondUser, secondPassword] = process.argv.slice(2);
const base = address + '/api/v1';

async function call(token, method, path, body) {
  const r = await fetch(base + path, {
    method,
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body ? { 'content-type': 'application/json' } : {}), 'x-device-id': 'uitest-seed' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}
const login = async (username, password) => (await call(null, 'POST', '/auth/login', { username, password, device: 'UI test setup' })).token;

// The server answers before its first scan is over.
let admin;
for (let i = 0; i < 120 && !admin; i++) {
  try { admin = await login('admin', adminPassword); } catch { await new Promise((r) => setTimeout(r, 250)); }
}
if (!admin) throw new Error('the server did not come up');
const a = (method, path, body) => call(admin, method, path, body);
let albums = [];
for (let i = 0; i < 240; i++) {
  albums = (await a('GET', '/albums?limit=100')).items;
  const scan = await a('GET', '/admin/scan');
  if (albums.length >= 9 && !scan.running) break;
  await new Promise((r) => setTimeout(r, 250));
}
if (albums.length < 9) throw new Error(`the library has ${albums.length} albums, 9 expected`);

const tracks = {}; // album title -> its songs
for (const al of albums) tracks[al.title] = (await a('GET', '/albums/' + al.id)).tracks;
const album = (title) => albums.find((x) => x.title === title);
const ids = (title, from = 0, to) => tracks[title].slice(from, to).map((t) => t.id);
const artists = (await a('GET', '/artists?limit=100')).items;
const artist = (name) => artists.find((x) => x.name === name);

// Your Library.
await a('POST', '/playlists', { name: 'Morning Coffee', trackIds: [...ids('Paper Boats', 0, 2), ...ids('Low Tide EP', 0, 1)] });
const gym = await a('POST', '/playlists', { name: 'Gym Mix', trackIds: ids('Northern Lights', 0, 4) });
await a('POST', '/playlists', { name: 'Empty One' });
const road = await a('POST', '/playlists', { name: 'Road Trip', trackIds: [...ids('Tides'), ...ids('Ember Days', 0, 2), ...ids('Glass Rivers', 0, 2)] });
await a('POST', '/your-library/folders', { name: 'Workouts' });
for (const id of [...ids('Tides', 0, 2), ...ids('Glass Rivers', 3, 6), ...ids('Paper Boats', 4, 5)]) await a('PUT', '/likes/tracks/' + id);
await a('PUT', '/likes/albums/' + album('Paper Boats').id);
await a('PUT', '/likes/artists/' + artist('Milo Finch').id);
const placed = (e) => (e.kind === 'folder' ? { kind: 'folder', id: e.folder.id, items: e.items.map(placed) } : { kind: e.kind, id: e[e.kind].id });
const order = (await a('GET', '/your-library')).items.map(placed).filter((x) => x.id !== gym.id);
order.find((x) => x.kind === 'folder').items.push({ kind: 'playlist', id: gym.id });
await a('PUT', '/your-library/order', { items: order });

// Plays. A fixed pattern (no randomness: every run seeds the same history).
const now = Date.now(), day = 86_400_000;
let plays = 0;
const play = async (t, at, from) => {
  plays++;
  await a('POST', '/plays', { trackId: t.id, id: crypto.randomUUID(), listenedMs: Math.min(t.durationMs, 60_000), at, client: 'seed', ...(from ? { from } : {}) });
};
const titles = albums.map((x) => x.title).sort();
for (let d = 1; d < 75; d++) {
  // Fewer albums on older days, so the favourites stand out.
  const pool = titles.slice(0, Math.max(3, titles.length - (d % 4) * 2));
  for (let k = 0; k < (d * 7) % 6; k++) {
    const title = pool[(d * 3 + k) % pool.length];
    const list = tracks[title];
    await play(list[(d + k) % list.length], now - d * day - ((d * 5 + k * 3) % 14) * 3_600_000 - k * 600_000, { kind: 'album', id: album(title).id });
  }
}
// Last year too, so Your Top Songs has two years.
for (const [i, t] of [...tracks['Northern Lights'], ...tracks['Paper Boats']].entries()) {
  for (let j = 0; j < 3 - (i % 2); j++) await play(t, now - 380 * day - plays * 300_000);
}
// Today, newest last: Home's shortcuts show a playlist, an artist and albums.
let k = 40;
for (const title of ['Glass Rivers', 'Tides', 'Goldberg Variations', 'Understudy', 'Ember Days', 'Northern Lights']) {
  for (const t of tracks[title].slice(0, 3)) await play(t, now - (k--) * 120_000, { kind: 'album', id: album(title).id });
}
await play(tracks['Tides'][0], now - 180_000, { kind: 'playlist', id: road.id });
await play(tracks['Paper Boats'][0], now - 90_000, { kind: 'artist', id: artist('Milo Finch').id });

// "Low Water" gets the time of every word from the pretend lyrics source, so its lyrics fill in as it plays.
await a('PUT', '/plugins/uitest-words', { enabled: true });
const timed = await a('POST', `/tracks/${tracks['Tides'][0].id}/lyrics/refresh`);
if (!timed.timing) throw new Error('"Low Water" did not get its word timing');

// The second account, past its forced password change.
const made = await a('POST', '/users', { name: secondUser });
const temp = await login(secondUser, made.temporaryPassword);
await call(temp, 'POST', '/auth/password', { password: secondPassword });
const second = await login(secondUser, secondPassword);
await call(second, 'POST', '/playlists', { name: 'Second Account Mix', trackIds: ids('Understudy', 0, 3) });
await call(second, 'PUT', '/likes/tracks/' + tracks['Understudy'][0].id);
for (const t of tracks['Understudy']) {
  await call(second, 'POST', '/plays', { trackId: t.id, id: crypto.randomUUID(), listenedMs: 60_000, at: now - 3_600_000, client: 'seed', from: { kind: 'album', id: album('Understudy').id } });
}
await call(second, 'POST', '/auth/logout');
await call(temp, 'POST', '/auth/logout').catch(() => {});

const home = await a('GET', '/home');
const mixes = await a('GET', '/home/stations?tzOffset=0');
console.error(`seeded: ${albums.length} albums, ${plays} plays, ${home.recents.length} shortcuts, ${mixes.length} daily mixes, accounts admin and ${secondUser}`);
await a('POST', '/auth/logout');
