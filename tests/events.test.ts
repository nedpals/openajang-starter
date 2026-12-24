import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventSpan, loadEvents, timing } from '../src/events.ts';
import { config, doc, project } from './helpers.ts';

test('invalid document is reported', async () => {
  const root = await project({ good: doc(), bad: doc({ status: 'nope' }), 'Bad-Slug': doc({ url: 'https://example.org/x' }) });
  const { events, errors } = await loadEvents(root, config);
  assert.deepEqual(events.map((e) => e.slug), ['good']);
  assert.deepEqual(errors.map((e) => e.file).sort(), ['events/Bad-Slug.openajang.json', 'events/bad.openajang.json']);
  assert.equal(events[0].document_url, 'https://example.org/events/events/good/event.openajang.json');
});

test('duplicate IDs are an error for both files', async () => {
  const root = await project({ a: doc(), b: doc({ title: 'Two' }) });
  const { events, errors } = await loadEvents(root, config);
  assert.equal(events.length, 0);
  assert.deepEqual(errors.map((e) => e.file), ['events/a.openajang.json', 'events/b.openajang.json']);
});

test('date-only timing is conservative near the day boundary', () => {
  const e = doc({ starts_at: '2026-11-03', ends_at: '2026-11-03' }) as never;
  assert.equal(timing(e, new Date('2026-11-03T20:00:00Z')), 'ongoing');
  assert.equal(timing(e, new Date('2026-11-04T11:00:00Z')), 'ongoing');
  assert.equal(timing(e, new Date('2026-11-04T12:00:00Z')), 'past');
  const tz = doc({ starts_at: '2026-11-03', time_zone: 'Asia/Manila' }) as never;
  assert.equal(timing(tz, new Date('2026-11-03T15:59:00Z')), 'ongoing');
  assert.equal(timing(tz, new Date('2026-11-03T16:00:00Z')), 'past');
  assert.equal(timing(tz, new Date('2026-11-02T15:59:00Z')), 'upcoming');
});

test('an event with no end time is never called ongoing or over on a guess', () => {
  const e = doc({ starts_at: '2026-11-14T10:00:00+08:00' }) as never;
  const start = Date.parse('2026-11-14T10:00:00+08:00');
  assert.equal(timing(e, new Date(start - 1)), 'upcoming');
  assert.equal(timing(e, new Date(start + 7 * 3600000)), 'started', 'no longer ends after six hours');
  assert.equal(timing(e, new Date(start + 23 * 3600000)), 'started');
  assert.equal(timing(e, new Date(start + 24 * 3600000)), 'past', 'default listing window is 24 hours');
  assert.equal(timing(e, new Date(start + 3 * 3600000), 2), 'past', 'the window is configurable');
  const ended = doc({ starts_at: '2026-11-14T10:00:00+08:00', ends_at: '2026-11-14T12:00:00+08:00' }) as never;
  assert.equal(timing(ended, new Date(start + 3600000)), 'ongoing');
  assert.equal(timing(ended, new Date(start + 2 * 3600000)), 'past');
});

test('date-only eventSpan handles DST spring-forward and fall-back accurately', () => {
  const spring = eventSpan(doc({ starts_at: '2026-03-08', time_zone: 'America/New_York' }) as never);
  assert.equal(spring.start, Date.parse('2026-03-08T05:00:00Z'));
  assert.equal(spring.end, Date.parse('2026-03-09T04:00:00Z'));
  assert.equal((spring.end - spring.start) / 3600000, 23);
  assert.equal(spring.endKnown, true);

  const fall = eventSpan(doc({ starts_at: '2026-11-01', time_zone: 'America/New_York' }) as never);
  assert.equal(fall.start, Date.parse('2026-11-01T04:00:00Z'));
  assert.equal(fall.end, Date.parse('2026-11-02T05:00:00Z'));
  assert.equal((fall.end - fall.start) / 3600000, 25);
  assert.equal(fall.endKnown, true);

  assert.equal(timing(doc({ starts_at: '2026-03-08', time_zone: 'America/New_York' }) as never, new Date('2026-03-08T04:59:59Z')), 'upcoming');
  assert.equal(timing(doc({ starts_at: '2026-03-08', time_zone: 'America/New_York' }) as never, new Date('2026-03-09T03:59:59Z')), 'ongoing');
  assert.equal(timing(doc({ starts_at: '2026-03-08', time_zone: 'America/New_York' }) as never, new Date('2026-03-09T04:00:00Z')), 'past');
  assert.equal(timing(doc({ starts_at: '2026-11-01', time_zone: 'America/New_York' }) as never, new Date('2026-11-02T04:59:59Z')), 'ongoing');
  assert.equal(timing(doc({ starts_at: '2026-11-01', time_zone: 'America/New_York' }) as never, new Date('2026-11-02T05:00:00Z')), 'past');
});
