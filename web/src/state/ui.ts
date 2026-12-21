// What is open on screen, and the small things every part of the app shows:
// the toast, the right-hand panel, the full-screen player, phone or desktop.
import { createStore } from '../lib/store.ts';

export type PanelMode = 'queue' | 'lyrics' | 'playing' | null;
export const panel = createStore<PanelMode>(null);
export const fullScreen = createStore(false);

const phone = window.matchMedia('(max-width: 760px)');
export const isMobile = createStore(phone.matches);
phone.addEventListener('change', () => isMobile.set(phone.matches));

export const toast = createStore<string | null>(null);
let toastTimer: ReturnType<typeof setTimeout> | undefined;
/** A short message at the bottom of the screen. */
export function notify(message: string, ms = 2600) {
  toast.set(message);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.set(null), ms);
}
