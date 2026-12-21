// Settings › Logs: what this device logged, and a problem report that sends
// what the person wrote with those lines to the server, kept there with who
// sent it and when.
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { call, routes } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { kept } from '../../lib/store.ts';
import { deviceName } from '../../state/auth.ts';
import { Hint, Section } from './parts.tsx';

/** The app's own log: the last lines this device kept. */
const logLines = (): string[] => { const l = kept.read<unknown>('slopify.log', []); return Array.isArray(l) ? l.map(String) : []; };

const deviceInfo = () => {
  let standalone = false;
  try { standalone = (navigator as Navigator & { standalone?: boolean }).standalone ?? window.matchMedia('(display-mode: standalone)').matches; } catch { /* old browser */ }
  return {
    device: deviceName(),
    installed: !!standalone,
    online: navigator.onLine,
    link: (navigator as Navigator & { connection?: { effectiveType?: string } }).connection?.effectiveType || null,
    screen: [window.screen.width, window.screen.height],
    window: [window.innerWidth, window.innerHeight],
    language: navigator.language,
  };
};

export function LogsDialog({ onClose }: { onClose: () => void }) {
  const [lines] = useState(logLines);
  const [text, setText] = useState('');
  const [state, setState] = useState<string | null>(null); // null | 'sending' | 'sent' | error text
  const [copied, setCopied] = useState(false);
  const view = useRef<HTMLPreElement>(null);
  useEffect(() => { if (view.current) view.current.scrollTop = view.current.scrollHeight; }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);
  const copy = async () => {
    try { await navigator.clipboard.writeText(lines.join('\n')); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* no clipboard */ }
  };
  const send = async (e: FormEvent) => {
    e.preventDefault();
    setState('sending');
    try {
      await call(routes.sendReport, { body: { message: text.trim(), logs: lines.slice(-300).map((l) => l.slice(0, 1000)), info: deviceInfo() } });
      setState('sent'); setText('');
    } catch (err) { setState((err as Error).message || t('Could not send')); }
  };
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form className="modal logs-modal" onSubmit={send}>
        <div className="logs-head">
          <h3>{t('Logs')}</h3>
          <button type="button" className="btn-secondary" onClick={() => void copy()} disabled={!lines.length}>{copied ? t('Copied') : t('Copy')}</button>
        </div>
        <pre className="logs-view" ref={view}>{lines.length ? lines.join('\n') : t('Nothing logged on this device yet.')}</pre>
        <h3>{t('Report a problem')}</h3>
        <textarea value={text} onChange={(e) => { setText(e.target.value); if (state !== 'sending') setState(null); }} placeholder={t('What happened, and what were you doing?')} rows={4} maxLength={4000} />
        <div className="settings-hint">{t("Sends what you write, the log above and this device's type to your Slopify server.")}</div>
        {state && state !== 'sending' && <div className={`settings-hint ${state === 'sent' ? 'logs-sent' : 'logs-error'}`}>{state === 'sent' ? t('Sent. Thanks.') : state}</div>}
        <div className="modal-actions">
          <button type="button" className="btn-secondary" onClick={onClose}>{t('Close')}</button>
          <button type="submit" className="primary" disabled={!text.trim() || state === 'sending'}>{state === 'sending' ? t('Sending…') : t('Send report')}</button>
        </div>
      </form>
    </div>
  );
}

export function Help() {
  const [open, setOpen] = useState(false);
  return (
    <Section id="help" title={t('Help')}>
      <Hint gap>{t('What this device logged. Something wrong? Send a report with it.')}</Hint>
      <button className="btn-secondary" onClick={() => setOpen(true)}>{t('Logs and problem reports')}</button>
      {open && <LogsDialog onClose={() => setOpen(false)} />}
    </Section>
  );
}
