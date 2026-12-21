// The server's recurring chores: when each runs, how it last went, its own
// settings, and a button to start it now. Above them, the library scan.
import type { Schedule } from '@slopify/contract';
import { type CSSProperties, type ReactElement, useEffect, useRef, useState } from 'react';
import { type Answer, call, routes } from '../../api/client.ts';
import { N_, t } from '../../lib/i18n.ts';
import { notify } from '../../state/ui.ts';
import { Section, SettingField, type SettingValue, ago, fmtN, useLoad, useRun } from '../settings/parts.tsx';

type Task = Answer<typeof routes.tasks>[number];

// One small stroke icon per chore, sitting in a circle; the circle turns
// the accent color while the task runs.
const stroke = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
const TASK_ICONS: Record<string, ReactElement> = {
  scan: <svg {...stroke}><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>,
  enrich: <svg {...stroke}><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-4.5-4.5L5 22" /></svg>,
  heads: <svg {...stroke}><path d="M13 2 3 14h7l-1 8 10-12h-7l1-8z" /></svg>,
  discovery: <svg {...stroke}><circle cx="12" cy="12" r="9" /><path d="m15.5 8.5-2 5-5 2 2-5 5-2z" /></svg>,
  backlog: <svg {...stroke}><path d="m12 2 9 5-9 5-9-5 9-5z" /><path d="m3 12 9 5 9-5" /><path d="m3 17 9 5 9-5" /></svg>,
  flac: <svg {...stroke}><path d="M3 9v6" /><path d="M7 6v12" /><path d="M11 10v4" /><path d="M18 19V7" /><path d="m14.5 10.5 3.5-3.5 3.5 3.5" /></svg>,
  brain: <svg {...stroke}><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" /></svg>,
  lyricsync: <svg {...stroke}><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /><path d="M8 9h8" /><path d="M8 13h5" /></svg>,
};
const DAYS = [N_('Sunday'), N_('Monday'), N_('Tuesday'), N_('Wednesday'), N_('Thursday'), N_('Friday'), N_('Saturday')];
const HOURS: [number, string][] = [[0.25, N_('15 min')], [0.5, N_('30 min')], [1, N_('hour')], [2, N_('2 h')], [3, N_('3 h')], [6, N_('6 h')], [12, N_('12 h')], [24, N_('24 h')]];

// The ⋯ menu on a task row: what the task does and its own settings.
function TaskMenu({ task, onSettings }: { task: Task; onSettings: (task: Task, values: Record<string, SettingValue>) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [open]);
  return (
    <span className="task-menu" ref={ref}>
      <button type="button" className="task-dots" aria-label={t('{name} settings', { name: task.name })} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1.5" /><circle cx="8" cy="8" r="1.5" /><circle cx="13" cy="8" r="1.5" /></svg>
      </button>
      {open && (
        <div className="task-pop" role="dialog" aria-label={t('{name} settings', { name: task.name })}>
          <p className="task-pop-desc">{task.description}</p>
          {task.settings.map((s) => <SettingField key={s.key} s={s} scope={`task-${task.id}`} onSave={(k, v) => onSettings(task, { [k]: v })} />)}
          {!task.settings.length && <p className="task-pop-desc">{t('Nothing to adjust for this one.')}</p>}
        </div>
      )}
    </span>
  );
}

// The schedule, editable in place: every N hours, daily or weekly at a
// time, on file change (tasks that watch a folder), or off.
function TaskSchedule({ task, onChange }: { task: Task; onChange: (schedule: Schedule) => void }) {
  const s = task.schedule;
  // The time input is committed when editing finishes (blur / Enter), not on
  // every segment keystroke -- typing 04:30 must not PUT three times.
  const [atDraft, setAtDraft] = useState<string | null>(null);
  const commitAt = () => { if ((s.mode === 'daily' || s.mode === 'weekly') && atDraft && atDraft !== s.at) onChange({ ...s, at: atDraft }); setAtDraft(null); };
  return (
    <span className="task-sched">
      <select value={s.mode} aria-label={t('{name} schedule', { name: task.name })} onChange={(e) => {
        const m = e.target.value;
        onChange(m === 'interval' ? { mode: 'interval', hours: 6 } : m === 'daily' ? { mode: 'daily', at: '04:00' } : m === 'weekly' ? { mode: 'weekly', day: 0, at: '04:00' } : m === 'watch' ? { mode: 'watch' } : { mode: 'off' });
      }}>
        <option value="interval">{t('Every…')}</option>
        <option value="daily">{t('Daily at…')}</option>
        <option value="weekly">{t('Weekly…')}</option>
        {task.canWatch && <option value="watch">{t('On file change')}</option>}
        <option value="off">{t('Off')}</option>
      </select>
      {s.mode === 'interval' && (
        <select value={s.hours} aria-label={t('interval')} onChange={(e) => onChange({ mode: 'interval', hours: Number(e.target.value) })}>
          {HOURS.map(([h, label]) => <option key={h} value={h}>{t(label)}</option>)}
          {!HOURS.some(([h]) => h === s.hours) && <option value={s.hours}>{t('{n} h', { n: s.hours })}</option>}
        </select>
      )}
      {s.mode === 'weekly' && (
        <select value={s.day} aria-label={t('day')} onChange={(e) => onChange({ ...s, day: Number(e.target.value) })}>
          {DAYS.map((d, i) => <option key={d} value={i}>{t(d)}</option>)}
        </select>
      )}
      {(s.mode === 'daily' || s.mode === 'weekly') && (
        <input type="time" value={atDraft ?? s.at} aria-label={t('time')}
          onChange={(e) => setAtDraft(e.target.value)} onBlur={commitAt}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
      )}
    </span>
  );
}

const meta = (task: Task) => {
  if (task.running) return `${task.running.step}${task.running.progress != null ? ` · ${Math.round(task.running.progress * 100)}%` : ''}`;
  if (task.info) return task.info;
  const last = task.lastRun;
  return last ? `${last.ok ? '' : `${t('failed')} · `}${ago(last.startedAt)}${last.summary ? ` · ${last.summary}` : ''}` : t('never run');
};

function Library() {
  const { value: scan, setValue, error } = useLoad(() => call(routes.scanStatus), 5000);
  const { busy, run } = useRun();
  const last = scan?.last;
  return (
    <Section id="library" title={t('Library')} admin>
      {error && <div className="settings-hint">{t('Could not reach the server: {error}', { error })}</div>}
      {scan && (
        <div className="admin-stats">
          <div className="admin-stat">
            <span>{t('Last scan')}</span>
            <b>
              {scan.running ? t('running ({files} files, {added} new)', { files: fmtN(scan.filesSeen), added: fmtN(last?.added) })
                : last ? `${ago(last.finishedAt || last.startedAt)} · ${t('{files} files, {added} added, {changed} changed, {removed} removed', { files: fmtN(last.files), added: fmtN(last.added), changed: fmtN(last.changed), removed: fmtN(last.removed) })}${last.note ? ` · ${last.note}` : ''}`
                : t('never')}
            </b>
          </div>
        </div>
      )}
      <div className="settings-actions">
        <button type="button" className="primary" disabled={busy || !!scan?.running} onClick={() => void run(t('Could not scan'), async () => setValue(await call(routes.startScan, { body: null })), t('Scan started'))}>{scan?.running ? t('Scanning…') : t('Scan library now')}</button>
      </div>
    </Section>
  );
}

function Tasks() {
  const { busy, run } = useRun();
  const [tasks, setTasks] = useState<Task[] | null>(null);
  // Every accepted change bumps the seq; a poll that left before the change
  // is stale and must not revert what was just saved.
  const seq = useRef(0);
  const load = () => { const at = seq.current; return call(routes.tasks).then((r) => { if (at === seq.current) setTasks(r); }).catch(() => {}); };
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 5000);
    return () => { seq.current += 1; clearInterval(timer); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const took = (out: Task) => { seq.current += 1; setTasks((ts) => (ts || []).map((x) => (x.id === out.id ? out : x))); };
  // A change shows at once and the answer (the task as the server now has
  // it) reconciles; an error rolls back to the server's list.
  const change = (task: Task, shown: Task, save: () => Promise<Task>, failed: string) => {
    took(shown);
    save().then(took).catch((e: Error) => { notify(t(failed, { error: e.message })); seq.current += 1; void load(); });
  };
  const onSchedule = (task: Task, schedule: Schedule) =>
    change(task, { ...task, schedule }, () => call(routes.setTaskSchedule, { params: { id: task.id }, body: { schedule } }), N_('Could not change the schedule: {error}'));
  const onSettings = (task: Task, values: Record<string, SettingValue>) => {
    const plain = Object.fromEntries(Object.entries(values).filter((kv): kv is [string, string | number | boolean] => !Array.isArray(kv[1])));
    change(task, { ...task, settings: task.settings.map((s) => (s.key in plain ? ({ ...s, value: plain[s.key] } as typeof s) : s)) },
      () => call(routes.setTaskSettings, { params: { id: task.id }, body: { values: plain } }), N_('Could not save that setting: {error}'));
  };
  if (!tasks) return null;
  return (
    <Section id="tasks" title={t('Tasks')} admin>
      <ul className="admin-list task-list">
        {tasks.map((task) => (
          <li key={task.id} className={`task-row ${task.running ? 'running' : ''}`} title={task.description}>
            <span className="task-ico" aria-hidden="true">{TASK_ICONS[task.id] || TASK_ICONS.scan}</span>
            <b className="task-name">{task.name}</b>
            <span className="task-meta" title={task.info || task.lastRun?.summary || undefined}>{meta(task)}</span>
            <TaskSchedule task={task} onChange={(schedule) => onSchedule(task, schedule)} />
            <button type="button" className="btn-secondary task-run" disabled={busy || !!task.running}
              onClick={() => void run(t('Could not run {name}', { name: task.name }), async () => took(await call(routes.runTask, { params: { id: task.id } })), t('{name} started', { name: task.name }))}>{task.running ? t('Running…') : t('Run now')}</button>
            <TaskMenu task={task} onSettings={onSettings} />
            {task.running && <span className="task-bar" style={{ '--p': task.running.progress != null ? Math.max(0.02, task.running.progress) : 0 } as CSSProperties} data-indeterminate={task.running.progress == null ? '' : undefined} aria-hidden="true" />}
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** The Library tab: the scan, then the chores. */
export function LibraryTab() {
  return (
    <>
      <Library />
      <Tasks />
    </>
  );
}
