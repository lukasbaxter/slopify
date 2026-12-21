import { routes } from '@slopify/contract';
import type { Implement, Services } from '../app.ts';

export function registerYourLibraryRoutes(implement: Implement, { yourLibrary }: Services) {
  implement(routes.yourLibrary, ({ user }) => yourLibrary.get(user.id));
  implement(routes.arrangeYourLibrary, ({ user, body }) => yourLibrary.arrange(user.id, body.items));
  implement(routes.createLibraryFolder, ({ user, body }) => yourLibrary.createFolder(user.id, body.name, body.parent));
  implement(routes.renameLibraryFolder, ({ user, params, body }) => yourLibrary.renameFolder(user.id, params.id, body.name));
  implement(routes.setLibraryFolderCover, ({ user, params, body }) => yourLibrary.setFolderCover(user.id, params.id, body));
  implement(routes.deleteLibraryFolder, ({ user, params }) => (yourLibrary.deleteFolder(user.id, params.id), { ok: true as const }));
}
