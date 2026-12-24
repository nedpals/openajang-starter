import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { pagesUrlFromRemote, setup } from '../src/setup.ts';
import { project } from './helpers.ts';

const example = { base_url: 'https://example-community.github.io/community-events/', title: 'Example', organization: { name: 'Example' }, feed: { id: 'https://example-community.github.io/community-events/events.atom', path: 'events.atom' } };

test('infers project and user Pages URLs from GitHub remotes', () => {
  assert.equal(pagesUrlFromRemote('git@github.com:MyOrg/Events.git'), 'https://myorg.github.io/Events/');
  assert.equal(pagesUrlFromRemote('https://github.com/MyOrg/MyOrg.github.io.git'), 'https://myorg.github.io/');
  assert.equal(pagesUrlFromRemote('https://other.example/org/repo'), null);
});

test('setup initializes example URLs once and preserves a configured feed identity', async () => {
  const root = await project({});
  const file = join(root, 'site.config.json');
  await writeFile(file, JSON.stringify(example));
  await setup(root, 'https://events.example/');
  const result = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(result.base_url, 'https://events.example/');
  assert.equal(result.feed.id, 'https://events.example/events.atom');
  await assert.rejects(setup(root, 'https://new.example/'), /keep feed.id stable/);
});

test('guided setup saves publisher details and removes unused example fields', async () => {
  const root = await project({});
  const file = join(root, 'site.config.json');
  await writeFile(file, JSON.stringify({ ...example, description: 'Example description', organization: { name: 'Example', url: 'https://example.org' } }));
  const answers = ['https://community.example/', ' Community Events ', '', ' Our Community ', '', 'fil'];
  await setup(root, 'https://inferred.example/', async (label, initial) => {
    if (label === 'Site URL') assert.equal(initial, 'https://inferred.example/');
    return answers.shift()!;
  });
  const result = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(result, {
    base_url: 'https://community.example/',
    title: 'Community Events',
    organization: { name: 'Our Community' },
    feed: { id: 'https://community.example/events.atom', path: 'events.atom' },
    language: 'fil'
  });
});

test('guided setup cancellation leaves the original configuration unchanged', async () => {
  const root = await project({});
  const file = join(root, 'site.config.json');
  const original = JSON.stringify(example);
  await writeFile(file, original);
  let questions = 0;
  await assert.rejects(setup(root, 'https://events.example/', async () => {
    if (questions++ === 0) return 'https://events.example/';
    throw new Error('cancelled');
  }), /cancelled/);
  assert.equal(await readFile(file, 'utf8'), original);
});

test('guided setup retries invalid answers without discarding earlier details', async () => {
  const root = await project({});
  const file = join(root, 'site.config.json');
  const original = JSON.stringify(example);
  await writeFile(file, original);
  const answers = [
    ['Site URL', 'http://events.example/'],
    ['Site URL', 'https://events.example/'],
    ['Site title', ' '],
    ['Site title', 'Community Events'],
    ['Description (optional)', 'Meetups and workshops'],
    ['Organization name', ' '],
    ['Organization name', 'Our Community'],
    ['Organization website (optional)', 'javascript:alert(1)'],
    ['Organization website (optional)', 'https://community.example/'],
    ['Language', ' '],
    ['Language', 'en']
  ];
  await setup(root, 'https://events.example/', async (label) => {
    const next = answers.shift();
    assert.ok(next, `Unexpected prompt: ${label}`);
    assert.ok(label.endsWith(next[0]), `Expected ${next[0]}, got ${label}`);
    assert.equal(await readFile(file, 'utf8'), original);
    return next[1];
  });
  assert.equal(answers.length, 0);
  const result = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(result.base_url, 'https://events.example/');
  assert.equal(result.title, 'Community Events');
  assert.equal(result.description, 'Meetups and workshops');
  assert.deepEqual(result.organization, { name: 'Our Community', url: 'https://community.example/' });
  assert.equal(result.language, 'en');
});

test('guided setup refuses an already configured site before asking questions', async () => {
  const root = await project({});
  const file = join(root, 'site.config.json');
  const original = await readFile(file, 'utf8');
  let questions = 0;
  await assert.rejects(setup(root, undefined, async () => {
    questions++;
    return '';
  }), /keep feed.id stable/);
  assert.equal(questions, 0);
  assert.equal(await readFile(file, 'utf8'), original);
});

test('interactive CLI fails promptly without a terminal and leaves configuration unchanged', async () => {
  const root = await project({});
  const file = join(root, 'site.config.json');
  await writeFile(file, JSON.stringify(example));
  const original = await readFile(file, 'utf8');
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
  const result = spawnSync(process.execPath, [cli, 'setup', '--interactive'], { cwd: root, input: '', encoding: 'utf8', timeout: 5000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /requires a terminal/);
  assert.equal(await readFile(file, 'utf8'), original);
});
