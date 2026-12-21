// The right-click (or long-press) menu of a row in the library list.
import type { ChangeEvent } from 'react';
import { call, routes } from '../../api/client.ts';
import { t } from '../../lib/i18n.ts';
import { location, navigate, to } from '../../lib/router.ts';
import { share } from '../../state/actions.ts';
import { type LibraryEntry, deleteFolder, deletePlaylist, removeSavedAlbum, setFolderCover, unfollowArtist } from '../../state/library.ts';
import { intents } from '../../state/session.ts';
import type { MenuEntry } from '../ui/ContextMenu.tsx';
import { MI } from './libraryIcons.tsx';

export type MenuTarget = LibraryEntry | { kind: 'liked' };
type Folder = Extract<LibraryEntry, { kind: 'folder' }>;
type Playable = Exclude<MenuTarget, Folder>;

const sourceOf = (e: Playable) =>
  e.kind === 'liked' ? { kind: e.kind } : { kind: e.kind, id: e.kind === 'playlist' ? e.playlist.id : e.kind === 'album' ? e.album.id : e.artist.id };

export const playEntry = (e: Playable) => void intents.play({ source: sourceOf(e) }).catch(() => {});

const PAGE = 500;
async function likedIds(): Promise<string[]> {
  const ids: string[] = [];
  for (;;) {
    const page = await call(routes.likedTracks, { query: { offset: ids.length, limit: PAGE } });
    ids.push(...page.items.map((i) => i.track.id));
    if (!page.items.length || ids.length >= page.total) return ids;
  }
}
async function trackIds(e: Playable): Promise<string[]> {
  if (e.kind === 'liked') return likedIds();
  if (e.kind === 'album') return (await call(routes.album, { params: { id: e.album.id } })).tracks.map((x) => x.id);
  if (e.kind === 'artist') return (await call(routes.artistTracks, { params: { id: e.artist.id }, query: { limit: PAGE } })).items.map((x) => x.id);
  return (await call(routes.playlist, { params: { id: e.playlist.id } })).items.map((i) => i.track.id);
}
// The queue takes so many songs at a time.
const QUEUE_MAX = 2000;
async function enqueue(e: Playable) {
  try {
    const ids = await trackIds(e);
    for (let at = 0; at < ids.length; at += QUEUE_MAX) await intents.queueAdd(ids.slice(at, at + QUEUE_MAX), 'end');
  } catch { /* nothing was added */ }
}

// A folder's picture is picked from the device: one hidden file input serves them all.
let picker: HTMLInputElement | null = null;
function chooseFolderPhoto(id: string) {
  if (!picker) return;
  picker.dataset.folder = id;
  picker.value = '';
  picker.click();
}
export function FolderPhotoInput() {
  const picked = (ev: ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0], id = ev.target.dataset.folder;
    if (file && id) void setFolderCover(id, file);
  };
  return <input ref={(el) => { picker = el; }} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={picked} />;
}

export interface MenuContext {
  pinned: ReadonlySet<string>;
  togglePin: (id: string) => void;
  renameFolder: (folder: Folder['folder']) => void;
}

export function libraryMenu(e: MenuTarget, { pinned, togglePin, renameFolder }: MenuContext): MenuEntry[] {
  if (e.kind === 'folder') {
    const { id, name } = e.folder;
    return [
      { label: t('Rename'), icon: MI.edit, onClick: () => renameFolder(e.folder) },
      { label: t('Choose photo'), icon: MI.photo, onClick: () => chooseFolderPhoto(id) },
      { label: t('Delete'), icon: MI.trash, danger: true, onClick: () => { if (window.confirm(t('Delete "{name}"?', { name }))) void deleteFolder(id); } },
    ];
  }
  const playing: MenuEntry[] = [
    { label: t('Add to queue'), onClick: () => void enqueue(e) },
    { label: t('Play'), onClick: () => playEntry(e) },
  ];
  if (e.kind === 'liked') return playing;
  if (e.kind === 'album') {
    const { id, title, artist } = e.album;
    return [
      ...playing,
      { sep: true },
      { label: pinned.has(id) ? t('Unpin album') : t('Pin album'), onClick: () => togglePin(id) },
      { label: t('Go to artist'), onClick: () => navigate(to.artist(artist.id)) },
      { label: t('Share'), onClick: () => void share({ path: to.album(id), title, by: artist.name }) },
      { label: t('Remove from Your Library'), onClick: () => void removeSavedAlbum(id) },
    ];
  }
  if (e.kind === 'artist') {
    const { id, name } = e.artist;
    return [
      ...playing,
      { sep: true },
      { label: pinned.has(id) ? t('Unpin artist') : t('Pin artist'), onClick: () => togglePin(id) },
      { label: t('Share'), onClick: () => void share({ path: to.artist(id), title: name }) },
      { label: t('Unfollow'), onClick: () => void unfollowArtist(id) },
    ];
  }
  const { id, name } = e.playlist;
  const remove = async () => {
    if (!window.confirm(t('Delete "{name}"?', { name }))) return;
    // Its page has nothing left to show.
    if (await deletePlaylist(id, name) && location.get().path === to.playlist(id)) navigate(to.home());
  };
  return [
    ...playing,
    { sep: true },
    { label: pinned.has(id) ? t('Unpin playlist') : t('Pin playlist'), onClick: () => togglePin(id) },
    { label: t('Edit details'), onClick: () => navigate(`${to.playlist(id)}?edit=1`) },
    { label: t('Delete'), icon: MI.trash, danger: true, onClick: () => void remove() },
  ];
}
