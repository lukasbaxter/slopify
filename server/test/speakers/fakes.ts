// Pretend speakers for the tests: each is a small server on this machine
// that answers the way the real thing does, notes what it was asked, and
// lets the test say what state it is in.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import type { Speaker } from '../../../plugins/speakers/types.ts';

export type Handler = (url: URL, req: http.IncomingMessage, body: string) => string | { status: number; body?: string } | null | undefined;

/** A server that lives as long as the test. `down` makes it hang up on everyone; `unplug()` takes it off the network. */
export async function listen(t: TestContext, handler: Handler) {
  const fake = { port: 0, base: '', down: false, calls: [] as string[], unplug: () => { server.closeAllConnections(); server.close(); } };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (fake.down) return res.destroy();
      const url = new URL(req.url ?? '/', 'http://x');
      fake.calls.push(`${req.method === 'GET' ? '' : `${req.method} `}${url.pathname}${url.search}`);
      const answer = handler(url, req, body) ?? '';
      if (typeof answer === 'string') return res.end(answer);
      res.statusCode = answer.status;
      res.end(answer.body ?? '');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  fake.port = (server.address() as AddressInfo).port;
  fake.base = `http://127.0.0.1:${fake.port}`;
  t.after(() => { server.closeAllConnections(); server.close(); });
  return fake;
}

/** A song's address as the server hands it out. */
export const SONG = 'http://192.0.2.1:8096/api/v1/stream/abc?t=t0k';

/** A BluOS unit: /Status from its state, a volume, followers, and what plays. */
export async function bluosUnit(t: TestContext, name = 'Hall') {
  const unit = {
    name, state: 'stop', secs: 0, totlen: 0, volume: 20, mute: 0, canSeek: 1, service: '', streamUrl: '', groupName: '', version: '4.20.5',
    slaves: [] as { host: string; port: number }[], master: null as { host: string; port: number } | null, extra: '',
  };
  const fake = await listen(t, (url) => {
    const q = url.searchParams;
    switch (url.pathname) {
      case '/Status':
        return `<status>${unit.groupName ? `<groupName>${unit.groupName}</groupName>` : ''}<state>${unit.state}</state><secs>${unit.secs}</secs><totlen>${unit.totlen}</totlen>`
          + `<canSeek>${unit.canSeek}</canSeek><volume>${unit.groupName ? 0 : unit.volume}</volume><mute>${unit.mute}</mute>`
          + `${unit.service ? `<service>${unit.service}</service><serviceName>${unit.service}</serviceName>` : ''}${unit.streamUrl ? `<streamUrl>${unit.streamUrl.replace(/&/g, '&amp;')}</streamUrl>` : ''}${unit.extra}</status>`;
      case '/SyncStatus':
        return `<SyncStatus name="${unit.name}" version="${unit.version}">${unit.master ? `<master port="${unit.master.port}">${unit.master.host}</master>` : ''}`
          + `${unit.slaves.map((s) => `<slave id="${s.host}" port="${s.port}"/>`).join('')}</SyncStatus>`;
      case '/Volume':
        if (q.has('level')) unit.volume = Number(q.get('level'));
        if (q.has('mute')) unit.mute = Number(q.get('mute'));
        return `<volume db="-40" mute="${unit.mute}">${unit.volume}</volume>`;
      case '/Play':
        if (q.has('url')) { unit.streamUrl = q.get('url')!; unit.secs = 0; }
        if (q.has('seek')) unit.secs = Number(q.get('seek'));
        unit.state = 'play';
        return '<state>play</state>';
      case '/Pause': unit.state = 'pause'; return '<state>pause</state>';
      case '/Stop': unit.state = 'stop'; return '<state>stop</state>';
      case '/AddSlave': unit.slaves.push({ host: q.get('slave')!, port: Number(q.get('port')) }); return '<ok/>';
      case '/RemoveSlave': unit.slaves = unit.slaves.filter((s) => !(s.host === q.get('slave') && s.port === Number(q.get('port')))); return '<ok/>';
      default: return '<ok/>';
    }
  });
  const speaker: Speaker = { id: `bluos:${name.toLowerCase()}`, kind: 'bluos', name, model: 'BluOS', host: '127.0.0.1', port: fake.port };
  return Object.assign(fake, { unit, speaker });
}

export const SONOS_DESCRIPTION = `<?xml version="1.0"?><root xmlns="urn:schemas-upnp-org:device-1-0"><device>
<deviceType>urn:schemas-upnp-org:device:ZonePlayer:1</deviceType><friendlyName>192.0.2.20 - Sonos One - RINCON_1</friendlyName>
<manufacturer>Sonos, Inc.</manufacturer><modelName>Sonos One</modelName><displayName>One</displayName><roomName>Kitchen</roomName><UDN>uuid:RINCON_1</UDN>
<deviceList><device><deviceType>urn:schemas-upnp-org:device:MediaServer:1</deviceType><UDN>uuid:RINCON_1_MS</UDN><serviceList><service><serviceType>urn:schemas-upnp-org:service:ContentDirectory:1</serviceType><controlURL>/MediaServer/ContentDirectory/Control</controlURL></service></serviceList></device>
<device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType><friendlyName>Kitchen - Sonos One Media Renderer</friendlyName><UDN>uuid:RINCON_1_MR</UDN><serviceList>
<service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><controlURL>/MediaRenderer/RenderingControl/Control</controlURL></service>
<service><serviceType>urn:schemas-upnp-org:service:ConnectionManager:1</serviceType><controlURL>/MediaRenderer/ConnectionManager/Control</controlURL></service>
<service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/MediaRenderer/AVTransport/Control</controlURL></service>
</serviceList></device></deviceList></device></root>`;

/** A DLNA renderer (a Sonos, by its description): notes the SOAP actions, answers with what the test sets. */
export async function renderer(t: TestContext) {
  const r = { actions: [] as { action: string; body: string }[], sink: 'http-get:*:audio/mpeg:*,http-get:*:audio/flac:*', state: 'STOPPED', rel: '0:00:00', dur: '0:03:00', uri: '', volume: 25, refuseSeek: false };
  const fake = await listen(t, (url, req, body) => {
    if (req.method === 'GET') return url.pathname === '/xml/device_description.xml' ? SONOS_DESCRIPTION : { status: 404 };
    const action = String(req.headers.soapaction ?? '').replace(/"/g, '').split('#')[1] ?? '';
    r.actions.push({ action, body });
    const arg = (name: string) => (new RegExp(`<${name}>([^<]*)</${name}>`).exec(body) ?? [])[1]?.replace(/&amp;/g, '&') ?? '';
    if (action === 'SetAVTransportURI') { r.uri = arg('CurrentURI'); r.rel = '0:00:00'; }
    if (action === 'Play') r.state = 'PLAYING';
    if (action === 'Pause') r.state = 'PAUSED_PLAYBACK';
    if (action === 'Stop') r.state = 'STOPPED';
    if (action === 'Seek') {
      if (r.refuseSeek) return { status: 500, body: '<s:Envelope><s:Body><s:Fault><detail><UPnPError><errorCode>710</errorCode><errorDescription>Seek mode not supported</errorDescription></UPnPError></detail></s:Fault></s:Body></s:Envelope>' };
      r.rel = arg('Target').replace(/^0/, '');
    }
    if (action === 'SetVolume') r.volume = Number(arg('DesiredVolume'));
    const out: Record<string, string> = {
      GetProtocolInfo: `<Source></Source><Sink>${r.sink}</Sink>`,
      GetTransportInfo: `<CurrentTransportState>${r.state}</CurrentTransportState><CurrentTransportStatus>OK</CurrentTransportStatus>`,
      GetPositionInfo: `<Track>1</Track><TrackDuration>${r.dur}</TrackDuration><TrackURI>${r.uri.replace(/&/g, '&amp;')}</TrackURI><RelTime>${r.rel}</RelTime>`,
      GetVolume: `<CurrentVolume>${r.volume}</CurrentVolume>`, GetMute: '<CurrentMute>0</CurrentMute>',
    };
    return `<s:Envelope><s:Body><u:${action}Response>${out[action] ?? ''}</u:${action}Response></s:Body></s:Envelope>`;
  });
  const speaker: Speaker = {
    id: 'upnp:rincon_1_mr', kind: 'upnp', name: 'Kitchen', model: 'Sonos One', host: '127.0.0.1', port: fake.port, sonos: true,
    avTransport: `${fake.base}/MediaRenderer/AVTransport/Control`, renderingControl: `${fake.base}/MediaRenderer/RenderingControl/Control`, connectionManager: `${fake.base}/MediaRenderer/ConnectionManager/Control`,
  };
  const names = () => r.actions.map((a) => a.action);
  return Object.assign(fake, { r, speaker, names });
}
