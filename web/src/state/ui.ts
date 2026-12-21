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
/** Whether the message on show says something went wrong. */
export const toastWrong = createStore(false);
let toastTimer: ReturnType<typeof setTimeout> | undefined;
function show(message: string, wrong: boolean, ms: number) {
  toast.set(message);
  toastWrong.set(wrong);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.set(null), ms);
}
/** A short message at the bottom of the screen. */
export const notify = (message: string, ms = 2600) => show(message, false, ms);
/** The same for something that went wrong: red, and it stays long enough to read. */
export const warn = (message: string, ms = 6000) => show(message, true, ms);
