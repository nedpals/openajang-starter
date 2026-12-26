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
