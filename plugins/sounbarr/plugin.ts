// Fills the library from Soulseek, by way of a Lidarr and an slskd of your
// own: the usual Lidarr and slskd stack, with this plugin as the go-between
// (instead of Soularr). README.md in this folder says how to set it up.
//
// Lidarr keeps the list of what is wanted and files what comes in; slskd
// searches Soulseek and downloads. The plugin talks to those two only.
import type { Host, Plugin } from '../../server/src/plugins/api.ts';
import { trimmed } from './http.ts';
import { fold, FORMATS } from './match.ts';
import { complete, recent, SLSKD_NEEDED, Work } from './work.ts';

/** Every link of the chain, one line each, so what is wrong is named and not guessed at. */
async function check(host: Host): Promise<string> {
  const work = new Work(host);
  const lines: string[] = [];
  let bad = 0;
  const ok = (text: string) => lines.push(`✓ ${text}`);
  const no = (text: string) => { bad++; lines.push(`✗ ${text}`); };
  const part = async (run: () => Promise<unknown>) => {
    try {
      await run();
      return true;
    } catch (err) {
      no((err as Error).message);
      return false;
    }
  };
  const music = trimmed(host.setting('music'));
  const downloads = trimmed(host.setting('downloads'));
  const lidarrUp = await part(async () => ok(`Lidarr ${await work.lidarr.version()} answers`));
  if (lidarrUp) {
    await part(async () => {
      const roots = await work.lidarr.roots();
      const root = roots.find((r) => trimmed(r.path) === music);
      if (!root) no(`Lidarr has no root folder "${music}"${roots.length ? ` (it has ${roots.map((r) => r.path).join(', ')})` : ''}. Add it in Lidarr: Settings, Media Management, Root Folders. Or correct "Music folder, as Lidarr sees it"`);
      else if (!root.accessible) no(`Lidarr cannot open its root folder ${root.path}`);
      else ok(`Lidarr files music in ${root.path}`);
    });
    await part(async () => {
      if (await work.lidarr.sees(downloads)) ok(`Lidarr sees the download folder ${downloads}`);
      else no(`Lidarr does not see a folder "${downloads}". Mount slskd's download folder into Lidarr, or correct "Download folder, as Lidarr sees it"`);
    });
    await part(async () => {
      const n = (await work.lidarr.wanted(1, 1)).totalRecords;
      ok(`Lidarr wants ${n} albums: ${host.setting<boolean>('auto') ? 'these are fetched by themselves, newest first' : 'none is fetched until you ask for it, or switch on "Fetch everything Lidarr wants"'}`);
    });
  }
  await part(async () => {
    const s = await work.slskd.state();
    if (!recent(s.version)) no(`slskd is version ${s.version}; ${SLSKD_NEEDED} or newer is needed`);
    else ok(`slskd ${s.version} answers`);
    await part(() => work.slskd.mayWrite());
    if (s.loggedIn) ok(`slskd is signed in to Soulseek as ${s.username}`);
    else no('slskd is not signed in to Soulseek: check the Soulseek username and password in slskd');
    if (s.shared === 0) lines.push('! slskd shares no files. It works, but many people on Soulseek refuse those who share nothing');
  });
  const text = lines.join('\n');
  if (bad) throw new Error(text);
  return `${text}\nAll set.`;
}

/** Puts an album on Lidarr's list, with its artist where Lidarr does not have them, and first in line here. */
async function request(host: Host, artist: string, title: string): Promise<string> {
  if (!artist || !title) throw new Error('Fill in the artist and the album');
  const work = new Work(host);
  if (!work.ready) throw new Error('Fill in the addresses and API keys of Lidarr and slskd first, and save');
  const found = await work.lidarr.find(`${artist} ${title}`);
  const album = found.find((a) => fold(a.title) === fold(title) && fold(a.artist?.artistName ?? '') === fold(artist));
  if (!album) {
    const near = [...new Set(found.slice(0, 4).map((a) => `${a.artist?.artistName} – ${a.title}`))];
    throw new Error(`Lidarr finds no album of exactly that name.${near.length ? `\nIt does find:\n${near.join('\n')}` : ''}`);
  }
  const name = `${album.artist.artistName} – ${album.title}`;
  let id = album.id;
  if (id) {
    if (complete(await work.lidarr.album(id))) return `You have ${name} already.`;
    const going = work.progress(id);
    if (going) return `${name} ${going}.`;
    await work.lidarr.monitor(id);
  }
  else {
    const [roots, quality, metadata] = await Promise.all([work.lidarr.roots(), work.lidarr.qualityProfiles(), work.lidarr.metadataProfiles()]);
    const music = trimmed(host.setting('music'));
    const root = roots.find((r) => trimmed(r.path) === music);
    if (!root) throw new Error(`Lidarr has no root folder "${music}". Press "Check the setup" to see what it has`);
    const added = await work.lidarr.add({
      ...album,
      monitored: true,
      addOptions: { searchForNewAlbum: false },
      // Only this album is wanted, not everything the artist made.
      artist: {
        ...album.artist, rootFolderPath: root.path, monitored: true, monitorNewItems: 'none',
        qualityProfileId: root.defaultQualityProfileId || quality[0]?.id, metadataProfileId: root.defaultMetadataProfileId || metadata[0]?.id,
        addOptions: { monitor: 'none', searchForMissingAlbums: false },
      },
    });
    id = added.id;
  }
  work.ask(id);
  return `${name} is on Lidarr's list and first in line here. ${work.problem ? `But it is stopped for now: ${work.problem}` : 'The search starts within a minute; "What is it doing?" shows how it goes'}.`;
}

export default {
  id: 'sounbarr',
  name: 'Sounbarr (Lidarr + slskd)',
  description:
    'Gets the albums your Lidarr wants from Soulseek, through your slskd, and has Lidarr file them in the music folder. ' +
    'Talks only to those two. Switched off, downloads that were going on finish in slskd, and are filed once you switch it on again.',
  version: '1.0.0',
  settings: [
    { key: 'lidarrUrl', label: 'Lidarr address', help: 'With the compose file that comes with Slopify, leave it. As Slopify reaches it. In the same compose file: the service name and the port inside the container, http://lidarr:8686. When Slopify is on the host network: http://127.0.0.1 and the port you published.', type: 'text', default: 'http://lidarr:8686', placeholder: 'http://lidarr:8686' },
    { key: 'lidarrKey', label: 'Lidarr API key', help: 'In Lidarr: Settings, General, Security. With the compose file: LIDARR_API_KEY in .env.', type: 'secret' },
    { key: 'slskdUrl', label: 'slskd address', help: 'With the compose file that comes with Slopify, leave it. The same way: http://slskd:5030, or http://127.0.0.1 and the port you published.', type: 'text', default: 'http://slskd:5030', placeholder: 'http://slskd:5030' },
    { key: 'slskdKey', label: 'slskd API key', help: 'With the compose file: SLSKD_API_KEY in .env. In an slskd of your own: a key under web, authentication, api_keys in slskd.yml, with the role readwrite.', type: 'secret' },
    { key: 'downloads', label: 'Download folder, as Lidarr sees it', help: "slskd's folder for finished downloads, by its path inside Lidarr's container. Slopify itself does not need it.", type: 'text', default: '/downloads', placeholder: '/downloads' },
    { key: 'music', label: 'Music folder, as Lidarr sees it', help: "Lidarr's root folder. It has to be the same folder on disk as Slopify's music folder; the path may differ.", type: 'text', default: '/music', placeholder: '/music' },
    { key: 'formats', label: 'Formats', help: 'Best first. What is left out is never downloaded.', type: 'order', options: FORMATS, default: ['flac', 'mp3-320'] },
    { key: 'auto', label: 'Fetch everything Lidarr wants', help: 'On: the whole list of wanted albums, one after another. Off: only albums you ask for below.', type: 'toggle', default: false },
    { key: 'atOnce', label: 'Albums at once', type: 'number', min: 1, max: 20, default: 3 },
    { key: 'stuckMinutes', label: 'Try someone else when nothing comes for', type: 'number', min: 5, max: 10_080, unit: 'minutes', default: 120 },
    { key: 'retryDays', label: 'Look again for what was not found after', type: 'number', min: 1, max: 365, unit: 'days', default: 7 },
  ],
  setup(host) {
    const work = new Work(host);
    // A search a minute: Soulseek shuts out whoever searches faster than about one in seven seconds.
    if (work.ready) host.every(60, () => work.round());
    return {};
  },
  actions: [
    { id: 'check', label: 'Check the setup', help: 'Asks Lidarr and slskd, and looks at the folders. Downloads nothing, and works before you switch the plugin on.', whileOff: true, run: (host) => check(host) },
    {
      id: 'request', label: 'Get an album', help: "Adds it to Lidarr's list and looks for it first.",
      input: [
        { key: 'artist', label: 'Artist', type: 'text', default: '' },
        { key: 'album', label: 'Album', type: 'text', default: '' },
      ],
      run: (host, values) => request(host, String(values.artist).trim(), String(values.album).trim()),
    },
    {
      id: 'status', label: 'What is it doing?',
      run: async (host) => (await new Work(host).lines()).join('\n'),
    },
  ],
} satisfies Plugin;
