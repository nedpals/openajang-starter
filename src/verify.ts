import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eventId } from '@openajang/core';
import { resolveOpenAjang } from '@openajang/resolver';
import stringify from 'safe-stable-stringify';
import { calendarPath, feedPath, loadConfig } from './config.ts';
import { eventCalendar, renderCalendar } from './calendar.ts';
import { EVENT_SUFFIX, loadEvents } from './events.ts';
import { feedUpdated, utcSeconds } from './feed.ts';
import type { LoadedEvent, SiteConfig } from './types.ts';

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
const mediaType = (res: Response) => (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errText = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));
const unescapeXml = (s: string) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_, n: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[n]!);

export interface VerifyOptions {
  tries?: number;
  delayMs?: number;
}

async function retry<T>(fn: () => Promise<T>, { tries = 6, delayMs = 1000 }: VerifyOptions): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries) throw e;
      await sleep(delayMs * i);
    }
  }
}

function describeDifference(deployed: Record<string, unknown>, local: Record<string, unknown>): string {
  if (deployed.updated_at !== local.updated_at) return `deployed updated_at is ${String(deployed.updated_at)} but the local file has ${String(local.updated_at)}; the deploy may be stale or cached`;
  const keys = [...new Set([...Object.keys(deployed), ...Object.keys(local)])].filter((k) => stringify(deployed[k]) !== stringify(local[k])).sort();
  return `deployed content differs from the local file in ${keys.join(', ')} although updated_at matches`;
}

interface FeedEntry {
  id: string;
  updated: string;
  jsonLinks: string[];
}

export function parseFeed(xml: string): { updated: string | undefined; entries: FeedEntry[] } {
  const [head, ...chunks] = xml.split('<entry>');
  const text = (src: string, tag: string) => src.match(new RegExp(`<${tag}>([^<]*)</${tag}>`))?.[1];
  const entries = chunks.map((c) => ({
    id: unescapeXml(text(c, 'id') ?? ''),
    updated: text(c, 'updated') ?? '',
    jsonLinks: [...c.matchAll(/<link\b[^>]*>/g)]
      .map((m) => m[0])
      .filter((tag) => /type="application\/vnd\.openajang\+json"/.test(tag))
      .map((tag) => unescapeXml(tag.match(/href="([^"]*)"/)?.[1] ?? ''))
  }));
  return { updated: text(head.replace(/<author>[\s\S]*?<\/author>/, ''), 'updated'), entries };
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
    const cors = (await fetch(jsonUrl).catch(() => null))?.headers.get('access-control-allow-origin');
    if (cors) say('info', `${slug}: Access-Control-Allow-Origin: ${cors}`);
    else say('warn', `${slug}: no Access-Control-Allow-Origin header; browser-based consumers cannot read it`);
  }

  const path = feedPath(config);
  if (path === null) say('info', 'feed disabled, skipped');
  else {
    const feedUrl = new URL(path, baseUrl).href;
    try {
      const { res, feed } = await retry(async () => {
        const res = await fetch(feedUrl, { headers: { 'cache-control': 'no-cache' } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const feed = parseFeed(await res.text());
        const problems = feedProblems(config, events, feed);
        if (problems.length) throw new Error(problems.join('; '));
        return { res, feed };
      }, options);
      const type = mediaType(res);
      if (type === 'application/atom+xml') say('ok', 'feed served as application/atom+xml');
      else if (type.endsWith('xml')) say('warn', `feed served as ${type}, expected application/atom+xml`);
      else say('FAIL', `feed served as "${type || 'missing'}", expected application/atom+xml`);
      say('ok', `feed lists ${events.length} event(s) with matching ids, updated times and document links; feed updated ${feed.updated}`);
      const known = new Set(events.map((e) => e.id));
      const extra = feed.entries.filter((e) => !known.has(e.id)).map((e) => e.id);
      if (extra.length) say('warn', `feed lists ids with no local event file: ${extra.join(', ')}`);
    } catch (e) {
      say('FAIL', `feed: ${feedUrl} ${(e as Error).message}`);
    }
  }

  const calendar = calendarPath(config);
  if (calendar === null) say('info', 'calendar disabled, skipped');
  else {
    // Output is deterministic, so a deployed file must equal a fresh render byte for byte.
    const check = async (label: string, url: string, expected: string) => {
      try {
        const res = await retry(async () => {
          const res = await fetch(url, { headers: { 'cache-control': 'no-cache' } });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const body = await res.text();
          if (body !== expected) throw new Error('deployed content differs from a fresh build; the deploy may be stale or cached');
          return res;
        }, options);
        const type = mediaType(res);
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

function feedProblems(config: SiteConfig, events: LoadedEvent[], feed: ReturnType<typeof parseFeed>): string[] {
  const problems: string[] = [];
  const byId = new Map(feed.entries.map((e) => [e.id, e]));
  for (const e of events) {
    const entry = byId.get(e.id);
    if (!entry) problems.push(`missing id ${e.id}`);
    else {
      if (entry.updated !== utcSeconds(e.event.updated_at)) problems.push(`${e.id} has updated ${entry.updated || 'missing'}, expected ${utcSeconds(e.event.updated_at)}`);
      if (entry.jsonLinks.length !== 1 || entry.jsonLinks[0] !== e.document_url) problems.push(`${e.id} links ${entry.jsonLinks.join(', ') || 'no document'}, expected ${e.document_url}`);
    }
  }
  if (events.length && feed.updated !== feedUpdated(config, events)) problems.push(`feed updated is ${feed.updated}, expected ${feedUpdated(config, events)}`);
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
