// The plugins: everything the server gets from outside services comes
// through one of them. Each can be switched on or off, has its own settings,
// and may offer buttons ("Send a test message").
import { useState } from 'react';
import { type Answer, call, routes } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { notify } from '../../state/ui.ts';
import { Hint, Section, SettingField, type SettingValue, Toggle, useLoad, useRun } from '../settings/parts.tsx';

type Plugin = Answer<typeof routes.plugins>[number];
type Action = Plugin['actions'][number];

const column = { flexBasis: '100%', display: 'flex', flexDirection: 'column', gap: 10 } as const;

// One of a plugin's buttons. What it asks for first is filled in beside it;
// what the plugin answers is shown under it, in the plugin's own words.
function PluginAction({ plugin, action }: { plugin: Plugin; action: Action }) {
  const { busy, run } = useRun();
  const [values, setValues] = useState<Record<string, SettingValue>>({});
  const [said, setSaid] = useState<{ ok: boolean; message: string } | null>(null);
  const press = () => void run(t('Could not run {name}', { name: action.label }), async () => {
    setSaid(null);
    setSaid(await call(routes.runPluginAction, { params: { id: plugin.id, action: action.id }, body: { values } }));
  });
  return (
    <>
      {action.input.map((s) => (
        <SettingField key={s.key} scope={`plugin-${plugin.id}-${action.id}`} s={{ ...s, value: values[s.key] ?? s.value } as typeof s} onSave={(k, v) => setValues((before) => ({ ...before, [k]: v }))} />
      ))}
      <div className="task-set" style={{ cursor: 'default' }}>
        <span><b>{action.label}</b>{action.help && <small>{action.help}</small>}</span>
        <button type="button" className="btn-secondary" style={{ padding: '6px 12px', fontSize: 13, flex: 'none' }} disabled={busy} onClick={press}>{busy ? t('Running…') : action.label}</button>
      </div>
      {said && <div className={`settings-hint ${said.ok ? 'logs-sent' : 'logs-error'}`} style={{ margin: 0 }}>{said.message}</div>}
    </>
  );
}

export function Plugins() {
  const { value: plugins, setValue, error, reload } = useLoad(() => call(routes.plugins));
  const [open, setOpen] = useState<string | null>(null);
  const took = (out: Plugin) => setValue((all) => (all || []).map((p) => (p.id === out.id ? out : p)));
  const save = (plugin: Plugin, body: { enabled?: boolean; values?: Record<string, SettingValue> }, failed: string) =>
    call(routes.setPlugin, { params: { id: plugin.id }, body }).then(took).catch((e: Error) => { notify(`${failed}: ${e.message}`); void reload(); });
  // A setting shows at once and the answer reconciles, like a task's.
  const onSetting = (plugin: Plugin, key: string, value: SettingValue) => {
    took({ ...plugin, settings: plugin.settings.map((s) => (s.key !== key ? s : s.type === 'secret' ? { ...s, set: value !== '' } : ({ ...s, value } as typeof s))) });
    void save(plugin, { values: { [key]: value } }, t('Could not save that setting'));
  };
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
                {open === p.id && (
                  <div style={column}>
                    <p className="task-pop-desc">{p.description}</p>
                    {p.settings.map((s) => <SettingField key={s.key} s={s} scope={`plugin-${p.id}`} onSave={(k, v) => onSetting(p, k, v)} />)}
                    {p.actions.map((a) => <PluginAction key={a.id} plugin={p} action={a} />)}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
