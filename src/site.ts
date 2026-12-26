import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyPricing, eventActionPolicy, isValidUrl } from '@openajang/core';
import type { OpenAjangEvent, PricingClassification } from '@openajang/core';
import { Liquid } from 'liquidjs';
import type { LoadedEvent, SiteConfig, Timing } from './types.ts';
import { eventCalendar } from './calendar.ts';
import { calendarPath, feedPath, unknownEndHours } from './config.ts';
import { eventSpan, isDateOnly, sortEvents, timing } from './events.ts';
import { eventStructuredData, indexStructuredData, renderJsonLdScript, truncateDescription } from './seo.ts';
import { formatDateBadge, formatEditorialWhen, formatStampEditorial } from './summary.ts';

const BUILTIN_TEMPLATES_DIR = fileURLToPath(new URL('../templates', import.meta.url));
const ENGINE_CACHE = new Map<string, Liquid>();
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const ALERT_STATUSES = new Set(['cancelled', 'postponed', 'rescheduled']);
const ZERO_DECIMAL_RE = /^0(\.0+)?$/;
const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const PHONE_RE = /^\+?[0-9][0-9().\-\s]{1,}$/;

const PRICING_LABELS: Record<PricingClassification, string | null> = {
  free: 'Free',
  paid: 'Paid',
  mixed: 'Free & paid',
  unpublished: null
};

const GROUPS: { key: Exclude<Timing, 'past'>; heading: string }[] = [
  { key: 'ongoing', heading: 'Happening now' },
  { key: 'started', heading: 'Started (end time not published)' },
  { key: 'upcoming', heading: 'Upcoming' }
];

const TIMING_LABELS: Record<Timing, string> = {
  past: 'Past',
  ongoing: 'Happening now',
  started: 'Started',
  upcoming: ''
};

/** Re-evaluates build-time timing labels from each element's embedded span; `data-end-known="0"` means no published end. */
const TIMING_SCRIPT = `(function(){
var now=Date.now(),L={ongoing:'Happening now',started:'Started',past:'Past',upcoming:''};
function state(el){var s=+el.dataset.start,e=+el.dataset.end;if(isNaN(s)||isNaN(e))return null;
if(now>=e)return'past';if(now>=s)return el.dataset.endKnown==='1'?'ongoing':'started';return'upcoming';}
document.querySelectorAll('[data-timing]').forEach(function(b){var el=b.closest('[data-start]'),t=el&&state(el);if(!t)return;
b.textContent=L[t];b.hidden=!L[t];b.classList.toggle('live',t==='ongoing');});
document.querySelectorAll('[data-hide-past]').forEach(function(x){var el=x.closest('[data-start]'),t=el&&state(el);x.hidden=t==='past';});
document.querySelectorAll('[data-show-past]').forEach(function(x){var el=x.closest('[data-start]'),t=el&&state(el);x.hidden=t!=='past';});
var groups={};document.querySelectorAll('[data-group]').forEach(function(g){groups[g.dataset.group]=g;});
var rows=[].slice.call(document.querySelectorAll('li.event-row[data-start][data-slug]'));
if(!rows.length||!groups.past)return;
var by={ongoing:[],started:[],upcoming:[],past:[]};
rows.forEach(function(c){var t=state(c);if(t)by[t].push(c);});
Object.keys(by).forEach(function(k){var g=groups[k];if(!g)return;var list=by[k].sort(function(a,b){return(k==='past'?-1:1)*(a.dataset.start-b.dataset.start)||(a.dataset.slug<b.dataset.slug?-1:1);});
var ul=g.querySelector('ul');list.forEach(function(c){ul.appendChild(c);});g.hidden=!list.length;
var n=g.querySelector('[data-count]');if(n)n.textContent=list.length;});
})();`;

/** Resolves the templates directory, preferring `<root>/templates` when present. */
export function resolveTemplatesDir(root?: string): string {
  if (root) {
    const custom = join(root, 'templates');
    if (existsSync(custom)) return custom;
  }
  return BUILTIN_TEMPLATES_DIR;
}

/** Resolves `styles.css`, preferring `<root>/templates/styles.css` and falling back to the built-in stylesheet. */
export function resolveStylesheetPath(root?: string): string {
  if (root) {
    const custom = join(root, 'templates', 'styles.css');
    if (existsSync(custom)) return custom;
  }
  return join(BUILTIN_TEMPLATES_DIR, 'styles.css');
}

function getEngine(templatesDir: string): Liquid {
  const cached = ENGINE_CACHE.get(templatesDir);
  if (cached) return cached;

  const roots = templatesDir === BUILTIN_TEMPLATES_DIR ? [BUILTIN_TEMPLATES_DIR] : [templatesDir, BUILTIN_TEMPLATES_DIR];
  const partials = roots.map((dir) => join(dir, 'partials')).filter((dir) => existsSync(dir));

  const engine = new Liquid({
    root: roots,
    layouts: roots,
    partials: partials.length ? partials : [join(BUILTIN_TEMPLATES_DIR, 'partials')],
    extname: '.liquid',
    outputEscape: 'escape',
    strictVariables: false,
    strictFilters: true
  });
  ENGINE_CACHE.set(templatesDir, engine);
  return engine;
}

/** Validates an http/https URL without credentials and returns its normalized href, or null. */
export function safeHref(url: unknown): string | null {
  if (typeof url !== 'string' || !isValidUrl(url)) return null;
  try {
    return new URL(url).href;
  } catch {
    return null;
  }
}

const brandCss = (config: SiteConfig): string => {
  const accent = config.branding?.accent && HEX_COLOR_RE.test(config.branding.accent) ? config.branding.accent : '';
  const accentDark = config.branding?.accent_dark && HEX_COLOR_RE.test(config.branding.accent_dark) ? config.branding.accent_dark : '';
  return `${accent ? `:root{--accent:${accent}}` : ''}${accentDark ? `@media(prefers-color-scheme:dark){:root{--accent:${accentDark}}}` : ''}`;
};

const splitParagraphs = (text?: string): string[][] => {
  if (!text?.trim()) return [];
  return text
    .split(/\r?\n[ \t]*\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => p.split(/\r?\n/));
};

const capitalize = (s: string): string => (s ? s[0].toUpperCase() + s.slice(1) : s);

const positiveInt = (n: unknown): number | null =>
  typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.round(n) : null;

interface BadgeVM {
  label: string;
  kind: 'alert' | 'completed' | 'timing';
  hidden: boolean;
}

function makeBadge(ev: OpenAjangEvent, t: Timing): BadgeVM {
  if (ALERT_STATUSES.has(ev.status)) {
    return { label: capitalize(ev.status), kind: 'alert', hidden: false };
  }
  if (ev.status === 'completed') {
    return { label: 'Completed', kind: 'completed', hidden: false };
  }
  const label = TIMING_LABELS[t];
  return { label, kind: 'timing', hidden: !label };
}

interface ImageVM {
  url: string;
  alt: string;
  width: number | null;
  height: number | null;
}

function normalizeImage(image: OpenAjangEvent['image']): ImageVM | null {
  const url = safeHref(image?.url);
  if (!url) return null;
  return {
    url,
    alt: image?.alt ?? '',
    width: positiveInt(image?.width),
    height: positiveInt(image?.height)
  };
}

function cardPlace(ev: OpenAjangEvent): string | null {
  const { type, physical, virtual } = ev.location;
  const phys = physical
    ? physical.status === 'to_be_announced' && !physical.name
      ? 'Venue to be announced'
      : [physical.name, physical.address?.locality].filter(Boolean).join(', ')
    : '';
  if (type === 'virtual' || !physical) return virtual ? 'Online' : null;
  if (type === 'hybrid') return phys ? `${phys} + Online` : 'Online';
  return phys || null;
}

function precisionNote(ev: OpenAjangEvent): string | null {
  if (isDateOnly(ev.starts_at)) return '(hours not published)';
  return ev.ends_at ? null : '(end time not published)';
}

function pricingLabel(ev: OpenAjangEvent): string | null {
  return PRICING_LABELS[classifyPricing(ev)];
}

function makeCardVM(e: LoadedEvent, now: Date, hours: number, lang?: string) {
  const ev = e.event;
  const { start, end, endKnown } = eventSpan(ev, hours);
  const t = timing(ev, now, hours);
  return {
    slug: e.slug,
    href: `events/${encodeURIComponent(e.slug)}/`,
    start,
    end,
    end_known: endKnown ? 1 : 0,
    title: ev.title,
    badge: makeBadge(ev, t),
    date_badge: formatDateBadge(ev, lang),
    when_label: formatEditorialWhen(ev, lang),
    when_datetime: ev.starts_at,
    precision_note: precisionNote(ev),
    where: cardPlace(ev),
    pricing_label: pricingLabel(ev),
    image: normalizeImage(ev.image)
  };
}

interface AlternateLink {
  type: string;
  href: string;
  title?: string;
}

interface ContactLink {
  href: string;
  label: string;
}

function emailLink(value: unknown): ContactLink | null {
  if (typeof value !== 'string') return null;
  const email = value.trim();
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) return null;
  const hrefAddress = email.replace(/[%?#&=]/g, (ch) => encodeURIComponent(ch));
  return { href: `mailto:${hrefAddress}`, label: email };
}

function phoneLink(value: unknown): ContactLink | null {
  if (typeof value !== 'string') return null;
  const phone = value.trim();
  if (!PHONE_RE.test(phone) || phone.replace(/[^0-9]/g, '').length < 3) return null;
  return { href: `tel:${phone.replace(/[^0-9+]/g, '')}`, label: phone };
}

function partyVM(party: { name: string; url?: string; email?: string; phone?: string }) {
  return {
    name: party.name,
    url: safeHref(party.url),
    email: emailLink(party.email),
    phone: phoneLink(party.phone)
  };
}

function formatInstant(value: string | undefined, lang?: string): { datetime: string; label: string } | null {
  if (!value) return null;
  return { datetime: value, label: formatStampEditorial(value, lang) };
}

export function renderIndex(config: SiteConfig, events: LoadedEvent[], now: Date, root?: string): string {
  const hours = unknownEndHours(config);
  const lang = config.language || 'en';
  const sorted = sortEvents(events, now, hours);
  const by = (t: Timing) => sorted.filter((e) => timing(e.event, now, hours) === t).map((e) => makeCardVM(e, now, hours, lang));

  const feed = feedPath(config);
  const cal = calendarPath(config);
  const webcal = cal ? safeHref(config.base_url + cal)?.replace(/^https?:/, 'webcal:') ?? null : null;

  const builderUrl = new URL('https://openajang.nedpals.xyz/builder/');
  builderUrl.searchParams.set('site', config.base_url);
  builderUrl.searchParams.set('organizer', config.organization.name);

  const metaDescription = truncateDescription(config.description || config.title);
  const alternates: AlternateLink[] = [];
  if (feed) alternates.push({ type: 'application/atom+xml', href: feed, title: `${config.title} (Atom)` });
  if (cal) alternates.push({ type: 'text/calendar', href: cal, title: `${config.title} (iCalendar)` });

  const past = by('past');
  const engine = getEngine(resolveTemplatesDir(root));
  return engine.renderFileSync('index', {
    lang,
    page_title: config.title,
    meta_description: metaDescription || null,
    canonical_url: safeHref(config.base_url),
    og_type: 'website',
    og_site_name: config.title,
    og_title: config.title,
    og_description: metaDescription || null,
    og_url: safeHref(config.base_url),
    og_locale: config.language || null,
    og_image: null,
    og_image_alt: null,
    og_image_width: null,
    og_image_height: null,
    twitter_card: 'summary',
    alternates,
    stylesheet_href: 'styles.css',
    brand_css: brandCss(config),
    json_ld_html: renderJsonLdScript(indexStructuredData(config, sorted)),
    body_span: null,
    timing_script: events.length ? TIMING_SCRIPT : '',
    site_title: config.title,
    site_description: config.description?.trim() ? config.description.trim() : null,
    listed_by: partyVM(config.organization),
    feed_href: feed,
    calendar_href: cal,
    webcal_href: webcal,
    builder_url: builderUrl.href,
    has_events: events.length > 0,
    active_groups: GROUPS.map((g) => ({ key: g.key, heading: g.heading, events: by(g.key) })),
    past_group: { key: 'past', count: past.length, events: past },
    footer_note_paragraphs: splitParagraphs(config.footer_note)
  });
}

function buildRegistrationVM(ev: OpenAjangEvent, now: Date, lang: string | undefined, policy: ReturnType<typeof eventActionPolicy>) {
  const actionUrl = policy.action ? safeHref(policy.action.url) : null;
  const action =
    policy.action && actionUrl
      ? { label: policy.action.label, url: actionUrl, cautious: policy.cautious }
      : null;

  let statusNote: string | null = null;
  let statusHidePast = false;
  if (!action) {
    if (policy.displayState === 'not_yet_open') {
      statusNote = 'Registration not yet open.';
      statusHidePast = true;
    } else if (policy.displayState === 'closed') {
      statusNote = 'Registration closed.';
      statusHidePast = true;
    }
  }

  return {
    action,
    status_note: statusNote,
    status_hide_past: statusHidePast,
    cautious_notice: policy.cautious
      ? 'Check the registration page before continuing. The published status and deadlines disagree or are invalid.'
      : null,
    opens_at: formatInstant(ev.registration?.opens_at, lang),
    closes_at: formatInstant(ev.registration?.closes_at, lang),
    instructions: ev.registration?.instructions?.trim() ? ev.registration.instructions.trim() : null
  };
}

function buildTicketVM(tk: NonNullable<OpenAjangEvent['tickets']>[number], suppressed: boolean, nowMs: number, lang: string | undefined) {
  const url = safeHref(tk.url);
  const price = tk.price ? (ZERO_DECIMAL_RE.test(tk.price.amount) ? 'Free' : `${tk.price.amount} ${tk.price.currency}`) : null;
  const availability =
    tk.availability && tk.availability !== 'unknown'
      ? tk.availability.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase())
      : null;
  const startMs = tk.sales_start ? Date.parse(tk.sales_start) : null;
  const endMs = tk.sales_end ? Date.parse(tk.sales_end) : null;
  const invalidWindow =
    (startMs !== null && !Number.isFinite(startMs)) ||
    (endMs !== null && !Number.isFinite(endMs)) ||
    (startMs !== null && endMs !== null && startMs >= endMs);
  let link: { url: string; label: string; cautious: boolean } | null = null;
  let notice: string | null = null;
  if (!suppressed && url) {
    const unavailable = tk.availability === 'sold_out' || tk.availability === 'unavailable';
    const beforeStart = startMs !== null && Number.isFinite(startMs) && nowMs < startMs;
    if (!unavailable && !beforeStart) {
      const activeAvailability = tk.availability === 'available' || tk.availability === 'limited';
      const elapsedEnd = activeAvailability && endMs !== null && Number.isFinite(endMs) && nowMs >= endMs;
      if (invalidWindow || elapsedEnd) {
        link = { url, label: 'View ticket details', cautious: true };
        notice = invalidWindow
          ? 'The sales window dates are invalid. Check the ticket page for the latest information.'
          : 'The sales window has ended. Check the ticket page for the latest information.';
      } else {
        link = { url, label: 'Get ticket', cautious: false };
      }
    }
  }
  return {
    name: tk.name,
    link,
    price,
    availability,
    sales_start: formatInstant(tk.sales_start, lang),
    sales_end: formatInstant(tk.sales_end, lang),
    seller: tk.seller ? partyVM(tk.seller) : null,
    notice,
    description: tk.description?.trim() ? tk.description.trim() : null
  };
}

const safeEventJsonLd = (config: SiteConfig, e: LoadedEvent): string => {
  try {
    return renderJsonLdScript(eventStructuredData(config, e));
  } catch {
    return '';
  }
};

export function renderEventPage(config: SiteConfig, e: LoadedEvent, now: Date, root?: string): string {
  const ev = e.event;
  const lang = config.language || 'en';
  const hours = unknownEndHours(config);
  const t = timing(ev, now, hours);
  const span = eventSpan(ev, hours);
  const actionPolicy = eventActionPolicy(ev, { now, freshness: 'fresh' });
  const nowMs = now.getTime();

  const hasCal = calendarPath(config) !== null && eventCalendar(e).ics !== null;
  const rawDesc = ev.summary || ev.description || '';
  const metaDescription = rawDesc ? truncateDescription(rawDesc) : '';
  const ogUrl = safeHref(e.page_url);
  const image = normalizeImage(ev.image);
  const canonicalUrl = e.page_url === ev.url ? safeHref(e.page_url) : null;

  const alternates: AlternateLink[] = [
    { type: 'application/vnd.openajang+json', href: './event.openajang.json' }
  ];
  if (hasCal) alternates.push({ type: 'text/calendar', href: './event.ics' });

  const statusBanner =
    ev.status !== 'scheduled' && ev.status !== 'completed'
      ? { heading: capitalize(ev.status), note: ev.status_note?.trim() ? ev.status_note.trim() : null }
      : null;
  const statusNote = !statusBanner && ev.status_note?.trim() ? ev.status_note.trim() : null;

  const phys = ev.location.physical;
  const physAddr = phys?.address
    ? [phys.address.street, phys.address.locality, phys.address.region, phys.address.postal_code, phys.address.country].filter(Boolean).join(', ')
    : '';
  const locationPhysical = phys
    ? {
        name: phys.name || 'Venue to be announced',
        url: phys.name && phys.status !== 'to_be_announced' ? safeHref(phys.url) : null,
        tentative: phys.status === 'tentative',
        address: physAddr || null,
        instructions: phys.instructions?.trim() ? phys.instructions.trim() : null
      }
    : null;

  const virt = ev.location.virtual;
  const locationVirtual = virt
    ? {
        platform: virt.platform?.trim() ? virt.platform.trim() : null,
        url: safeHref(virt.url),
        status: virt.status === 'tentative' || virt.status === 'to_be_announced' ? virt.status : null,
        instructions: virt.instructions?.trim() ? virt.instructions.trim() : null
      }
    : null;

  const tickets = (ev.tickets ?? []).map((tk) => buildTicketVM(tk, actionPolicy.displayState === 'suppressed', nowMs, lang));

  const series = ev.series
    ? {
        title: ev.series.title?.trim() ? ev.series.title.trim() : 'Series',
        url: safeHref(ev.series.url)
      }
    : null;
  const sameAs = [...new Set((ev.same_as ?? []).map((url) => safeHref(url)).filter((url): url is string => !!url))]
    .map((url) => ({ url, label: url }));

  const feed = feedPath(config);
  const engine = getEngine(resolveTemplatesDir(root));
  return engine.renderFileSync('event', {
    lang,
    event_lang: ev.language?.trim() || null,
    page_title: `${ev.title} | ${config.title}`,
    meta_description: metaDescription || null,
    canonical_url: canonicalUrl,
    og_type: 'website',
    og_site_name: config.title,
    og_title: ev.title,
    og_description: metaDescription || null,
    og_url: ogUrl,
    og_locale: config.language || null,
    og_image: image?.url ?? null,
    og_image_alt: image?.alt || null,
    og_image_width: image?.width ?? null,
    og_image_height: image?.height ?? null,
    twitter_card: image ? 'summary_large_image' : 'summary',
    alternates,
    stylesheet_href: '../../styles.css',
    brand_css: brandCss(config),
    json_ld_html: safeEventJsonLd(config, e),
    body_span: { start: span.start, end: span.end, end_known: span.endKnown ? 1 : 0 },
    timing_script: TIMING_SCRIPT,
    site_title: config.title,
    title: ev.title,
    summary: ev.summary?.trim() ? ev.summary.trim() : null,
    badge: makeBadge(ev, t),
    status_banner: statusBanner,
    status_note: statusNote,
    image,
    when_label: formatEditorialWhen(ev, lang),
    when_datetime: ev.starts_at,
    precision_note: precisionNote(ev),
    time_zone: ev.time_zone?.trim() ? ev.time_zone.trim() : null,
    previous_starts: (ev.previous_starts_at ?? []).map((s) => formatStampEditorial(s, lang)),
    location_physical: locationPhysical,
    location_virtual: locationVirtual,
    organizer: partyVM(ev.organizer),
    co_organizers: (ev.co_organizers ?? []).map(partyVM),
    publisher: ev.publisher ? partyVM(ev.publisher) : null,
    series,
    same_as: sameAs,
    pricing_label: pricingLabel(ev),
    registration: buildRegistrationVM(ev, now, lang, actionPolicy),
    description_paragraphs: splitParagraphs(ev.description),
    tickets,
    tags: ev.tags ?? [],
    event_url: safeHref(ev.url),
    has_calendar: hasCal,
    feed_href: feed ? `../../${feed}` : null,
    listed_by: partyVM(config.organization),
    footer_note_paragraphs: splitParagraphs(config.footer_note)
  });
}
