import { toICalendar } from '@openajang/core/adapters';
import type { LoadedEvent, SiteConfig } from './types.ts';

const enc = new TextEncoder();
const EVENT = /BEGIN:VEVENT\r\n[\s\S]*?END:VEVENT\r\n/;

/** A single-event calendar, or `null` with core's reason when the event cannot be exported without inventing times. */
export function eventCalendar(l: LoadedEvent): { ics: string; reason?: undefined } | { ics: null; reason: string } {
  try {
    const { result, diagnostics } = toICalendar(l.event);
    return result ? { ics: result } : { ics: null, reason: diagnostics.join('; ') };
  } catch (e) {
    return { ics: null, reason: (e as Error).message };
  }
}

// RFC 5545 §3.1: lines are folded at 75 octets, never inside a UTF-8 sequence.
function fold(line: string): string {
  const parts: string[] = [];
  let cur = '';
  let size = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (size + n > (parts.length ? 74 : 75)) {
      parts.push(cur);
      cur = '';
      size = 0;
    }
    cur += ch;
    size += n;
  }
  parts.push(cur);
  return parts.join('\r\n ');
}

const text = (s: string) => s.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').replace(/[\;,]/g, '\\$&').replace(/\r?\n/g, '\\n');

/** One calendar holding every exportable event, ordered by id so rebuilds are byte-identical. */
export function renderCalendar(config: SiteConfig, events: LoadedEvent[]): string {
  const vevents = [...events]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((e) => eventCalendar(e).ics?.match(EVENT)?.[0])
    .filter((v): v is string => !!v);
  const head = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//OpenAjang//openajang-starter//EN', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${text(config.title)}`].map(fold);
  return [...head, ''].join('\r\n') + vevents.join('') + 'END:VCALENDAR\r\n';
}
