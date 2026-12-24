import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkUpdated } from '../src/check-updated.ts';
import { doc } from './helpers.ts';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
const put = (root: string, name: string, d: unknown) => writeFile(join(root, 'events', `${name}.openajang.json`), JSON.stringify(d));

async function repo(sub = ''): Promise<{ top: string; root: string }> {
  const top = await mkdtemp(join(tmpdir(), 'oa-git-'));
  const root = join(top, sub);
  await mkdir(join(root, 'events'), { recursive: true });
  git(top, 'init', '-q');
  git(top, 'config', 'user.name', 'T');
  git(top, 'config', 'user.email', 't@example.org');
  git(top, 'config', 'commit.gpgsign', 'false');
  return { top, root };
}
const commit = (top: string) => (git(top, 'add', '-A'), git(top, 'commit', '-q', '-m', 'x'));

test('a missing base is reported as unavailable, not as a pass', async () => {
  const { top, root } = await repo();
  await put(root, 'a', doc());
  commit(top);
  const r = await checkUpdated(root, 'HEAD~1');
  assert.equal(r.baseline.status, 'unavailable');
  assert.match((r.baseline as { reason: string }).reason, /not a commit/);
  assert.deepEqual(r.findings, []);
  assert.equal((await checkUpdated(root, 'HEAD')).baseline.status, 'ok');
});

test('content change without updated_at is reported, with updated_at is fine', async () => {
  const { top, root } = await repo();
  await put(root, 'a', doc());
  await put(root, 'b', doc({ url: 'https://example.org/e/two' }));
  commit(top);
  await put(root, 'a', doc({ title: 'Changed' }));
  const { findings: found } = await checkUpdated(root, 'HEAD');
  assert.equal(found.length, 1);
  assert.equal(found[0].file, 'events/a.openajang.json');
  assert.equal(found[0].level, 'warning', 'a title edit is editorial');
  await put(root, 'a', doc({ title: 'Changed', updated_at: '2026-10-05T00:00:00Z' }));
  assert.deepEqual((await checkUpdated(root, 'HEAD')).findings, []);
});

test('key order and new files are not findings', async () => {
  const { top, root } = await repo();
  await put(root, 'a', doc());
  commit(top);
  await put(root, 'a', Object.fromEntries(Object.entries(doc()).reverse()));
  await put(root, 'new', doc({ url: 'https://example.org/e/new' }));
  assert.deepEqual((await checkUpdated(root, 'HEAD')).findings, []);
});

test('id change and deletion are reported', async () => {
  const { top, root } = await repo();
  await put(root, 'a', doc({ id: 'urn:uuid:11111111-1111-4111-8111-111111111111' }));
  await put(root, 'b', doc({ url: 'https://example.org/e/two' }));
  commit(top);
  await put(root, 'a', doc({ id: 'urn:uuid:22222222-2222-4222-8222-222222222222', updated_at: '2026-10-05T00:00:00Z' }));
  await rm(join(root, 'events', 'b.openajang.json'));
  const { findings: found } = await checkUpdated(root, 'HEAD');
  assert.match(found.find((f) => f.file.includes('/a.'))!.message, /id changed/);
  assert.match(found.find((f) => f.file.includes('/b.'))!.message, /set status cancelled instead/);
});

test('works when the starter lives in a subdirectory', async () => {
  const { top, root } = await repo('starter');
  await put(root, 'a', doc());
  commit(top);
  await put(root, 'a', doc({ title: 'Changed' }));
  assert.equal((await checkUpdated(root, 'HEAD')).findings.length, 1);
});

const A = 'urn:uuid:11111111-1111-4111-8111-111111111111';
const putConfig = (root: string, over: Record<string, unknown> = {}) =>
  writeFile(join(root, 'site.config.json'), JSON.stringify({ base_url: 'https://example.org/events/', title: 'T', organization: { name: 'Org' }, feed: { id: 'https://example.org/events/events.atom' }, ...over }));

test('material change without a newer updated_at is an error; editorial change is a warning', async () => {
  const { top, root } = await repo();
  await put(root, 'a', doc({ id: A, tags: ['x'] }));
  await put(root, 'b', doc({ url: 'https://example.org/e/two' }));
  commit(top);
  await put(root, 'a', doc({ id: A, tags: ['y'] }));
  await put(root, 'b', doc({ url: 'https://example.org/e/two', location: { type: 'physical', physical: { name: 'Elsewhere' } } }));
  const { findings } = await checkUpdated(root, 'HEAD');
  const level = (n: string) => findings.find((f) => f.file.endsWith(`/${n}.openajang.json`))!.level;
  assert.equal(level('a'), 'warning');
  assert.equal(level('b'), 'error');
  assert.match(findings.find((f) => f.level === 'error')!.message, /Material change \(location\)/);
});

test('co_organizers change without a newer updated_at is an error', async () => {
  const { top, root } = await repo();
  await put(root, 'a', doc({ id: A }));
  commit(top);
  await put(root, 'a', doc({ id: A, co_organizers: [{ name: 'Partner' }] }));
  const { findings } = await checkUpdated(root, 'HEAD');
  assert.equal(findings.length, 1);
  assert.equal(findings[0].level, 'error');
  assert.match(findings[0].message, /Material change \(co_organizers\)/);
});

test('updated_at moving backwards is an error; equal instants in a different form count as non-advancing', async () => {
  const { top, root } = await repo();
  await put(root, 'a', doc({ updated_at: '2026-10-05T00:00:00Z' }));
  commit(top);
  await put(root, 'a', doc({ title: 'Changed', updated_at: '2026-10-04T00:00:00Z' }));
  assert.match((await checkUpdated(root, 'HEAD')).findings[0].message, /moved backwards/);
  await put(root, 'a', doc({ status: 'cancelled', updated_at: '2026-10-05T00:00:00+00:00' }));
  assert.match((await checkUpdated(root, 'HEAD')).findings[0].message, /Material change \(status\)/);
});

test('an updated_at bump with no other change is a warning', async () => {
  const { top, root } = await repo();
  await put(root, 'a', doc());
  commit(top);
  await put(root, 'a', doc({ updated_at: '2026-10-09T00:00:00Z' }));
  const { findings } = await checkUpdated(root, 'HEAD');
  assert.deepEqual(findings.map((f) => f.level), ['warning']);
});

test('a renamed file is a warning, keeps its comparison, and is not reported as a deletion', async () => {
  const { top, root } = await repo();
  await put(root, 'old', doc({ id: A }));
  commit(top);
  await rm(join(root, 'events', 'old.openajang.json'));
  await put(root, 'new', doc({ id: A, status: 'cancelled' }));
  const { findings } = await checkUpdated(root, 'HEAD');
  assert.ok(!findings.some((f) => /deleted/.test(f.message)));
  assert.ok(findings.some((f) => f.level === 'warning' && /Renamed from events\/old/.test(f.message) && /URLs change/.test(f.message)));
  assert.ok(findings.some((f) => f.level === 'error' && f.file === 'events/new.openajang.json' && /Material change \(status\)/.test(f.message)));
});

test('a deletion needs a feed.updated_at advance to be accepted', async () => {
  const { top, root } = await repo();
  await putConfig(root);
  await put(root, 'a', doc());
  commit(top);
  await rm(join(root, 'events', 'a.openajang.json'));
  assert.equal((await checkUpdated(root, 'HEAD')).findings[0].level, 'error');
  await putConfig(root, { feed: { id: 'https://example.org/events/events.atom', updated_at: '2026-10-09T00:00:00Z' } });
  assert.deepEqual((await checkUpdated(root, 'HEAD')).findings.map((f) => f.level), ['warning']);
});

test('feed-visible config changes are checked', async () => {
  const { top, root } = await repo();
  await putConfig(root);
  commit(top);
  await putConfig(root, { title: 'Renamed' });
  assert.deepEqual((await checkUpdated(root, 'HEAD')).findings.map((f) => f.level), ['warning']);
  await putConfig(root, { base_url: 'https://example.org/moved/' });
  assert.equal((await checkUpdated(root, 'HEAD')).findings[0].level, 'error');
  await putConfig(root, { base_url: 'https://example.org/moved/', feed: { id: 'https://example.org/events/events.atom', updated_at: '2026-10-09T00:00:00Z' } });
  assert.deepEqual((await checkUpdated(root, 'HEAD')).findings, []);
  await putConfig(root, { feed: { id: 'https://example.org/other.atom' } });
  assert.match((await checkUpdated(root, 'HEAD')).findings[0].message, /feed id must be permanent/);
});

test('organizer and url changes without a newer updated_at are errors', async () => {
  const { top, root } = await repo();
  await put(root, 'a', doc({ id: A }));
  await put(root, 'b', doc({ id: 'urn:uuid:22222222-2222-4222-8222-222222222222' }));
  commit(top);
  await put(root, 'a', doc({ id: A, organizer: { name: 'New Org' } }));
  await put(root, 'b', doc({ id: 'urn:uuid:22222222-2222-4222-8222-222222222222', url: 'https://example.org/e/moved' }));
  const { findings } = await checkUpdated(root, 'HEAD');
  assert.equal(findings.length, 2);
  const byName = (n: string) => findings.find((f) => f.file.endsWith(`/${n}.openajang.json`))!;
  assert.equal(byName('a').level, 'error');
  assert.match(byName('a').message, /Material change \(organizer\)/);
  assert.equal(byName('b').level, 'error');
  assert.match(byName('b').message, /Material change \(url\)/);
});

test('deletion is detected when the starter lives in a subdirectory', async () => {
  const { top, root } = await repo('starter');
  await put(root, 'a', doc());
  commit(top);
  await rm(join(root, 'events', 'a.openajang.json'));
  assert.match((await checkUpdated(root, 'HEAD')).findings[0].message, /deleted/);
});

test('initial configuration allows removing starter examples but still checks real events', async () => {
  const { top, root } = await repo();
  const exampleBase = 'https://example-community.github.io/community-events/';
  await putConfig(root, { base_url: exampleBase, feed: { id: `${exampleBase}events.atom` } });
  await put(root, 'sample', doc({ id: 'urn:uuid:6f1c2a4e-3b7d-4c58-9a21-5d0e8b7a1f34' }));
  await put(root, 'real', doc({ id: A }));
  commit(top);
  await putConfig(root, { base_url: 'https://org.github.io/events/', feed: { id: 'https://org.github.io/events/events.atom' } });
  await rm(join(root, 'events', 'sample.openajang.json'));
  await rm(join(root, 'events', 'real.openajang.json'));
  const { findings } = await checkUpdated(root, 'HEAD');
  assert.equal(findings.length, 1);
  assert.match(findings[0].message, /Event file was deleted/);
  assert.match(findings[0].file, /real/);
});
