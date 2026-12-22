// Network speakers and casting. The server by itself plays to its own apps;
// with this switched on it also finds the speakers and TVs on the home
// network and plays on them: every account sees them among its devices and
// can move the music there.
//
//   Google Cast   Chromecast, Google TV, Nest and other Cast speakers, Google Home's speaker groups
//   DLNA / UPnP   Sonos, Denon and Marantz (HEOS), most smart TVs, Kodi, WiiM, Yamaha MusicCast...
//   BluOS         Bluesound and other BluOS players; these can be grouped to play in time
//   AirPlay       Apple TV, HomePod and AirPlay speakers (needs the cliairplay program)
//   Roku          Roku players and TVs
//   Own speakers  anything that speaks the small "slopify-speaker/1" protocol (bluos.ts)
//
// The speaker fetches the music from the server itself, so the server must
// be reachable from the speaker at a plain http:// address, and finding
// speakers needs the server to be on their network (in Docker: host
// networking). Where finding does not reach, speakers are named by address.
import type { Plugin, Value } from '../../server/src/plugins/api.ts';
import { airplayConfig, AirPlayPairing, findBinary } from './airplay.ts';
import { KINDS, lanAddress } from './discovery.ts';
import { Speakers } from './speakers.ts';
import type { Speaker, SpeakerKind } from './types.ts';

const KIND_LABEL: Record<SpeakerKind, string> = { cast: 'Google Cast', upnp: 'DLNA', bluos: 'BluOS', airplay: 'AirPlay', roku: 'Roku', bridge: 'own speaker' };

/** The speakers running now, for the buttons on the plugin's page. */
let running: Speakers | null = null;
const pairings = new Map<string, AirPlayPairing>();

function named(name: Value | undefined, kind?: SpeakerKind): Speaker {
  if (!running) throw new Error('The speakers are not running');
  const wanted = String(name ?? '').trim().toLowerCase();
  const found = running.discovery.list().filter((d) => (!kind || d.kind === kind) && d.name.trim().toLowerCase() === wanted);
  if (!found[0]) throw new Error(`There is no ${kind ? `${KIND_LABEL[kind]} ` : ''}speaker called "${String(name ?? '')}" on the network now`);
  return found[0];
}

export default {
  id: 'speakers',
  name: 'Speakers and casting',
  description:
    'Plays on the speakers and TVs of the home network: Google Cast, Sonos and other DLNA devices, BluOS, AirPlay and Roku. ' +
    'They show up among everyone\'s devices. Talks only to devices on the server\'s own network.',
  version: '1.0.0',
  settings: [
    { key: 'cast', label: 'Google Cast', help: 'Chromecast, Google TV, Nest and other Cast speakers, and the speaker groups made in Google Home.', type: 'toggle', default: true },
    { key: 'upnp', label: 'DLNA / UPnP', help: 'Sonos, Denon and Marantz (HEOS), most smart TVs, Kodi, WiiM and many more.', type: 'toggle', default: true },
    { key: 'bluos', label: 'BluOS', help: 'Bluesound and other BluOS players.', type: 'toggle', default: true },
    { key: 'airplay', label: 'AirPlay', help: 'Apple TV, HomePod and AirPlay speakers. Needs the cliairplay program and ffmpeg on the server.', type: 'toggle', default: true },
    { key: 'roku', label: 'Roku', help: 'Roku players and TVs, through "Play on Roku".', type: 'toggle', default: true },
    { key: 'bridge', label: 'Own speakers', help: 'Devices that speak Slopify\'s own small speaker protocol.', type: 'toggle', default: true },
    {
      key: 'address', label: 'Server address for speakers', type: 'text', default: '', placeholder: 'http://192.0.2.10:8096', maxLength: 200,
      help: 'Where a speaker fetches the music: this server\'s plain http:// address on the home network. Empty: the server works it out, which it cannot do inside a container.',
    },
    { key: 'discover', label: 'Find speakers by themselves', help: 'Listens for the speakers that announce themselves (mDNS, SSDP). The server has to be on their network.', type: 'toggle', default: true },
    {
      key: 'sweep', label: 'Also try every address of the server\'s network', type: 'toggle', default: true,
      help: 'Once a minute, for Cast and BluOS devices and own speakers that do not announce themselves (a wired Google TV often does not).',
    },
    {
      key: 'manual', label: 'Speakers by address', type: 'text', default: '', placeholder: '192.0.2.21, 192.0.2.22:11000', maxLength: 1000,
      help: 'For networks where finding does not reach. Addresses with commas between them: a host, a host and port, or the address of a DLNA device\'s description (http://...xml).',
    },
    {
      key: 'groups', label: 'Speaker groups', type: 'text', default: '', placeholder: 'Kitchen + Dining; Bedroom + Bathroom', maxLength: 1000,
      help: 'BluOS speakers that play together, by name. Picking any speaker of a group plays on all of it. Cast speakers are grouped in Google Home; those groups show up as speakers.',
    },
    {
      key: 'otherGroups', label: 'BluOS groups made elsewhere', type: 'select', default: 'unlink',
      options: [{ value: 'unlink', label: 'Take them apart within a minute' }, { value: 'keep', label: 'Leave them alone' }],
      help: 'A group made in the BluOS app or by another controller, as opposed to the groups above.',
    },
    { key: 'airplayProgram', label: 'cliairplay program', help: 'Where it is on the server. Empty: looked for in the usual places.', type: 'text', default: '', placeholder: '/usr/local/bin/cliairplay', maxLength: 300 },
  ],
  setup(host) {
    const kinds = new Set(KINDS.filter((k) => host.setting<boolean>(k)));
    const address = host.setting('address').replace(/\/+$/, '');
    if (address && !/^http:\/\/[^/?#]+$/i.test(address)) throw new Error('"Server address for speakers" must be a plain address like http://192.0.2.10:8096 (speakers cannot fetch https)');
    return {
      outputs: (server) => {
        // AirPlay: the program, this server's DACP id (pairings are signed
        // with it, so it is kept), and the pairing key and password per speaker.
        airplayConfig.binary = kinds.has('airplay') ? findBinary(host.setting('airplayProgram')) : null;
        if (kinds.has('airplay') && !airplayConfig.binary) host.log('AirPlay speakers are off: the cliairplay program was not found');
        let dacp = host.keep('airplay-dacp');
        if (!dacp) dacp = host.keep('airplay-dacp', airplayConfig.dacp)!;
        airplayConfig.dacp = dacp;
        airplayConfig.credentials = (id) => host.keep(`airplay-credentials:${id}`);
        airplayConfig.password = (id) => host.keep(`airplay-password:${id}`);
        airplayConfig.log = (m) => host.log(m);
        airplayConfig.iface = lanAddress();
        const speakers = new Speakers(server, {
          kinds,
          announcements: host.setting<boolean>('discover'),
          sweep: host.setting<boolean>('discover') && host.setting<boolean>('sweep'),
          manual: host.setting('manual').split(/[,\s]+/).filter(Boolean),
          address,
          groups: host.setting('groups'),
          unlinkOtherGroups: kinds.has('bluos') && host.setting('otherGroups') === 'unlink',
          log: (m) => host.log(m),
        }).start();
        running = speakers;
        return {
          play: (id, song, positionMs) => speakers.play(id, song, positionMs),
          pause: (id) => speakers.pause(id),
          resume: (id) => speakers.resume(id),
          seek: (id, positionMs) => speakers.seek(id, positionMs),
          stop: (id) => speakers.stop(id),
          setVolume: (id, level) => speakers.setVolume(id, level),
          close: async () => {
            if (running === speakers) running = null;
            for (const p of pairings.values()) p.cancel();
            pairings.clear();
            await speakers.close();
          },
        };
      },
    };
  },
  actions: [
    {
      id: 'look',
      label: 'Look for speakers now',
      help: 'Looks again and says which speakers there are.',
      async run() {
        if (!running) throw new Error('The speakers are not running');
        await running.discovery.look();
        const list = running.discovery.list();
        if (!list.length) return 'No speakers were found. Is the server on their network? Speakers can also be named by address.';
        return `${list.length} found: ${list.map((d) => `${d.name} (${d.model}, ${KIND_LABEL[d.kind]})`).join('; ')}`;
      },
    },
    {
      id: 'airplay-pair',
      label: 'Pair an AirPlay device',
      help: 'For an Apple TV or another device that asks for a code. First with the code left empty: the device shows one. Then again with that code.',
      input: [
        { key: 'speaker', label: 'Speaker', type: 'text', default: '', placeholder: 'Living Room' },
        { key: 'code', label: 'Code on its screen', type: 'text', default: '', maxLength: 12 },
      ],
      async run(host, values) {
        const d = named(values.speaker, 'airplay');
        const code = String(values.code ?? '').trim();
        if (!code) {
          pairings.get(d.id)?.cancel();
          const p = new AirPlayPairing(d);
          pairings.set(d.id, p);
          await p.start();
          return `${d.name} shows a code now. Fill it in and press this again.`;
        }
        const p = pairings.get(d.id);
        if (!p) throw new Error('Start without a code first, so that the device shows one');
        pairings.delete(d.id);
        host.keep(`airplay-credentials:${d.id}`, await p.finish(code));
        return `${d.name} is paired.`;
      },
    },
    {
      id: 'airplay-password',
      label: 'AirPlay password',
      help: 'For a speaker that has a password set in its AirPlay settings. Empty: the password kept for it is forgotten.',
      input: [
        { key: 'speaker', label: 'Speaker', type: 'text', default: '', placeholder: 'Living Room' },
        { key: 'password', label: 'Password', type: 'text', default: '', maxLength: 128 },
      ],
      async run(host, values) {
        const d = named(values.speaker, 'airplay');
        const password = String(values.password ?? '');
        host.keep(`airplay-password:${d.id}`, password || null);
        return password ? `The password for ${d.name} is kept.` : `The password for ${d.name} is forgotten.`;
      },
    },
  ],
} satisfies Plugin;
