// What happened on the server: changes to accounts and sign-ins, and the
// problem reports people sent from their apps.
import { useState } from 'react';
import { type Answer, call, routes } from '../../../api/client.ts';
import { t } from '../../../lib/i18n.ts';
import { Hint, Section, dateTime, useLoad, useRun } from '../parts.tsx';

type AuditEvent = Answer<typeof routes.audit>[number];
const PAGE = 50;

const details = (e: AuditEvent) => Object.entries(e.details).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join(', ');

export function Audit() {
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

export function Reports() {
  const { value: list, reload } = useLoad(() => call(routes.reports));
  const { busy, run } = useRun();
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Section id="reports" title={t('Problem reports')} admin>
      <Hint gap>{t('What people sent with "Report a problem", with their app’s log, newest first.')}</Hint>
      {list && !list.length && <Hint>{t('No reports.')}</Hint>}
      {!!list?.length && (
        <ul className="admin-list">
          {list.map((r) => (
            <li key={r.id}>
              <b>{r.user}</b>
              <span>{dateTime(r.createdAt)} · {r.device}{r.version ? ` · ${r.version}` : ''}</span>
              <span className="admin-list-actions">
                <button type="button" className="btn-secondary" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>{open === r.id ? t('Close') : t('Logs')}</button>
                <button type="button" className="btn-secondary" disabled={busy}
                  onClick={() => { if (window.confirm(t('Delete this report?'))) void run(t('Could not delete'), async () => { await call(routes.deleteReport, { params: { id: r.id } }); await reload(); }, t('Report deleted')); }}>{t('Delete')}</button>
              </span>
              <div style={{ flexBasis: '100%', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{r.message}</div>
              {open === r.id && (
                <pre className="logs-view" style={{ flexBasis: '100%', minWidth: 0 }}>
                  {[r.info ? JSON.stringify(r.info) : '', ...r.logs].filter(Boolean).join('\n') || t('Nothing logged on this device yet.')}
                </pre>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
