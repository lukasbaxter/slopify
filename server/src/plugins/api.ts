// What a plugin is. This file is the whole agreement between Slopify and a
// plugin, and it imports nothing, so a plugin author can read it top to
// bottom (or copy it) and know everything there is.
//
// Slopify itself never asks an outside service for anything. It says what
// it would like to know (the lyrics of a song, a cover for an album, a
// picture of an artist); plugins that are switched on answer, asked in
// order until one has it. What they find, Slopify keeps and files.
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
  /** An http(s) request with a time limit and Slopify's name as the user agent. Throws when no answer came. */
  fetch(url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }): Promise<Answer>;
  log(message: string): void;
  /**
   * Something the plugin keeps for itself between starts (a pairing key, an
   * id it made up once). With a value: keeps it; with null: forgets it.
   * Returns what is kept now.
   */
  keep(key: string, value?: string | null): string | null;
  /** Slopify's version. */
  version: string;
}

export interface SongWanted { title: string; artist: string; album: string; durationMs: number }
/** Lyrics as text. `synced` is in LRC form ("[00:12.34] line", optionally with <00:12.50> word times). */
export interface LyricsFound { synced?: string | null; plain?: string | null; instrumental?: boolean }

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
