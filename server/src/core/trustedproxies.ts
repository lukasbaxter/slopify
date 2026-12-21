// Which reverse proxies the server believes, changeable while it runs. What
// the admin saved in the dashboard wins; until then it is what the
// environment says (TRUSTED_PROXIES and its two companions).
import type { Db } from './db.ts';
import { badRequest } from './errors.ts';
import { parseNetworks, type ForwardHeader, type ProxySettings } from './proxy.ts';

export interface ProxyRules {
  /** Addresses and networks, separated by commas. Empty: there is no proxy. */
  proxies: string;
  hops: number;
  header: ForwardHeader;
}

const KEY = 'trusted_proxies';

export class TrustedProxies {
  private readonly db: Db;
  private kept: ProxyRules;
  /** The same, ready to check addresses against. Read anew for every request. */
  current: ProxySettings;

  constructor(db: Db, fromEnvironment: ProxyRules) {
    this.db = db;
    this.kept = fromEnvironment;
    try {
      const saved = db.get<{ value: string }>('SELECT value FROM server_state WHERE key = ?', KEY)?.value;
      if (saved) this.kept = { ...fromEnvironment, ...(JSON.parse(saved) as Partial<ProxyRules>) };
    } catch {
      // What was saved cannot be read: the environment's stands.
    }
    this.current = { proxies: parseNetworks(this.kept.proxies), hops: this.kept.hops, header: this.kept.header };
  }

  rules(): ProxyRules {
    return this.kept;
  }

  set(next: Partial<ProxyRules>): ProxyRules {
    const rules = { ...this.kept, ...next };
    rules.proxies = rules.proxies.split(/[,\s]+/).filter(Boolean).join(', ');
    let proxies;
    try {
      proxies = parseNetworks(rules.proxies);
    } catch (err) {
      throw badRequest((err as Error).message);
    }
    this.kept = rules;
    this.current = { proxies, hops: rules.hops, header: rules.header };
    this.db.run('INSERT INTO server_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', KEY, JSON.stringify(rules));
    return rules;
  }
}
