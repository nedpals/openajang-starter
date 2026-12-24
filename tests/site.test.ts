import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OpenAjangEvent } from '@openajang/core';
import type { LoadedEvent, SiteConfig } from '../src/types.ts';
import { renderEventPage, renderIndex, resolveTemplatesDir, safeHref } from '../src/site.ts';
import { formatDateBadge, formatEditorialWhen } from '../src/summary.ts';

const config: SiteConfig = {
  base_url: 'https://example.org/events/',
  title: 'Org Events',
  description: 'Community calendar for talks, workshops, and meetups.',
  organization: { name: 'Org' },
  feed: { id: 'https://example.org/events/events.atom' }
};
const now = new Date('2026-10-30T00:00:00Z');

function make(slug: string, over: Partial<OpenAjangEvent> = {}): LoadedEvent {
  const event: OpenAjangEvent = {
    $schema: 'https://openajang.nedpals.xyz/schema/0.1/event.json',
    openajang: '0.1',
    type: 'event',
    url: `https://example.org/events/${slug}/`,
    title: 'Meetup',
    status: 'scheduled',
    starts_at: '2026-12-05T18:00:00+08:00',
    location: { type: 'physical', physical: { name: 'Hall' } },
    organizer: { name: 'Org' },
    registration: { required: true, status: 'open', url: 'https://example.org/reg' },
    updated_at: '2026-10-29T00:00:00Z',
    ...over
  };
  return {
    file: `events/${slug}.openajang.json`,
    slug,
    id: event.url,
    event,
    document_url: `https://example.org/events/${slug}/event.openajang.json`,
    page_url: `https://example.org/events/${slug}/`
  };
}

test('hostile text is escaped across title, summary, description, footer_note, image alt, tags, and JSON-LD', () => {
  const e = make('x', {
    title: '<img src=x onerror=alert(1)> </script>',
    summary: '<b>sum</b>',
    description: '<script>alert(1)</script>\n\nsecond',
    image: { url: 'https://cdn.example/cover.png', alt: '" onerror="alert(2)', width: 1200, height: 630 },
    tags: ['<svg onload=alert(3)>', 'community']
  });
  const hostileConfig = { ...config, footer_note: '<script>alert(4)</script>\nline2' };
  const idx = renderIndex(hostileConfig, [e], now);
  const page = renderEventPage(hostileConfig, e, now);

  for (const html of [idx, page]) {
    assert.ok(!html.includes('<img src=x'));
    assert.ok(!html.includes('<script>alert'));
    assert.ok(!html.includes('<svg onload'));
    assert.ok(!html.includes('" onerror="alert(2)'));
    assert.ok(!html.includes('<b>sum</b>'));
    // JSON-LD must not allow raw </script> breakout
    const jsonLdMatches = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    assert.ok(jsonLdMatches.length >= 1, 'expected JSON-LD script block');
    for (const m of jsonLdMatches) {
      assert.ok(!m[1]!.toLowerCase().includes('</script'), 'JSON-LD must escape </script>');
    }
  }
  assert.match(page, /&lt;script&gt;alert\(1\)&lt;\/script&gt;<\/p>\s*<p>second<\/p>/);
  assert.match(page, /&lt;script&gt;alert\(4\)&lt;\/script&gt;<br>line2/);
  assert.match(page, /&lt;svg onload=alert\(3\)&gt;/);
});

test('discovery links are in head on index and event pages', () => {
  const evtHead = renderEventPage(config, make('x', { ends_at: '2026-12-05T20:00:00+08:00' }), now).split('</head>')[0]!;
  assert.match(evtHead, /<link rel="alternate" type="application\/vnd\.openajang\+json" href="\.\/event\.openajang\.json">/);
  assert.match(evtHead, /<link rel="alternate" type="text\/calendar" href="\.\/event\.ics">/);

  const idxHead = renderIndex(config, [], now).split('</head>')[0]!;
  assert.match(idxHead, /<link rel="alternate" type="application\/atom\+xml" href="events\.atom"/);
  assert.match(idxHead, /<link rel="alternate" type="text\/calendar" href="events\.ics"/);
  assert.match(idxHead, /<link rel="stylesheet" href="styles\.css">/);
  assert.match(evtHead, /<link rel="stylesheet" href="\.\.\/\.\.\/styles\.css">/);
});

test('javascript: URLs are rejected for event, registration, ticket, organizer, and image URLs', () => {
  assert.equal(safeHref('javascript:alert(1)'), null);
  assert.equal(safeHref('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(safeHref('https://example.org/a?b=1&c=2'), 'https://example.org/a?b=1&c=2');

  const e = make('x', {
    url: 'javascript:alert(1)' as never,
    registration: { required: true, status: 'open', url: 'javascript:alert(2)' } as never,
    organizer: { name: 'Org', url: 'javascript:alert(3)' } as never,
    tickets: [{ id: 't1', name: 'GA', url: 'javascript:alert(4)' } as never],
    image: { url: 'javascript:alert(5)' } as never
  });
  const html = renderEventPage(config, e, now);
  assert.ok(!html.includes('javascript:'));
  assert.ok(!html.includes('class="cta"'));
  assert.ok(!html.includes('og:image'));
});

test('eventActionPolicy governs CTA labels, states, and deadlines', () => {
  const open = renderEventPage(config, make('open', { ends_at: '2026-12-05T20:00:00+08:00' }), now);
  assert.match(open, /<div class="event-cta" data-hide-past><a class="cta" href="https:\/\/example\.org\/reg" rel="noopener">Register<\/a><\/div>/);

  const waitlist = renderEventPage(
    config,
    make('wait', {
      ends_at: '2026-12-05T20:00:00+08:00',
      registration: { required: true, status: 'waitlist', url: 'https://example.org/wait' }
    }),
    now
  );
  assert.match(waitlist, /<a class="cta" href="https:\/\/example\.org\/wait" rel="noopener">Join waitlist<\/a>/);

  const closed = renderEventPage(
    config,
    make('closed', {
      ends_at: '2026-12-05T20:00:00+08:00',
      registration: { required: true, status: 'closed', url: 'https://example.org/reg' }
    }),
    now
  );
  assert.ok(!closed.includes('class="cta"'));
  assert.match(closed, /Registration closed\./);

  const notYetOpen = renderEventPage(
    config,
    make('soon', {
      ends_at: '2026-12-05T20:00:00+08:00',
      registration: { required: true, status: 'not_yet_open', opens_at: '2026-11-10T09:00:00+08:00' }
    }),
    now
  );
  assert.ok(!notYetOpen.includes('class="cta"'));
  assert.match(notYetOpen, /Registration opens .*Nov 10, 2026/);

  const expiredDeadline = renderEventPage(
    config,
    make('exp', {
      ends_at: '2026-12-05T20:00:00+08:00',
      registration: { required: true, status: 'open', closes_at: '2026-10-01T00:00:00Z', url: 'https://example.org/reg' }
    }),
    now
  );
  assert.match(expiredDeadline, /cta-quiet/);
  assert.match(expiredDeadline, />View registration<\/a>/);

  const futureOpens = renderEventPage(
    config,
    make('fop', {
      ends_at: '2026-12-05T20:00:00+08:00',
      registration: { required: true, status: 'open', opens_at: '2026-11-15T00:00:00Z', url: 'https://example.org/reg' }
    }),
    now
  );
  assert.match(futureOpens, /cta-quiet/);
  assert.match(futureOpens, />View registration<\/a>/);

  for (const status of ['cancelled', 'postponed', 'completed'] as const) {
    const html = renderEventPage(config, make(status, { status, status_note: 'Update note' }), now);
    assert.ok(!html.includes('class="cta"'), `${status} must have no CTA`);
  }

  const past = renderEventPage(config, make('old', { starts_at: '2026-01-10T18:00:00+08:00', ends_at: '2026-01-10T20:00:00+08:00' }), now);
  assert.ok(!past.includes('class="cta"'));
});

test('classifyPricing renders free/paid/mixed pills and omits unpublished', () => {
  const free = make('free', { tickets: [{ id: 't1', name: 'RSVP', price: { amount: '0', currency: 'USD' } }] });
  const paid = make('paid', { tickets: [{ id: 't1', name: 'Standard', price: { amount: '25', currency: 'USD' } }] });
  const mixed = make('mixed', {
    tickets: [
      { id: 't1', name: 'Community', price: { amount: '0', currency: 'USD' } },
      { id: 't2', name: 'Supporter', price: { amount: '50', currency: 'USD' } }
    ]
  });
  const unpub = make('unpub');

  assert.match(renderIndex(config, [free], now), /<span class="pill">Free<\/span>/);
  assert.match(renderEventPage(config, free, now), /<dt>Pricing<\/dt>\s*<dd>Free<\/dd>/);

  assert.match(renderIndex(config, [paid], now), /<span class="pill">Paid<\/span>/);
  assert.match(renderEventPage(config, paid, now), /<dt>Pricing<\/dt>\s*<dd>Paid<\/dd>/);

  assert.match(renderIndex(config, [mixed], now), /<span class="pill">Free &amp; paid<\/span>/);
  assert.match(renderEventPage(config, mixed, now), /<dt>Pricing<\/dt>\s*<dd>Free &amp; paid<\/dd>/);

  assert.ok(!renderIndex(config, [unpub], now).includes('<span class="pill">'));
  assert.ok(!renderEventPage(config, unpub, now).includes('<dt>Pricing</dt>'));
});

test('cover image renders on event page and index card with alt, width, and height', () => {
  const e = make('img', {
    image: { url: 'https://cdn.example/hero.webp', alt: 'Crowd at venue', width: 1600, height: 900 }
  });
  const idx = renderIndex(config, [e], now);
  assert.match(idx, /class="event-row has-image"/);
  assert.match(idx, /<img class="event-thumb" src="https:\/\/cdn\.example\/hero\.webp" alt="Crowd at venue" width="1600" height="900"/);

  const page = renderEventPage(config, e, now);
  assert.match(page, /<figure class="event-cover">\s*<img src="https:\/\/cdn\.example\/hero\.webp" alt="Crowd at venue" width="1600" height="900"/);

  const noImg = make('noimg');
  assert.ok(!renderIndex(config, [noImg], now).includes('event-thumb'));
  assert.ok(!renderEventPage(config, noImg, now).includes('event-cover'));
});

test('past scheduled event is not under Upcoming', () => {
  const past = make('old', { title: 'Old One', starts_at: '2026-01-10T18:00:00+08:00' });
  const html = renderIndex(config, [past, make('new', { title: 'New One' })], now);
  const upcoming = html.slice(html.indexOf('<h2>Upcoming'), html.indexOf('<details'));
  assert.match(upcoming, /New One/);
  assert.ok(!upcoming.includes('Old One'));
  assert.match(html.slice(html.indexOf('<details')), /Old One/);
});

test('timing labels carry the event span so a browser can refresh them, with a no-script notice', () => {
  const html = renderIndex(config, [make('a'), make('open', { starts_at: '2026-10-29T10:00:00+08:00' })], now);
  assert.match(html, /<li class="event-row" data-start="\d+" data-end="\d+" data-end-known="0" data-slug="a">/);
  assert.match(html, /<noscript>.*may be out of date/s);
  assert.match(html, /<script>.*Date\.now\(\)/s);
  for (const g of ['ongoing', 'started', 'upcoming', 'past']) assert.match(html, new RegExp(`data-group="${g}"`));
  const started = html.slice(html.indexOf('data-group="started"'), html.indexOf('data-group="upcoming"'));
  assert.match(started, /Started \(end time not published\)/);
  assert.match(started, /data-slug="open"/);
  assert.match(renderEventPage(config, make('a', { ends_at: '2026-12-05T20:00:00+08:00' }), now), /<body data-start="\d+" data-end="\d+" data-end-known="1">/);
  assert.ok(!renderIndex(config, [], now).includes('Date.now()'));
});

test('lifecycle badges stay fixed while timing badges are refreshable', () => {
  const cancelled = renderIndex(config, [make('c', { status: 'cancelled' })], now);
  assert.match(cancelled, /<span class="badge alert">Cancelled<\/span>/);
  assert.ok(!/<h3[^>]*>.*data-timing/.test(cancelled));
  assert.match(renderIndex(config, [make('u')], now), /<span class="badge" data-timing hidden><\/span>/);
});

test('editorial date helpers preserve exact precision without timezone shift', () => {
  const timedSameDay = make('t1', { starts_at: '2026-11-14T10:00:00+08:00', ends_at: '2026-11-14T12:00:00+08:00' }).event;
  assert.deepEqual(formatDateBadge(timedSameDay, 'en'), { month: 'Nov', day: '14', year: '2026', weekday: 'Sat' });
  assert.equal(formatEditorialWhen(timedSameDay, 'en'), 'Sat, Nov 14, 2026 · 10:00–12:00 UTC+08:00');

  const timedNoEnd = make('t2', { starts_at: '2026-11-14T10:00:00+08:00', ends_at: undefined }).event;
  assert.equal(formatEditorialWhen(timedNoEnd, 'en'), 'Sat, Nov 14, 2026 · 10:00 UTC+08:00');

  const timedCrossDay = make('t3', { starts_at: '2026-11-14T10:00:00+08:00', ends_at: '2026-11-15T18:00:00+08:00' }).event;
  assert.equal(formatEditorialWhen(timedCrossDay, 'en'), 'Sat, Nov 14, 2026 10:00 UTC+08:00 – Sun, Nov 15, 2026 18:00 UTC+08:00');

  const dateOnlySingle = make('d1', { starts_at: '2026-11-03', ends_at: undefined }).event;
  assert.equal(formatEditorialWhen(dateOnlySingle, 'en'), 'Tue, Nov 3, 2026');
  assert.match(renderEventPage(config, make('d1', { starts_at: '2026-11-03' }), now), /\(hours not published\)/);

  const dateOnlyMulti = make('d2', { starts_at: '2026-11-03', ends_at: '2026-11-05' }).event;
  assert.equal(formatEditorialWhen(dateOnlyMulti, 'en'), 'Tue, Nov 3 – Thu, Nov 5, 2026');

  // Verify near-midnight offset never shifts badge to previous/next day
  const lateNight = make('t4', { starts_at: '2026-11-14T00:30:00+08:00' }).event;
  assert.deepEqual(formatDateBadge(lateNight, 'en'), { month: 'Nov', day: '14', year: '2026', weekday: 'Sat' });
});

test('event pages attribute neutrally and branding accent CSS only emits when configured', () => {
  const plainPage = renderEventPage(config, make('a'), now);
  assert.ok(!plainPage.includes('<style>'));
  assert.ok(!/Official/i.test(plainPage));

  const styledPage = renderEventPage(
    {
      ...config,
      organization: { name: 'Org', url: 'https://org.example' },
      footer_note: 'Contact <us>',
      branding: { accent: '#0d4f8b', accent_dark: '#7cb7f5' }
    },
    make('a'),
    now
  );
  assert.ok(!/Official/i.test(styledPage));
  assert.match(styledPage, /Event page<\/a>/);
  assert.match(styledPage, /Listed by <a href="https:\/\/org\.example\/" rel="noopener">Org<\/a>\. Event details come from the OpenAjang document/);
  assert.match(styledPage, /Contact &lt;us&gt;/);
  assert.match(styledPage, /:root\{--accent:#0d4f8b\}@media\(prefers-color-scheme:dark\)\{:root\{--accent:#7cb7f5\}\}/);
  assert.match(renderIndex(config, [], now), /Listed by Org/);
});

test('event page renders co_organizers alongside organizer', () => {
  const html = renderEventPage(
    config,
    make('co', { co_organizers: [{ name: 'Partner A', url: 'https://a.example' }, { name: 'Partner B' }] }),
    now
  );
  assert.match(html, /<dt>Co-organizers<\/dt>\s*<dd><a href="https:\/\/a\.example\/" rel="noopener">Partner A<\/a>, Partner B<\/dd>/);
});

test('event page handles optional virtual url and status without undefined', () => {
  const tba = renderEventPage(config, make('tba', { location: { type: 'virtual', virtual: { status: 'to_be_announced' } } }), now);
  assert.ok(!tba.includes('undefined'));
  assert.match(tba, /Online <span class="muted">\(link to be announced\)<\/span>/);

  const instr = renderEventPage(config, make('instr', { location: { type: 'virtual', virtual: { platform: 'Zoom', instructions: 'Link emailed after RSVP' } } }), now);
  assert.ok(!instr.includes('undefined'));
  assert.match(instr, /Online \(Zoom\)<br><span class="muted">Link emailed after RSVP<\/span>/);

  const tent = renderEventPage(config, make('tent', { location: { type: 'virtual', virtual: { status: 'tentative', url: 'https://meet.example/room' } } }), now);
  assert.match(tent, /Online: <a href="https:\/\/meet\.example\/room" rel="noopener">https:\/\/meet\.example\/room<\/a> <span class="muted">\(tentative\)<\/span>/);
});

test('full Open Graph, Twitter Cards, and conservative canonical rules', () => {
  const idxHead = renderIndex({ ...config, language: 'en-US' }, [], now).split('</head>')[0]!;
  assert.match(idxHead, /<link rel="canonical" href="https:\/\/example\.org\/events\/">/);
  assert.match(idxHead, /<meta property="og:type" content="website">/);
  assert.match(idxHead, /<meta property="og:site_name" content="Org Events">/);
  assert.match(idxHead, /<meta property="og:locale" content="en-US">/);
  assert.match(idxHead, /<meta name="twitter:card" content="summary">/);

  const selfHosted = renderEventPage(
    config,
    make('og', {
      title: 'A & "B"',
      summary: 'Desc <tag>',
      image: { url: 'https://cdn.example/cover.png', alt: 'Banner', width: 1200, height: 630 }
    }),
    now
  ).split('</head>')[0]!;
  assert.match(selfHosted, /<link rel="canonical" href="https:\/\/example\.org\/events\/og\/">/);
  assert.match(selfHosted, /<meta property="og:title" content="A &amp; (?:&quot;|&#34;)B(?:&quot;|&#34;)">/);
  assert.match(selfHosted, /<meta property="og:description" content="Desc &lt;tag&gt;">/);
  assert.match(selfHosted, /<meta property="og:image" content="https:\/\/cdn\.example\/cover\.png">/);
  assert.match(selfHosted, /<meta property="og:image:alt" content="Banner">/);
  assert.match(selfHosted, /<meta property="og:image:width" content="1200">/);
  assert.match(selfHosted, /<meta property="og:image:height" content="630">/);
  assert.match(selfHosted, /<meta name="twitter:card" content="summary_large_image">/);
  assert.match(selfHosted, /<meta name="twitter:image" content="https:\/\/cdn\.example\/cover\.png">/);
  assert.match(selfHosted, /<meta name="twitter:image:alt" content="Banner">/);

  const external = renderEventPage(config, make('ext', { url: 'https://external.example/event' }), now).split('</head>')[0]!;
  assert.ok(!external.includes('rel="canonical"'), 'external event listing must omit canonical');
  assert.match(external, /<meta name="twitter:card" content="summary">/);
});

test('custom templates/ override in root directory works', async () => {
  const root = await mkdtemp(join(tmpdir(), 'oa-tpl-'));
  await mkdir(join(root, 'templates'), { recursive: true });
  await writeFile(join(root, 'templates/index.liquid'), '<!doctype html><html><body><h1>CUSTOM: {{ site_title }}</h1></body></html>');
  assert.equal(resolveTemplatesDir(root), join(root, 'templates'));
  const html = renderIndex(config, [], now, root);
  assert.equal(html, '<!doctype html><html><body><h1>CUSTOM: Org Events</h1></body></html>');
});
