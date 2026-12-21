import { z } from 'zod';
import { Ok, Timestamp } from './common.ts';
import { AlbumSummary, ArtistSummary } from './library.ts';
import { route } from './route.ts';
import { PlaylistSummary } from './userdata.ts';

const Saved = [
  z.object({ kind: z.literal('playlist'), playlist: PlaylistSummary }),
  z.object({ kind: z.literal('album'), album: AlbumSummary, savedAt: Timestamp }),
  z.object({ kind: z.literal('artist'), artist: ArtistSummary, followedAt: Timestamp }),
] as const;

export const LibraryFolder = z
  .object({ id: z.string(), name: z.string(), art: z.string().nullable() })
  .meta({ id: 'LibraryFolder' });

type SavedEntry = z.infer<(typeof Saved)[number]>;
export type LibraryEntry = SavedEntry | { kind: 'folder'; folder: z.infer<typeof LibraryFolder>; items: LibraryEntry[] };

/** How deep folders go: a folder at the top is level 1. */
export const LIBRARY_FOLDER_DEPTH = 5;

// Folders hold folders, five levels down. Written out level by level, so
// that the description of the API says exactly how deep it goes.
let entry: z.ZodType<LibraryEntry> = z.discriminatedUnion('kind', [...Saved]);
for (let level = LIBRARY_FOLDER_DEPTH; level >= 1; level--) {
  entry = z.union([...Saved, z.object({ kind: z.literal('folder'), folder: LibraryFolder, items: z.array(entry) })]) as z.ZodType<LibraryEntry>;
}

export const YourLibrary = z.object({ items: z.array(entry) }).meta({ id: 'YourLibrary' });

const Id = z.string().regex(/^[\w-]{1,64}$/);
const Ref = z.object({ kind: z.enum(['playlist', 'album', 'artist']), id: Id });
type Placed = z.infer<typeof Ref> | { kind: 'folder'; id: string; items: Placed[] };
// One level more than folders go, so that an arrangement that is too deep is taken and put right, not refused.
let placed: z.ZodType<Placed> = Ref;
for (let level = LIBRARY_FOLDER_DEPTH + 1; level >= 1; level--) {
  placed = z.union([Ref, z.object({ kind: z.literal('folder'), id: Id, items: z.array(placed).max(20_000) })]) as z.ZodType<Placed>;
}
const FolderParams = z.object({ id: z.string() });
const Name = z.object({ name: z.string().trim().min(1).max(120) });
const changes = 'your-library';

export const yourLibraryRoutes = {
  yourLibrary: route({
    id: 'getYourLibrary',
    method: 'GET',
    path: '/your-library',
    access: 'user',
    summary: 'Your playlists, saved albums and followed artists, in your own order and folders',
    response: YourLibrary,
  }),
  arrangeYourLibrary: route({
    id: 'arrangeYourLibrary',
    method: 'PUT',
    path: '/your-library/order',
    access: 'user',
    changes,
    summary:
      'The whole arrangement at once, as it is after a drag. What does not fit is put right, not refused: ' +
      'something named twice keeps its first place, what was in a folder that no longer exists goes where that folder was, ' +
      'and a folder more than five levels deep moves to the top. A folder can hold folders.',
    body: z.object({
      items: z.array(placed).max(20_000),
    }),
    response: YourLibrary,
  }),
  createLibraryFolder: route({
    id: 'createLibraryFolder',
    method: 'POST',
    path: '/your-library/folders',
    access: 'user',
    changes,
    summary: 'A new, empty folder: at the top, or first in the folder named as `parent` (folders go five levels deep)',
    body: Name.extend({ parent: Id.optional() }),
    response: LibraryFolder,
  }),
  renameLibraryFolder: route({
    id: 'renameLibraryFolder',
    method: 'PATCH',
    path: '/your-library/folders/:id',
    access: 'user',
    changes,
    summary: 'Rename a folder',
    params: FolderParams,
    body: Name,
    response: LibraryFolder,
  }),
  setLibraryFolderCover: route({
    id: 'setLibraryFolderCover',
    method: 'PUT',
    path: '/your-library/folders/:id/cover',
    access: 'user',
    changes,
    summary: 'Upload a picture for a folder. The body is the image itself.',
    params: FolderParams,
    consumes: 'image/*',
    response: LibraryFolder,
  }),
  deleteLibraryFolder: route({
    id: 'deleteLibraryFolder',
    method: 'DELETE',
    path: '/your-library/folders/:id',
    access: 'user',
    changes,
    summary: 'Delete a folder. What it held goes back where the folder was; nothing in it is removed.',
    params: FolderParams,
    response: Ok,
  }),
};
