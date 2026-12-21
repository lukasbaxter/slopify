// The now-playing view is its own step in the browser history: Android's
// back button (and the phone's edge swipe) closes it and lands on the page
// it was opened from, instead of walking that page's stack while the
// player stays open (which read as "back goes to Home every time").
import { navigate } from '../../lib/router.ts';
import { fullScreen } from '../../state/ui.ts';

type Step = { np?: boolean } & Record<string, unknown>;
const step = (): Step => (window.history.state ?? {}) as Step;

fullScreen.subscribe(() => {
  try {
    if (fullScreen.get()) {
      if (!step().np) window.history.pushState({ ...step(), np: true }, '');
    } else if (step().np) {
      // Closed from the UI: drop the history step so Back does not reopen it.
      window.history.back();
    }
  } catch { /* sandboxed */ }
});
// Leaving the now-playing step closes the player and nothing else.
window.addEventListener('popstate', () => fullScreen.set(!!step().np));

/**
 * Leaving the player for a page (Go to artist / album): the player's
 * history step becomes the page it was opened from, then the new page is
 * pushed on top. history.back() here would land after the push and undo it.
 */
export function leaveFullScreen() {
  try {
    const { np, ...rest } = step();
    if (np) window.history.replaceState(rest, '');
  } catch { /* sandboxed */ }
  fullScreen.set(false);
}

export function leaveFullScreenTo(path: string) {
  leaveFullScreen();
  navigate(path);
}
