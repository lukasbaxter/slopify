// The questions any part of the app can ask: "this song is already in that
// playlist, add it again?" and "what should the new playlist be called?".
// Whoever asks gets a promise; <Dialogs /> shows whichever is open.
import { type FormEvent, useState } from 'react';
import { t } from '../../lib/i18n.ts';
import { createStore } from '../../lib/store.ts';

export interface DuplicateQuestion { song: string; playlist: string; left: number }
export interface DuplicateAnswer { add: boolean; all: boolean }

const duplicate = createStore<(DuplicateQuestion & { all: boolean; resolve: (a: DuplicateAnswer) => void }) | null>(null);
const naming = createStore<{ initial: string; resolve: (name: string | null) => void } | null>(null);

/** Asks about one song the playlist already has. `left` counts the songs still to ask about, this one included; `all` answers for the rest too. */
export function askDuplicate(q: DuplicateQuestion): Promise<DuplicateAnswer> {
  return new Promise((resolve) => duplicate.set({ ...q, all: false, resolve }));
}

/** Asks for a new playlist's name. Null: cancelled. */
export function askPlaylistName(initial: string): Promise<string | null> {
  naming.get()?.resolve(null);
  return new Promise((resolve) => naming.set({ initial, resolve }));
}

function AlreadyAdded() {
  const ask = duplicate.use();
  if (!ask) return null;
  const answer = (add: boolean) => { duplicate.set(null); ask.resolve({ add, all: ask.all }); };
  return (
    <div className="modal-back dupe-ask" onMouseDown={(e) => { if (e.target === e.currentTarget) answer(false); }} onKeyDown={(e) => { if (e.key === 'Escape') answer(false); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="dupe-ask-title">
        <h3 id="dupe-ask-title">{t('Already added')}</h3>
        <p>{t('"{song}" is already in {name}.', { song: ask.song, name: ask.playlist })}</p>
        {ask.left > 1 && (
          <label className="dupe-ask-all">
            <input type="checkbox" checked={ask.all} onChange={(e) => { const all = e.target.checked; duplicate.set((d) => d && { ...d, all }); }} />
            <span>{t('Do this for all')}</span>
          </label>
        )}
        <div className="modal-actions">
          <button type="button" className="btn-secondary" onClick={() => answer(false)}>{t("Don't add")}</button>
          <button type="button" className="primary" autoFocus onClick={() => answer(true)}>{t('Add anyway')}</button>
        </div>
      </div>
    </div>
  );
}

function NewPlaylist({ initial, done }: { initial: string; done: (name: string | null) => void }) {
  const [draft, setDraft] = useState(initial);
  const submit = (e: FormEvent) => { e.preventDefault(); done(draft.trim() || null); };
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) done(null); }}>
      <form className="modal" onSubmit={submit}>
        <h3>{t('New playlist')}</h3>
        <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} onFocus={(e) => e.target.select()} spellCheck="false" />
        <div className="modal-actions">
          <button type="button" className="btn-secondary" onClick={() => done(null)}>{t('Cancel')}</button>
          <button type="submit" className="primary" disabled={!draft.trim()}>{t('Create')}</button>
        </div>
      </form>
    </div>
  );
}

export function Dialogs() {
  const name = naming.use();
  return (
    <>
      <AlreadyAdded />
      {name && <NewPlaylist initial={name.initial} done={(n) => { naming.set(null); name.resolve(n); }} />}
    </>
  );
}
