// The work itself: what Lidarr wants is searched on Soulseek, downloaded by
// slskd and handed back to Lidarr, which checks it, names it and files it.
// Then Slopify looks at the artist's folder. This is what Soularr does in
// the usual Navidrome, Lidarr and slskd setup.
//
// Nothing is ever deleted: a download Lidarr will not take stays where it is.
import type { Host } from '../../server/src/plugins/api.ts';
import { pause, trimmed } from './http.ts';
import { lidarr, type Album, type Lidarr } from './lidarr.ts';
import { offers, searchWords } from './match.ts';
import { slskd, type Slskd } from './slskd.ts';

/** One album on its way. */
interface Job {
  name: string;
  peer: string;
  batches: string[];
  /** Its folder, under the download folder. */
  folder: string;
  format: string;
  /** Files Lidarr had of it before. */
  had: number;
  /** Bytes in, and when that last grew. */
  bytes: number; movedAt: number; percent: number;
  /** All files are in; slskd still moves them into place for a moment. */
  doneAt?: number;
  /** Lidarr's import. */
  command?: number;
}
interface Kept {
  jobs: Record<string, Job>;
  /** Albums asked for by hand: they go first. */
  asked: number[];
  /** When an album was last looked for in vain, in minutes since 1970. */
  tried: Record<string, number>;
  /** Peers whose files of an album did not work out. */
  bad: Record<string, string[]>;
  /** Rounds an album has waited for Lidarr to learn its songs. */
  waits: Record<string, number>;
  /** Folders with new music that Slopify has to look at. */
  looks: { folder: string; name: string; tries: number; at: number }[];
  /** The last things that happened, newest first. */
  news: { at: number; text: string }[];
  /** Why the last round got nowhere. */
  problem: string | null;
}

const MINUTE = 60_000;
const TRIES = 3;
/** Albums asked for by hand that may come on top of "Albums at once". */
const EXTRA = 3;
const NEWS = 60;
/** slskd can put a download in a folder of its choosing from this version on. */
export const SLSKD_NEEDED = '0.26';
export const FOLDER = 'sounbarr';

/** A name every file system takes. */
const safe = (s: string) => s.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim().slice(0, 100) || 'Untitled';
export const recent = (version: string) => {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return major > 0 || minor >= 26;
};
const ago = (at: number) => {
  const m = Math.floor((Date.now() - at) / MINUTE);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.floor(m / 60)} h ago` : `${Math.floor(m / 1440)} days ago`;
};
const nameOf = (a: Album) => `${a.artist?.artistName ?? 'Unknown artist'} – ${a.title}`;
export const complete = (a: Album) => !!a.statistics && a.statistics.totalTrackCount > 0 && a.statistics.trackFileCount >= a.statistics.totalTrackCount;
const under = (root: string, rest: string) => {
  const base = trimmed(root);
  return base.includes('\\') ? `${base}\\${rest.replaceAll('/', '\\')}` : `${base}/${rest}`;
};

/** One round at a time, also when the plugin was set up anew while one was going on. */
let busy = false;

export class Work {
  private readonly host: Host;
  readonly lidarr: Lidarr;
  readonly slskd: Slskd;
  private stateNow: Kept;

  constructor(host: Host) {
    this.host = host;
    this.lidarr = lidarr(host);
    this.slskd = slskd(host);
    this.stateNow = this.read();
  }

  get ready() {
    return this.lidarr.ready && this.slskd.ready;
  }

  private read(): Kept {
    let kept: Partial<Kept> = {};
    try {
      kept = JSON.parse(this.host.keep('work') ?? '{}') as Partial<Kept>;
    } catch {
      // As if nothing was going on.
    }
    return { jobs: {}, asked: [], tried: {}, bad: {}, waits: {}, looks: [], news: [], problem: null, ...kept };
  }

  private save() {
    this.host.keep('work', JSON.stringify(this.stateNow));
  }

  private say(message: string) {
    this.host.log(message);
    this.stateNow.news = [{ at: Date.now(), text: message }, ...this.stateNow.news].slice(0, NEWS);
  }

  /** What is going on, for the admin: a line for each thing. */
  async lines(): Promise<string[]> {
    const s = this.read();
    if (!this.ready) return ['Not set up yet: fill in the two API keys and save'];
    const jobs = Object.values(s.jobs).map((j) => `${j.name}: ${j.command ? 'Lidarr is importing it' : j.doneAt ? 'downloaded, about to be imported' : `downloading, ${j.percent}% (${j.format}, from ${j.peer})`}`);
    const waiting = new Set([...s.asked, ...this.inbox()]).size;
    const out = [
      ...(s.problem ? [`✗ Stopped: ${s.problem}. It tries again every minute`] : []),
      ...jobs,
      ...(waiting ? [`${waiting} asked for and waiting to be searched`] : []),
    ];
    if (this.host.setting<boolean>('auto')) {
      const total = await this.lidarr.wanted(1, 1).then((w) => w.totalRecords, () => null);
      const resting = Object.keys(s.tried).length;
      if (total !== null) out.push(`Lidarr wants ${total} albums${resting ? `; ${resting} of them were looked for in vain and rest` : ''}`);
    }
    if (!jobs.length && !waiting && !s.problem) out.unshift('Nothing on the way');
    return [...out, ...s.news.slice(0, 20).map((n) => `${ago(n.at)}: ${n.text}`)];
  }

  /** What an album is up to here, when it is. */
  progress(id: number): string | null {
    const s = this.read();
    const j = s.jobs[id];
    if (j) return j.doneAt ? 'is downloaded and about to be imported' : `is downloading already, ${j.percent}%`;
    return s.asked.includes(id) || this.inbox().includes(id) ? 'is in line already' : null;
  }

  get problem() {
    return this.read().problem;
  }

  /** Puts an album first in line, looked for before or not. */
  ask(id: number) {
    // Kept apart from the rest: a round may be going on, and writes the rest when it is done.
    this.host.keep('inbox', JSON.stringify([...new Set([...this.inbox(), id])]));
  }

  private inbox(): number[] {
    return JSON.parse(this.host.keep('inbox') ?? '[]') as number[];
  }

  private takeInbox() {
    const s = this.stateNow;
    for (const id of this.inbox()) {
      if (!s.asked.includes(id) && !s.jobs[id]) s.asked.push(id);
      delete s.tried[id];
      delete s.bad[id];
    }
    this.save();
    this.host.keep('inbox', null);
  }

  /** One round: see to what is on the way, then look for one more album if there is room. */
  async round(): Promise<void> {
    if (!this.ready || busy) return;
    busy = true;
    try {
      this.stateNow = this.read();
      this.takeInbox();
      for (const [id, job] of Object.entries(this.stateNow.jobs)) {
        await this.follow(Number(id), job);
        this.save();
      }
      await this.look();
      const going = Object.keys(this.stateNow.jobs).length;
      const most = this.host.setting<number>('atOnce');
      // Someone who asks for an album does not wait for the ones that come by themselves.
      if (going < most || (this.stateNow.asked.length && going < most + EXTRA)) await this.next(going < most);
      this.stateNow.problem = null;
      this.save();
    } catch (err) {
      // Lidarr or slskd is away or not set up right: said on the plugin's page, and tried again next round.
      this.stateNow.problem = (err as Error).message;
      this.save();
      throw err;
    } finally {
      busy = false;
    }
  }

  // --- what is on the way ------------------------------------------------

  private async follow(id: number, job: Job) {
    if (job.command) return this.imported(id, job, job.command);
    if (job.doneAt) {
      // A round later: slskd has moved the files out of its folder for unfinished ones.
      const path = under(this.host.setting('downloads'), job.folder);
      if (!(await this.lidarr.sees(path))) {
        if (Date.now() - job.doneAt < 5 * MINUTE) return;
        return this.gaveUp(id, job, `downloaded, but Lidarr does not see ${path}. Check "Download folder, as Lidarr sees it"`, true);
      }
      job.command = (await this.lidarr.importFolder(path)).id;
      return;
    }
    const files = (await Promise.all(job.batches.map((b) => this.slskd.batch(b)))).flat();
    const failed = files.find((f) => f.state.startsWith('Completed') && !f.state.includes('Succeeded') && !f.nextAttemptAt);
    const bytes = files.reduce((n, f) => n + f.bytesTransferred, 0);
    const total = files.reduce((n, f) => n + f.size, 0);
    if (bytes > job.bytes) Object.assign(job, { bytes, movedAt: Date.now() });
    job.percent = total ? Math.floor((bytes / total) * 100) : 0;
    if (files.length && files.every((f) => f.state.startsWith('Completed') && f.state.includes('Succeeded'))) job.doneAt = Date.now();
    else if (failed || !files.length || Date.now() - job.movedAt > this.host.setting<number>('stuckMinutes') * MINUTE) {
      await this.slskd.cancel(job.peer, files);
      this.gaveUp(id, job, failed ? `${job.peer} stopped sending it` : files.length ? `nothing came from ${job.peer} for too long` : 'the download is no longer in slskd');
    }
  }

  private async imported(id: number, job: Job, commandId: number) {
    const command = await this.lidarr.command(commandId).catch((err: Error & { status?: number }) => {
      // Lidarr forgets finished commands after a while: then the album itself tells.
      if (err.status === 404) return { id: commandId, status: 'completed' as string, result: undefined };
      throw err;
    });
    if (command.status === 'queued' || command.status === 'started') return;
    const album = await this.lidarr.album(id);
    if (command.result === 'unsuccessful' || (album.statistics?.trackFileCount ?? 0) <= job.had) {
      const why = await this.lidarr.refusals(under(this.host.setting('downloads'), job.folder)).catch(() => []);
      return this.gaveUp(id, job, `Lidarr would not import it${why.length ? ` (${why.slice(0, 2).join('; ')})` : ''}. The files are still in ${under(this.host.setting('downloads'), job.folder)}, as Lidarr sees it`, true);
    }
    delete this.stateNow.jobs[id];
    delete this.stateNow.bad[id];
    // Some of its songs may be missing still: not looked for again at once.
    if (!complete(album)) this.stateNow.tried[id] = Math.floor(Date.now() / MINUTE);
    this.say(`${job.name} is in the library`);
    this.show(album);
  }

  /** Has Slopify look at the artist's folder, so the album is there at once and not after the next scan. */
  private show(album: Album) {
    const root = trimmed(this.host.setting('music'));
    const path = trimmed(album.artist?.path ?? '');
    if (!path.startsWith(root) || path.length <= root.length + 1) {
      this.say(`Lidarr files ${album.artist?.artistName} in ${path || 'a folder it does not name'}, which is not under "${root}": Slopify shows the album after its next scan. Check "Music folder, as Lidarr sees it"`);
      return;
    }
    this.stateNow.looks.push({ folder: path.slice(root.length + 1).replaceAll('\\', '/'), name: nameOf(album), tries: 0, at: 0 });
  }

  /** New files can take a moment to show on a network drive: a folder with nothing new in it is looked at again, twice. */
  private async look() {
    const due = this.stateNow.looks.filter((l) => l.at <= Date.now());
    for (const l of due) {
      let found: number | null = 0;
      let why = 'found nothing new';
      try {
        const looked = this.host.scan([l.folder]);
        looked.catch(() => undefined);
        // A scan of the whole library may be ahead of this one, and is not waited for.
        found = await Promise.race([looked, pause(10_000).then(() => null)]);
      } catch (err) {
        why = (err as Error).message;
      }
      if (found === 0 && ++l.tries < 3) l.at = Date.now() + 2 * MINUTE;
      else {
        this.stateNow.looks.splice(this.stateNow.looks.indexOf(l), 1);
        if (found === 0) this.say(`${l.name}: Lidarr filed it in "${l.folder}", but Slopify ${why}. Do both use the same music folder?`);
      }
    }
  }

  /** This download came to nothing: another peer is tried, up to three; after that the album rests. */
  private gaveUp(id: number, job: Job, why: string, final = false) {
    delete this.stateNow.jobs[id];
    const bad = [...(this.stateNow.bad[id] ?? []), job.peer];
    if (final || bad.length >= TRIES) this.rest(id, `${job.name}: ${why}`);
    else {
      this.stateNow.bad[id] = bad;
      this.stateNow.asked.unshift(id);
      this.say(`${job.name}: ${why}. Trying someone else`);
    }
  }

  private rest(id: number, why: string) {
    delete this.stateNow.bad[id];
    this.stateNow.tried[id] = Math.floor(Date.now() / MINUTE);
    this.say(`${why}. ${this.host.setting<boolean>('auto') ? `Looked for again in ${this.host.setting<number>('retryDays')} days` : 'Ask for it again to try again'}`);
  }

  // --- what is next ------------------------------------------------------

  private async next(alsoWanted: boolean) {
    const album = await this.pick(alsoWanted);
    if (!album) return;
    try {
      const s = await this.slskd.state();
      if (!recent(s.version)) throw new Error(`slskd is version ${s.version}; ${SLSKD_NEEDED} or newer is needed`);
      if (!s.loggedIn) throw new Error('slskd is not signed in to Soulseek');
      await this.fetchAlbum(album);
    } catch (err) {
      // Lidarr or slskd did not answer: the album keeps its place.
      this.stateNow.asked.unshift(album.id);
      this.save();
      throw err;
    }
  }

  private async fetchAlbum(album: Album) {
    const name = nameOf(album);
    const tracks = await this.lidarr.tracks(album.id);
    if (!tracks.length) {
      // An artist Lidarr has only just been given: it is still fetching their songs.
      const waited = (this.stateNow.waits[album.id] ?? 0) + 1;
      if (waited <= 10) {
        this.stateNow.waits[album.id] = waited;
        this.stateNow.asked.push(album.id);
        return;
      }
      delete this.stateNow.waits[album.id];
      return this.rest(album.id, `${name}: Lidarr does not know its songs`);
    }
    delete this.stateNow.waits[album.id];
    const artist = album.artist?.artistName ?? '';
    const search = async (title: string) => {
      const got = await this.slskd.search(searchWords(artist, title));
      return { got, found: offers(got, album, tracks, this.host.setting<string[]>('formats'), this.stateNow.bad[album.id]) };
    };
    let { got: answers, found } = await search(album.title);
    // "(Deluxe Edition)" is not in everyone's folder names.
    const short = album.title.replace(/\s*[([][^)\]]*[)\]]\s*$/, '').trim();
    if (!found.length && short && short !== album.title) {
      const again = await search(short);
      answers = [...answers, ...again.got];
      found = again.found;
    }
    for (const offer of found.slice(0, 5)) {
      const year = album.releaseDate?.slice(0, 4);
      const folder = `${FOLDER}/${album.id}-${Date.now().toString(36)}/${safe(`${album.artist?.artistName} - ${album.title}`)}${year ? ` (${year})` : ''}`;
      const discs = [...new Set(offer.files.map((f) => f.disc))].sort((a, b) => a - b);
      const batches: string[] = [];
      try {
        for (const disc of discs) {
          const files = offer.files.filter((f) => f.disc === disc).map((f) => f.file);
          batches.push(await this.slskd.download(offer.username, files, discs.length > 1 ? `${folder}/Disc ${disc}` : folder));
        }
      } catch (err) {
        for (const b of batches) await this.slskd.cancel(offer.username, await this.slskd.batch(b).catch(() => []));
        // slskd itself away: not this peer's fault. Offline since, or a full queue: the next one.
        const e = err as Error & { status?: number; refused?: boolean };
        if (e.status === undefined && !e.refused) throw err;
        this.host.log(`${name}: ${offer.username} would not send it (${(err as Error).message})`);
        await pause(1000);
        continue;
      }
      this.stateNow.jobs[album.id] = { name, peer: offer.username, format: offer.format, had: album.statistics?.trackFileCount ?? 0, batches, folder, bytes: 0, movedAt: Date.now(), percent: 0 };
      this.host.log(`${name}: downloading from ${offer.username} (${offer.format})`);
      return;
    }
    this.rest(album.id, `${name}: ${!answers.length ? 'nobody on Soulseek has it' : !found.length ? 'found, but not as a whole album in a format you accept' : 'nobody who has it would send it'}`);
  }

  private async pick(alsoWanted: boolean): Promise<Album | null> {
    while (this.stateNow.asked.length) {
      const id = this.stateNow.asked.shift()!;
      const album = await this.lidarr.album(id).catch((err: Error & { status?: number }) => {
        if (err.status === 404) return null; // Taken out of Lidarr since.
        this.stateNow.asked.unshift(id);
        throw err;
      });
      if (album && !complete(album)) return album;
    }
    if (!alsoWanted || !this.host.setting<boolean>('auto')) return null;
    const rested = Math.floor(Date.now() / MINUTE) - this.host.setting<number>('retryDays') * 24 * 60;
    for (const [id, at] of Object.entries(this.stateNow.tried)) if (at < rested) delete this.stateNow.tried[id];
    const fetching = await this.lidarr.fetching();
    const today = new Date().toISOString().slice(0, 10);
    for (let page = 1; page <= 100; page++) {
      const got = await this.lidarr.wanted(page, 100);
      const album = got.records.find((a) => !this.stateNow.jobs[a.id] && !this.stateNow.tried[a.id] && !fetching.has(a.id) && (a.releaseDate ?? '').slice(0, 10) <= today);
      if (album) return album;
      if (page * 100 >= got.totalRecords || !got.records.length) return null;
    }
    return null;
  }
}
