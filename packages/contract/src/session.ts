// The play session: one per account, owned by the server. Devices send what
// the listener wants ("play this album", "next", "add this to the queue")
// and play what the session says. One device at a time makes the sound; the
// others show the same session and can steer it.
import { z } from 'zod';
import { Timestamp } from './common.ts';
import { Track } from './library.ts';
import { RadioSeed } from './reco.ts';
import { route } from './route.ts';

export const DeviceInfo = z
  .object({
    id: z.string().min(1).max(64).describe('Made up by the device once and kept'),
    name: z.string().max(80),
    kind: z.enum(['web', 'phone', 'desktop', 'tv', 'speaker', 'service']),
    canPlay: z.boolean().describe('False for a remote control that makes no sound itself'),
  })
  .meta({ id: 'DeviceInfo' });

/** A device that is connected now, as the list of devices shows it. */
export const ConnectedDevice = DeviceInfo.extend({
  active: z.boolean(),
  model: z.string().optional().describe('For a device the server plays on itself (a network speaker): what it is, "Sonos One"'),
  volume: z.number().int().min(0).max(100).nullable().optional().describe('For such a device: its volume, set with setDeviceVolume. Null: it has none to set.'),
}).meta({ id: 'ConnectedDevice' });

export const QueueEntry = z
  .object({
    id: z.string().describe('This place in the queue. A song can be in the queue twice.'),
    origin: z.enum(['context', 'next', 'queue', 'autoplay', 'recommended']).describe(
      'context: part of what was picked. next: put in by "Play next". queue: "Add to queue". ' +
      'autoplay: added so the music does not stop. recommended: mixed in by smart shuffle.',
    ),
    track: Track,
  })
  .meta({ id: 'QueueEntry' });

/** What was picked to play, for display ("Playing from ...") and for Home. */
export const PlayContext = z
  .object({
    kind: z.enum(['album', 'playlist', 'artist', 'liked', 'library', 'tracks', 'radio']),
    id: z.string().nullable().describe('For radio: "<seed kind>:<seed id>"'),
    name: z.string().nullable(),
  })
  .meta({ id: 'PlayContext' });

export const Session = z
  .object({
    rev: z.number().int().describe('Goes up with every change. A device ignores a session older than the one it has.'),
    playing: z.boolean(),
    positionMs: z.number().int().describe('Where the current song was at `at`. While playing, it is now at positionMs + (now - at).'),
    at: Timestamp,
    serverTime: Timestamp.describe("The server's clock when this was sent, to line a device's clock up with it"),
    controlSeq: z.number().int().describe(
      'Goes up when anyone but the playing device moves the playback (seek, next, pause, transfer). ' +
      'The playing device obeys the session when this changes; otherwise its own position is the truth.',
    ),
    repeat: z.enum(['off', 'all', 'one']),
    shuffle: z.enum(['off', 'on', 'smart']).describe('smart: shuffled, with a recommendation mixed in after every third song'),
    context: PlayContext.nullable(),
    sleep: z
      .union([z.object({ at: Timestamp }), z.object({ afterCurrent: z.literal(true) })])
      .nullable()
      .describe('The sleep timer. The playing device stops by itself when it is due.'),
    device: DeviceInfo.extend({ online: z.boolean() }).nullable().describe('The device making the sound'),
    current: QueueEntry.nullable(),
    upNext: z.array(QueueEntry).describe('The songs after the current one, enough for a device to keep playing by itself for a while'),
    length: z.number().int().describe('Entries in the whole queue'),
    index: z.number().int().describe('The current entry\'s position in the whole queue, -1 when there is none'),
  })
  .meta({ id: 'Session' });

const Source = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('album'), id: z.string() }),
  z.object({ kind: z.literal('playlist'), id: z.string() }),
  z.object({ kind: z.literal('artist'), id: z.string() }),
  z.object({ kind: z.literal('liked') }),
  z.object({ kind: z.literal('library') }).describe('Shuffle All: a random pick from the whole library, topped up as it plays'),
  z.object({ kind: z.literal('radio'), seed: RadioSeed, fresh: z.boolean().optional().describe('Put the station together anew') }),
  z.object({ kind: z.literal('tracks'), ids: z.array(z.string().max(64)).min(1).max(5000), name: z.string().max(120).optional() }),
]);

/** What the device making the sound says about itself. */
const PlaybackReport = {
  entryId: z.string().nullable().describe('The queue entry it is on. Null: it has nothing playing.'),
  positionMs: z.number().int().min(0),
  playing: z.boolean(),
  controlSeq: z
    .number()
    .int()
    .optional()
    .describe("The session's controlSeq the device has acted on. A report from before the latest command is ignored."),
};

const TrackIds = z.array(z.string().max(64)).min(1).max(2000);
const EntryParams = z.object({ entryId: z.string() });
const command = <P extends string>(id: string, path: P, summary: string) =>
  route({ id, method: 'POST', path, access: 'user', summary, response: Session });

export const sessionRoutes = {
  session: route({ id: 'getSession', method: 'GET', path: '/session', access: 'user', summary: 'What is playing, where, and what comes next', response: Session }),
  sessionQueue: route({
    id: 'getSessionQueue',
    method: 'GET',
    path: '/session/queue',
    access: 'user',
    summary: 'The whole queue, history included, a page at a time',
    query: z.object({
      offset: z.coerce.number().int().min(0).default(0),
      limit: z.coerce.number().int().min(1).max(500).default(200),
    }),
    response: z.object({ items: z.array(QueueEntry), total: z.number().int(), index: z.number().int() }),
  }),
  sessionDevices: route({
    id: 'listSessionDevices',
    method: 'GET',
    path: '/session/devices',
    access: 'user',
    summary: "The account's devices that are connected now",
    response: z.array(ConnectedDevice),
  }),
  setDeviceVolume: route({
    id: 'setDeviceVolume', method: 'POST', path: '/session/devices/:id/volume', access: 'user',
    summary: 'Set the volume of a device the server plays on itself (a network speaker)',
    params: z.object({ id: z.string() }), body: z.object({ level: z.number().int().min(0).max(100) }),
    response: z.array(ConnectedDevice),
  }),

  play: route({
    id: 'play',
    method: 'POST',
    path: '/session/play',
    access: 'user',
    summary: 'Play something new: an album, a playlist, an artist, liked songs, the whole library shuffled, or a list of songs',
    body: z.object({
      source: Source,
      startTrackId: z.string().optional().describe('The song to start at. Default: the first, or any when shuffling.'),
      startIndex: z.number().int().min(0).optional().describe('The position to start at, when a song is in the source twice'),
      shuffle: z.boolean().optional().describe('Default: as the session is set. True keeps smart shuffle if that was on.'),
      deviceId: z.string().optional().describe('Where to play. Default: the device the session is on, if it is connected; else the device asking (x-device-id).'),
    }),
    response: Session,
  }),
  pause: command('pause', '/session/pause', 'Pause'),
  resume: route({
    id: 'resume',
    method: 'POST',
    path: '/session/resume',
    access: 'user',
    summary: 'Carry on playing. With no device playing, the device asking takes over.',
    response: Session,
  }),
  next: command('next', '/session/next', 'The next song'),
  previous: command('previous', '/session/previous', 'Back to the start of the song, or to the song before when already near its start'),
  seek: route({
    id: 'seek', method: 'POST', path: '/session/seek', access: 'user', summary: 'Jump to a position in the current song',
    body: z.object({ positionMs: z.number().int().min(0) }), response: Session,
  }),
  setRepeat: route({
    id: 'setRepeat', method: 'POST', path: '/session/repeat', access: 'user', summary: 'Repeat: off, the whole queue, or the one song',
    body: z.object({ repeat: z.enum(['off', 'all', 'one']) }), response: Session,
  }),
  setShuffle: route({
    id: 'setShuffle', method: 'POST', path: '/session/shuffle', access: 'user',
    summary:
      'Shuffle what is coming up, put it back in order, or smart shuffle (shuffled, with recommendations mixed in; ' +
      'turning that off takes them out again). "Play next" songs stay next either way.',
    body: z.object({ shuffle: z.enum(['off', 'on', 'smart']) }), response: Session,
  }),
  transfer: route({
    id: 'transferPlayback', method: 'POST', path: '/session/transfer', access: 'user',
    summary: 'Move the sound to another device. It carries on from the same place.',
    body: z.object({ deviceId: z.string(), play: z.boolean().optional().describe('Default: keep playing if it was') }), response: Session,
  }),
  setSleep: route({
    id: 'setSleepTimer', method: 'POST', path: '/session/sleep', access: 'user', summary: 'Set or clear the sleep timer',
    body: z.object({ sleep: z.union([z.object({ at: Timestamp }), z.object({ afterCurrent: z.literal(true) })]).nullable() }), response: Session,
  }),

  queueAdd: route({
    id: 'addToQueue', method: 'POST', path: '/session/queue', access: 'user',
    summary: '"Play next" (after the current song and earlier "Play next" songs) or "Add to queue" (the end). On an empty queue nothing starts playing.',
    body: z.object({ trackIds: TrackIds, where: z.enum(['next', 'end']).default('end') }),
    response: z.object({ session: Session, entryIds: z.array(z.string()).describe('The places made, for undo') }),
  }),
  queueRemove: route({
    id: 'removeFromQueue', method: 'POST', path: '/session/queue/remove', access: 'user',
    summary: 'Take entries out. Removing the current song moves on to the next; with none after it, playback stops and the queue is emptied.',
    body: z.object({ entryIds: z.array(z.string()).min(1).max(5000) }), response: Session,
  }),
  queueRestore: route({
    id: 'restoreToQueue', method: 'POST', path: '/session/queue/restore', access: 'user',
    summary: 'Put a removed entry back where it was (undo)',
    body: z.object({ entryId: z.string().max(64), trackId: z.string().max(64), index: z.number().int().min(0) }), response: Session,
  }),
  queueClear: command('clearQueue', '/session/queue/clear', 'Remove everything that is coming up'),
  queueMove: route({
    id: 'moveInQueue', method: 'POST', path: '/session/queue/:entryId/move', access: 'user',
    summary: 'Move an entry to a position in the queue, or to where "Play next" puts things',
    params: EntryParams, body: z.object({ to: z.union([z.number().int().min(0), z.literal('next')]) }), response: Session,
  }),
  queuePlay: route({
    id: 'playQueueEntry', method: 'POST', path: '/session/queue/:entryId/play', access: 'user',
    summary: '"Play now" on an entry. What was before it stays as history.',
    params: EntryParams, response: Session,
  }),

  reportPlayback: route({
    id: 'reportPlayback', method: 'POST', path: '/session/report', access: 'user',
    summary:
      'From the device making the sound: what it is playing and where. The same as the "state" message of the live connection, ' +
      'for when that is not open. For what is playing and where, the device that makes the sound is right.',
    body: z.object({ device: DeviceInfo, ...PlaybackReport }),
    response: Session,
  }),
};

// --- the live connection --------------------------------------------------
// GET /api/v1/session/socket, a WebSocket. Signed in by the Authorization
// header or a stream ticket ("?t=..."). JSON messages both ways.

export const ClientMessage = z
  .discriminatedUnion('type', [
    z.object({ type: z.literal('hello'), device: DeviceInfo }).describe('First, once: who this is'),
    z
      .object({ type: z.literal('state'), ...PlaybackReport })
      .describe('From the device making the sound, every few seconds and at once on a change'),
    z.object({ type: z.literal('ping') }),
  ])
  .meta({ id: 'SessionClientMessage' });

export const ServerMessage = z
  .discriminatedUnion('type', [
    z.object({ type: z.literal('session'), session: Session }).describe('Sent after hello and whenever the session changes'),
    z.object({ type: z.literal('devices'), devices: z.array(ConnectedDevice) }),
    z
      .object({ type: z.literal('change'), topic: z.string(), changeId: z.string().nullable() })
      .describe("Something else of the account's changed (likes, playlists, ...): read it again. changeId is the x-change-id of the request that did it."),
    z.object({ type: z.literal('pong'), serverTime: Timestamp }),
    z.object({ type: z.literal('error'), message: z.string() }),
  ])
  .meta({ id: 'SessionServerMessage' });
