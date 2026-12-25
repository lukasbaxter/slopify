// What a plugin is. This file is the whole agreement between Slopify and a
// plugin, and it imports nothing, so a plugin author can read it top to
// bottom (or copy it) and know everything there is.
//
// Slopify itself never asks an outside service for anything. It says what
// it would like to know (the lyrics of a song, a cover for an album, a
// picture of an artist, what to play next); plugins that are switched on
// answer, asked in order until one has it. What they find, Slopify keeps
// and files.
//
// A plugin that works with a service of its own (a recommender that
// listens to the music, say) can also read the library and the listening
// history (`host.library`), answer that service's requests (`host.serve`),
// and show a chore among the server's tasks (`host.task`).
//
// A plugin is a folder with a file `plugin.ts` (or `plugin.js`) whose
// default export is a `Plugin`:
//
//   import type { Plugin } from '<slopify>/server/src/plugins/api.ts';
//   export default {
//     id: 'example', name: 'Example', description: '...', version: '1.0.0',
//     setup: (host) => ({ albumCover: async (album) => null }),
//   } satisfies Plugin;
//
// The ones that come with Slopify are in `plugins/`; your own go in the
// plugins folder of the data directory (PLUGINS_DIR). A plugin runs inside
// the server with all its rights: add only ones you trust.

/** A value an admin fills in. A list is the value of an `order` setting. */
export type Value = string | number | boolean | string[];

/** A knob an admin sets in the app. A `secret` (a password, an API key) is stored but never shown again. */
export type Setting = { key: string; label: string; help?: string } & (
  | { type: 'select'; options: { value: string; label: string }[]; default: string }
  | { type: 'number'; min: number; max: number; unit?: string; default: number }
  | { type: 'toggle'; default: boolean }
  | { type: 'text'; default: string; placeholder?: string; maxLength?: number }
  | { type: 'secret' }
  /**
   * A ranking: things the admin puts in order and can leave out, such as
   * the sources a plugin asks. The value is the ones that are in, first
   * choice first.
   */
  | { type: 'order'; options: { value: string; label: string; help?: string }[]; default: string[] }
);

export interface Answer {
  status: number;
  header(name: string): string | null;
  json(): Promise<unknown>;
  text(): Promise<string>;
  bytes(): Promise<Uint8Array>;
}

/** What Slopify gives a plugin to work with. */
export interface Host {
  /** A setting's value now: the admin's, or the default. A secret that was never set is ''. */
  setting<T extends Value = string>(key: string): T;
  /**
   * An http(s) request with a time limit and Slopify's name as the user
   * agent. Throws when no answer came. `timeoutMs`: another limit than the
   * usual quarter of a minute, a minute at most.
   */
  fetch(url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number }): Promise<Answer>;
  log(message: string): void;
  /**
   * Something the plugin keeps for itself between starts (a pairing key, an
   * id it made up once). With a value: keeps it; with null: forgets it.
   * Returns what is kept now.
   */
  keep(key: string, value?: string | null): string | null;
  /** Slopify's version. */
  version: string;
  /** The songs and how they were listened to. Reading only: a plugin changes nothing here. */
  library: Library;
  /**
   * Has Slopify look at folders of the music folder now, for a plugin that
   * has new music put there. Paths are relative to the music folder
   * ("Artist"). Returns how many songs were new or
   * changed; throws when a folder is not there.
   */
  scan(folders: string[]): Promise<number>;
  /**
   * Answers requests that the plugin's own service makes to Slopify, at
   * /api/v1/plugins/<plugin id>/serve/<path>. Only a caller that sends
   * `key` in the header X-Plugin-Key is let in; with an empty key nobody
   * is. Returning null answers 404.
   */
  serve(key: string, answer: (asked: Asked) => Promise<Served | null> | Served | null): void;
  /**
   * A chore of the plugin's, listed with the server's tasks: the admin sees
   * its line, sets when it runs and can start it.
   */
  task(task: PluginTask): void;
  /**
   * Calls `run` every so many seconds (and once shortly after setup), until
   * the plugin is switched off or its settings change. What it throws is
   * logged.
   */
  every(seconds: number, run: () => Promise<void> | void): void;
}

// --- reading the library ---------------------------------------------------

/** A song as the library has it. `seq` only ever grows: a song added later has a higher one. */
export interface SongRow {
  seq: number; id: string; title: string;
  /** Everyone credited, in order. */
  artists: { id: string; name: string }[];
  album: { id: string; title: string };
  genres: string[]; year: number | null; durationMs: number; addedAt: number;
}
/** One play from the play log: who (an id that says nothing about them), what, when, on what. */
export interface PlayRow { listener: string; song: string; at: number; client: string | null }
/** How one listen went. `seq` only ever grows. `reason` is how it left: 'ended', 'skipped' (another song came) or 'stopped'. */
export interface ListenRow {
  seq: number; listener: string; song: string; at: number; playedMs: number; endMs: number; durationMs: number;
  reason: 'ended' | 'skipped' | 'stopped'; shuffled: boolean; client: string | null;
}
export interface TasteRow { listener: string; song: string; at: number }
/** A song's file, to hand back from `serve`. */
export interface AudioFile { path: string; size: number; type: string }

export interface Library {
  /** A page of the catalogue: songs with a `seq` above `after`, lowest first. Songs whose file has gone are in it too. */
  songs(after: number, limit: number): SongRow[];
  /** The id of every song that can be played now. */
  songIds(): string[];
  /** A page of the play log, oldest first: plays after the one given (null: from the start). */
  plays(after: { at: number; listener: string; song: string } | null, limit: number): PlayRow[];
  /** How many plays the log holds: a history brought in later adds old plays, and this shows it. */
  playCount(): number;
  /** A page of how listens went: those with a `seq` above `after`, lowest first. */
  listens(after: number, limit: number): ListenRow[];
  /** Every liked song, of every listener. */
  likes(): TasteRow[];
  /** Every hidden song ("never play this for me"). */
  hidden(): TasteRow[];
  /** The listeners there are. */
  listeners(): string[];
  /** A song's file, or null when there is none. */
  audio(songId: string): Promise<AudioFile | null>;
  /** Whether anyone is playing music right now. */
  listening(): boolean;
  /** The server's time zone, by name ("Europe/Lisbon"). */
  timeZone: string;
}

/** A request to the plugin from its own service. `path` is what follows .../serve/. */
export interface Asked { method: 'GET' | 'POST'; path: string; query: Record<string, string>; body: unknown }
/** The answer: JSON, or a song's file (sent with byte ranges, as players and decoders ask for it). */
export type Served = { status?: number; json: unknown } | { file: AudioFile };

export interface PluginTask {
  name: string;
  description: string;
  /** When it runs until the admin says otherwise: at a time of day ("04:00"), or only by hand. */
  daily: string | null;
  /** A line about the state of its work, shown while it is not running. */
  info?(): string | null;
  /** Does the work and returns one line saying what was done. `step` says what it is doing now. */
  run(step: (text: string) => void): Promise<string>;
}

export interface SongWanted {
  title: string; artist: string; album: string; durationMs: number;
  /** The MusicBrainz recording id, when the song's file names one. */
  recording?: string | null;
  /** True: the song has its lyrics already. Only an answer with `timing` is of use; a source that has none need not be asked. */
  timed?: boolean;
}
/** Lyrics as text. `synced` is in LRC form ("[00:12.34] line", optionally with <00:12.50> word times). */
export interface LyricsFound {
  synced?: string | null; plain?: string | null; instrumental?: boolean;
  /**
   * The lyrics timed below the line, for a line that fills in as it is sung.
   * Null: this source times lyrics that way but has not for this song (it is
   * then not asked again for a while). Left out: it never does.
   */
  timing?: LyricsTiming | null;
}
/** Times are milliseconds from the start of the song. */
export interface LyricsTiming {
  /** True: the source checked the timing against this very recording. */
  verified: boolean;
  /** Who made the timing, in a word. */
  source: string;
  lines: TimedLine[];
  /** Where the bars of the song start, when the source knows. */
  bars?: number[] | null;
}
/** A line and its words in order: what spaces separate, without the spaces. */
export interface TimedLine { startMs: number; endMs: number; text: string; words: TimedWord[] }
/** `chars`: every character of the word with its own time, when the source has that. Joined, they are `text`. */
export interface TimedWord { startMs: number; endMs: number; text: string; chars?: TimedChar[] }
export interface TimedChar { char: string; startMs: number; endMs: number }

/** A plain-text message. `senderName` is what the server is called, to show beside the from address. */
export interface MailMessage { to: string; subject: string; text: string; senderName: string }

/** A song whose file names its MusicBrainz recording. */
export interface RecordingWanted { mbid: string; title: string }
/** Everyone credited on a recording, main artist first, by the names they are known under. */
export type CreditsFound = string[];

export interface AlbumWanted { title: string; artist: string; year: number | null; mbid: string | null }
export interface ArtistWanted { name: string; mbid: string | null }
/** A picture itself: the bytes of a JPEG, PNG or WebP. The plugin fetches it; Slopify keeps and files it. */
export type PictureFound = Uint8Array;

// --- picking songs -----------------------------------------------------------

/** One thing a listener did lately. `reason` is how the song left, when known. */
export interface RecentListen { song: string; at: number; playedMs: number | null; reason: 'ended' | 'skipped' | 'stopped' | null }

interface PickFor {
  /** The listener, by an id that never changes and says nothing about them. */
  listener: string;
  /** How many songs. Fewer is fine. */
  count: number;
  /** Never these: what is in the queue already, what the listener has hidden. */
  exclude: string[];
}
/**
 * Songs to play next. `mode` says why: 'continue', the queue ran out;
 * 'smart', smart shuffle mixes songs in; 'radio', a station around the seeds.
 */
export interface NextWanted extends PickFor {
  mode: 'continue' | 'smart' | 'radio';
  /** The songs to go on from. */
  seeds: string[];
  /** What the listener did lately, oldest first. */
  recent: RecentListen[];
  /** The name of the device that plays, '' when not known. */
  device: string;
  now: number;
}
export interface SimilarWanted extends PickFor { songs: string[] }
export interface WordsWanted extends PickFor { words: string; recent: RecentListen[]; now: number }
/** A long mix around one artist, for a Daily Mix. */
export interface ArtistMixWanted extends PickFor {
  artist: { id: string; name: string };
  /** Songs of the artist to go by: the ones this listener plays most, a different handful most days. */
  songs: string[];
  /** Artists the library says go with this one, by id: 1 is the artist, lower is further away. */
  near: Record<string, number>;
  /** The listener's date, YYYY-MM-DD: the same day should give the same mix. */
  day: string;
}
/** Song ids, best first. Ones Slopify does not have, or may not pick, are left out by Slopify. */
export type SongsFound = string[];
/** A device a plugin plays on for the server: a network speaker, a TV. */
export interface Output {
  /** Never changes for the same device, and no other device of the plugin has it. */
  id: string;
  name: string;
  kind: 'speaker' | 'tv';
  /** What it is, for the list of devices: "Sonos One", "Chromecast". */
  model: string;
}
/**
 * A song to play on an output. `stream` and `art` are paths on this server,
 * to put behind its address as the device reaches it. `stream` is the file
 * itself and carries a ticket in its query; "/mp3" or "/track.<ext>" may be
 * added to the path before the "?" (see the stream routes).
 */
export interface OutputSong { title: string; artist: string; album: string; durationMs: number; mime: string; stream: string; art: string | null }
/**
 * What an output is doing. `ended`: the song played to its end. `lost`: the
 * device went away or something else took it over, and the plugin has let
 * go of it. `volume` is 0 to 100; null when it cannot be set.
 */
export interface OutputState { playing: boolean; positionMs: number; ended?: boolean; lost?: boolean; volume?: number | null }
/** What the server gives a plugin that has outputs. */
export interface OutputsHost {
  /** The devices there are now: the whole list, whenever it changes. */
  announce(outputs: Output[]): void;
  /** What a device is doing: when it changes, and every second or so while it plays. */
  report(id: string, state: OutputState): void;
  /** The server's address on the home network, when it knows it: "http://192.0.2.10:8096". */
  readonly address: string | null;
}
/**
 * What the server asks of a plugin's outputs. Each account's play session
 * can be put on one; the server then says what to play, one song at a time
 * (the next one when the plugin reports `ended`). A call returns once the
 * device has taken the command, and throws when it did not.
 */
export interface OutputDriver {
  play(id: string, song: OutputSong, positionMs: number): Promise<void>;
  pause(id: string): Promise<void>;
  resume(id: string): Promise<void>;
  seek(id: string, positionMs: number): Promise<void>;
  /** The music has moved elsewhere: the device goes quiet. */
  stop(id: string): Promise<void>;
  setVolume(id: string, level: number): Promise<void>;
  /** The plugin is switched off or set up anew, or the server stops. */
  close(): Promise<void>;
}

/**
 * What a plugin can answer. Every one is optional. Each returns null for
 * "I do not have that" and throws for "I could not ask" (the service is
 * down), so that an outage is not remembered as an answer.
 */
export interface Provides {
  lyrics?(song: SongWanted): Promise<LyricsFound | null>;
  /**
   * Who is on this recording. Files often name only the main artist ("Cardi B"
   * on a song with Bruno Mars); a music database knows the rest.
   */
  trackCredits?(recording: RecordingWanted): Promise<CreditsFound | null>;
  albumCover?(album: AlbumWanted): Promise<PictureFound | null>;
  /** A portrait of the artist. */
  artistPicture?(artist: ArtistWanted): Promise<PictureFound | null>;
  /** A wide picture for the top of the artist's page. */
  artistBackdrop?(artist: ArtistWanted): Promise<PictureFound | null>;
  /**
   * Sends a message. With a plugin that can, the server mails codes: for a
   * forgotten password, to sign in, to confirm an address. Throws, in words
   * an admin can act on, when the message did not go out.
   */
  sendMail?(message: MailMessage): Promise<void>;
  /**
   * The four below pick songs. Slopify has rules of its own for each and
   * uses them whenever no answer comes quickly: a plugin that is slow or
   * down is never the listener's problem.
   */
  nextSongs?(wanted: NextWanted): Promise<SongsFound | null>;
  /** Songs that go with the ones given: "more like this". */
  similarSongs?(wanted: SimilarWanted): Promise<SongsFound | null>;
  /** Songs that fit a description in words: "rainy sunday morning, soft guitar". Slopify has no rules for this one. */
  songsForWords?(wanted: WordsWanted): Promise<SongsFound | null>;
  artistMix?(wanted: ArtistMixWanted): Promise<SongsFound | null>;
  /**
   * Devices to play on that the server drives itself. Called once after
   * setup; the devices the plugin announces show up among every account's
   * devices, and the music can be moved to them like to any other.
   */
  outputs?(server: OutputsHost): OutputDriver | Promise<OutputDriver>;
}

/** A button on the plugin's page in the admin's settings: "Send a test message", "Check the connection". */
export interface Action {
  id: string;
  label: string;
  help?: string;
  /** What to ask for before it runs. */
  input?: Exclude<Setting, { type: 'secret' } | { type: 'order' }>[];
  /** Can be pressed while the plugin is off: for a check before it starts working. */
  whileOff?: boolean;
  /** Does it, and returns one line saying what happened. What it throws is shown to the admin as it is. */
  run(host: Host, values: Record<string, Value>, provides: Provides): Promise<string>;
}
export type Capability = keyof Provides;

export interface Plugin {
  /** Short, lower case, never changes: settings are kept under it. */
  id: string;
  name: string;
  /** One or two sentences for the admin: what it does and what it talks to. */
  description: string;
  version: string;
  /** On for a server that has never been told otherwise. Default: off. */
  enabledByDefault?: boolean;
  settings?: Setting[];
  actions?: Action[];
  /** Called when the plugin is switched on, and again whenever its settings change. */
  setup(host: Host): Provides | Promise<Provides>;
}
