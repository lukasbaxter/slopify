// Where the music plays: the footer's device button and its menu (a sheet on
// the phone). It lists the account's devices that can make sound; picking one
// moves the session there.
import { useEffect, useRef, useState } from 'react';
import { deviceId } from '../../api/client.ts';
import { N_, t } from '../../lib/i18n.ts';
import { type Device, type SessionState, devices, intents, session, thisDevice } from '../../state/session.ts';
import { isMobile } from '../../state/ui.ts';
import { QualityBadge, useQuality } from '../track/QualityBadge.tsx';
import { Marquee } from '../ui/Marquee.tsx';
import { ConnectIcon, DeviceIcon, type DeviceShape } from './icons.tsx';

export type AnyDevice = Pick<Device, 'id' | 'name' | 'kind'>;

const UA = navigator.userAgent || '';
// A browser guesses its own shape from its user agent.
const OWN_SHAPE: DeviceShape = /iPad/.test(UA) || (/Macintosh/.test(UA) && /Mobile\//.test(UA)) || (/Android/.test(UA) && !/Mobile/.test(UA)) ? 'tablet'
  : /iPhone|iPod|Android.*Mobile|Mobile.*Firefox/.test(UA) ? 'phone' : 'laptop';
const KIND_SHAPE: Record<Device['kind'], DeviceShape> = { web: 'laptop', phone: 'phone', desktop: 'desktop', tv: 'tv', speaker: 'speaker', service: 'cast' };
const OWN_NAME = N_('This Web Player');
const OWN_MODEL = N_('Browser playback');

export const isThisDevice = (d: { id: string } | null | undefined) => !d || d.id === deviceId;
export const deviceShape = (d: AnyDevice): DeviceShape => (isThisDevice(d) ? OWN_SHAPE : KIND_SHAPE[d.kind]);
/** A device's name as shown: this one is "This Web Player", whatever it told the server. */
export const deviceLabel = (d: AnyDevice) => (isThisDevice(d) ? t(OWN_NAME) : d.name);
/** The device the session is on; this one while the session has none. */
export const sessionDevice = (s: SessionState | null): AnyDevice => s?.device ?? thisDevice;
/** "X" for "Playing on X" when the sound is not coming out of this device, else null. */
export const elsewhereLabel = (s: SessionState | null): string | null => (s?.device && !isThisDevice(s.device) ? s.device.name : null);

/**
 * Slide a sheet out before it unmounts: adds `closing` to the element (the
 * phone CSS animates translateY(100%) over 250ms), then runs `done`. Off the
 * phone it just runs `done`.
 */
export function slideOut(el: Element | null | undefined, done: () => void) {
  if (!isMobile.get() || !el) { done(); return; }
  el.classList.add('closing');
  setTimeout(done, 250);
}

export function DevicePicker({ showName = false }: { showName?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const phone = isMobile.use();
  const known = devices.use();
  const activeId = session.use((s) => s?.device?.id ?? deviceId);
  const quality = useQuality();
  // Phone: the sheet slides down before it unmounts.
  const close = () => slideOut(ref.current?.querySelector('.devicemenu'), () => setOpen(false));

  useEffect(() => {
    if (!open) return undefined;
    const onDocClick = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close(); };
    const onEsc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onEsc);
    };
  }, [open]);

  // This device first, then the others that can make sound. The device the
  // session is on stays listed even when it has gone offline.
  const others: AnyDevice[] = known.filter((d) => d.id !== deviceId && d.canPlay);
  const playingOn = session.get()?.device;
  if (playingOn && !isThisDevice(playingOn) && !others.some((d) => d.id === playingOn.id)) others.push(playingOn);
  const all: AnyDevice[] = [thisDevice, ...others];
  const active = all.find((d) => d.id === activeId) ?? thisDevice;
  const isActive = (d: AnyDevice) => d.id === active.id;
  const local = isThisDevice(active);

  const groups = [
    { label: t('This device'), items: all.filter(isThisDevice) },
    { label: t('Your devices'), items: others.filter((d) => d.kind !== 'speaker') },
    { label: t('Speakers & TVs'), items: others.filter((d) => d.kind === 'speaker') },
  ].filter((g) => g.items.length);

  const subtitleFor = (d: AnyDevice) => (isThisDevice(d) ? t(OWN_MODEL) : '');
  const kindLabel = (d: AnyDevice) => (isThisDevice(d) ? t('This phone') : d.kind === 'speaker' ? t('Speaker') : 'Slopify');
  const select = (d: AnyDevice) => { if (!isActive(d)) void intents.transfer(d.id).catch(() => {}); };
  const remoteCount = others.length;

  return (
    <div className="devicepicker" ref={ref}>
      <button
        className={`devicebtn ${local ? '' : 'casting'} ${showName ? 'with-name' : ''}`}
        onClick={() => (open ? close() : setOpen(true))}
        title={t('Playing on {name}', { name: deviceLabel(active) })}
      >
        <ConnectIcon />
        {/* A long name scrolls rather than spilling over the buttons beside it. */}
        <Marquee as="span" className="devicebtn-name" text={deviceLabel(active)} />
      </button>

      {open && phone && <div className="ctxmenu-scrim" onClick={(e) => { e.stopPropagation(); close(); }} onTouchEnd={(e) => { e.preventDefault(); e.stopPropagation(); close(); }} />}
      {open && phone && (
        /* Spotify's "Connect to a device" sheet: the current device up top in
           green, then the others, then a line on where speakers come from. */
        <div className="devicemenu" role="menu">
          <div className="devicemenu-head">
            <strong>{t('Connect to a device')}</strong>
            <span>{remoteCount ? t('{n} on your network', { n: remoteCount }) : ''}</span>
          </div>
          <div className="dm-current">
            <DeviceIcon shape={deviceShape(active)} phone size={32} />
            <span className="dm-current-text">
              <span className="dm-current-label">{t('Current device')}</span>
              <span className="dm-current-name">{deviceLabel(active)}</span>
              <span className="dm-current-sub">{subtitleFor(active) || kindLabel(active)}</span>
              <QualityBadge quality={quality} />
            </span>
          </div>
          {all.some((d) => !isActive(d)) && <div className="dm-others">{t('Select another device')}</div>}
          {all.filter((d) => !isActive(d)).map((d) => (
            <button key={d.id} className="deviceitem" onClick={() => { select(d); close(); }} role="menuitem">
              <DeviceIcon shape={deviceShape(d)} phone size={24} />
              <span className="deviceitem-text">
                <span className="deviceitem-name">{deviceLabel(d)}</span>
                <span className="deviceitem-model">{subtitleFor(d) || kindLabel(d)}</span>
              </span>
            </button>
          ))}
          <p className="dm-note">{t('Speakers and TVs show up in the Slopify app. In the browser, playback stays on this device.')}</p>
        </div>
      )}
      {open && !phone && (
        <div className="devicemenu" role="menu">
          <div className="devicemenu-head">
            <strong>{t('Play on')}</strong>
            <span>{remoteCount ? t('{n} found', { n: remoteCount }) : ''}</span>
          </div>

          {groups.map((g) => (
            <div className="devicegroup" key={g.label}>
              <div className="devicegroup-label">{g.label}</div>
              {g.items.map((d) => (
                <button
                  key={d.id}
                  className={`deviceitem ${isActive(d) ? 'active' : ''}`}
                  onClick={() => { select(d); setOpen(false); }}
                  role="menuitem"
                >
                  <DeviceIcon shape={deviceShape(d)} />
                  <span className="deviceitem-text">
                    <span className="deviceitem-name">{deviceLabel(d)}</span>
                    <span className="deviceitem-model">{subtitleFor(d)}</span>
                  </span>
                  {isActive(d) && <QualityBadge quality={quality} className="in-menu" />}
                  {isActive(d) && <span className="deviceitem-dot" />}
                </button>
              ))}
            </div>
          ))}

          {!remoteCount && (
            <p className="devicemenu-empty">
              {t('Speaker control lives in the Slopify desktop app for now. In your browser you can play through this device.')}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
