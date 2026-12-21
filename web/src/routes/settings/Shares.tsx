// The account's public links: what each one shares, until when, and how it
// may be used. A link can be changed or ended here.
import { useEffect, useState } from 'react';
import { type Answer, call, routes } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { onChange } from '../../state/session.ts';
import { Hint, Section, Toggle, copyText, day, fmtN, useLoad, useRun } from './parts.tsx';

type Share = Answer<typeof routes.shares>[number];
const kindName = (kind: Share['kind']) => ({ track: t('Song'), album: t('Album'), playlist: t('Playlist') })[kind];
const fullUrl = (s: Share) => new URL(s.url, window.location.origin).toString();
// A date field wants YYYY-MM-DD in the listener's own day; the link lasts to the end of it.
const pad = (n: number) => String(n).padStart(2, '0');
const toDateField = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const fromDateField = (v: string) => new Date(`${v}T23:59:59`).getTime();

function EditShare({ share, saved, close }: { share: Share; saved: (s: Share) => void; close: () => void }) {
  const { busy, run } = useRun();
  const [description, setDescription] = useState(share.description);
  const [expires, setExpires] = useState(toDateField(share.expiresAt));
  const [allowDownload, setAllowDownload] = useState(share.allowDownload);
  const [allowOriginal, setAllowOriginal] = useState(share.allowOriginal);
  const [maxPlays, setMaxPlays] = useState(share.maxPlays === null ? '' : String(share.maxPlays));
  const [password, setPassword] = useState('');
  const [noPassword, setNoPassword] = useState(false);
  const id = `share-${share.id}`;
  const save = () => void run(t('Could not change the link'), async () => {
    saved(await call(routes.updateShare, {
      params: { id: share.id },
      body: {
        description: description.trim(),
        ...(expires && expires !== toDateField(share.expiresAt) ? { expiresAt: fromDateField(expires) } : {}),
        allowDownload,
        allowOriginal,
        maxPlays: maxPlays.trim() ? Math.max(1, Math.round(Number(maxPlays))) : null,
        ...(noPassword ? { password: null } : password ? { password } : {}),
      },
    }));
    close();
  }, t('Link changed'));
  return (
    <div style={{ flexBasis: '100%', display: 'flex', flexDirection: 'column', gap: 10 }}>
      <label className="task-set task-set-text" htmlFor={`${id}-desc`}>
        <span><b>{t('Note')}</b><small>{t('Shown to visitors under the title.')}</small></span>
        <input id={`${id}-desc`} type="text" className="settings-input" maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      <label className="task-set" htmlFor={`${id}-exp`}>
        <span><b>{t('Ends on')}</b><small>{t('The link stops working after this day.')}</small></span>
        <span className="task-set-num"><input id={`${id}-exp`} type="date" style={{ width: 'auto' }} value={expires} min={toDateField(Date.now())} onChange={(e) => setExpires(e.target.value)} /></span>
      </label>
      <label className="task-set task-set-toggle" htmlFor={`${id}-dl`}>
        <span><b>{t('Allow downloads')}</b><small>{t('Visitors may save the songs as files.')}</small></span>
        <Toggle id={`${id}-dl`} checked={allowDownload} onChange={setAllowDownload} />
      </label>
      <label className="task-set task-set-toggle" htmlFor={`${id}-orig`}>
        <span><b>{t('Allow lossless')}</b><small>{t('Visitors may stream the original file, not only a compressed copy.')}</small></span>
        <Toggle id={`${id}-orig`} checked={allowOriginal} onChange={setAllowOriginal} />
      </label>
      <label className="task-set" htmlFor={`${id}-max`}>
        <span><b>{t('Play limit')}</b><small>{t('The link ends after this many plays. Empty: no limit.')}</small></span>
        <span className="task-set-num"><input id={`${id}-max`} type="number" min={1} value={maxPlays} onChange={(e) => setMaxPlays(e.target.value)} /></span>
      </label>
      <label className="task-set task-set-text" htmlFor={`${id}-pw`}>
        <span><b>{t('Password')}</b><small>{share.hasPassword ? t('Has a password. Type a new one to replace it.') : t('Visitors must type it before they see anything. Empty: none.')}</small></span>
        <input id={`${id}-pw`} type="password" className="settings-input" autoComplete="new-password" disabled={noPassword} value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      {share.hasPassword && (
        <label className="task-set task-set-toggle" htmlFor={`${id}-nopw`}>
          <span><b>{t('Remove the password')}</b></span>
          <Toggle id={`${id}-nopw`} checked={noPassword} onChange={setNoPassword} />
        </label>
      )}
      <div className="settings-actions" style={{ marginTop: 0 }}>
        <button type="button" className="primary" disabled={busy} onClick={save}>{t('Save')}</button>
        <button type="button" className="btn-secondary" onClick={close}>{t('Cancel')}</button>
      </div>
    </div>
  );
}

export function Shares() {
  const { value: list, setValue, reload } = useLoad(() => call(routes.shares));
  const { busy, run } = useRun();
  const [editing, setEditing] = useState<string | null>(null);
  useEffect(() => onChange('shares', () => void reload()), [reload]);
  const end = (s: Share) => {
    if (window.confirm(t('End the link to "{name}"? It stops working at once, also for anyone listening.', { name: s.title ?? t('something no longer in the library') }))) {
      void run(t('Could not end the link'), async () => { await call(routes.deleteShare, { params: { id: s.id } }); await reload(); }, t('Link ended'));
    }
  };
  return (
    <Section id="shares" title={t('Shared links')}>
      <Hint gap>{t('Links you made to a song, an album or a playlist. Anyone who has one can listen without an account, until it ends.')}</Hint>
      {list && !list.length && <Hint>{t('No links yet. Make one with Share on a song, an album or a playlist.')}</Hint>}
      {!!list?.length && (
        <ul className="admin-list">
          {list.map((s) => (
            <li key={s.id}>
              <b>{s.title ?? t('No longer in the library')}</b>
              <span>
                {kindName(s.kind)}{s.subtitle ? ` · ${s.subtitle}` : ''} · {s.expiresAt < Date.now() ? t('ended {date}', { date: day(s.expiresAt) }) : t('ends {date}', { date: day(s.expiresAt) })}
                {' · '}{t('{plays} plays, {views} views', { plays: fmtN(s.playCount), views: fmtN(s.viewCount) })}{s.hasPassword ? ` · ${t('password')}` : ''}
              </span>
              <span className="admin-list-actions">
                <button type="button" className="btn-secondary" onClick={() => copyText(fullUrl(s), null, t('Link copied'))}>{t('Copy link')}</button>
                <button type="button" className="btn-secondary" disabled={busy} onClick={() => setEditing(editing === s.id ? null : s.id)}>{t('Edit')}</button>
                <button type="button" className="btn-secondary" disabled={busy} onClick={() => end(s)}>{t('End link')}</button>
              </span>
              {editing === s.id && <EditShare share={s} close={() => setEditing(null)} saved={(next) => setValue((all) => (all || []).map((x) => (x.id === next.id ? next : x)))} />}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
