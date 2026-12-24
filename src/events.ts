import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { classifyEventTiming, eventId, parseEvent } from '@openajang/core';
import type { OpenAjangEvent } from '@openajang/core';
import { DEFAULT_UNKNOWN_END_HOURS } from './config.ts';
import type { LoadedEvent, SiteConfig, Timing } from './types.ts';

export const EVENT_SUFFIX = '.openajang.json';
const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;

export interface LoadError {
  file: string;
  messages: string[];
}

export async function loadEvents(root: string, config: SiteConfig): Promise<{ events: LoadedEvent[]; errors: LoadError[] }> {
  let names: string[] = [];
  try {
    names = (await readdir(join(root, 'events'))).filter((n) => n.endsWith(EVENT_SUFFIX)).sort();
  } catch {
    // no events directory yet
  }
  const events: LoadedEvent[] = [];
  const errors: LoadError[] = [];

  for (const name of names) {
    const file = `events/${name}`;
    const slug = name.slice(0, -EVENT_SUFFIX.length);
    const messages: string[] = [];
    if (!SLUG_RE.test(slug)) messages.push(`File name "${name}" must match [a-z0-9][a-z0-9-]*${EVENT_SUFFIX} (lowercase letters, digits, hyphens)`);
    let event: OpenAjangEvent | undefined;
    const result = parseEvent(await readFile(join(root, file), 'utf8'));
    if (!result.valid || !result.event) {
      for (const e of result.errors) messages.push(`${e.path || '/'}: ${e.message} (${e.code})`);
    } else event = result.event;
    if (messages.length || !event) {
      errors.push({ file, messages });
      continue;
    }
    events.push({
      file,
      slug,
      id: eventId(event),
      event,
      document_url: `${config.base_url}events/${slug}/event${EVENT_SUFFIX}`,
      page_url: `${config.base_url}events/${slug}/`
    });
  }

  const byId = new Map<string, LoadedEvent[]>();
  for (const e of events) byId.set(e.id, [...(byId.get(e.id) ?? []), e]);
  const dupes = new Set<LoadedEvent>();
  for (const [id, list] of byId) {
    if (list.length < 2) continue;
    for (const e of list) {
      dupes.add(e);
      const others = list.filter((o) => o !== e).map((o) => o.file);
      errors.push({ file: e.file, messages: [`Duplicate event ID ${id} also used by ${others.join(', ')}`] });
    }
  }
  errors.sort((a, b) => a.file.localeCompare(b.file));
  return { events: events.filter((e) => !dupes.has(e)), errors };
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
export const isDateOnly = (v: string): boolean => DATE_ONLY.test(v);

function validZone(tz?: string): tz is string {
  try {
    return !!tz && !!new Intl.DateTimeFormat('en-US', { timeZone: tz });
  } catch {
    return false;
  }
}

function nextDay(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

function zonedOffsetMs(utcMs: number, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(new Date(utcMs));
  const v: Record<string, number> = {};
  for (const p of parts) {
    if (p.type !== 'literal') v[p.type] = Number(p.value);
  }
  const asUtc = Date.UTC(v.year, v.month - 1, v.day, v.hour === 24 ? 0 : v.hour, v.minute, v.second);
  return asUtc - utcMs;
}

function midnightIn(date: string, tz: string): number {
  const [y, m, d] = date.split('-').map(Number);
  const targetUtc = Date.UTC(y, m - 1, d, 0, 0, 0);
  let guess = targetUtc - zonedOffsetMs(targetUtc, tz);
  guess = targetUtc - zonedOffsetMs(guess, tz);
  return guess;
}

const HOUR = 3600000;

export interface Span {
  start: number;
  end: number;
  /** False when the document has no end time and `end` is only a listing window after the start. */
  endKnown: boolean;
}

/**
 * Conservative [start, end) instants: date-only values widen to the plausible extremes.
 * Without `ends_at` no end is claimed; `end` is `start + unknownEndHours` and `endKnown` is false.
 */
export function eventSpan(event: OpenAjangEvent, unknownEndHours = DEFAULT_UNKNOWN_END_HOURS): Span {
  const zone = validZone(event.time_zone) ? event.time_zone : undefined;
  if (isDateOnly(event.starts_at)) {
    const last = event.ends_at && isDateOnly(event.ends_at) ? event.ends_at : event.starts_at;
    if (zone) return { start: midnightIn(event.starts_at, zone), end: midnightIn(nextDay(last), zone), endKnown: true };
    // earliest timezone is UTC+14, latest is UTC-12
    return { start: Date.parse(`${event.starts_at}T00:00:00Z`) - 14 * HOUR, end: Date.parse(`${nextDay(last)}T00:00:00Z`) + 12 * HOUR, endKnown: true };
  }
  const start = Date.parse(event.starts_at);
  if (event.ends_at) return { start, end: Date.parse(event.ends_at), endKnown: true };
  return { start, end: start + unknownEndHours * HOUR, endKnown: false };
}

export function classify(span: Span, nowMs: number): Timing {
  if (nowMs >= span.end) return 'past';
  if (nowMs >= span.start) return span.endKnown ? 'ongoing' : 'started';
  return 'upcoming';
}

export function timing(event: OpenAjangEvent, now: Date, unknownEndHours = DEFAULT_UNKNOWN_END_HOURS): Timing {
  const state = classifyEventTiming(event, now);
  if (state === 'ended') return 'past';
  if (state === 'date-only' || state === 'ongoing') return 'ongoing';
  if (state === 'upcoming') return 'upcoming';
  if (state === 'started') {
    return now.getTime() >= Date.parse(event.starts_at) + unknownEndHours * HOUR ? 'past' : 'started';
  }
  return classify(eventSpan(event, unknownEndHours), now.getTime());
}

/** Upcoming, ongoing and started events first (ascending by start), then past events (descending by start). */
export function sortEvents(events: LoadedEvent[], now: Date, unknownEndHours?: number): LoadedEvent[] {
  const start = (e: LoadedEvent) => eventSpan(e.event, unknownEndHours).start;
  const cmp = (a: LoadedEvent, b: LoadedEvent, dir: number) => dir * (start(a) - start(b)) || a.id.localeCompare(b.id);
  const isPast = (e: LoadedEvent) => timing(e.event, now, unknownEndHours) === 'past';
  const live = events.filter((e) => !isPast(e)).sort((a, b) => cmp(a, b, 1));
  const past = events.filter(isPast).sort((a, b) => cmp(a, b, -1));
  return [...live, ...past];
}
