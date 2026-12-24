import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from '../src/build.ts';
import { doc, project } from './helpers.ts';

test('build writes expected files and keeps source bytes', async () => {
  const src = JSON.stringify(doc(), null, 4);
  const root = await project({ one: src });
  const r = await build(root, { now: new Date('2026-10-30T00:00:00Z') });
  assert.equal(r.errors.length, 0);
  assert.deepEqual((await readdir(r.outDir)).sort(), ['.nojekyll', 'events', 'events.atom', 'events.ics', 'index.html', 'robots.txt', 'sitemap.xml', 'styles.css']);
  assert.equal(await readFile(join(r.outDir, 'events/one/event.openajang.json'), 'utf8'), src);
  assert.deepEqual((await readdir(join(r.outDir, 'events/one'))).sort(), ['event.openajang.json', 'index.html']);
  for (const name of ['sitemap.xml', 'robots.txt', 'styles.css']) {
    const content = await readFile(join(r.outDir, name), 'utf8');
    assert.ok(content.trim().length > 0, `${name} should be non-empty`);
  }
});

test('build copies custom templates/styles.css over default stylesheet', async () => {
  const root = await project({ one: doc() });
  await mkdir(join(root, 'templates'));
  await writeFile(join(root, 'templates/styles.css'), '/* custom-theme */\nbody { color: navy; }\n');
  const r = await build(root, { now: new Date('2026-10-30T00:00:00Z') });
  assert.equal(r.errors.length, 0);
  assert.equal(await readFile(join(r.outDir, 'styles.css'), 'utf8'), '/* custom-theme */\nbody { color: navy; }\n');
});

test('build falls back to built-in styles.css when templates/ only overrides HTML', async () => {
  const root = await project({ one: doc() });
  await mkdir(join(root, 'templates'), { recursive: true });
  await writeFile(join(root, 'templates/index.liquid'), '<!doctype html><html><body><h1>{{ site_title }}</h1></body></html>');
  const r = await build(root, { now: new Date('2026-10-30T00:00:00Z') });
  assert.equal(r.errors.length, 0);
  assert.match(await readFile(join(r.outDir, 'index.html'), 'utf8'), /<h1>Test &amp; Co<\/h1>/);
  assert.match(await readFile(join(r.outDir, 'styles.css'), 'utf8'), /--accent/);
});

test('build writes nothing when a document is invalid', async () => {
  const root = await project({ bad: { nope: 1 } });
  const r = await build(root);
  assert.equal(r.errors.length, 1);
  await assert.rejects(readdir(r.outDir));
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const OWN_IMAGE = 'https://example.org/events/images/abc.png';

test('build publishes images/ next to the events', async () => {
  const root = await project({ one: doc({ image: { url: OWN_IMAGE } }) });
  await mkdir(join(root, 'images'));
  await writeFile(join(root, 'images/abc.png'), PNG);
  const r = await build(root, { now: new Date('2026-10-30T00:00:00Z') });
  assert.equal(r.errors.length, 0);
  assert.deepEqual(await readFile(join(r.outDir, 'images/abc.png')), PNG);
});

test('build fails before writing when an own-site image is not in the repository', async () => {
  const root = await project({ one: doc({ image: { url: OWN_IMAGE } }) });
  const r = await build(root);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0]!.messages[0]!, /images\/abc\.png is not in the repository/);
  await assert.rejects(readdir(r.outDir));
});

test('build rejects an own-site image path that leaves images/', async () => {
  const root = await project({ one: doc({ image: { url: 'https://example.org/events/images/..%2Fsite.config.json' } }) });
  const r = await build(root);
  assert.equal(r.errors.length, 1);
});

test('build leaves other hosts alone and works without an images/ directory', async () => {
  const root = await project({ one: doc({ image: { url: 'https://cdn.example.org/cover.png' } }) });
  const r = await build(root, { now: new Date('2026-10-30T00:00:00Z') });
  assert.equal(r.errors.length, 0);
  assert.equal((await readdir(r.outDir)).includes('images'), false);
});
