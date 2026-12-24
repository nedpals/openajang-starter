import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { contrast, loadConfig } from '../src/config.ts';
import { config, project } from './helpers.ts';

const load = async (over: Record<string, unknown>) => {
  const root = await project({});
  await writeFile(join(root, 'site.config.json'), JSON.stringify({ ...config, ...over }));
  return loadConfig(root);
};

test('brand colors must stay readable against the page background', async () => {
  assert.ok(contrast('#000000', '#ffffff') > 20.9);
  assert.equal((await load({ branding: { accent: '#0b5cad', accent_dark: '#7ab7ff' } })).branding?.accent, '#0b5cad');
  await assert.rejects(load({ branding: { accent: '#ffcc00' } }), /contrast ratio of at least 4\.5:1 against #faf9f6/);
  await assert.rejects(load({ branding: { accent_dark: '#222222' } }), /against #141413/);
  await assert.rejects(load({ branding: { accent: 'red' } }), /#rrggbb/);
});

test('feed.updated_at and lifecycle settings are validated', async () => {
  assert.equal((await load({ feed: { ...config.feed, updated_at: '2026-10-06T12:00:00Z' }, lifecycle: { unknown_end_hours: 12 } })).lifecycle?.unknown_end_hours, 12);
  await assert.rejects(load({ feed: { ...config.feed, updated_at: 'yesterday' } }), /RFC 3339/);
  await assert.rejects(load({ lifecycle: { unknown_end_hours: 0 } }));
});

test('Pages resolves template URL while keeping feed identity stable across domain changes', async () => {
  const root = await project({});
  const templateBase = 'https://example-community.github.io/community-events/';
  await writeFile(join(root, 'site.config.json'), JSON.stringify({ ...config, base_url: templateBase, feed: { id: `${templateBase}events.atom` } }));
  const oldUrl = process.env.OPENAJANG_PAGES_URL;
  const oldId = process.env.GITHUB_REPOSITORY_ID;
  try {
    process.env.GITHUB_REPOSITORY_ID = '12345';
    process.env.OPENAJANG_PAGES_URL = 'https://org.github.io/events';
    const first = await loadConfig(root);
    process.env.OPENAJANG_PAGES_URL = 'https://events.example';
    const moved = await loadConfig(root);
    assert.equal(first.base_url, 'https://org.github.io/events/');
    assert.equal(moved.base_url, 'https://events.example/');
    assert.equal(first.feed.id, moved.feed.id);
    assert.equal(first.feed.id, 'tag:github.com,2008:repository/12345/events');
  } finally {
    if (oldUrl === undefined) delete process.env.OPENAJANG_PAGES_URL; else process.env.OPENAJANG_PAGES_URL = oldUrl;
    if (oldId === undefined) delete process.env.GITHUB_REPOSITORY_ID; else process.env.GITHUB_REPOSITORY_ID = oldId;
  }
});
