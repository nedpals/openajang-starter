import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { doc, project } from './helpers.ts';
import sirv from 'sirv';
import { build } from '../src/build.ts';
import { verify } from '../src/verify.ts';

const fixture = () => project({ 'community-meetup-2026': doc({ id: 'urn:uuid:6f1c2a4e-3b7d-4c58-9a21-5d0e8b7a1f34', updated_at: '2026-10-30T08:00:00Z', location: { type: 'physical', physical: { name: 'Example Co-working Space' } } }) });
const fast = { tries: 2, delayMs: 10 };

async function serve(dir: string, overrides?: { jsonType?: string; feedType?: string }): Promise<{ server: Server; url: string }> {
  const files = sirv(dir, { dev: true });
  const server = createServer((req, res) => {
    if (overrides?.jsonType && req.url?.endsWith('.json')) res.setHeader('content-type', overrides.jsonType);
    if (overrides?.feedType && req.url?.endsWith('.atom')) res.setHeader('content-type', overrides.feedType);
    files(req, res);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` };
}

test('verify passes against a correctly served build and fails on wrong JSON type', async () => {
  const root = await fixture();
  const outDir = await mkdtemp(join(tmpdir(), 'oa-dist-'));
  const built = await build(root, { outDir });
  assert.equal(built.errors.length, 0);

  const good = await serve(outDir);
  try {
    const r = await verify(good.url, root, fast);
    assert.ok(r.ok, r.lines.join('\n'));
    assert.ok(r.lines.some((l) => l.startsWith('warn') && l.includes('Access-Control-Allow-Origin')));
  } finally {
    good.server.close();
  }

  const bad = await serve(outDir, { jsonType: 'text/plain' });
  try {
    const r = await verify(bad.url, root, fast);
    assert.equal(r.ok, false);
    assert.ok(r.lines.some((l) => l.startsWith('FAIL')));
  } finally {
    bad.server.close();
  }
});

test('verify rejects a base url without trailing slash', async () => {
  const r = await verify('http://127.0.0.1:1', await fixture());
  assert.equal(r.ok, false);
});

test('verify fails when the deployed content or feed is stale, not only when the id differs', async () => {
  const root = await fixture();
  const outDir = await mkdtemp(join(tmpdir(), 'oa-dist-'));
  await build(root, { outDir });
  const slug = 'community-meetup-2026';
  const jsonFile = join(outDir, 'events', slug, 'event.openajang.json');
  const original = await readFile(jsonFile, 'utf8');

  // same id, older updated_at and an old venue: an id-only check would pass
  const stale = JSON.parse(original);
  stale.updated_at = '2026-10-01T00:00:00Z';
  stale.location.physical.name = 'Old Venue';
  await writeFile(jsonFile, JSON.stringify(stale));
  let s = await serve(outDir);
  try {
    const r = await verify(s.url, root, fast);
    assert.equal(r.ok, false);
    assert.ok(r.lines.some((l) => l.startsWith('FAIL') && l.includes(slug) && /deployed updated_at is 2026-10-01T00:00:00Z/.test(l)), r.lines.join('\n'));
  } finally {
    s.server.close();
  }

  // same updated_at but different content
  stale.updated_at = JSON.parse(original).updated_at;
  await writeFile(jsonFile, JSON.stringify(stale));
  s = await serve(outDir);
  try {
    const r = await verify(s.url, root, fast);
    assert.ok(r.lines.some((l) => l.startsWith('FAIL') && /differs from the local file in location/.test(l)), r.lines.join('\n'));
  } finally {
    s.server.close();
  }

  // restore the document, age one feed entry
  await writeFile(jsonFile, original);
  const feedFile = join(outDir, 'events.atom');
  const feed = await readFile(feedFile, 'utf8');
  await writeFile(feedFile, feed.replace('<updated>2026-10-30T08:00:00Z</updated>\n    <link', '<updated>2026-10-29T08:00:00Z</updated>\n    <link'));
  s = await serve(outDir);
  try {
    const r = await verify(s.url, root, fast);
    assert.ok(r.lines.some((l) => l.startsWith('FAIL') && l.startsWith('FAIL feed') && /expected 2026-10-30T08:00:00Z/.test(l)), r.lines.join('\n'));
  } finally {
    s.server.close();
  }
});

test('verify retries until a lagging deploy catches up', async () => {
  const root = await fixture();
  const outDir = await mkdtemp(join(tmpdir(), 'oa-dist-'));
  await build(root, { outDir });
  const jsonFile = join(outDir, 'events', 'community-meetup-2026', 'event.openajang.json');
  const original = await readFile(jsonFile, 'utf8');
  await writeFile(jsonFile, original.replace('Example Co-working Space', 'Old Venue'));
  const s = await serve(outDir);
  setTimeout(() => void writeFile(jsonFile, original), 150);
  try {
    const r = await verify(s.url, root, { tries: 6, delayMs: 100 });
    assert.ok(r.ok, r.lines.join('\n'));
  } finally {
    s.server.close();
  }
});

test('verify reports feed warnings, requires HTML feed autodiscovery, and rejects invalid feed XML', async () => {
  const root = await fixture();
  const outDir = await mkdtemp(join(tmpdir(), 'oa-dist-'));
  await build(root, { outDir });
  const feedFile = join(outDir, 'events.atom');
  const originalFeed = await readFile(feedFile, 'utf8');

  // Removing the self link is a feed warning, not a failure.
  await writeFile(feedFile, originalFeed.replace(/^ {2}<link rel="self"[^>]*\/>\n/m, ''));
  let s = await serve(outDir);
  try {
    const r = await verify(s.url, root, fast);
    assert.ok(r.ok, r.lines.join('\n'));
    assert.ok(r.lines.some((l) => l.startsWith('warn') && l.includes('feed:') && l.includes('self')), r.lines.join('\n'));
  } finally {
    s.server.close();
  }

  // A malformed or DOCTYPE-bearing feed is rejected.
  await writeFile(feedFile, '<!DOCTYPE feed [<!ENTITY xxe "x">]><feed xmlns="http://www.w3.org/2005/Atom"/>');
  s = await serve(outDir);
  try {
    const r = await verify(s.url, root, fast);
    assert.equal(r.ok, false);
    assert.ok(r.lines.some((l) => l.startsWith('FAIL feed') && l.includes('DOCTYPE')), r.lines.join('\n'));
  } finally {
    s.server.close();
  }
  await writeFile(feedFile, originalFeed);

  // The index page must advertise the feed in <head> for autodiscovery.
  const indexFile = join(outDir, 'index.html');
  const originalIndex = await readFile(indexFile, 'utf8');
  await writeFile(indexFile, originalIndex.replace(/<link rel="alternate" type="application\/atom\+xml"[^>]*>\n?/, ''));
  s = await serve(outDir);
  try {
    const r = await verify(s.url, root, fast);
    assert.equal(r.ok, false);
    assert.ok(r.lines.some((l) => l.startsWith('FAIL') && l.includes('autodiscovery')), r.lines.join('\n'));
  } finally {
    s.server.close();
  }
  await writeFile(indexFile, originalIndex);
});

test('verify handles feed Content-Type rules, unusable entries, lagging autodiscovery, and fast-fails security XML errors', async () => {
  const root = await fixture();
  const outDir = await mkdtemp(join(tmpdir(), 'oa-dist-'));
  await build(root, { outDir });
  const feedFile = join(outDir, 'events.atom');
  const originalFeed = await readFile(feedFile, 'utf8');
  const indexFile = join(outDir, 'index.html');
  const originalIndex = await readFile(indexFile, 'utf8');

  // application/xml warns; non-XML fails.
  let s = await serve(outDir, { feedType: 'application/xml; charset=utf-8' });
  try {
    const r = await verify(s.url, root, fast);
    assert.ok(r.ok, r.lines.join('\n'));
    assert.ok(r.lines.some((l) => l.startsWith('warn') && l.includes('application/xml, expected application/atom+xml')), r.lines.join('\n'));
  } finally {
    s.server.close();
  }

  s = await serve(outDir, { feedType: 'text/plain' });
  try {
    const r = await verify(s.url, root, fast);
    assert.equal(r.ok, false);
    assert.ok(r.lines.some((l) => l.startsWith('FAIL') && l.includes('text/plain') && l.includes('application/atom+xml')), r.lines.join('\n'));
  } finally {
    s.server.close();
  }

  // Entry with no typed OpenAjang document link is unusable and fails verification.
  await writeFile(feedFile, originalFeed.replace(/ {4}<link rel="alternate" type="application\/vnd\.openajang\+json"[^>]*\/>\n/, ''));
  s = await serve(outDir);
  try {
    const r = await verify(s.url, root, fast);
    assert.equal(r.ok, false);
    assert.ok(r.lines.some((l) => l.startsWith('FAIL feed') && l.includes('not usable')), r.lines.join('\n'));
  } finally {
    s.server.close();
  }

  // DOCTYPE fails immediately without sleeping through retry backoff.
  await writeFile(feedFile, '<!DOCTYPE feed><feed xmlns="http://www.w3.org/2005/Atom"/>');
  s = await serve(outDir);
  try {
    const start = Date.now();
    const r = await verify(s.url, root, { tries: 4, delayMs: 2000 });
    assert.equal(r.ok, false);
    assert.ok(Date.now() - start < 1500, 'non-retryable DOCTYPE error should not wait through retries');
    assert.ok(r.lines.some((l) => l.startsWith('FAIL feed') && l.includes('DOCTYPE')), r.lines.join('\n'));
  } finally {
    s.server.close();
  }
  await writeFile(feedFile, originalFeed);

  // Index autodiscovery retries until a lagging deploy catches up.
  await writeFile(indexFile, originalIndex.replace(/<link rel="alternate" type="application\/atom\+xml"[^>]*>\n?/, ''));
  s = await serve(outDir);
  setTimeout(() => void writeFile(indexFile, originalIndex), 80);
  try {
    const r = await verify(s.url, root, { tries: 6, delayMs: 60 });
    assert.ok(r.ok, r.lines.join('\n'));
  } finally {
    s.server.close();
  }
});

test('verify checks the calendar files and fails when they are stale or missing', async () => {
  const root = await project({ 'community-meetup-2026': doc({ id: 'urn:uuid:6f1c2a4e-3b7d-4c58-9a21-5d0e8b7a1f34', ends_at: '2026-11-14T12:00:00+08:00', updated_at: '2026-10-30T08:00:00Z' }), 'no-end': doc({ url: 'https://example.org/e/no-end' }) });
  const outDir = await mkdtemp(join(tmpdir(), 'oa-dist-'));
  await build(root, { outDir });

  let s = await serve(outDir);
  try {
    const r = await verify(s.url, root, fast);
    assert.ok(r.ok, r.lines.join('\n'));
    assert.ok(r.lines.some((l) => l.startsWith('ok') && l.startsWith('ok   calendar') && l.includes('text/calendar')), r.lines.join('\n'));
    assert.ok(r.lines.some((l) => l.includes('community-meetup-2026: event.ics matches')), r.lines.join('\n'));
    assert.ok(!r.lines.some((l) => l.includes('no-end: event.ics')), 'declined events are not expected');
  } finally {
    s.server.close();
  }

  const one = join(outDir, 'events/community-meetup-2026/event.ics');
  await writeFile(one, (await readFile(one, 'utf8')).replace('Hall', 'Old Hall'));
  await rm(join(outDir, 'events.ics'));
  s = await serve(outDir);
  try {
    const r = await verify(s.url, root, fast);
    assert.equal(r.ok, false);
    assert.ok(r.lines.some((l) => l.startsWith('FAIL calendar') && l.includes('HTTP 404')), r.lines.join('\n'));
    assert.ok(r.lines.some((l) => l.startsWith('FAIL community-meetup-2026: event.ics') && /differs from a fresh build/.test(l)), r.lines.join('\n'));
  } finally {
    s.server.close();
  }
});
