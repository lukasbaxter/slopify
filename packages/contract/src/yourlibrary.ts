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

export const YourLibrary = z
  .object({
    items: z.array(
      z.discriminatedUnion('kind', [
        ...Saved,
        z.object({ kind: z.literal('folder'), folder: LibraryFolder, items: z.array(z.discriminatedUnion('kind', [...Saved])) }),
      ]),
    ),
  })
  .meta({ id: 'YourLibrary' });

const Id = z.string().regex(/^[\w-]{1,64}$/);
const Ref = z.object({ kind: z.enum(['playlist', 'album', 'artist']), id: Id });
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
      'something named twice keeps its first place, and what was in a folder that no longer exists goes where that folder was.',
    body: z.object({
      items: z
        .array(z.union([Ref, z.object({ kind: z.literal('folder'), id: Id, items: z.array(Ref).max(20_000) })]))
        .max(20_000),
    }),
    response: YourLibrary,
  }),
  createLibraryFolder: route({
    id: 'createLibraryFolder',
    method: 'POST',
    path: '/your-library/folders',
    access: 'user',
    changes,
    summary: 'A new, empty folder at the top',
    body: Name,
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
