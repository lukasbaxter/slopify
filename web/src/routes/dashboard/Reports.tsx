// The problem reports people sent from their apps.
import { useState } from 'react';
import { call, routes } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { Hint, Section, dateTime, useLoad, useRun } from '../settings/parts.tsx';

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
