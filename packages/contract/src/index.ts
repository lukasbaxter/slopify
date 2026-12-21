// The Slopify API contract: every route and every shape that crosses the
// wire. The server and all clients use this one definition.
import { authRoutes } from './auth.ts';
import { historyRoutes } from './history.ts';
import { libraryRoutes } from './library.ts';
import { listeningRoutes } from './listening.ts';
import { lyricsRoutes } from './lyrics.ts';
import { mixRoutes } from './mixes.ts';
import { offlineRoutes } from './offline.ts';
import { playbackRoutes } from './playback.ts';
import { recoRoutes } from './reco.ts';
import { scrobblingRoutes } from './scrobbling.ts';
import { sessionRoutes } from './session.ts';
import { shareRoutes } from './shares.ts';
import { taskRoutes } from './tasks.ts';
import { pluginRoutes } from './plugins.ts';
import { userDataRoutes } from './userdata.ts';
import { yourLibraryRoutes } from './yourlibrary.ts';
import { serverRoutes, systemRoutes } from './system.ts';

export * from './route.ts';
export * from './common.ts';
export * from './auth.ts';
export * from './history.ts';
export * from './library.ts';
export * from './listening.ts';
export * from './lyrics.ts';
export * from './mixes.ts';
export * from './offline.ts';
export * from './playback.ts';
export * from './reco.ts';
export * from './scrobbling.ts';
export * from './session.ts';
export * from './shares.ts';
export * from './system.ts';
export * from './tasks.ts';
export * from './plugins.ts';
export * from './userdata.ts';
export * from './yourlibrary.ts';

/** Every route the server has. */
export const routes = { ...systemRoutes, ...authRoutes, ...libraryRoutes, ...playbackRoutes, ...userDataRoutes, ...listeningRoutes, ...yourLibraryRoutes, ...taskRoutes, ...pluginRoutes, ...lyricsRoutes, ...sessionRoutes, ...scrobblingRoutes, ...recoRoutes, ...shareRoutes, ...historyRoutes, ...mixRoutes, ...offlineRoutes, ...serverRoutes };
