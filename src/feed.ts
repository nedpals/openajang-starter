import { MEDIA_TYPE } from '@openajang/core';
import { feedPath } from './config.ts';
import type { LoadedEvent, SiteConfig } from './types.ts';
import { plainSummary } from './summary.ts';

// Drop characters that are invalid in XML 1.0, then escape markup.
const BAD_XML = /[^\u0009\u000A\u000D -퟿-�\u{10000}-\u{10FFFF}]/gu;
export const esc = (s: string): string =>
  s.replace(BAD_XML, '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

export const utcSeconds = (stamp: string): string => new Date(stamp).toISOString().slice(0, 19) + 'Z';

/** Newest entry `updated`, or `feed.updated_at` if later, so removing the newest entry cannot move it backwards. */
export function feedUpdated(config: SiteConfig, events: LoadedEvent[]): string {
  const stamps = events.map((e) => utcSeconds(e.event.updated_at));
  if (config.feed.updated_at) stamps.push(utcSeconds(config.feed.updated_at));
  return stamps.reduce((m, x) => (x > m ? x : m), '1970-01-01T00:00:00Z');
}

export function renderAtom(config: SiteConfig, events: LoadedEvent[]): string {
  const entries = events
    .map((e) => ({ e, updated: utcSeconds(e.event.updated_at) }))
    .sort((a, b) => b.updated.localeCompare(a.updated) || a.e.id.localeCompare(b.e.id));
  const updated = feedUpdated(config, events);
  const lang = config.language ? ` xml:lang="${esc(config.language)}"` : '';
  const out = [
    `<?xml version="1.0" encoding="utf-8"?>`,
    `<feed xmlns="http://www.w3.org/2005/Atom"${lang}>`,
    `  <id>${esc(config.feed.id)}</id>`,
    `  <title>${esc(config.title)}</title>`,
    ...(config.description ? [`  <subtitle>${esc(config.description)}</subtitle>`] : []),
    `  <updated>${updated}</updated>`,
    `  <author><name>${esc(config.organization.name)}</name>${config.organization.url ? `<uri>${esc(config.organization.url)}</uri>` : ''}</author>`,
    `  <link rel="self" type="application/atom+xml" href="${esc(config.base_url + (feedPath(config) ?? 'events.atom'))}"/>`,
    `  <link rel="alternate" type="text/html" href="${esc(config.base_url)}"/>`
  ];
  for (const { e: l, updated: u } of entries) {
    const ev = l.event;
    out.push(
      `  <entry>`,
      `    <id>${esc(l.id)}</id>`,
      `    <title>${esc(ev.status === 'cancelled' ? `Cancelled: ${ev.title}` : ev.title)}</title>`,
      `    <updated>${u}</updated>`,
      `    <link rel="alternate" type="${MEDIA_TYPE}" href="${esc(l.document_url)}"/>`,
      `    <link rel="alternate" type="text/html" href="${esc(ev.url)}"/>`,
      ...(l.page_url !== ev.url ? [`    <link rel="related" type="text/html" href="${esc(l.page_url)}"/>`] : []),
      `    <summary type="text">${esc(plainSummary(l))}</summary>`,
      ...(ev.tags ?? []).map((t) => `    <category term="${esc(t)}"/>`),
      `  </entry>`
    );
  }
  out.push(`</feed>`, ``);
  return out.join('\n');
}
