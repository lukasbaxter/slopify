// The keyboard, for playback.
import { useEffect } from 'react';
import { intents, session } from '../../state/session.ts';

const typing = (el: EventTarget | null): boolean => {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  if (el instanceof HTMLInputElement) return !['range', 'checkbox', 'radio', 'button', 'submit', 'color', 'file'].includes((el.type || 'text').toLowerCase());
  return false;
};

// Space anywhere = play/pause, unless you are typing. Only text fields
// swallow it; a focused slider/button/link (the last thing you clicked)
// must not eat the key, and a focused button must not fire its own click
// on keyup as well (that would toggle twice and look like nothing happened).
export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      e.preventDefault();
      if (e.repeat || !session.get()?.current) return;
      void intents.toggle().catch(() => {});
    };
    const onUp = (e: KeyboardEvent) => { if (e.code === 'Space' && !typing(e.target)) e.preventDefault(); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onUp);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('keyup', onUp); };
  }, []);
}
