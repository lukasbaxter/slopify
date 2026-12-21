// Moving a listening history in and out: upload ListenBrainz or Koito export
// files, take the whole history out as a file, or delete it.
// Safe to run again with a newer export: nothing is added twice.
import { useRef, useState } from 'react';
import { address, routes } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { type ImportResult, importFile, refreshHistory, resetHistory } from '../../state/history.ts';
import { mediaTicket } from '../../state/session.ts';
import { notify } from '../../state/ui.ts';
import { boldParts, fmtN } from './format.ts';
import { Section } from './Section.tsx';

type Format = 'listenbrainz' | 'listenbrainz-zip' | 'koito';
const FORMATS: [format: Format, label: string][] = [
  ['listenbrainz', 'ListenBrainz (.jsonl)'],
  ['listenbrainz-zip', 'ListenBrainz (.zip)'],
  ['koito', 'Koito (.json)'],
];

const rich = (s: string) => boldParts(s).map(([text, bold], i) => (bold ? <b key={i}>{text}</b> : text));
const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function ImportBox() {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null); // step text
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (files: File[]) => {
    if (!files.length) return;
    setError(null); setResult(null);
    const sum: ImportResult = { records: 0, imported: 0, unmatched: 0, duplicates: 0, invalid: 0 };
    try {
      for (const [i, f] of files.entries()) {
        setBusy(files.length > 1 ? t('Uploading {name} ({i} of {n})', { name: f.name, i: i + 1, n: files.length }) : t('Uploading {name}', { name: f.name }));
        const r = await importFile(f);
        for (const k of Object.keys(sum) as (keyof ImportResult)[]) sum[k] += r[k];
      }
      setResult(sum);
    } catch (e) {
      setError(said(e));
    } finally {
      setBusy(null);
      if (input.current) input.current.value = '';
      refreshHistory();
    }
  };

  // The file comes from an address the browser opens itself, so it carries a ticket, not the sign-in header.
  const download = async (format: Format) => {
    try {
      const a = document.createElement('a');
      a.href = address(routes.exportHistory, { query: { format, t: await mediaTicket() } });
      a.download = '';
      a.click();
    } catch (e) {
      notify(said(e));
    }
  };

  const reset = async () => {
    if (!window.confirm(t('Delete your whole listening history? This cannot be undone.'))) return;
    try {
      await resetHistory();
      setResult(null);
      notify(t('Listening history deleted'));
      refreshHistory();
    } catch (e) {
      notify(said(e));
    }
  };

  return (
    <Section title={t('Import and export')} description={t('Move your listening history in and out')}>
      <div className="spimport">
        <div className="settings-hint" style={{ marginBottom: 12 }}>
          {t('Brings a listening history in from a ListenBrainz export (the zip, or a .jsonl file of listens) or a Koito export (JSON).')}{' '}
          {t('Listens of songs that are not in the library are kept aside and become plays when the song arrives.')}{' '}
          {t('Importing the same file twice adds nothing.')}
        </div>
        <input ref={input} type="file" accept=".zip,.jsonl,.json,application/zip,application/json" multiple hidden onChange={(e) => void run([...(e.target.files ?? [])])} />
        <div className="settings-actions">
          <button type="button" className="primary" disabled={!!busy} onClick={() => input.current?.click()}>{busy ? t('Importing…') : t('Choose files')}</button>
          {busy && <span className="settings-hint" style={{ margin: 0 }}>{busy}</span>}
        </div>
        {error && <p className="genpl-error" style={{ marginTop: 12 }}>{error}</p>}
        {result && (
          <div className="spimport-result">
            <ul>
              <li>{rich(t('<b>{added}</b> listens added ({total} in the file)', { added: fmtN(result.imported), total: fmtN(result.records) }))}</li>
              {result.unmatched > 0 && <li>{t('{n} of them are for songs not in the library', { n: fmtN(result.unmatched) })}</li>}
              {result.duplicates > 0 && <li>{t('{n} were already there', { n: fmtN(result.duplicates) })}</li>}
              {result.invalid > 0 && <li>{t('{n} could not be read', { n: fmtN(result.invalid) })}</li>}
            </ul>
          </div>
        )}
        <div className="settings-hint" style={{ marginTop: 24 }}>{t('Export the whole listening history as a file, unmatched listens included.')}</div>
        <div className="settings-actions" style={{ flexWrap: 'wrap' }}>
          {FORMATS.map(([format, label]) => <button key={format} type="button" className="btn-secondary" onClick={() => void download(format)}>{label}</button>)}
        </div>
        <div className="settings-actions">
          <button type="button" className="btn-secondary" disabled={!!busy} onClick={() => void reset()}>{t('Delete listening history')}</button>
        </div>
      </div>
    </Section>
  );
}
