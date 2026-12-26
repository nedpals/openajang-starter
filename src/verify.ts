import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eventId, MEDIA_TYPE } from '@openajang/core';
import { discoverAtomFeeds } from '@openajang/feeds';
import { FeedParseError, parseAtomFeed, toUtcSeconds } from '@openajang/feeds/pure';
import type { FeedIssue, ParsedAtomFeed } from '@openajang/feeds/pure';
import { fetchSafeResource, resolveOpenAjang, ResolverSecurityError } from '@openajang/resolver/node';
import stringify from 'safe-stable-stringify';
import { calendarPath, feedPath, loadConfig } from './config.ts';
import { eventCalendar, renderCalendar } from './calendar.ts';
import { EVENT_SUFFIX, loadEvents } from './events.ts';
import { feedUpdated } from './feed.ts';
import type { LoadedEvent, SiteConfig } from './types.ts';

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
const mediaType = (headers: Record<string, string>) => (headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
const isOk = (status: number) => status >= 200 && status < 300;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errText = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));

export interface VerifyOptions {
  tries?: number;
  delayMs?: number;
}

const NON_RETRYABLE_FEED_ERRORS = new Set([
  'ERR_INVALID_LIMIT',
  'ERR_INVALID_URL',
  'ERR_XML_TOO_LARGE',
  'ERR_DOCTYPE_FORBIDDEN',
  'ERR_UNKNOWN_ENTITY',
  'ERR_UNSUPPORTED_ENCODING',
  'ERR_XML_DEPTH_EXCEEDED',
  'ERR_NAMESPACE_LIMIT_EXCEEDED'
]);

function isNonRetryable(err: unknown): boolean {
  if (err instanceof FeedParseError) return NON_RETRYABLE_FEED_ERRORS.has(err.code);
  // Resolver reports request timeouts as ResolverSecurityError; keep those retryable.
  if (err instanceof ResolverSecurityError) return !err.message.startsWith('Request timed out');
  return false;
}

async function retry<T>(fn: () => Promise<T>, { tries = 6, delayMs = 1000 }: VerifyOptions): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries || isNonRetryable(e)) throw e;
      await sleep(delayMs * i);
    }
  }
}

function describeDifference(deployed: Record<string, unknown>, local: Record<string, unknown>): string {
  if (deployed.updated_at !== local.updated_at) return `deployed updated_at is ${String(deployed.updated_at)} but the local file has ${String(local.updated_at)}; the deploy may be stale or cached`;
  const keys = [...new Set([...Object.keys(deployed), ...Object.keys(local)])].filter((k) => stringify(deployed[k]) !== stringify(local[k])).sort();
  return `deployed content differs from the local file in ${keys.join(', ')} although updated_at matches`;
}

function feedIssues(feed: ParsedAtomFeed): FeedIssue[] {
  return [...feed.issues, ...feed.entries.flatMap((entry) => entry.issues)];
}

export async function verify(baseUrl: string, root: string, options: VerifyOptions = {}): Promise<{ ok: boolean; lines: string[] }> {
  const lines: string[] = [];
  let ok = true;
  const say = (level: 'ok' | 'info' | 'warn' | 'FAIL', msg: string) => {
    if (level === 'FAIL') ok = false;
    lines.push(`${level.padEnd(4)} ${msg}`);
  };
  if (!baseUrl.endsWith('/')) {
    say('FAIL', `base URL must end with "/", got ${baseUrl}`);
    return { ok, lines };
  }
  const config = await loadConfig(root);
  const allowPrivateIps = LOCAL_HOSTS.includes(new URL(baseUrl).hostname);
  let slugs: string[] = [];
  try {
    slugs = (await readdir(join(root, 'events'))).filter((n) => n.endsWith(EVENT_SUFFIX)).map((n) => n.slice(0, -EVENT_SUFFIX.length)).sort();
  } catch {
    // no events directory
  }
  const { events } = await loadEvents(root, config);
  const local = new Map(events.map((e) => [e.slug, e]));

  for (const slug of slugs) {
    const jsonUrl = new URL(`events/${slug}/event${EVENT_SUFFIX}`, baseUrl).href;
    const pageUrl = new URL(`events/${slug}/`, baseUrl).href;
    const want = local.get(slug);

    try {
      // The content comparison is inside the retry: a deploy that has not propagated yet looks like a mismatch.
      const { event, provenance } = await retry(async () => {
        const r = await resolveOpenAjang(pageUrl, { allowPrivateIps });
        if (r.provenance.documentUrl === jsonUrl && want) {
          if (eventId(r.event) !== want.id) throw new Error(`deployed id ${eventId(r.event)} differs from local ${want.id}`);
          if (stringify(r.event) !== stringify(want.event)) throw new Error(describeDifference(r.event as never, want.event as never));
        }
        return r;
      }, options);
      if (provenance.documentUrl !== jsonUrl) say('FAIL', `${slug}: page resolves to ${provenance.documentUrl}, expected ${jsonUrl}`);
      else say('ok', `${slug}: page discovery and JSON valid (${provenance.contentType.split(';')[0]}), id ${eventId(event)}${want ? ', content matches the local file' : ''}`);
    } catch (e) {
      say('FAIL', `${slug}: ${errText(e)}`);
    }
    const cors = await fetchSafeResource(jsonUrl, { allowPrivateIps, accept: `${MEDIA_TYPE}, application/json;q=0.9` }).catch(() => null);
    const corsOrigin = cors?.headers['access-control-allow-origin'];
    if (corsOrigin) say('info', `${slug}: Access-Control-Allow-Origin: ${corsOrigin}`);
    else say('warn', `${slug}: no Access-Control-Allow-Origin header; browser-based consumers cannot read it`);
  }

  const path = feedPath(config);
  if (path === null) say('info', 'feed disabled, skipped');
  else {
    const feedUrl = new URL(path, baseUrl).href;
    try {
      const { res, feed } = await retry(async () => {
        const res = await fetchSafeResource(feedUrl, {
          allowPrivateIps,
          accept: 'application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.1'
        });
        if (!isOk(res.status)) throw new Error(`HTTP ${res.status}`);
        const feed = parseAtomFeed(res.text, { feedUrl, finalUrl: res.url, allowPrivateIps });
        const problems = feedProblems(config, events, feed);
        if (problems.length) throw new Error(problems.join('; '));
        return { res, feed };
      }, options);
      const type = mediaType(res.headers);
      if (type === 'application/atom+xml') say('ok', 'feed served as application/atom+xml');
      else if (type.endsWith('xml')) say('warn', `feed served as ${type}, expected application/atom+xml`);
      else say('FAIL', `feed served as "${type || 'missing'}", expected application/atom+xml`);
      for (const issue of feedIssues(feed)) {
        if (issue.severity === 'warning') say('warn', `feed: ${issue.message}${issue.path ? ` (${issue.path})` : ''}`);
      }
      say('ok', `feed lists ${events.length} event(s) with matching ids, updated times and document links; feed updated ${feed.updated}`);
      const known = new Set(events.map((e) => e.id));
      const extra = feed.entries.filter((e) => !e.id || !known.has(e.id)).map((e) => e.id ?? `#${e.index}`);
      if (extra.length) say('warn', `feed lists ids with no local event file: ${extra.join(', ')}`);
    } catch (e) {
      say('FAIL', `feed: ${feedUrl} ${(e as Error).message}`);
    }

    try {
      const indexUrl = new URL(baseUrl).href;
      await retry(async () => {
        const r = await fetchSafeResource(indexUrl, { allowPrivateIps, accept: 'text/html' });
        if (!isOk(r.status)) throw new Error(`HTTP ${r.status}`);
        const advertised = discoverAtomFeeds(r.text, r.url);
        if (!advertised.some((link) => link.url === feedUrl)) {
          throw new Error(`does not advertise Atom feed ${feedUrl} for autodiscovery`);
        }
        return r;
      }, options);
      say('ok', `index page advertises Atom feed for autodiscovery (${feedUrl})`);
    } catch (e) {
      say('FAIL', `index page: ${new URL(baseUrl).href} ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const calendar = calendarPath(config);
  if (calendar === null) say('info', 'calendar disabled, skipped');
  else {
    // Output is deterministic, so a deployed file must equal a fresh render byte for byte.
    const check = async (label: string, url: string, expected: string) => {
      try {
        const res = await retry(async () => {
          const res = await fetchSafeResource(url, { allowPrivateIps, accept: 'text/calendar, */*;q=0.1' });
          if (!isOk(res.status)) throw new Error(`HTTP ${res.status}`);
          if (res.text !== expected) throw new Error('deployed content differs from a fresh build; the deploy may be stale or cached');
          return res;
        }, options);
        const type = mediaType(res.headers);
        if (type === 'text/calendar') say('ok', `${label} matches the local events and is served as text/calendar`);
        else say('warn', `${label} matches the local events but is served as "${type || 'missing'}", expected text/calendar`);
      } catch (e) {
        say('FAIL', `${label}: ${url} ${(e as Error).message}`);
      }
    };
    await check('calendar', new URL(calendar, baseUrl).href, renderCalendar(config, events));
    for (const e of events) {
      const { ics } = eventCalendar(e);
      if (ics) await check(`${e.slug}: event.ics`, new URL(`events/${e.slug}/event.ics`, baseUrl).href, ics);
    }
  }
  return { ok, lines };
}

function feedProblems(config: SiteConfig, events: LoadedEvent[], feed: ParsedAtomFeed): string[] {
  const problems: string[] = [];
  for (const issue of feed.issues) {
    if (issue.severity === 'error') problems.push(issue.message);
  }
  for (const entry of feed.entries) {
    const label = entry.id ?? `#${entry.index}`;
    for (const issue of entry.issues) {
      if (issue.severity === 'error') problems.push(`${label}: ${issue.message}`);
    }
    if (!entry.usable) problems.push(`entry ${label} is not usable`);
  }
  const byId = new Map(feed.entries.map((e) => [e.id, e]));
  for (const e of events) {
    const entry = byId.get(e.id);
    if (!entry) problems.push(`missing id ${e.id}`);
    else {
      const expectedUpdated = toUtcSeconds(e.event.updated_at);
      if (entry.updated !== expectedUpdated) problems.push(`${e.id} has updated ${entry.updated || 'missing'}, expected ${expectedUpdated}`);
      if (entry.documentUrl !== e.document_url) problems.push(`${e.id} links ${entry.documentUrl ?? 'no document'}, expected ${e.document_url}`);
    }
  }
  const expectedFeedUpdated = feedUpdated(config, events);
  if ((events.length || config.feed.updated_at) && feed.updated !== expectedFeedUpdated) problems.push(`feed updated is ${feed.updated ?? 'missing'}, expected ${expectedFeedUpdated}`);
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const baseUrl = process.argv[2] ?? (await loadConfig(process.cwd())).base_url;
    const { ok, lines } = await verify(baseUrl, process.cwd());
    console.log(lines.join('\n'));
    console.log(ok ? 'verify passed' : 'verify FAILED');
    process.exit(ok ? 0 : 1);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
