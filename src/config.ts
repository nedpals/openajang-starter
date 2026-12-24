import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isValidUrl } from '@openajang/core';
import { z } from 'zod';

const str = z.string().refine((s) => s.trim() !== '', 'must be a non-empty string');

const baseUrl = z.string().superRefine((v, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: 'custom', message, input: v });
  if (!isValidUrl(v)) return fail(`"${v}" is not a valid absolute http/https URL`);
  const u = new URL(v);
  const local = u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !local) fail(`must be an https URL (http is allowed only for localhost), got "${v}"`);
  else if (!v.endsWith('/')) fail(`must end with "/", got "${v}"`);
  else if (u.search || u.hash) fail('must not contain a query or fragment');
});

const outputFile = (ext: string) => str.refine((p) => !p.startsWith('/') && !p.split('/').includes('..') && p.endsWith(ext), `must be a relative path without "..", ending with "${ext}"`);
const feedFile = outputFile('.atom');
const calendarFile = outputFile('.ics');

const rfc3339 = str.refine((v) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(v) && !Number.isNaN(Date.parse(v)), 'must be an RFC 3339 date-time such as 2026-11-05T08:00:00Z');

/** WCAG relative luminance of a #rrggbb color. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
export const LIGHT_BG = '#faf9f6';
export const DARK_BG = '#141413';
const MIN_CONTRAST = 4.5;

const accent = (bg: string, scheme: string) =>
  z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a #rrggbb color').refine((c) => contrast(c, bg) >= MIN_CONTRAST, `needs a contrast ratio of at least ${MIN_CONTRAST}:1 against ${bg} (${scheme} scheme)`);

const schema = z.object({
  base_url: baseUrl,
  title: str,
  description: z.string().optional(),
  organization: z.object({ name: str, url: str.optional() }),
  feed: z.object({
    id: str,
    enabled: z.boolean().optional(),
    path: feedFile.optional(),
    updated_at: rfc3339.optional()
  }),
  calendar: z.object({ enabled: z.boolean().optional(), path: calendarFile.optional() }).optional(),
  language: str.optional(),
  branding: z.object({ accent: accent(LIGHT_BG, 'light').optional(), accent_dark: accent(DARK_BG, 'dark').optional() }).optional(),
  footer_note: z.string().optional(),
  lifecycle: z.object({ unknown_end_hours: z.number().positive().max(24 * 14).optional() }).optional()
});

export type SiteConfig = z.infer<typeof schema>;

export const DEFAULT_UNKNOWN_END_HOURS = 24;
export const unknownEndHours = (config: SiteConfig): number => config.lifecycle?.unknown_end_hours ?? DEFAULT_UNKNOWN_END_HOURS;

export const feedPath = (config: SiteConfig): string | null => (config.feed.enabled === false ? null : (config.feed.path ?? 'events.atom'));

export const calendarPath = (config: SiteConfig): string | null => (config.calendar?.enabled === false ? null : (config.calendar?.path ?? 'events.ics'));

export async function loadConfig(root: string): Promise<SiteConfig> {
  let raw: string;
  try {
    raw = await readFile(join(root, 'site.config.json'), 'utf8');
  } catch {
    throw new Error(`Cannot read site.config.json in ${root}`);
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    throw new Error(`site.config.json is not valid JSON: ${(e as Error).message}`);
  }
  // In Pages, resolve only the untouched template values. Repository ID keeps the feed
  // identity stable when the Pages domain changes; explicit site settings win.
  const config = data as Record<string, any>;
  const templateBase = 'https://example-community.github.io/community-events/';
  if (config?.base_url === templateBase && config.feed?.id === `${templateBase}events.atom` && process.env.OPENAJANG_PAGES_URL && /^\d+$/.test(process.env.GITHUB_REPOSITORY_ID ?? '')) {
    config.base_url = process.env.OPENAJANG_PAGES_URL.replace(/\/$/, '') + '/';
    config.feed.id = `tag:github.com,2008:repository/${process.env.GITHUB_REPOSITORY_ID}/events`;
  }
  const result = schema.safeParse(data);
  if (!result.success) throw new Error(`Invalid site.config.json:\n${result.error.issues.map((i) => `- ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n')}`);
  return result.data;
}
