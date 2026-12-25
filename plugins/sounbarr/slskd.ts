// slskd's API, as far as Sounbarr needs it (its own page: <slskd>/swagger).
import type { Host } from '../../server/src/plugins/api.ts';
import { ask, pause, trimmed } from './http.ts';

/** `length` is in seconds, `bitRate` in kbit/s; peers do not always say. */
export interface PeerFile { filename: string; size: number; length?: number; bitRate?: number; isLocked?: boolean }
export interface PeerAnswer { username: string; hasFreeUploadSlot: boolean; queueLength: number; uploadSpeed: number; files: PeerFile[] }
export interface Transfer { id: string; filename: string; state: string; size: number; bytesTransferred: number; nextAttemptAt?: string | null }

export type Slskd = ReturnType<typeof slskd>;

export function slskd(host: Host) {
  const base = trimmed(host.setting('slskdUrl'));
  const key = host.setting('slskdKey').trim();
  const api = <T>(method: string, path: string, body?: unknown) => ask<T>(host, 'slskd', base, `/api/v0${path}`, key, { method, body });
  return {
    ready: Boolean(base && key),
    async state() {
      const s = await api<{ version: { current: string }; server: { isLoggedIn: boolean; username?: string }; shares?: { files?: number } }>('GET', '/application');
      return { version: s.version.current, loggedIn: s.server.isLoggedIn, username: s.server.username ?? '', shared: s.shares?.files ?? null };
    },
    /** Whether the key may do more than look: slskd is asked to remove a search that is not there. */
    async mayWrite() {
      await api('DELETE', '/searches/00000000-0000-4000-8000-000000000000').catch((err: Error & { status?: number }) => {
        if (err.status !== 404) throw err;
      });
    },
    /** Searches Soulseek, and waits for the answers: a quarter of a minute after the last one came, a minute and a half at most. */
    async search(words: string): Promise<PeerAnswer[]> {
      const { id } = await api<{ id: string }>('POST', '/searches', { searchText: words, searchTimeout: 15_000, filterResponses: true, minimumResponseFileCount: 1 });
      try {
        for (let waited = 0; waited < 90; waited += 2) {
          await pause(2000);
          if ((await api<{ isComplete: boolean }>('GET', `/searches/${id}`)).isComplete) break;
        }
        return await api<PeerAnswer[]>('GET', `/searches/${id}/responses`);
      } finally {
        await api('DELETE', `/searches/${id}`).catch(() => undefined);
      }
    },
    /** Asks a peer for files, into a folder under slskd's download folder. Returns the batch's id. Throws when any was refused. */
    async download(username: string, files: PeerFile[], destination: string): Promise<string> {
      const got = await api<{ batch: { id: string; transfers?: Transfer[] }; failures?: { message: string }[] }>('POST', '/transfers/downloads/batches', {
        username, files: files.map((f) => ({ filename: f.filename, size: f.size })), options: { destination },
      });
      if (got.failures?.length) {
        await this.cancel(username, got.batch.transfers ?? []);
        throw Object.assign(new Error(got.failures[0]!.message || 'the peer refused'), { refused: true });
      }
      return got.batch.id;
    },
    batch: async (id: string): Promise<Transfer[]> => (await api<{ transfers?: Transfer[] }>('GET', `/transfers/downloads/batches/${id}`)).transfers ?? [],
    async cancel(username: string, transfers: Transfer[]) {
      for (const t of transfers) {
        if (!t.state.startsWith('Completed')) await api('DELETE', `/transfers/downloads/${encodeURIComponent(username)}/${t.id}`).catch(() => undefined);
      }
    },
  };
}
