// The accounts: roles, removal, temporary passwords, help for someone who
// lost their phone, and invites for new ones.
import type { Role } from '@slopify/contract';
import { type FormEvent, useRef, useState } from 'react';
import { type Answer, call, routes } from '../../api/client.ts';
import { ContextMenu } from '../../components/ui/ContextMenu.tsx';
import { t } from '../../lib/i18n.ts';
import { me } from '../../state/auth.ts';
import { notify } from '../../state/ui.ts';
import { Section, ago, copyText, useLoad, useRun } from '../settings/parts.tsx';

type AdminUser = Answer<typeof routes.listUsers>[number];

/** A temporary password, shown once, until dismissed. */
function TemporaryPassword({ name, password, done }: { name: string; password: string; done: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="admin-reset">
      <input ref={input} className="settings-input" readOnly value={password} aria-label={t('Temporary password for {name}', { name })} onFocus={(e) => e.target.select()} />
      <button type="button" className="btn-secondary" onClick={() => copyText(password, input.current, t('Copied'), t('Select the password and copy it'))}>{t('Copy')}</button>
      <button type="button" className="btn-secondary" onClick={done}>{t('Done')}</button>
      <small>{t('Give this to {name}. They will choose a new password when they sign in.', { name })}</small>
    </div>
  );
}

export function Users({ phone = false }: { phone?: boolean }) {
  const self = me.use();
  const { value: users, reload } = useLoad(() => call(routes.listUsers));
  const { busy, run } = useRun();
  const [invite, setInvite] = useState<string | null>(null);
  const [reset, setReset] = useState<{ id: string; name: string; password: string } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; user: AdminUser } | null>(null);
  const [newName, setNewName] = useState('');
  const [newRole, setNewRole] = useState<Role>('user');
  const inviteInput = useRef<HTMLInputElement>(null);

  const setRole = (u: AdminUser) => void run(t('Could not change role'), async () => {
    await call(routes.setUserRole, { params: { id: u.id }, body: { role: u.role === 'admin' ? 'user' : 'admin' } });
    await reload();
  }, u.role === 'admin' ? t('{name} is a user now', { name: u.name }) : t('{name} is an admin now', { name: u.name }));
  const resetPassword = (u: AdminUser) => {
    if (!window.confirm(t("Reset {name}'s password? They will be signed out everywhere and get a temporary password to sign in with.", { name: u.name }))) return;
    void run(t('Could not reset the password'), async () => {
      const r = await call(routes.resetUserPassword, { params: { id: u.id } });
      setReset({ id: u.id, name: u.name, password: r.temporaryPassword });
    });
  };
  const remove = (u: AdminUser) => {
    if (!window.confirm(t("Remove {name}'s account? Their likes, playlists and history go with it.", { name: u.name }))) return;
    void run(t('Could not remove'), async () => { await call(routes.deleteUser, { params: { id: u.id } }); await reload(); }, t('{name} removed', { name: u.name }));
  };
  const rename = (u: AdminUser) => {
    const typed = window.prompt(t('New name for {name}. It is what they sign in with.', { name: u.name }), u.name)?.trim();
    if (!typed || typed === u.name) return;
    void run(t('Could not change the name'), async () => {
      const changed = await call(routes.renameUser, { params: { id: u.id }, body: { name: typed } });
      if (u.id === self?.id) me.set(await call(routes.me));
      await reload();
      notify(t('{old} is {name} now', { old: u.name, name: changed.name }));
    });
  };
  const setEmail = (u: AdminUser) => {
    const typed = window.prompt(t('Email address for {name}. Leave empty for none. No confirming mail is sent.', { name: u.name }), u.email ?? '');
    if (typed === null) return;
    void run(t('Could not change the email address'), async () => { await call(routes.setUserEmail, { params: { id: u.id }, body: { email: typed.trim() || null } }); await reload(); }, t('Email address saved'));
  };
  const resetTwoStep = (u: AdminUser) => {
    if (!window.confirm(t('Turn off two-step sign-in for {name}? They will be signed out everywhere.', { name: u.name }))) return;
    void run(t('Could not turn off two-step sign-in'), async () => { await call(routes.resetUserTwoStep, { params: { id: u.id } }); await reload(); }, t('Two-step sign-in is off for {name}', { name: u.name }));
  };
  const removePasskeys = (u: AdminUser) => {
    if (!window.confirm(t("Remove all of {name}'s passkeys? They will no longer sign in.", { name: u.name }))) return;
    void run(t('Could not remove the passkeys'), async () => {
      const r = await call(routes.removeUserPasskeys, { params: { id: u.id } });
      notify(r.removed === 1 ? t('1 passkey removed') : t('{n} passkeys removed', { n: r.removed }));
    });
  };
  const create = (e: FormEvent) => {
    e.preventDefault();
    void run(t('Could not add the account'), async () => {
      const r = await call(routes.createUser, { body: { name: newName.trim(), role: newRole } });
      setReset({ id: r.user.id, name: r.user.name, password: r.temporaryPassword });
      setNewName(''); setNewRole('user');
      await reload();
    });
  };
  const makeInvite = () => void run(t('Could not make invite'), async () => {
    const r = await call(routes.createInvite);
    setInvite(`${window.location.origin}/?invite=${encodeURIComponent(r.invite)}`);
  });

  return (
    <Section id="users" title={t('Accounts')} admin>
      {users && (
        <ul className="admin-list">
          {users.map((u) => (
            <li key={u.id}>
              <b>{u.id === self?.id ? t('{name} (you)', { name: u.name }) : u.name}</b>
              <span>
                {u.role === 'admin' ? t('Admin') : t('User')} · {t('last seen {when}', { when: ago(u.lastSeenAt) })}
                {u.email ? ` · ${u.email}` : ''}{u.twoStep ? ` · ${t('two-step')}` : ''}{u.mustChangePassword ? ` · ${t('temporary password')}` : ''}
              </span>
              {u.id !== self?.id && (
                <span className="admin-list-actions">
                  <button type="button" className="btn-secondary" disabled={busy} onClick={() => setRole(u)}>{u.role === 'admin' ? t('Make user') : t('Make admin')}</button>
                  <button type="button" className="btn-secondary" disabled={busy} onClick={() => resetPassword(u)}>{t('Reset password')}</button>
                  <button type="button" className="btn-secondary" disabled={busy} onClick={() => remove(u)}>{t('Remove')}</button>
                  <button type="button" className="task-dots" aria-label={t('More options')} title={t('More options')} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 4, user: u }); }}>
                    <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1.5" /><circle cx="8" cy="8" r="1.5" /><circle cx="13" cy="8" r="1.5" /></svg>
                  </button>
                </span>
              )}
              {reset?.id === u.id && <TemporaryPassword name={u.name} password={reset.password} done={() => setReset(null)} />}
            </li>
          ))}
        </ul>
      )}
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} header={{ title: menu.user.name, sub: menu.user.role === 'admin' ? t('Admin') : t('User') }}
          items={[
            { label: t('Rename…'), onClick: () => rename(menu.user) },
            { label: t('Set email address…'), onClick: () => setEmail(menu.user) },
            menu.user.twoStep && { label: t('Turn off two-step sign-in'), onClick: () => resetTwoStep(menu.user) },
            { label: t('Remove passkeys'), onClick: () => removePasskeys(menu.user) },
          ]} />
      )}
      <form className="settings-actions" onSubmit={create}>
        <input className="settings-input" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={t('Username')} maxLength={64} spellCheck="false" autoCapitalize="none" autoComplete="off" aria-label={t('Username')} />
        <span className="task-sched">
          <select value={newRole} onChange={(e) => setNewRole(e.target.value as Role)} aria-label={t('Role')}>
            <option value="user">{t('User')}</option>
            <option value="admin">{t('Admin')}</option>
          </select>
        </span>
        <button type="submit" className="btn-secondary" disabled={busy || !newName.trim()}>{t('Add account')}</button>
      </form>
      <div className="settings-actions">
        <button type="button" className="primary" disabled={busy} onClick={makeInvite}>{t('New invite link')}</button>
        {invite && (
          <>
            <input ref={inviteInput} className="settings-input" readOnly value={invite} onFocus={(e) => e.target.select()} />
            <button type="button" className="btn-secondary" onClick={() => copyText(invite, inviteInput.current, t('Invite link copied'))}>{t('Copy')}</button>
          </>
        )}
      </div>
      <div className="settings-hint">{t('An invite link lets someone make their own account; it works once and expires in 7 days.')}{phone ? '' : ` ${t('Admins can scan the library, fetch lyrics and manage accounts.')}`}</div>
    </Section>
  );
}
