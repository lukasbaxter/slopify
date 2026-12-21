// The building blocks every part of Settings is made of: a section, a field,
// a phone row, one knob of a task or a plugin, and the small helpers around
// loading, saving and copying.
import type { PluginSetting } from '@slopify/contract';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import type { z } from 'zod';
import { call, routes } from '../../api/client.ts';
import { language, t } from '../../lib/i18n.ts';
import { me } from '../../state/auth.ts';
import { type Prefs, updatePrefs } from '../../state/prefs.ts';
import { notify } from '../../state/ui.ts';

export type Setting = z.infer<typeof PluginSetting>;
export type SettingValue = string | number | boolean | string[];

export const fmtN = (n: number | null | undefined) => (n ?? 0).toLocaleString(language());
export const ago = (at: number | null | undefined) => {
  if (!at) return t('never');
  const s = Math.round((Date.now() - at) / 1000);
  if (s < 60) return t('just now');
  if (s < 3600) return t('{n} min ago', { n: Math.round(s / 60) });
  if (s < 86400) return t('{n} h ago', { n: Math.round(s / 3600) });
  return t('{n} d ago', { n: Math.round(s / 86400) });
};
export const dateTime = (at: number) => new Date(at).toLocaleString(language(), { dateStyle: 'medium', timeStyle: 'short' });
export const day = (at: number) => new Date(at).toLocaleDateString(language(), { dateStyle: 'medium' });

/** Changes account settings; a failure to save is said in a toast. */
export const savePrefs = (patch: Prefs) => void updatePrefs(patch).catch((e: Error) => notify(t('Could not save settings: {error}', { error: e.message })));

/** Something read from the server when the section opens, and again every `every` ms while the window is in front. */
export function useLoad<T>(load: () => Promise<T>, every = 0) {
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fn = useRef(load);
  fn.current = load;
  const alive = useRef(true);
  const reload = useCallback(
    () => fn.current().then((v) => { if (alive.current) { setValue(v); setError(null); } }).catch((e: Error) => { if (alive.current) setError(e.message); }),
    [],
  );
  useEffect(() => {
    alive.current = true;
    void reload();
    const timer = every ? setInterval(() => { if (!document.hidden) void reload(); }, every) : undefined;
    return () => { alive.current = false; clearInterval(timer); };
  }, [reload, every]);
  return { value, setValue, error, reload };
}

/**
 * One thing at a time. The ref blocks the double-click that lands before the
 * re-render disables the button. `failed` is the whole "Could not ..."
 * sentence, shown with the error.
 */
export function useRun() {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const run = async (failed: string, fn: () => Promise<unknown>, done?: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await fn();
      if (done) notify(done);
    } catch (e) {
      notify(`${failed}: ${(e as Error).message}`);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  return { busy, run };
}

// navigator.clipboard is missing on plain http (not a secure context):
// select the text and try the old copy command, else ask for a manual copy.
export function copyText(text: string, input?: HTMLInputElement | HTMLTextAreaElement | null, copied = t('Copied'), manual = t('Select the text and copy it')) {
  const fallback = () => {
    input?.select();
    let ok = false;
    try { ok = !!input && document.execCommand('copy'); } catch { ok = false; }
    notify(ok ? copied : manual);
  };
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(() => notify(copied)).catch(fallback);
  else fallback();
}

export async function uploadAvatar(file: File) {
  try {
    me.set(await call(routes.setAvatar, { body: file }));
    notify(t('Profile picture updated'));
  } catch (e) {
    notify(t('Could not upload: {error}', { error: (e as Error).message }));
  }
}

/** The hidden file input behind every "Choose photo". */
export const AvatarInput = ({ inputRef }: { inputRef?: React.Ref<HTMLInputElement> }) => (
  <input ref={inputRef} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadAvatar(f); e.target.value = ''; }} />
);

export function Section({ id, title, admin = false, className = '', children }: { id: string; title?: string; admin?: boolean; className?: string; children: ReactNode }) {
  return (
    <section className={`settings-section${admin ? ' admin' : ''}${className ? ` ${className}` : ''}`} id={`settings-${id}`}>
      {title && <h2>{title}</h2>}
      {children}
    </section>
  );
}

export function Field({ label, hint, style, children }: { label?: string; hint?: ReactNode; style?: React.CSSProperties; children: ReactNode }) {
  return (
    <div className="settings-field" style={style}>
      {label && <label>{label}</label>}
      {children}
      {hint && <div className="settings-hint">{hint}</div>}
    </div>
  );
}

export const Hint = ({ children, gap = false }: { children: ReactNode; gap?: boolean }) => (
  <div className="settings-hint" style={gap ? { marginBottom: 12 } : undefined}>{children}</div>
);

export const Toggle = ({ id, checked, onChange, label }: { id?: string; checked: boolean; onChange: (on: boolean) => void; label?: string }) => (
  <input id={id} type="checkbox" className="task-switch" checked={checked} aria-label={label} onChange={(e) => onChange(e.target.checked)} />
);

export const Chev = () => <svg className="setrow-chev" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M6 3.5 10.5 8 6 12.5 5 11.5 8.5 8 5 4.5z" /></svg>;

/** One line of the phone's settings list. */
export function SetRow({ title, sub, chev = true, disabled, onClick }: { title: string; sub?: string; chev?: boolean; disabled?: boolean; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void }) {
  return (
    <button className="setrow" onClick={onClick} disabled={disabled}>
      <span className="setrow-text"><b>{title}</b>{sub !== undefined && <small>{sub}</small>}</span>
      {chev && <Chev />}
    </button>
  );
}

const small = { padding: '5px 10px', fontSize: 12 } as const;

// A ranking: what is in, first choice first, each with up, down and remove;
// under it what was left out, to add back. Rows can be dragged too.
function OrderField({ s, onSave }: { s: Extract<Setting, { type: 'order' }>; onSave: (key: string, value: SettingValue) => void }) {
  const [dragged, setDragged] = useState<string | null>(null);
  const option = (value: string) => s.options.find((o) => o.value === value);
  const out = s.options.filter((o) => !s.value.includes(o.value));
  const move = (from: number, to: number) => {
    if (to < 0 || to >= s.value.length || from === to) return;
    const next = [...s.value];
    next.splice(to, 0, ...next.splice(from, 1));
    onSave(s.key, next);
  };
  return (
    <div className="task-set task-set-text" style={{ cursor: 'default' }}>
      <span><b>{s.label}</b>{s.help && <small>{s.help}</small>}</span>
      {s.value.map((value, i) => (
        <div key={value} className="task-set" style={{ cursor: 'grab', opacity: dragged === value ? 0.4 : 1 }} draggable
          onDragStart={() => setDragged(value)} onDragEnd={() => setDragged(null)} onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); if (dragged) move(s.value.indexOf(dragged), i); setDragged(null); }}>
          <span><b>{i + 1}. {option(value)?.label ?? value}</b>{option(value)?.help && <small>{option(value)?.help}</small>}</span>
          <span className="task-set-num">
            <button type="button" className="btn-secondary" style={small} disabled={i === 0} aria-label={t('Move up')} title={t('Move up')} onClick={() => move(i, i - 1)}>↑</button>
            <button type="button" className="btn-secondary" style={small} disabled={i === s.value.length - 1} aria-label={t('Move down')} title={t('Move down')} onClick={() => move(i, i + 1)}>↓</button>
            <button type="button" className="btn-secondary" style={small} onClick={() => onSave(s.key, s.value.filter((v) => v !== value))}>{t('Remove')}</button>
          </span>
        </div>
      ))}
      {!s.value.length && <small>{t('Nothing is in use.')}</small>}
      {out.map((o) => (
        <div key={o.value} className="task-set" style={{ cursor: 'default', opacity: 0.7 }}>
          <span><b>{o.label}</b>{o.help && <small>{o.help}</small>}</span>
          <span className="task-set-num">
            <button type="button" className="btn-secondary" style={small} onClick={() => onSave(s.key, [...s.value, o.value])}>{t('Add')}</button>
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * One knob of a task or a plugin, drawn by its type. Selects, switches and
 * rankings save as they change; text and numbers save when you leave the
 * field or press Enter. A secret is never shown: only whether one is set.
 */
export function SettingField({ s, scope, onSave }: { s: Setting; scope: string; onSave: (key: string, value: SettingValue) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const id = `set-${scope}-${s.key}`;
  const label = <span><b>{s.label}</b>{s.help && <small>{s.help}</small>}</span>;
  const enter = (e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') e.currentTarget.blur(); };
  if (s.type === 'order') return <OrderField s={s} onSave={onSave} />;
  if (s.type === 'toggle') {
    return (
      <label className="task-set task-set-toggle" htmlFor={id}>
        {label}
        <Toggle id={id} checked={!!s.value} onChange={(on) => onSave(s.key, on)} />
      </label>
    );
  }
  if (s.type === 'text') {
    return (
      <label className="task-set task-set-text" htmlFor={id}>
        {label}
        <input id={id} type="text" className="settings-input" maxLength={s.maxLength} placeholder={s.placeholder} value={draft ?? s.value ?? ''}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => { if (draft != null && draft.trim() !== (s.value ?? '')) onSave(s.key, draft.trim()); setDraft(null); }}
          onKeyDown={enter} />
      </label>
    );
  }
  if (s.type === 'secret') {
    return (
      <label className="task-set task-set-text" htmlFor={id}>
        {label}
        <input id={id} type="password" className="settings-input" autoComplete="new-password" spellCheck="false"
          placeholder={s.set ? t('Saved. Type a new one to replace it') : t('Not set')} value={draft ?? ''}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => { if (draft) onSave(s.key, draft); setDraft(null); }}
          onKeyDown={enter} />
        {s.set && <button type="button" className="btn-secondary" style={{ ...small, alignSelf: 'flex-start' }} onClick={() => onSave(s.key, '')}>{t('Forget it')}</button>}
      </label>
    );
  }
  return (
    <label className="task-set" htmlFor={id}>
      {label}
      {s.type === 'select' ? (
        <select id={id} value={s.value} onChange={(e) => onSave(s.key, e.target.value)}>
          {s.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      ) : (
        <span className="task-set-num">
          <input id={id} type="number" min={s.min} max={s.max} value={draft ?? s.value}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => { if (draft != null && draft !== '' && Number(draft) !== s.value) onSave(s.key, Number(draft)); setDraft(null); }}
            onKeyDown={enter} />
          {s.unit && <em>{s.unit}</em>}
        </span>
      )}
    </label>
  );
}
