import type Database from 'better-sqlite3';
import { searchProviderSchema, type ActionProposal } from '@teach-me-coding/contracts';

/**
 * Which sites `web_fetch` may open without asking the learner.
 *
 * Why this exists: a page the Agent reads (or a search result) can tell it to put project code, library text or chat
 * content into an address (path, query or subdomain) and fetch it, which sends that data to whoever runs the site.
 * Reading files outside the project is already closed; this closes the network side. The rule is about the site, because
 * data can be hidden in any part of an address, so shortening or filtering the address would not help.
 *
 * Everything here is owned by the host. It is derived from what the learner typed, from what the app's own search tool
 * returned and from what the learner approved, never from tool arguments, so the model cannot grant itself a site.
 */

/**
 * Documentation sites that need no question. Each is an exact host (no subdomains), listed because the sites are run by
 * the project they document or by a package registry, and a request to them is not visible to a third party who could
 * read it as a message: nobody can run a page on them that logs other people's requests.
 * - docs.python.org, nodejs.org, doc.rust-lang.org, docs.rs, go.dev, pkg.go.dev, react.dev, typescriptlang.org,
 *   docs.oracle.com, en.cppreference.com, developer.mozilla.org: the official documentation of the languages and platforms the lessons teach.
 * - pypi.org and npmjs.com: package registries; a package page is not an address whose logs the package author can read.
 * - github.com and raw.githubusercontent.com: where most libraries keep their README and source. Anyone can publish files
 *   there, but GitHub gives no request log to the owner of a repository, so an address pointing at an attacker's repository
 *   reaches no one. Gists (gist.github.com) and GitHub Pages sites (`*.github.io`) are other hosts and are not listed.
 * The www and bare forms of a site are both listed where the site redirects from one to the other.
 */
export const documentationHosts: readonly string[] = [
  'docs.python.org', 'developer.mozilla.org', 'nodejs.org', 'doc.rust-lang.org', 'docs.rs', 'docs.oracle.com',
  'go.dev', 'pkg.go.dev', 'react.dev', 'en.cppreference.com', 'typescriptlang.org', 'www.typescriptlang.org',
  'pypi.org', 'npmjs.com', 'www.npmjs.com', 'github.com', 'raw.githubusercontent.com',
];

/**
 * The comparison key for a site: the host as the URL parser leaves it (lower case, internationalized names converted to
 * punycode, default port dropped, IPv6 in brackets) without trailing dots. A non-default port is part of the key, so
 * `example.com:8443` is a different site from `example.com`. No subdomain matching: `a.example.com` is not `example.com`.
 */
export const siteOf = (url: URL) => url.host.toLowerCase().replace(/\.+(?=(:\d+)?$)/, '');

/** Sites named by complete addresses in a piece of text. An address with a user name or password names no site. */
export function sitesIn(text: string): string[] {
  const sites: string[] = [];
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'`)\]}]+/gi)) {
    try {
      const url = new URL(match[0]);
      if (!url.username && !url.password && url.hostname) sites.push(siteOf(url));
    } catch { /* Not an address. */ }
  }
  return sites;
}

/** What the learner's conversation has already allowed: sites they typed, sites search showed, sites they approved. */
export function conversationSites(db: Database.Database, space: string, session: string): Set<string> {
  const sites = new Set<string>();
  // Only the learner's own messages. Agent text, quotes of earlier answers and Library documents never count.
  for (const { text } of db.prepare("SELECT text FROM messages WHERE space_id=? AND session_id=? AND role='user'").all(space, session) as { text: string }[]) {
    for (const site of sitesIn(text)) sites.add(site);
  }
  // Results of the app's own search tool, as the host recorded them when the tool returned (not model text, not fetched pages).
  const found = db.prepare(`SELECT DISTINCT json_extract(s.value,'$.provider') AS provider,json_extract(s.value,'$.url') AS url
    FROM runs r JOIN context_manifests m ON m.space_id=r.space_id AND m.run_id=r.id,
      json_each(m.value,'$.toolSources') t, json_each(t.value,'$.sources') s
    WHERE r.space_id=? AND r.session_id=? AND json_extract(s.value,'$.kind')='web'`).all(space, session) as { provider: unknown; url: unknown }[];
  for (const { provider, url } of found) {
    if (typeof url === 'string' && searchProviderSchema.safeParse(provider).success) for (const site of sitesIn(url)) sites.add(site);
  }
  // Addresses the learner approved with Confirm. A fetched page (provider `web_fetch`) never allows a site by itself.
  for (const { url } of db.prepare(`SELECT json_extract(value,'$.action.url') AS url FROM action_proposals
    WHERE space_id=? AND session_id=? AND json_extract(value,'$.action.kind')='fetch' AND json_extract(value,'$.state')='succeeded'`).all(space, session) as { url: string }[]) {
    for (const site of sitesIn(url)) sites.add(site);
  }
  return sites;
}

/**
 * How the host decides for one address. `allows` is read again for every request and every redirect hop. `propose` puts
 * the full address in front of the learner and resolves once it is settled; it is absent when the run has no conversation
 * that could answer (background tasks).
 */
export interface WebFetchAccess {
  allows: (site: string) => boolean;
  propose?: (url: string, reason: string, signal: AbortSignal) => Promise<ActionProposal>;
}

/** Without a conversation there is no one to ask: only the documentation sites. */
export const documentationAccess: WebFetchAccess = { allows: (site) => documentationHosts.includes(site) };
