import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadEvents } from '../src/events.ts';
import { renderAtom } from '../src/feed.ts';
import { config, doc, project } from './helpers.ts';

test('atom shape, escaping, cancelled label', async () => {
  const root = await project({
    a: doc({ title: 'Tom & "Jerry" <b>', summary: 'A < B', updated_at: '2026-10-02T10:00:00+02:00' }),
    b: doc({ url: 'https://example.org/e/two', title: 'Two', status: 'cancelled', updated_at: '2026-10-05T00:00:00Z' })
  });
  const { events } = await loadEvents(root, config);
  const xml = renderAtom(config, events);
  assert.ok(xml.includes('Tom &amp; &quot;Jerry&quot; &lt;b&gt;'));
  assert.ok(!xml.includes('<b>'));
  assert.equal((xml.match(/type="application\/vnd\.openajang\+json"/g) ?? []).length, 2);
  assert.ok(xml.includes('Cancelled: Two'));
  assert.ok(xml.includes('CANCELLED.'));
  assert.ok(xml.includes('<updated>2026-10-02T08:00:00Z</updated>'));
  assert.ok(xml.indexOf('e/two') < xml.indexOf('e/one'), 'newest first');
  assert.ok(xml.includes('<updated>2026-10-05T00:00:00Z</updated>\n  <author>'));
  assert.equal(renderAtom(config, events), xml);
});

test('feed uses upstream metadata and plain-text event summaries', async () => {
  const root = await project({ a: doc({ starts_at: '2026-11-03', ends_at: undefined, summary: 'A < B' }) });
  const { events } = await loadEvents(root, config);
  const xml = renderAtom({ ...config, description: 'Community calendar', language: 'en' }, events);
  assert.ok(xml.includes('xml:lang="en"'));
  assert.ok(xml.includes('<subtitle>Community calendar</subtitle>'));
  assert.ok(xml.includes('date only; time not published'));
  assert.ok(xml.includes('A &lt; B'));
  assert.ok(xml.endsWith('</feed>\n'));
});

test('feed updated follows feed.updated_at so removals cannot move it backwards', async () => {
  const root = await project({
    a: doc({ updated_at: '2026-10-02T00:00:00Z' }),
    b: doc({ url: 'https://example.org/e/two', updated_at: '2026-10-05T00:00:00Z' })
  });
  const { events } = await loadEvents(root, config);
  const feedUpdated = (xml: string) => xml.match(/<updated>(.*?)<\/updated>\n {2}<author>/)![1];
  assert.equal(feedUpdated(renderAtom(config, events)), '2026-10-05T00:00:00Z');
  const without = events.filter((e) => e.slug !== 'b');
  assert.equal(feedUpdated(renderAtom(config, without)), '2026-10-02T00:00:00Z', 'without the config value, removal moves updated backwards');
  const marked = { ...config, feed: { ...config.feed, updated_at: '2026-10-06T12:00:00+00:00' } };
  assert.equal(feedUpdated(renderAtom(marked, without)), '2026-10-06T12:00:00Z');
  assert.equal(feedUpdated(renderAtom(marked, events)), '2026-10-06T12:00:00Z');
  assert.equal(renderAtom(marked, events), renderAtom(marked, events));
});

test('feed handles blank or invalid optional config fields and relatedUrl safely', async () => {
  const root = await project({ a: doc({ url: 'https://external.example/e/one' }) });
  const { events } = await loadEvents(root, config);
  const blankConfig = {
    ...config,
    description: '   ',
    language: '  ',
    organization: { name: 'Org', url: '   ' }
  };
  const xml = renderAtom(blankConfig, events);
  assert.ok(!xml.includes('<subtitle>'));
  assert.ok(!xml.includes('xml:lang='));
  assert.ok(!xml.includes('<uri>'));
  assert.ok(xml.includes(`rel="related" type="text/html" href="${events[0]!.page_url}"`));

  const invalidOrgUrl = renderAtom({ ...config, organization: { name: 'Org', url: 'javascript:alert(1)' } }, events);
  assert.ok(!invalidOrgUrl.includes('<uri>'));
  assert.ok(!invalidOrgUrl.includes('javascript:'));

  const samePage = [{ ...events[0]!, event: { ...events[0]!.event, url: events[0]!.page_url } }];
  assert.ok(!renderAtom(config, samePage).includes('rel="related"'));
});
