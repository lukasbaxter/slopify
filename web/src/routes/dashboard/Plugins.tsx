// The plugins: everything the server gets from outside services comes
// through one of them. Each can be switched on or off, has its own settings,
// and may offer buttons ("Send a test message").
import { useState } from 'react';
import { type Answer, call, routes } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { warn } from '../../state/ui.ts';
import { Hint, Section, SettingField, type SettingValue, Toggle, useLoad, useRun } from '../settings/parts.tsx';

type Plugin = Answer<typeof routes.plugins>[number];
type Action = Plugin['actions'][number];

const column = { flexBasis: '100%', display: 'flex', flexDirection: 'column', gap: 10 } as const;

// One of a plugin's buttons. What it asks for first is filled in beside it;
// what the plugin answers is shown under it, in the plugin's own words.
function PluginAction({ plugin, action, unsaved }: { plugin: Plugin; action: Action; unsaved: boolean }) {
  const { busy, run } = useRun();
  const [values, setValues] = useState<Record<string, SettingValue>>({});
  const [said, setSaid] = useState<{ ok: boolean; message: string } | null>(null);
  const press = () => void run(t('Could not run {name}', { name: action.label }), async () => {
    setSaid(null);
    setSaid(await call(routes.runPluginAction, { params: { id: plugin.id, action: action.id }, body: { values } }));
  });
  const wait = unsaved ? t('Save the settings first') : !plugin.enabled && !action.whileOff ? t('Switch the plugin on first') : null;
  return (
    <>
      {action.input.length > 0 && <span><b>{action.label}</b>{action.help && <small style={{ display: 'block', color: 'var(--fg-dim)' }}>{action.help}</small>}</span>}
      {action.input.map((s) => (
        <SettingField key={s.key} live scope={`plugin-${plugin.id}-${action.id}`} s={{ ...s, value: values[s.key] ?? s.value } as typeof s} onSave={(k, v) => setValues((before) => ({ ...before, [k]: v }))} />
      ))}
      <div className="task-set" style={{ cursor: 'default' }}>
        <span>{action.input.length === 0 && <><b>{action.label}</b>{action.help && <small>{action.help}</small>}</>}{wait && <small>{wait}</small>}</span>
        <button type="button" className="btn-secondary" style={{ padding: '6px 12px', fontSize: 13, flex: 'none' }} disabled={busy || wait !== null} onClick={press}>{busy ? t('Running…') : action.label}</button>
      </div>
      {said && (
        <div className="settings-hint" style={{ margin: 0 }}>
          {said.message.split('\n').map((line, i) => (
            // A list of checks marks each line itself; else the whole answer is good or bad.
            <div key={i} className={/^[✓!]/.test(line) ? 'logs-sent' : line.startsWith('✗') || !said.ok ? 'logs-error' : 'logs-sent'}>{line}</div>
          ))}
        </div>
      )}
    </>
  );
}

// A plugin's own settings. Nothing is sent until Save is pressed, and the
// button says which of the two it is: something to save, or all saved.
function PluginSettings({ plugin, took }: { plugin: Plugin; took: (out: Plugin) => void }) {
  const { busy, run } = useRun();
  const [draft, setDraft] = useState<Record<string, SettingValue>>({});
  const [round, setRound] = useState(0);
  const unsaved = Object.keys(draft).length > 0;
  const change = (s: Plugin['settings'][number], value: SettingValue) => setDraft((before) => {
    const next = { ...before, [s.key]: value };
    // Back to what is saved: nothing to save for it.
    if (s.type !== 'secret' && JSON.stringify(value) === JSON.stringify(s.value)) delete next[s.key];
    return next;
  });
  const save = () => void run(t('Could not save'), async () => {
    took(await call(routes.setPlugin, { params: { id: plugin.id }, body: { values: draft } }));
    setDraft({});
    setRound((n) => n + 1);
  }, t('Saved'));
  const discard = () => { setDraft({}); setRound((n) => n + 1); };
  return (
    <div style={column}>
      <p className="task-pop-desc">{plugin.description}</p>
      {plugin.settings.map((s) => (
        <SettingField key={`${s.key}-${round}`} live scope={`plugin-${plugin.id}`} onSave={(_, v) => change(s, v)}
          s={(s.type === 'secret' || !(s.key in draft) ? s : { ...s, value: draft[s.key] }) as typeof s} />
      ))}
      {plugin.settings.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button type="button" className="primary" disabled={busy || !unsaved} onClick={save}>{busy ? t('Saving…') : unsaved ? t('Save') : t('Saved')}</button>
          {unsaved && <button type="button" className="btn-secondary" disabled={busy} onClick={discard}>{t('Discard changes')}</button>}
          {unsaved && <small style={{ color: 'var(--fg-dim)' }}>{t('Not saved yet')}</small>}
        </div>
      )}
      {plugin.actions.map((a) => <PluginAction key={a.id} plugin={plugin} action={a} unsaved={unsaved} />)}
    </div>
  );
}

export function Plugins() {
  const { value: plugins, setValue, error, reload } = useLoad(() => call(routes.plugins));
  const [open, setOpen] = useState<string | null>(null);
  const took = (out: Plugin) => setValue((all) => (all || []).map((p) => (p.id === out.id ? out : p)));
  const save = (plugin: Plugin, body: { enabled?: boolean; values?: Record<string, SettingValue> }, failed: string) =>
    call(routes.setPlugin, { params: { id: plugin.id }, body }).then(took).catch((e: Error) => { warn(`${failed}: ${e.message}`); void reload(); });
  return (
    <Section id="plugins" title={t('Plugins')} admin>
      <Hint gap>{t('Everything the server gets from outside (lyrics, covers, artist pictures, mail) comes through a plugin. A plugin that is off is never asked.')}</Hint>
      {error && <Hint>{t('Could not reach the server: {error}', { error })}</Hint>}
      {plugins && !plugins.length && <Hint>{t('This server has no plugins.')}</Hint>}
      {!!plugins?.length && (
        <ul className="admin-list">
          {plugins.map((p) => {
            const more = p.settings.length + p.actions.length > 0;
            return (
              <li key={p.id} title={p.description}>
                <b>{p.name}</b>
                <span>{p.version}{p.builtIn ? '' : ` · ${t('added')}`}{p.enabled && p.provides.length ? ` · ${p.provides.join(', ')}` : ''}</span>
                <span className="admin-list-actions" style={{ alignItems: 'center' }}>
                  {more && <button type="button" className="btn-secondary" aria-expanded={open === p.id} onClick={() => setOpen(open === p.id ? null : p.id)}>{open === p.id ? t('Close') : t('Settings')}</button>}
                  <Toggle checked={p.enabled} label={p.enabled ? t('Switch {name} off', { name: p.name }) : t('Switch {name} on', { name: p.name })}
                    onChange={(enabled) => { took({ ...p, enabled }); void save(p, { enabled }, enabled ? t('Could not switch it on') : t('Could not switch it off')); }} />
                </span>
                {p.error && <div className="settings-hint logs-error" style={{ flexBasis: '100%', margin: 0 }}>{t('Could not start: {error}', { error: p.error })}</div>}
                {open === p.id && <PluginSettings plugin={p} took={took} />}
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
