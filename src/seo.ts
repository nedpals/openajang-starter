import { toSchemaOrg } from '@openajang/core/adapters';
import { escapeXml, toUtcSeconds } from '@openajang/feeds/pure';
import { feedUpdated } from './feed.ts';
import type { LoadedEvent, SiteConfig } from './types.ts';

/** Collapse whitespace and truncate cleanly at a word boundary with an ellipsis. */
export function truncateDescription(text: string, maxLen = 158): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean || clean.length <= maxLen) return clean;
  if (maxLen <= 1) return '…';
  const slice = clean.slice(0, maxLen - 1);
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace >= maxLen * 0.6 ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[,;:\s]+$/, '')}…`;
}

const escapeJsonForScript = (json: string): string =>
  json
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

/** Render one or more JSON-LD objects as XSS-safe `<script type="application/ld+json">` tags. */
export function renderJsonLdScript(data: Record<string, unknown> | Record<string, unknown>[]): string {
  const items = Array.isArray(data) ? data : [data];
  if (items.length === 0) return '';
  return items
    .map((item) => `<script type="application/ld+json">${escapeJsonForScript(JSON.stringify(item))}</script>`)
    .join('\n');
}

/** Structured data for an individual event page: Schema.org Event plus BreadcrumbList. */
export function eventStructuredData(config: SiteConfig, e: LoadedEvent): Record<string, unknown>[] {
  const { result } = toSchemaOrg(e.event);
  const breadcrumb: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: config.title, item: config.base_url },
      { '@type': 'ListItem', position: 2, name: e.event.title, item: e.page_url }
    ]
  };
  return [result, breadcrumb];
}

/** Structured data for the listing index page: CollectionPage with Organization publisher and ItemList. */
export function indexStructuredData(config: SiteConfig, events: LoadedEvent[]): Record<string, unknown>[] {
  const publisher: Record<string, unknown> = {
    '@type': 'Organization',
    name: config.organization.name,
    ...(config.organization.url ? { url: config.organization.url } : {})
  };
  const page: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: config.title,
    url: config.base_url,
    ...(config.description ? { description: config.description } : {}),
    ...(config.language ? { inLanguage: config.language } : {}),
    publisher
  };
  if (events.length > 0) {
    const sorted = [...events].sort((a, b) => a.slug.localeCompare(b.slug));
    page.mainEntity = {
      '@type': 'ItemList',
      numberOfItems: sorted.length,
      itemListElement: sorted.map((e, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        name: e.event.title,
        url: e.page_url
      }))
    };
  }
  return [page];
}

/** Deterministic XML sitemap independent of build time. */
export function renderSitemap(config: SiteConfig, events: LoadedEvent[]): string {
  const out = [
    `<?xml version="1.0" encoding="utf-8"?>`,
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`,
    `  <url>`,
    `    <loc>${escapeXml(config.base_url)}</loc>`,
    ...(events.length > 0 || config.feed.updated_at ? [`    <lastmod>${feedUpdated(config, events)}</lastmod>`] : []),
    `  </url>`
  ];
  const sorted = [...events].sort((a, b) => a.slug.localeCompare(b.slug));
  for (const e of sorted) {
    out.push(
      `  <url>`,
      `    <loc>${escapeXml(e.page_url)}</loc>`,
      `    <lastmod>${toUtcSeconds(e.event.updated_at)}</lastmod>`,
      `  </url>`
    );
  }
  out.push(`</urlset>`, ``);
  return out.join('\n');
}

/** Deterministic robots.txt pointing crawlers to sitemap.xml. */
export function renderRobots(config: SiteConfig): string {
  return `User-agent: *\nAllow: /\n\nSitemap: ${config.base_url}sitemap.xml\n`;
}
