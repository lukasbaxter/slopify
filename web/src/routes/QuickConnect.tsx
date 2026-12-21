// Quick Connect: letting a new device in by the six digits it shows.
import { type FormEvent, useState } from 'react';
import { type Answer, call, routes } from '../api/client.ts';
import { t } from '../lib/i18n.ts';
import { isMobile } from '../state/ui.ts';
import { kindName } from './settings/Devices.tsx';
import { Field, Hint, Section, useRun } from './settings/parts.tsx';
import '../styles/dashboard.css';

export function QuickConnect() {
  const mobile = isMobile.use();
  const { busy, run } = useRun();
  const [code, setCode] = useState('');
  const [found, setFound] = useState<(Answer<typeof routes.lookQuickConnect> & { code: string }) | null>(null);
  const digits = code.replace(/\D/g, '');
  const look = (e: FormEvent) => {
    e.preventDefault();
    void run(t('Could not find that code'), async () => setFound({ ...(await call(routes.lookQuickConnect, { params: { code: digits } })), code: digits }));
  };
  const approve = () => void run(t('Could not let it in'), async () => {
    if (!found) return;
    await call(routes.approveQuickConnect, { params: { code: found.code } });
    setFound(null); setCode('');
  }, t('{name} is signed in', { name: found?.device || t('The device') }));
  return (
    <div className={`content ${mobile ? 'settings-phone' : ''}`}>
      <div className="pad settings quick-connect">
        <h1 className="greeting">{t('Quick Connect')}</h1>
        <Section id="quick-connect">
          <Hint gap>{t('A TV or another device shows six digits when it asks to be let in. Type them here to sign it in to your account, no password needed there.')}</Hint>
          {found ? (
            <>
              <Hint gap>{t('{device} ({kind}), calling from {address}. Let it in?', { device: found.device || t('A device'), kind: kindName(found.kind), address: found.address })}</Hint>
              <div className="settings-actions">
                <button type="button" className="primary" disabled={busy} onClick={approve}>{t('Let it in')}</button>
                <button type="button" className="btn-secondary" onClick={() => setFound(null)}>{t('Cancel')}</button>
              </div>
            </>
          ) : (
            <form className="lb-form" onSubmit={look}>
              <Field label={t('Code')}>
                <input className="settings-input" value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" maxLength={12} placeholder="000000" spellCheck="false" autoComplete="off" autoFocus />
              </Field>
              <div className="settings-actions">
                <button type="submit" className="primary" disabled={busy || digits.length < 6}>{t('Continue')}</button>
              </div>
            </form>
          )}
        </Section>
      </div>
    </div>
  );
}
