// Who the server shuts out: the automatic blocking after failed sign-ins,
// the addresses blocked now, the ones that never are, and under them the log
// of changes to accounts and sign-ins.
import { type FormEvent, useState } from 'react';
import { type Answer, call, routes } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { notify, warn } from '../../state/ui.ts';
import { Field, Hint, Section, Toggle, ago, dateTime, useLoad, useRun } from '../settings/parts.tsx';

type Blocking = Answer<typeof routes.blocking>;
type Proxies = Answer<typeof routes.trustedProxies>;

// A whole number that saves when the field is left or Enter is pressed.
function NumberField({ label, value, min, max, onSave }: { label: string; value: number; min: number; max: number; onSave: (n: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const n = Math.min(max, Math.max(min, Math.round(Number(draft))));
    if (draft != null && draft.trim() !== '' && Number.isFinite(n) && n !== value) onSave(n);
    setDraft(null);
  };
  return (
    <Field label={label}>
      <input type="number" className="settings-input dash-number" min={min} max={max} value={draft ?? value} aria-label={label}
        onChange={(e) => setDraft(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
    </Field>
  );
}

function AutomaticBlocking() {
  const { value: blocking, setValue, error, reload } = useLoad(() => call(routes.blocking));
  // A change shows at once and the answer reconciles; an error goes back to what the server has.
  const save = (patch: Partial<Blocking>) => {
    setValue((now) => (now ? { ...now, ...patch } : now));
    call(routes.setBlocking, { body: patch })
      .then((out) => { setValue(out); notify(t('Saved')); })
      .catch((e: Error) => { warn(t('Could not save settings: {error}', { error: e.message })); void reload(); });
  };
  return (
    <Section id="blocking" title={t('Automatic blocking')} admin>
      {error && <Hint>{t('Could not reach the server: {error}', { error })}</Hint>}
      {blocking && (
        <>
          <label className="dash-switch" htmlFor="blocking-auto">
            <span>{t('Block an address after too many failed sign-ins')}</span>
            <Toggle id="blocking-auto" checked={blocking.auto} onChange={(auto) => save({ auto })} />
          </label>
          <NumberField label={t('Failed sign-ins before an address is blocked')} value={blocking.attempts} min={2} max={1000} onSave={(attempts) => save({ attempts })} />
          <NumberField label={t('Counted within (minutes)')} value={blocking.minutes} min={1} max={1440} onSave={(minutes) => save({ minutes })} />
        </>
      )}
      <Hint>{t('Addresses on a home network are never blocked by themselves.')}</Hint>
    </Section>
  );
}

// The reverse proxy (nginx, Caddy, Traefik...) in front of the server. One
// field: its address. Opened through the proxy, the page sees it and offers
// to add it with one button. The rest is under "More options".
function TrustedProxies() {
  const { value: saved, setValue, error } = useLoad(() => call(routes.trustedProxies));
  const { value: check, reload: recheck } = useLoad(() => call(routes.connectionCheck));
  const { busy, run } = useRun();
  const [draft, setDraft] = useState<Partial<Proxies>>({});
  const now = saved ? { ...saved, ...draft } : null;
  const unsaved = !!saved && (Object.keys(draft) as (keyof Proxies)[]).some((k) => draft[k] !== saved[k]);
  const send = (body: Partial<Proxies>) => void run(t('Could not save'), async () => {
    setValue(await call(routes.setTrustedProxies, { body }));
    setDraft({});
    await recheck();
  }, t('Saved'));
  // This page came through a proxy the server does not know yet: that is the address to add.
  const found = check?.warnings.some((w) => w.code === 'proxy_not_trusted') ? check.peer : null;
  const others = check?.warnings.filter((w) => w.code !== 'proxy_not_trusted') ?? [];
  const working = !!check && !!saved?.proxies && !check.warnings.length && check.peer !== check.client;
  return (
    <Section id="proxies" title={t('Reverse proxy')} admin>
      <Hint gap>{t('If nginx, Caddy or another proxy stands in front of Slopify, put the address of the machine it runs on here. Without it everyone looks like the proxy, and one wrong password can block all of them.')}</Hint>
      {error && <Hint>{t('Could not reach the server: {error}', { error })}</Hint>}
      {found && now && (
        <div className="task-set" style={{ cursor: 'default', marginBottom: 12 }}>
          <span><b>{t('You are coming through a proxy at {address}', { address: found })}</b><small>{t('The server does not know it yet.')}</small></span>
          <button type="button" className="primary" style={{ flex: 'none' }} disabled={busy}
            onClick={() => send({ proxies: [saved?.proxies, found].filter(Boolean).join(', ') })}>{t('Use {address}', { address: found })}</button>
        </div>
      )}
      {working && <div className="settings-hint logs-sent" style={{ marginBottom: 12 }}>{t('Working: you come through {peer} and the server sees you as {client}.', { peer: check.peer ?? '', client: check.client ?? '' })}</div>}
      {now && (
        <form className="lb-form" onSubmit={(e: FormEvent) => { e.preventDefault(); send(draft); }}>
          <Field label={t('Address of the proxy')} hint={t('For example 192.168.1.8. More than one: separate them with commas. Empty: there is no proxy.')}>
            <input className="settings-input" value={now.proxies} onChange={(e) => setDraft((d) => ({ ...d, proxies: e.target.value }))} placeholder="192.168.1.8" spellCheck="false" autoCapitalize="none" autoComplete="off" inputMode="url" />
          </Field>
          <details style={{ marginTop: 10 }}>
            <summary style={{ cursor: 'pointer', color: 'var(--fg-dim)', fontSize: 13 }}>{t('More options')}</summary>
            <Field label={t('Header the proxy puts the visitor\'s address in')} hint={t('X-Forwarded-For is what nginx, Caddy and Traefik are usually set up with.')} style={{ marginTop: 10 }}>
              <select className="settings-input" value={now.header} onChange={(e) => setDraft((d) => ({ ...d, header: e.target.value as Proxies['header'] }))}>
                <option value="x-forwarded-for">X-Forwarded-For</option>
                <option value="x-real-ip">X-Real-IP</option>
                <option value="cf-connecting-ip">CF-Connecting-IP (Cloudflare)</option>
              </select>
            </Field>
            <Field label={t('Proxies in a row')} hint={t('1, unless one proxy passes on to another (Cloudflare in front of nginx is 2).')} style={{ marginTop: 10 }}>
              <input type="number" className="settings-input dash-number" min={1} max={16} value={now.hops}
                onChange={(e) => { const n = Math.round(Number(e.target.value)); if (n >= 1 && n <= 16) setDraft((d) => ({ ...d, hops: n })); }} />
            </Field>
          </details>
          <div className="settings-actions" style={{ alignItems: 'center' }}>
            <button type="submit" className="primary" disabled={busy || !unsaved}>{busy ? t('Saving…') : unsaved ? t('Save') : t('Saved')}</button>
            {unsaved && <button type="button" className="btn-secondary" disabled={busy} onClick={() => setDraft({})}>{t('Discard changes')}</button>}
            {unsaved && <small style={{ color: 'var(--fg-dim)' }}>{t('Not saved yet')}</small>}
          </div>
        </form>
      )}
      {check && !found && !working && !others.length && check.peer === check.client && (
        <Hint>{t('Right now you reach the server directly, from {client}. Open this page through the proxy\'s address and it is found by itself.', { client: check.client ?? t('unknown') })}</Hint>
      )}
      {others.map((w) => <div key={w.code} className="settings-hint logs-error">{w.message}</div>)}
    </Section>
  );
}

// An address and a line about it, added by hand.
function AddAddress({ about, button, busy, onAdd }: { about: string; button: string; busy: boolean; onAdd: (address: string, about: string) => Promise<boolean> }) {
  const [address, setAddress] = useState('');
  const [text, setText] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void onAdd(address.trim(), text.trim()).then((ok) => { if (ok) { setAddress(''); setText(''); } });
  };
  return (
    <form className="settings-actions dash-addform" onSubmit={submit}>
      <input className="settings-input" value={address} onChange={(e) => setAddress(e.target.value)} placeholder={t('Address')} aria-label={t('Address')} maxLength={64} spellCheck="false" autoCapitalize="none" autoComplete="off" />
      <input className="settings-input" value={text} onChange={(e) => setText(e.target.value)} placeholder={about} aria-label={about} maxLength={200} autoComplete="off" />
      <button type="submit" className="btn-secondary" disabled={busy || address.trim().length < 2}>{button}</button>
    </form>
  );
}

function Addresses() {
  const blocked = useLoad(() => call(routes.blockedAddresses));
  const allowed = useLoad(() => call(routes.allowedAddresses));
  const { busy, run } = useRun();
  // Allowing an address lifts its block, so both lists are read again after any change.
  const reload = () => Promise.all([blocked.reload(), allowed.reload()]);
  // What the server refuses (the address you are at, something that is no address) is said in its own words.
  // It answers whether the change went through.
  const change = (fn: () => Promise<unknown>, done: string) => {
    let ok = false;
    return run('', async () => {
      try {
        await fn();
        ok = true;
        notify(done);
      } catch (e) {
        warn((e as Error).message);
      } finally {
        await reload();
      }
    }).then(() => ok);
  };
  return (
    <>
      <Section id="blocked" title={t('Blocked addresses')} admin>
        <Hint gap>{t('A blocked address is answered nothing. Lift a block here, or block an address by hand.')}</Hint>
        {blocked.value && !blocked.value.length && <Hint>{t('No address is blocked.')}</Hint>}
        {!!blocked.value?.length && (
          <ul className="admin-list">
            {blocked.value.map((b) => (
              <li key={b.address}>
                <b>{b.address}</b>
                <span title={dateTime(b.blockedAt)}>{t('blocked {when}', { when: ago(b.blockedAt) })}{b.reason ? ` · ${b.reason}` : ''}</span>
                <span className="admin-list-actions">
                  <button type="button" className="btn-secondary" disabled={busy}
                    onClick={() => void change(() => call(routes.unblockAddress, { params: { address: b.address } }), t('{address} unblocked', { address: b.address }))}>{t('Unblock')}</button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <AddAddress about={t('Reason (optional)')} button={t('Block')} busy={busy}
          onAdd={(address, reason) => change(() => call(routes.blockAddress, { body: { address, reason } }), t('{address} blocked', { address }))} />
      </Section>
      <Section id="allowed" title={t('Never blocked')} admin>
        <Hint gap>{t('Addresses that are never blocked, however many sign-ins fail from them.')}</Hint>
        {allowed.value && !allowed.value.length && <Hint>{t('No address is on this list.')}</Hint>}
        {!!allowed.value?.length && (
          <ul className="admin-list">
            {allowed.value.map((a) => (
              <li key={a.address}>
                <b>{a.address}</b>
                <span title={dateTime(a.addedAt)}>{a.note ? `${a.note} · ` : ''}{t('added {when}', { when: ago(a.addedAt) })}</span>
                <span className="admin-list-actions">
                  <button type="button" className="btn-secondary" disabled={busy}
                    onClick={() => void change(() => call(routes.disallowAddress, { params: { address: a.address } }), t('{address} removed', { address: a.address }))}>{t('Remove')}</button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <AddAddress about={t('Note (optional)')} button={t('Add')} busy={busy}
          onAdd={(address, note) => change(() => call(routes.allowAddress, { body: { address, note } }), t('{address} is never blocked now', { address }))} />
      </Section>
    </>
  );
}

type AuditEvent = Answer<typeof routes.audit>[number];
const PAGE = 50;

const details = (e: AuditEvent) => Object.entries(e.details).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join(', ');

function Audit() {
  const [more, setMore] = useState<AuditEvent[]>([]);
  const [done, setDone] = useState(false);
  const { value: first, reload } = useLoad(() => call(routes.audit, { query: { limit: PAGE } }));
  const { busy, run } = useRun();
  const events = [...(first || []), ...more];
  const last = events[events.length - 1];
  const next = () => void run(t('Could not load more'), async () => {
    if (!last) return;
    const page = await call(routes.audit, { query: { limit: PAGE, before: last.id } });
    setMore((m) => [...m, ...page]);
    if (page.length < PAGE) setDone(true);
  });
  return (
    <Section id="audit" title={t('Activity')} admin>
      <Hint gap>{t('Changes to accounts and sign-ins, newest first.')}</Hint>
      {first && !events.length && <Hint>{t('Nothing has happened yet.')}</Hint>}
      {!!events.length && (
        <ul className="admin-list task-list">
          {events.map((e) => (
            <li key={e.id} title={details(e) || undefined}>
              <b>{e.event}</b>
              <span className="task-meta">
                {dateTime(e.at)}{e.actor ? ` · ${e.actor.name}` : ''}{e.target ? ` → ${e.target}` : ''}{e.address ? ` · ${e.address}` : ''}{details(e) ? ` · ${details(e)}` : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="settings-actions">
        {!done && (first?.length ?? 0) >= PAGE && <button type="button" className="btn-secondary" disabled={busy} onClick={next}>{t('Show more')}</button>}
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => void run(t('Could not load'), async () => { setMore([]); setDone(false); await reload(); })}>{t('Refresh')}</button>
      </div>
    </Section>
  );
}

export function SecurityTab() {
  return (
    <>
      <AutomaticBlocking />
      <Addresses />
      <TrustedProxies />
      <Audit />
    </>
  );
}
