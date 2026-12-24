import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from '../src/build.ts';
import { config, doc, project } from './helpers.ts';

const now = new Date('2026-10-30T00:00:00Z');
const A = 'urn:uuid:11111111-1111-4111-8111-111111111111';
const B = 'urn:uuid:22222222-2222-4222-8222-222222222222';
const a = (over = {}) => doc({ id: A, url: 'https://example.org/events/a/', title: 'Alpha', updated_at: '2026-10-01T00:00:00Z', ...over });
const b = (over = {}) => doc({ id: B, url: 'https://example.org/events/b/', title: 'Beta', updated_at: '2026-10-02T00:00:00Z', ...over });
const rd = (root: string, rel: string) => readFile(join(root, 'dist', rel), 'utf8');
const feedUpdated = (xml: string) => xml.match(/<updated>(.*?)<\/updated>\n {2}<author>/)![1];
const entryUpdated = (xml: string, id: string) => xml.split('<entry>').find((x) => x.includes(`<id>${id}</id>`))!.match(/<updated>(.*?)<\/updated>/)![1];
const write = (root: string, name: string, d: unknown) => writeFile(join(root, 'events', `${name}.openajang.json`), JSON.stringify(d));

test('new event appears in the feed with its urn:uuid id', async () => {
  const root = await project({ a: a() });
  await build(root, { now });
  assert.ok(!(await rd(root, 'events.atom')).includes(B));
  await write(root, 'b', b());
  await build(root, { now });
  assert.ok((await rd(root, 'events.atom')).includes(`<id>${B}</id>`));
});

test('rebuild without changes is byte-identical', async () => {
  const root = await project({ a: a(), b: b() });
  const files = ['events.atom', 'index.html', 'robots.txt', 'sitemap.xml', 'events/a/event.openajang.json', 'events/b/event.openajang.json'];
  await build(root, { now });
  const first = await Promise.all(files.map((f) => rd(root, f)));
  await build(root, { now: new Date('2026-11-05T00:00:00Z') });
  assert.deepEqual(await Promise.all(files.map((f) => rd(root, f))), first);
  assert.equal(feedUpdated(first[0]), '2026-10-02T00:00:00Z');
});

test('venue change keeps the id and advances only that entry', async () => {
  const root = await project({ a: a(), b: b() });
  await build(root, { now });
  const before = await rd(root, 'events.atom');
  await write(root, 'a', a({ location: { type: 'physical', physical: { name: 'New Hall' } }, status_note: 'Venue moved', updated_at: '2026-10-20T00:00:00Z' }));
  await build(root, { now });
  const after = await rd(root, 'events.atom');
  assert.equal((after.match(new RegExp(`<id>${A}</id>`, 'g')) ?? []).length, 1);
  assert.equal(entryUpdated(before, A), '2026-10-01T00:00:00Z');
  assert.equal(entryUpdated(after, A), '2026-10-20T00:00:00Z');
  assert.equal(feedUpdated(after), '2026-10-20T00:00:00Z');
  assert.equal(entryUpdated(after, B), entryUpdated(before, B));
  assert.match(after, /Venue moved/);
});

test('cancellation keeps the entry, labels it, and drops the CTA', async () => {
  const root = await project({ a: a({ registration: { required: true, status: 'open', url: 'https://example.org/reg' } }), b: b() });
  await build(root, { now });
  assert.match(await rd(root, 'events/a/index.html'), /class="cta"/);
  await write(root, 'a', a({ status: 'cancelled', registration: { required: true, status: 'open', url: 'https://example.org/reg' }, updated_at: '2026-10-21T00:00:00Z' }));
  await build(root, { now });
  const xml = await rd(root, 'events.atom');
  assert.ok(xml.includes(`<id>${A}</id>`));
  assert.ok(xml.includes('<title>Cancelled: Alpha</title>'));
  assert.equal(entryUpdated(xml, A), '2026-10-21T00:00:00Z');
  const page = await rd(root, 'events/a/index.html');
  assert.ok(!page.includes('class="cta"'));
  assert.match(page, /Cancelled/);
});

test('disabled feed writes no atom file and no link', async () => {
  const root = await project({ a: a() });
  await writeFile(join(root, 'site.config.json'), JSON.stringify({ ...config, feed: { ...config.feed, enabled: false } }));
  const r = await build(root, { now });
  assert.deepEqual((await readdir(r.outDir)).sort(), ['.nojekyll', 'events', 'events.ics', 'index.html', 'robots.txt', 'sitemap.xml', 'styles.css']);
  assert.ok(!(await rd(root, 'index.html')).includes('atom'));
  assert.ok(!(await rd(root, 'events/a/index.html')).includes('atom'));
});

test('custom feed path is used', async () => {
  const root = await project({ a: a() });
  await writeFile(join(root, 'site.config.json'), JSON.stringify({ ...config, feed: { ...config.feed, path: 'feeds/all.atom' } }));
  await build(root, { now });
  assert.match(await rd(root, 'feeds/all.atom'), /rel="self"[^>]*feeds\/all\.atom/);
  assert.match(await rd(root, 'index.html'), /href="feeds\/all\.atom"/);
});
