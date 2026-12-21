import { routes } from '@slopify/contract';
import type { Implement, Services } from '../app.ts';

const OK = { ok: true as const };

export function registerUserDataRoutes(implement: Implement, { likes, playlists, mixer, library }: Services) {
  implement(routes.likedTrackIds, ({ user }) => likes.trackIds(user.id));
  implement(routes.likedTracks, ({ user, query }) => likes.tracks(user.id, query.offset, query.limit));
  implement(routes.likeTrack, ({ user, params, body }) => (likes.add('track', user.id, params.id, body?.at), OK));
  implement(routes.unlikeTrack, ({ user, params }) => (likes.remove('track', user.id, params.id), OK));

  implement(routes.savedAlbums, ({ user }) => likes.albums(user.id));
  implement(routes.saveAlbum, ({ user, params, body }) => (likes.add('album', user.id, params.id, body?.at), OK));
  implement(routes.unsaveAlbum, ({ user, params }) => (likes.remove('album', user.id, params.id), OK));

  implement(routes.followedArtists, ({ user }) => likes.artists(user.id));
  implement(routes.followArtist, ({ user, params, body }) => (likes.add('artist', user.id, params.id, body?.at), OK));
  implement(routes.unfollowArtist, ({ user, params }) => (likes.remove('artist', user.id, params.id), OK));

  implement(routes.playlists, ({ user }) => playlists.list(user.id));
  implement(routes.createPlaylist, ({ user, body }) => playlists.create(user.id, body.name, body.trackIds));
  implement(routes.playlist, ({ user, params }) => playlists.get(user.id, params.id));
  implement(routes.playlistRecommended, ({ user, params, query }) => library.tracks(mixer.forPlaylist(user.id, params.id, query.limit)));
  implement(routes.renamePlaylist, ({ user, params, body }) => playlists.rename(user.id, params.id, body.name));
  implement(routes.deletePlaylist, ({ user, params }) => (playlists.delete(user.id, params.id), OK));
  implement(routes.setPlaylistCover, ({ user, params, body }) => playlists.setCover(user.id, params.id, body));
  implement(routes.addPlaylistItems, ({ user, params, body }) => ({ added: playlists.add(user.id, params.id, body.trackIds) }));
  implement(routes.playlistContains, ({ user, params, body }) => ({ ids: playlists.contains(user.id, params.id, body.trackIds) }));
  implement(routes.removePlaylistItem, ({ user, params }) => (playlists.remove(user.id, params.id, params.itemId), OK));
  implement(routes.movePlaylistItem, ({ user, params, body }) => (playlists.move(user.id, params.id, params.itemId, body.to), OK));
}
