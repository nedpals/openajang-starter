import { isValidUrl } from '@openajang/core';
import { feedUpdatedAt, renderAtomFeed } from '@openajang/feeds/pure';
import type { AtomFeedConfig, FeedEntryInput } from '@openajang/feeds/pure';
import { feedPath } from './config.ts';
import type { LoadedEvent, SiteConfig } from './types.ts';

function feedConfig(config: SiteConfig): AtomFeedConfig {
  const subtitle = config.description?.trim();
  const language = config.language?.trim();
  const rawAuthorUri = config.organization.url?.trim();
  const authorUri = rawAuthorUri && isValidUrl(rawAuthorUri) ? rawAuthorUri : undefined;
  return {
    id: config.feed.id,
    title: config.title,
    ...(subtitle ? { subtitle } : {}),
    author: { name: config.organization.name, ...(authorUri ? { uri: authorUri } : {}) },
    selfUrl: config.base_url + (feedPath(config) ?? 'events.atom'),
    alternateUrl: config.base_url,
    ...(language ? { language } : {}),
    ...(config.feed.updated_at ? { updatedAt: config.feed.updated_at } : {})
  };
}

function feedEntries(events: LoadedEvent[]): FeedEntryInput[] {
  return events.map((loaded) => ({
    event: loaded.event,
    documentUrl: loaded.document_url,
    updatedAt: loaded.event.updated_at,
    ...(loaded.page_url !== loaded.event.url ? { relatedUrl: loaded.page_url } : {})
  }));
}

/** Feed-level `updated`, honoring `feed.updated_at` so removals cannot move it backwards. */
export function feedUpdated(config: SiteConfig, events: LoadedEvent[]): string {
  return feedUpdatedAt(feedConfig(config), feedEntries(events));
}

export function renderAtom(config: SiteConfig, events: LoadedEvent[]): string {
  return renderAtomFeed({ config: feedConfig(config), entries: feedEntries(events) }).xml;
}
