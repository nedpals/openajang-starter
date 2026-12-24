import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadEvents } from '../src/events.ts';
import {
  eventStructuredData,
  indexStructuredData,
  renderJsonLdScript,
  renderRobots,
  renderSitemap,
  truncateDescription
} from '../src/seo.ts';
import { config, doc, project } from './helpers.ts';

test('truncateDescription keeps short text and collapses whitespace', () => {
  assert.equal(truncateDescription(''), '');
  assert.equal(truncateDescription('   \n\t  '), '');
  assert.equal(truncateDescription('  Hello   world\n\tfrom  OpenAjang  '), 'Hello world from OpenAjang');
  const exact = 'a'.repeat(158);
  assert.equal(truncateDescription(exact), exact);
});

test('truncateDescription cuts at word boundary with ellipsis and strips trailing punctuation', () => {
  const text = 'Alpha beta gamma delta epsilon, zeta eta theta iota kappa lambda';
  const out = truncateDescription(text, 34);
  assert.equal(out, 'Alpha beta gamma delta epsilon…');
  assert.ok(out.length <= 34);
  assert.ok(out.endsWith('…'));
  assert.ok(!/[,;:\s]…$/.test(out));
});

test('truncateDescription falls back to hard cut for a single huge word', () => {
  const huge = 'x'.repeat(200);
  const out = truncateDescription(huge, 40);
  assert.equal(out, `${'x'.repeat(39)}…`);
  assert.equal(out.length, 40);

  const longLead = `${'a'.repeat(10)} ${'b'.repeat(60)}`;
  const out2 = truncateDescription(longLead, 40);
  assert.equal(out2.length, 40);
  assert.ok(out2.endsWith('…'));
});

test('renderJsonLdScript emits valid JSON and escapes script-breaking characters', () => {
  assert.equal(renderJsonLdScript([]), '');

  const hostile = {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: '</script><script>alert(1)</script> & line\u2028sep\u2029para'
  };
  const html = renderJsonLdScript(hostile);
  assert.ok(html.startsWith('<script type="application/ld+json">'));
  assert.ok(html.endsWith('</script>'));
  assert.equal(html.match(/<\/script>/gi)?.length, 1);
  assert.ok(html.includes('\\u003c/script\\u003e\\u003cscript\\u003ealert(1)\\u003c/script\\u003e'));
  assert.ok(html.includes('\\u0026'));
  assert.ok(html.includes('\\u2028'));
  assert.ok(html.includes('\\u2029'));

  const inner = html.slice('<script type="application/ld+json">'.length, -'</script>'.length);
  assert.deepEqual(JSON.parse(inner), hostile);

  const multi = renderJsonLdScript([
    { '@context': 'https://schema.org', '@type': 'Event', name: 'One' },
    { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [] }
  ]);
  const lines = multi.split('\n');
  assert.equal(lines.length, 2);
  assert.equal(JSON.parse(lines[0]!.replace(/^<script[^>]*>|<\/script>$/g, ''))['@type'], 'Event');
  assert.equal(JSON.parse(lines[1]!.replace(/^<script[^>]*>|<\/script>$/g, ''))['@type'], 'BreadcrumbList');
});

test('eventStructuredData emits Schema.org Event from core plus BreadcrumbList', async () => {
  const root = await project({
    launch: doc({
      title: 'Community Launch',
      ends_at: '2026-11-14T12:00:00+08:00',
      description: 'An evening meetup.',
      tickets: [
        {
          id: 'general',
          name: 'General Admission',
          price: { amount: '0', currency: 'USD' },
          availability: 'available',
          url: 'https://example.org/e/one#tickets'
        }
      ]
    })
  });
  const { events, errors } = await loadEvents(root, config);
  assert.deepEqual(errors, []);
  const data = eventStructuredData(config, events[0]!);
  assert.equal(data.length, 2);

  const ev = data[0]!;
  assert.equal(ev['@context'], 'https://schema.org');
  assert.equal(ev['@type'], 'Event');
  assert.equal(ev.name, 'Community Launch');
  assert.equal(ev.startDate, '2026-11-14T10:00:00+08:00');
  assert.equal(ev.endDate, '2026-11-14T12:00:00+08:00');
  assert.equal(ev.eventStatus, 'https://schema.org/EventScheduled');
  assert.deepEqual(ev.location, { '@type': 'Place', name: 'Hall' });
  assert.deepEqual(ev.organizer, { name: 'Org' });
  assert.ok(Array.isArray(ev.offers));
  assert.equal((ev.offers as Record<string, unknown>[])[0]!.price, '0');
  assert.equal((ev.offers as Record<string, unknown>[])[0]!.priceCurrency, 'USD');

  assert.deepEqual(data[1], {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: config.title, item: config.base_url },
      { '@type': 'ListItem', position: 2, name: 'Community Launch', item: events[0]!.page_url }
    ]
  });
});

test('indexStructuredData emits CollectionPage with Organization publisher and deterministic ItemList', async () => {
  const empty = indexStructuredData(config, []);
  assert.equal(empty.length, 1);
  assert.equal(empty[0]!['@context'], 'https://schema.org');
  assert.equal(empty[0]!['@type'], 'CollectionPage');
  assert.equal(empty[0]!.name, config.title);
  assert.equal(empty[0]!.url, config.base_url);
  assert.deepEqual(empty[0]!.publisher, { '@type': 'Organization', name: 'Org', url: 'https://example.org' });
  assert.equal('mainEntity' in empty[0]!, false);

  const root = await project({
    zeta: doc({ url: 'https://example.org/e/zeta', title: 'Zeta' }),
    alpha: doc({ url: 'https://example.org/e/alpha', title: 'Alpha' })
  });
  const { events } = await loadEvents(root, config);
  const richConfig = { ...config, description: 'Local listings', language: 'en' };
  const [page] = indexStructuredData(richConfig, [...events].reverse());
  assert.equal(page!.description, 'Local listings');
  assert.equal(page!.inLanguage, 'en');
  assert.deepEqual(page!.mainEntity, {
    '@type': 'ItemList',
    numberOfItems: 2,
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Alpha', url: 'https://example.org/events/events/alpha/' },
      { '@type': 'ListItem', position: 2, name: 'Zeta', url: 'https://example.org/events/events/zeta/' }
    ]
  });
});

test('renderSitemap is valid, deterministic, XML-escaped, and omits epoch lastmod when empty', async () => {
  const emptyXml = renderSitemap(config, []);
  assert.ok(emptyXml.startsWith('<?xml version="1.0" encoding="utf-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'));
  assert.ok(emptyXml.includes(`<loc>${config.base_url}</loc>`));
  assert.ok(!emptyXml.includes('<lastmod>'), 'empty site without feed.updated_at omits lastmod');
  assert.ok(!emptyXml.includes('1970-01-01'));
  assert.ok(emptyXml.endsWith('</urlset>\n'));

  const emptyWithUpdated = renderSitemap({ ...config, feed: { ...config.feed, updated_at: '2026-09-01T12:30:00Z' } }, []);
  assert.ok(emptyWithUpdated.includes('<lastmod>2026-09-01T12:30:00Z</lastmod>'));

  const root = await project({
    b: doc({ url: 'https://example.org/e/b', title: 'B', updated_at: '2026-10-05T01:02:03.456Z' }),
    a: doc({ url: 'https://example.org/e/a', title: 'A', updated_at: '2026-10-02T00:00:00Z' })
  });
  const { events } = await loadEvents(root, config);
  const xml1 = renderSitemap(config, [...events].reverse());
  const xml2 = renderSitemap(config, events);
  assert.equal(xml1, xml2);
  assert.ok(xml1.indexOf('/events/a/') < xml1.indexOf('/events/b/'));
  assert.ok(xml1.includes('<lastmod>2026-10-05T01:02:03Z</lastmod>'));
  assert.ok(xml1.includes('<lastmod>2026-10-02T00:00:00Z</lastmod>'));

  const escapedXml = renderSitemap(
    { ...config, base_url: 'https://example.org/a&b/' },
    [{ ...events[0]!, page_url: 'https://example.org/a&b/events/a/' }]
  );
  assert.ok(escapedXml.includes('<loc>https://example.org/a&amp;b/</loc>'));
  assert.ok(escapedXml.includes('<loc>https://example.org/a&amp;b/events/a/</loc>'));
});

test('renderRobots advertises Allow and Sitemap URL', () => {
  assert.equal(
    renderRobots(config),
    'User-agent: *\nAllow: /\n\nSitemap: https://example.org/events/sitemap.xml\n'
  );
});
