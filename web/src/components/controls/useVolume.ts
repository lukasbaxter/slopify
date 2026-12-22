// The volume the slider sets: this device's own, or, while the music is on
// a network speaker, that speaker's.
import { useEffect, useRef, useState } from 'react';
import { deviceId } from '../../api/client.ts';
import { volume } from '../../player/output.ts';
import { devices, intents, session } from '../../state/session.ts';

const SEND_EVERY = 150;
const HOLD_MS = 2500;

export function useVolume(): { level: number; set: (n: number) => void } {
  const own = Math.round(volume.use() * 100);
  const on = session.use((s) => s?.device?.id ?? deviceId);
  const theirs = devices.use((list) => list.find((d) => d.id === on && d.id !== deviceId)?.volume ?? null);
  // What was just set shows until the speaker has had time to say the same.
  const [held, setHeld] = useState<number | null>(null);
  const sending = useRef<{ next: number | null; timer: ReturnType<typeof setTimeout> | null; release: ReturnType<typeof setTimeout> | null }>({ next: null, timer: null, release: null });
  useEffect(() => { setHeld(null); }, [on]);
  useEffect(() => () => {
    if (sending.current.timer) clearTimeout(sending.current.timer);
    if (sending.current.release) clearTimeout(sending.current.release);
  }, []);

  if (theirs === null) return { level: own, set: (n) => volume.set(Math.max(0, Math.min(100, n)) / 100) };
  const set = (n: number) => {
    const level = Math.max(0, Math.min(100, Math.round(n)));
    const s = sending.current;
    setHeld(level);
    if (s.release) clearTimeout(s.release);
    s.release = setTimeout(() => setHeld(null), HOLD_MS);
    // A drag sends a handful of levels, not one per pixel; the last one always goes.
    s.next = level;
    s.timer ??= setTimeout(() => {
      s.timer = null;
      if (s.next !== null) void intents.deviceVolume(on, s.next).catch(() => {});
      s.next = null;
    }, SEND_EVERY);
  };
  return { level: held ?? theirs, set };
}
