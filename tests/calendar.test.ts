import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from '../src/build.ts';
import { renderCalendar } from '../src/calendar.ts';
import { loadEvents } from '../src/events.ts';
import { config, doc, project } from './helpers.ts';

const timed = (over: Record<string, unknown> = {}) => doc({ ends_at: '2026-11-14T12:00:00+08:00', ...over });
const rd = (dir: string, rel: string) => readFile(join(dir, rel), 'utf8');

test('calendar wraps every exportable event in one VCALENDAR with CRLF lines', async () => {
  const root = await project({
    a: timed({ title: 'Tom, Jerry; & Co' }),
    b: timed({ url: 'https://example.org/e/two', title: 'Two', status: 'cancelled' })
  });
  const { events } = await loadEvents(root, config);
  const ics = renderCalendar(config, events);
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n'));
  assert.ok(ics.endsWith('END:VEVENT\r\nEND:VCALENDAR\r\n'));
  assert.equal(ics.match(/BEGIN:VCALENDAR/g)?.length, 1);
  assert.equal(ics.match(/BEGIN:VEVENT/g)?.length, 2);
  assert.ok(ics.includes('X-WR-CALNAME:Test & Co\r\n'));
  assert.ok(ics.includes('SUMMARY:Tom\\, Jerry\\; & Co'));
  assert.ok(ics.includes('DTSTART:20261114T020000Z'));
  assert.ok(ics.includes('STATUS:CANCELLED'));
  assert.ok(!/[^\r]\n/.test(ics), 'every line ends in CRLF');
  assert.equal(renderCalendar(config, events), ics);
});

test('calendar skips events core declines', async () => {
  const root = await project({ a: timed(), noend: doc({ url: 'https://example.org/e/noend' }), late: timed({ url: 'https://example.org/e/late', status: 'postponed', previous_starts_at: undefined }) });
  const { events } = await loadEvents(root, config);
  const ics = renderCalendar(config, events);
  assert.equal(ics.match(/BEGIN:VEVENT/g)?.length, 1);
  assert.ok(ics.includes('UID:https://example.org/e/one'));
});

test('long names fold at 75 octets without splitting characters', async () => {
  const cfg = { ...config, title: 'é'.repeat(80) };
  const ics = renderCalendar(cfg, []);
  for (const line of ics.split('\r\n')) assert.ok(new TextEncoder().encode(line).length <= 75, line);
  assert.equal(ics.replace(/\r\n /g, '').match(/X-WR-CALNAME:(.*)\r\n/)![1], cfg.title);
});

test('build writes events.ics, per-event ics, links, and warns for skipped events', async () => {
  const root = await project({ a: timed(), noend: doc({ url: 'https://example.org/e/noend' }) });
  const r = await build(root, { now: new Date('2026-10-30T00:00:00Z') });
  assert.deepEqual((await readdir(r.outDir)).sort(), ['.nojekyll', 'events', 'events.atom', 'events.ics', 'index.html', 'robots.txt', 'sitemap.xml', 'styles.css']);
  assert.deepEqual((await readdir(join(r.outDir, 'events/a'))).sort(), ['event.ics', 'event.openajang.json', 'index.html']);
  assert.ok(!(await readdir(join(r.outDir, 'events/noend'))).includes('event.ics'));
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /^noend: .*unknown end/);

  const index = await rd(r.outDir, 'index.html');
  assert.match(index, /<link rel="alternate" type="text\/calendar" href="events\.ics"/);
  assert.match(index, /href="webcal:\/\/example\.org\/events\/events\.ics"/);
  const page = await rd(r.outDir, 'events/a/index.html');
  assert.match(page, /<link rel="alternate" type="text\/calendar" href="\.\/event\.ics">/);
  assert.match(page, /<a href="\.\/event\.ics">Add to calendar<\/a>/);
  assert.ok(!(await rd(r.outDir, 'events/noend/index.html')).includes('event.ics'));
});

test('disabled calendar writes no ics and no links; feed is unaffected', async () => {
  const root = await project({ a: timed() });
  await writeFile(join(root, 'site.config.json'), JSON.stringify({ ...config, calendar: { enabled: false } }));
  const r = await build(root, { now: new Date('2026-10-30T00:00:00Z') });
  assert.deepEqual((await readdir(r.outDir)).sort(), ['.nojekyll', 'events', 'events.atom', 'index.html', 'robots.txt', 'sitemap.xml', 'styles.css']);
  assert.ok(!(await rd(r.outDir, 'index.html')).includes('text/calendar'));
  assert.ok(!(await rd(r.outDir, 'events/a/index.html')).includes('event.ics'));
  assert.equal(r.warnings.length, 0);
});

test('custom calendar path is used and must end in .ics', async () => {
  const root = await project({ a: timed() });
  await writeFile(join(root, 'site.config.json'), JSON.stringify({ ...config, calendar: { path: 'cal/all.ics' } }));
  const r = await build(root, { now: new Date('2026-10-30T00:00:00Z') });
  assert.match(await rd(r.outDir, 'cal/all.ics'), /BEGIN:VCALENDAR/);
  assert.match(await rd(r.outDir, 'index.html'), /href="cal\/all\.ics"/);
  await writeFile(join(root, 'site.config.json'), JSON.stringify({ ...config, calendar: { path: 'all.atom' } }));
  await assert.rejects(build(root), /calendar\.path/);
});
