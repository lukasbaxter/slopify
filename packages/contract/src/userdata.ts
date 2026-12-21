import { z } from 'zod';
import { Ok, Timestamp } from './common.ts';
import { AlbumSummary, ArtistSummary, Track } from './library.ts';
import { route } from './route.ts';

const IdParams = z.object({ id: z.string() });
/** When it happened on the device, for actions made offline and sent later. */
// The body may be left out altogether.
const At = z.object({ at: Timestamp.optional() }).nullish();

export const PlaylistSummary = z
  .object({
    id: z.string(),
    name: z.string(),
    art: z.string().nullable().describe("The owner's picture, else the cover of its first song"),
    trackCount: z.number().int(),
    durationMs: z.number().int(),
    createdAt: Timestamp,
    updatedAt: Timestamp,
  })
  .meta({ id: 'PlaylistSummary' });

export const PlaylistItem = z
  .object({
    id: z.string().describe('The place in the playlist, not the song: a song can be there twice'),
    addedAt: Timestamp,
    track: Track,
  })
  .meta({ id: 'PlaylistItem' });

export const Playlist = PlaylistSummary.extend({ items: z.array(PlaylistItem) }).meta({ id: 'Playlist' });

const TrackIds = z.object({ trackIds: z.array(z.string().max(64)).min(1).max(2000) });

export const userDataRoutes = {
  likedTrackIds: route({
    id: 'getLikedTrackIds',
    method: 'GET',
    path: '/likes/tracks/ids',
    access: 'user',
    summary: 'Every liked song as id -> when it was liked. Small enough to keep in memory.',
    response: z.record(z.string(), Timestamp),
  }),
  likedTracks: route({
    id: 'listLikedTracks',
    method: 'GET',
    path: '/likes/tracks',
    access: 'user',
    summary: 'Liked songs, newest first',
    query: z.object({
      offset: z.coerce.number().int().min(0).default(0),
      limit: z.coerce.number().int().min(1).max(500).default(100),
    }),
    response: z.object({
      items: z.array(z.object({ likedAt: Timestamp, track: Track })),
      total: z.number().int(),
    }),
  }),
  likeTrack: route({ id: 'likeTrack', changes: 'likes', method: 'PUT', path: '/likes/tracks/:id', access: 'user', summary: 'Like a song', params: IdParams, body: At, response: Ok }),
  unlikeTrack: route({ id: 'unlikeTrack', changes: 'likes', method: 'DELETE', path: '/likes/tracks/:id', access: 'user', summary: 'Take a like back', params: IdParams, response: Ok }),

  savedAlbums: route({
    id: 'listSavedAlbums',
    method: 'GET',
    path: '/likes/albums',
    access: 'user',
    summary: 'Albums saved to Your Library, newest first',
    response: z.array(z.object({ savedAt: Timestamp, album: AlbumSummary })),
  }),
  saveAlbum: route({ id: 'saveAlbum', changes: 'likes', method: 'PUT', path: '/likes/albums/:id', access: 'user', summary: 'Save an album to Your Library', params: IdParams, body: At, response: Ok }),
  unsaveAlbum: route({ id: 'unsaveAlbum', changes: 'likes', method: 'DELETE', path: '/likes/albums/:id', access: 'user', summary: 'Remove a saved album', params: IdParams, response: Ok }),

  followedArtists: route({
    id: 'listFollowedArtists',
    method: 'GET',
    path: '/likes/artists',
    access: 'user',
    summary: 'Artists followed, newest first',
    response: z.array(z.object({ followedAt: Timestamp, artist: ArtistSummary })),
  }),
  followArtist: route({ id: 'followArtist', changes: 'likes', method: 'PUT', path: '/likes/artists/:id', access: 'user', summary: 'Follow an artist', params: IdParams, body: At, response: Ok }),
  unfollowArtist: route({ id: 'unfollowArtist', changes: 'likes', method: 'DELETE', path: '/likes/artists/:id', access: 'user', summary: 'Stop following an artist', params: IdParams, response: Ok }),

  playlists: route({
    id: 'listPlaylists',
    method: 'GET',
    path: '/playlists',
    access: 'user',
    summary: 'Your playlists, most recently changed first',
    response: z.array(PlaylistSummary),
  }),
  createPlaylist: route({
    id: 'createPlaylist', changes: 'playlists',
    method: 'POST',
    path: '/playlists',
    access: 'user',
    summary: 'Make a playlist, optionally with songs',
    body: z.object({
      name: z.string().trim().min(1).max(120),
      trackIds: z.array(z.string().max(64)).max(5000).default([]),
    }),
    response: PlaylistSummary,
  }),
  playlist: route({ id: 'getPlaylist', method: 'GET', path: '/playlists/:id', access: 'user', summary: 'One playlist with its songs in order', params: IdParams, response: Playlist }),
  playlistRecommended: route({
    id: 'getPlaylistRecommendations', method: 'GET', path: '/playlists/:id/recommended', access: 'user',
    summary: 'Songs that would go with a playlist of your own and are not in it. Asking again brings others.',
    params: IdParams,
    query: z.object({ limit: z.coerce.number().int().min(1).max(30).default(10) }),
    response: z.array(Track),
  }),
  renamePlaylist: route({
    id: 'renamePlaylist', changes: 'playlists',
    method: 'PATCH',
    path: '/playlists/:id',
    access: 'user',
    summary: 'Rename a playlist',
    params: IdParams,
    body: z.object({ name: z.string().trim().min(1).max(120) }),
    response: PlaylistSummary,
  }),
  deletePlaylist: route({ id: 'deletePlaylist', changes: 'playlists', method: 'DELETE', path: '/playlists/:id', access: 'user', summary: 'Delete a playlist', params: IdParams, response: Ok }),
  setPlaylistCover: route({
    id: 'setPlaylistCover', changes: 'playlists',
    method: 'PUT',
    path: '/playlists/:id/cover',
    access: 'user',
    summary: 'Upload a picture for a playlist. The body is the image itself.',
    params: IdParams,
    consumes: 'image/*',
    response: PlaylistSummary,
  }),
  addPlaylistItems: route({
    id: 'addPlaylistItems', changes: 'playlists',
    method: 'POST',
    path: '/playlists/:id/items',
    access: 'user',
    summary: 'Add songs at the end. Always adds, also songs already there; ids the library does not have are left out.',
    params: IdParams,
    body: TrackIds,
    response: z.object({ added: z.number().int() }),
  }),
  playlistContains: route({
    id: 'playlistContains',
    method: 'POST',
    path: '/playlists/:id/contains',
    access: 'user',
    summary: 'Which of these songs the playlist already has, so a client can ask before adding one twice',
    params: IdParams,
    body: TrackIds,
    response: z.object({ ids: z.array(z.string()) }),
  }),
  removePlaylistItem: route({
    id: 'removePlaylistItem', changes: 'playlists',
    method: 'DELETE',
    path: '/playlists/:id/items/:itemId',
    access: 'user',
    summary: 'Take one place out of a playlist',
    params: z.object({ id: z.string(), itemId: z.string() }),
    response: Ok,
  }),
  movePlaylistItem: route({
    id: 'movePlaylistItem', changes: 'playlists',
    method: 'POST',
    path: '/playlists/:id/items/:itemId/move',
    access: 'user',
    summary: 'Move one place to a new position (0 is the top)',
    params: z.object({ id: z.string(), itemId: z.string() }),
    body: z.object({ to: z.number().int().min(0) }),
    response: Ok,
  }),
};
