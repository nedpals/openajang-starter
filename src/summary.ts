import type { LoadedEvent } from './types.ts';
import { isDateOnly } from './events.ts';
import type { OpenAjangEvent } from '@openajang/core';

const dt = (v: string): { date: string; time: string; off: string } => {
  const m = v.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(:\d{2})?(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/);
  return m ? { date: m[1], time: m[2] + (m[3] && m[3] !== ':00' ? m[3] : ''), off: m[4] === 'Z' ? 'UTC' : 'UTC' + m[4] } : { date: v, time: '', off: '' };
};

const safeLocale = (lang?: string): string => {
  const candidate = (lang || 'en').trim() || 'en';
  try {
    return Intl.DateTimeFormat.supportedLocalesOf([candidate])[0] ?? 'en';
  } catch {
    return 'en';
  }
};

const parseCalendarDate = (value: string): { year: number; month: number; day: number; utc: Date } | null => {
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (Number.isNaN(utc.getTime())) return null;
  return { year, month, day, utc };
};

const formatCalendarDate = (value: string, locale: string, includeYear: boolean): string => {
  const parsed = parseCalendarDate(value);
  if (!parsed) return value;
  const options: Intl.DateTimeFormatOptions = includeYear
    ? { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }
    : { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' };
  return new Intl.DateTimeFormat(locale, options).format(parsed.utc);
};

/** Human-readable range at the original precision; date-only values never gain a clock time. */
export function formatWhen(e: OpenAjangEvent): string {
  const s = dt(e.starts_at);
  const zone = e.time_zone ? ` (${e.time_zone})` : '';
  if (isDateOnly(e.starts_at)) {
    const range = e.ends_at && e.ends_at !== e.starts_at ? `${e.starts_at} to ${e.ends_at}` : e.starts_at;
    return `${range}, hours not published${zone}`;
  }
  if (!e.ends_at) return `${s.date} ${s.time} ${s.off}${zone}`;
  const x = dt(e.ends_at);
  if (x.date === s.date && x.off === s.off) return `${s.date} ${s.time} to ${x.time} ${s.off}${zone}`;
  return `${s.date} ${s.time} ${s.off} to ${x.date} ${x.time} ${x.off}${zone}`;
}

/** Local calendar date badge derived strictly from the event's written YYYY-MM-DD prefix. */
export function formatDateBadge(ev: OpenAjangEvent, lang?: string): { month: string; day: string; year: string; weekday: string } {
  const locale = safeLocale(lang);
  const parsed = parseCalendarDate(ev.starts_at);
  if (!parsed) return { month: '', day: ev.starts_at, year: '', weekday: '' };
  return {
    month: new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' }).format(parsed.utc),
    day: new Intl.DateTimeFormat(locale, { day: 'numeric', timeZone: 'UTC' }).format(parsed.utc),
    year: new Intl.DateTimeFormat(locale, { year: 'numeric', timeZone: 'UTC' }).format(parsed.utc),
    weekday: new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(parsed.utc)
  };
}

/** Formats a single date or RFC 3339 timestamp preserving its original precision and offset. */
export function formatStampEditorial(value: string, lang?: string): string {
  const locale = safeLocale(lang);
  if (isDateOnly(value)) return formatCalendarDate(value, locale, true);
  const p = dt(value);
  if (!p.time) return value;
  const datePart = formatCalendarDate(p.date, locale, true);
  return `${datePart} · ${p.time}${p.off ? ` ${p.off}` : ''}`;
}

/** Editorial date/time formatting preserving original precision and timezone offset. */
export function formatEditorialWhen(ev: OpenAjangEvent, lang?: string): string {
  const locale = safeLocale(lang);
  if (isDateOnly(ev.starts_at)) {
    if (!ev.ends_at || ev.ends_at === ev.starts_at) {
      return formatCalendarDate(ev.starts_at, locale, true);
    }
    const startParsed = parseCalendarDate(ev.starts_at);
    const endParsed = parseCalendarDate(ev.ends_at);
    const sameYear = startParsed && endParsed && startParsed.year === endParsed.year;
    return `${formatCalendarDate(ev.starts_at, locale, !sameYear)} – ${formatCalendarDate(ev.ends_at, locale, true)}`;
  }
  const s = dt(ev.starts_at);
  if (!s.time) return ev.starts_at;
  const startDate = formatCalendarDate(s.date, locale, true);
  if (!ev.ends_at) {
    return `${startDate} · ${s.time}${s.off ? ` ${s.off}` : ''}`;
  }
  const x = dt(ev.ends_at);
  if (!x.time) return `${startDate} · ${s.time}${s.off ? ` ${s.off}` : ''}`;
  if (x.date === s.date && x.off === s.off) {
    return `${startDate} · ${s.time}–${x.time}${s.off ? ` ${s.off}` : ''}`;
  }
  const endDate = formatCalendarDate(x.date, locale, true);
  return `${startDate} ${s.time}${s.off ? ` ${s.off}` : ''} – ${endDate} ${x.time}${x.off ? ` ${x.off}` : ''}`;
}

function where(e: OpenAjangEvent): string {
  const p = e.location.physical;
  const place = p?.status && p.status !== 'confirmed' ? 'venue to be announced' : [p?.name, p?.address?.locality].filter(Boolean).join(', ');
  const online = e.location.virtual ? `online${e.location.virtual.platform ? ` (${e.location.virtual.platform})` : ''}` : '';
  if (e.location.type === 'virtual') return 'Online';
  if (e.location.type === 'hybrid') return `Hybrid: ${[place, online].filter(Boolean).join(' and ')}`;
  return place || 'In person';
}

export function plainSummary({ event: e }: LoadedEvent): string {
  const parts: string[] = [];
  const live = e.status === 'scheduled' || e.status === 'rescheduled';
  if (e.status === 'cancelled') parts.push('CANCELLED.');
  else if (e.status === 'postponed') parts.push('POSTPONED, new date not confirmed.');
  else if (e.status === 'rescheduled') parts.push(`RESCHEDULED${e.previous_starts_at?.length ? ` from ${e.previous_starts_at.at(-1)}` : ''}.`);
  else if (e.status === 'completed') parts.push('Completed.');
  if (e.status_note) parts.push(e.status_note);
  parts.push(`${e.status === 'postponed' ? 'Last scheduled' : 'When'}: ${formatWhen(e)}.`);
  parts.push(`Where: ${where(e)}.`);
  const r = e.registration;
  if (live && r) parts.push(!r.required ? 'No registration required.' : `Registration ${(r.status ?? 'unknown').replaceAll('_', ' ')}.`);
  if (e.summary) parts.push(e.summary);
  return parts.join(' ');
}
