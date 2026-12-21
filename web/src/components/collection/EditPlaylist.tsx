import { type FormEvent, useEffect, useState } from 'react';
import { artUrl, call, routes } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { loadYourLibrary } from '../../state/library.ts';
import { notify, warn } from '../../state/ui.ts';
import { said } from './useCollection.ts';

export interface EditPlaylistProps {
  playlist: { id: string; name: string; art: string | null };
  onClose: () => void;
  /** The playlist has changed on the server. */
  onSaved: () => void;
}

/** Playlist "Edit details": rename and/or a new cover. */
export function EditPlaylist({ playlist, onClose, onSaved }: EditPlaylistProps) {
  const [name, setName] = useState(playlist.name);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    onClose();
    const next = name.trim();
    try {
      if (next && next !== playlist.name) await call(routes.renamePlaylist, { params: { id: playlist.id }, body: { name: next } });
      if (file) await call(routes.setPlaylistCover, { params: { id: playlist.id }, body: file });
      // The rail, Home's shortcuts and the page's header all show the new name and picture right away.
      await loadYourLibrary();
      onSaved();
      notify(t('Playlist updated'));
    } catch (err) { warn(t('Could not update playlist: {error}', { error: said(err) })); }
  };

  const shown = preview || artUrl(playlist.art, 640);
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <form className="modal editdetails" onSubmit={(e) => void save(e)}>
        <h3>{t('Edit details')}</h3>
        <div className="editdetails-body">
          <label className="editdetails-cover" title={t('Choose photo')}>
            <img src={shown ?? undefined} alt="" style={shown ? undefined : { visibility: 'hidden' }} onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} />
            <span>{t('Choose photo')}</span>
            <input type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) { setFile(f); setPreview(URL.createObjectURL(f)); } }} />
          </label>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('Add a name')} autoFocus spellCheck="false" />
        </div>
        <div className="modal-actions">
          <button type="submit" className="primary" disabled={!name.trim()}>{t('Save')}</button>
        </div>
      </form>
    </div>
  );
}
