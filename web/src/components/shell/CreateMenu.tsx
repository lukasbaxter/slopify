// "+": the create menu (a playlist, or a folder to put things in), and
// giving the new thing its name: inline on the desktop, full screen on a phone.
import { type FormEvent, useState } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../../lib/i18n.ts';
import { createFolder, createPlaylist, renameFolder } from '../../state/library.ts';
import { isMobile } from '../../state/ui.ts';
import { ContextMenu } from '../ui/ContextMenu.tsx';
import { Icon, MI } from './libraryIcons.tsx';

/** What is being named: a new playlist, a new folder, or a folder that gets another name. */
export type Naming = { kind: 'playlist' } | { kind: 'folder' } | { kind: 'rename'; id: string; name: string };

export function CreateMenu({ at, onClose, onPick }: { at: { x: number; y: number }; onClose: () => void; onPick: (what: Naming) => void }) {
  const mobile = isMobile.use();
  return (
    <ContextMenu x={at.x} y={at.y} onClose={onClose} items={[
      { label: t('Playlist'), desc: mobile ? undefined : t('Build a playlist with songs'), icon: MI.playlist, onClick: () => onPick({ kind: 'playlist' }) },
      { label: t('Folder'), desc: mobile ? undefined : t('Organize your library'), icon: <Icon name="folder" size={16} />, onClick: () => onPick({ kind: 'folder' }) },
    ]} />
  );
}

function save(what: Naming, name: string) {
  if (what.kind === 'folder') void createFolder(name);
  else if (what.kind === 'rename') { if (name !== what.name) void renameFolder(what.id, name); }
  else void createPlaylist(name);
}
const initial = (what: Naming) => (what.kind === 'rename' ? what.name : '');

/** The name typed in the list itself. */
export function NameForm({ naming, onClose }: { naming: Naming; onClose: () => void }) {
  const [name, setName] = useState(() => initial(naming));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n) return;
    save(naming, n);
    onClose();
  };
  return (
    <form onSubmit={submit} style={{ padding: '4px 8px 10px' }}>
      <input className="newplaylist-input" autoFocus placeholder={naming.kind === 'playlist' ? t('Playlist name') : t('Folder name')} value={name}
        onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && onClose()}
        onBlur={() => { if (naming.kind === 'rename') onClose(); }} />
    </form>
  );
}

/** Phone: a full-screen "Give your playlist a name". */
export function NameSheet({ naming, onClose }: { naming: Naming; onClose: () => void }) {
  const [name, setName] = useState(() => initial(naming));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (n) save(naming, n);
    onClose();
  };
  return createPortal(
    <form className="newpl" onSubmit={submit}>
      <h2>{naming.kind === 'playlist' ? t('Give your playlist a name') : naming.kind === 'folder' ? t('Give your folder a name') : t('Rename folder')}</h2>
      <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={naming.kind === 'playlist' ? t('My playlist #1') : t('My folder')} spellCheck="false"
        onKeyDown={(e) => e.key === 'Escape' && onClose()} />
      <div className="newpl-actions">
        <button type="button" className="newpl-cancel" onClick={onClose}>{t('Cancel')}</button>
        <button type="submit" className="newpl-create" disabled={!name.trim()}>{naming.kind === 'rename' ? t('Save') : t('Create')}</button>
      </div>
    </form>,
    document.body,
  );
}
