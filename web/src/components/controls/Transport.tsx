// Shuffle, previous, play/pause, next, repeat. Each asks the session; the
// buttons show what the session says.
import { t } from '../../lib/i18n.ts';
import { intents, session } from '../../state/session.ts';
import { NextGlyph, PauseGlyph, PlayGlyph, PreviousGlyph, RepeatGlyph, ShuffleGlyph, SmartSpark } from './icons.tsx';

/** Sends what the listener asked for; a refusal leaves the session as it was. */
export const ask = (wish: Promise<unknown>) => void wish.catch(() => {});

const NEXT_SHUFFLE = { off: 'on', on: 'smart', smart: 'off' } as const;
const NEXT_REPEAT = { off: 'all', all: 'one', one: 'off' } as const;
export const cycleShuffle = () => ask(intents.shuffle(NEXT_SHUFFLE[session.get()?.shuffle ?? 'off']));
export const cycleRepeat = () => ask(intents.repeat(NEXT_REPEAT[session.get()?.repeat ?? 'off']));
export const togglePlay = () => ask(intents.toggle());

export function ShuffleButton({ size = 16 }: { size?: number }) {
  const shuffle = session.use((s) => s?.shuffle ?? 'off');
  return (
    <button
      className={`ctl-mode ${shuffle !== 'off' ? 'on' : ''}`}
      onClick={cycleShuffle}
      title={shuffle === 'smart' ? t('Smart shuffle') : shuffle === 'on' ? t('Shuffle') : t('Enable shuffle')}
    >
      <ShuffleGlyph size={size} />
      {shuffle === 'smart' && <SmartSpark />}
    </button>
  );
}

export function RepeatButton({ size = 18 }: { size?: number }) {
  const repeat = session.use((s) => s?.repeat ?? 'off');
  return (
    <button
      className={`ctl-mode ${repeat !== 'off' ? 'on' : ''}`}
      onClick={cycleRepeat}
      title={repeat === 'one' ? t('Repeat one') : repeat === 'all' ? t('Repeat') : t('Enable repeat')}
    >
      <RepeatGlyph one={repeat === 'one'} size={size} />
    </button>
  );
}

export function PlayButton({ size = 16 }: { size?: number }) {
  const has = session.use((s) => !!s?.current);
  const playing = session.use((s) => !!s?.playing);
  return (
    <button className="play" onClick={togglePlay} disabled={!has} title={playing ? t('Pause') : t('Play')}>
      {playing ? <PauseGlyph size={size} /> : <PlayGlyph size={size} />}
    </button>
  );
}

export function Transport({ className = 'player-buttons' }: { className?: string }) {
  const has = session.use((s) => !!s?.current);
  return (
    <div className={className}>
      <ShuffleButton />
      <button onClick={() => ask(intents.previous())} disabled={!has} title={t('Previous')}><PreviousGlyph /></button>
      <PlayButton />
      <button onClick={() => ask(intents.next())} disabled={!has} title={t('Next')}><NextGlyph /></button>
      <RepeatButton />
    </div>
  );
}
