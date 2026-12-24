import { copyFile, cp, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { calendarPath, feedPath, loadConfig } from './config.ts';
import { eventCalendar, renderCalendar } from './calendar.ts';
import { loadEvents } from './events.ts';
import type { LoadError } from './events.ts';
import { renderAtom } from './feed.ts';
import { renderRobots, renderSitemap } from './seo.ts';
import { renderEventPage, renderIndex, resolveStylesheetPath } from './site.ts';
import type { LoadedEvent } from './types.ts';

export interface BuildResult {
  events: LoadedEvent[];
  errors: LoadError[];
  outDir: string;
  warnings: string[];
}

const IMAGES_DIR = 'images';

const exists = (path: string) => stat(path).then((s) => s.isFile(), () => false);

/** Events whose image.url is on this site under images/ must have that file in the repo. */
async function missingImages(root: string, baseUrl: string, events: LoadedEvent[]): Promise<LoadError[]> {
  const base = new URL(baseUrl);
  const errors: LoadError[] = [];
  for (const e of events) {
    const url = e.event.image?.url;
    if (!url) continue;
    const target = new URL(url);
    const prefix = `${base.pathname}${IMAGES_DIR}/`;
    if (target.origin !== base.origin || !target.pathname.startsWith(prefix)) continue;
    const name = decodeURIComponent(target.pathname.slice(prefix.length));
    const file = resolve(root, IMAGES_DIR, name);
    if (!file.startsWith(resolve(root, IMAGES_DIR) + sep) || !(await exists(file))) {
      errors.push({ file: e.file, messages: [`/image/url: ${url} is on this site but ${IMAGES_DIR}/${name} is not in the repository`] });
    }
  }
  return errors;
}

export async function build(root: string, opts: { now?: Date; outDir?: string } = {}): Promise<BuildResult> {
  const now = opts.now ?? new Date();
  const outDir = resolve(root, opts.outDir ?? 'dist');
  const config = await loadConfig(root);
  const { events, errors } = await loadEvents(root, config);
  if (errors.length) return { events, errors, outDir, warnings: [] };
  const missing = await missingImages(root, config.base_url, events);
  if (missing.length) return { events, errors: missing, outDir, warnings: [] };
  if (outDir === resolve(root) || resolve(root).startsWith(outDir + sep)) throw new Error(`Refusing to clean ${outDir}`);

  const put = async (rel: string, text: string) => {
    await mkdir(dirname(join(outDir, rel)), { recursive: true });
    await writeFile(join(outDir, rel), text);
  };
  await rm(outDir, { recursive: true, force: true });
  await put('.nojekyll', '');
  await copyFile(resolveStylesheetPath(root), join(outDir, 'styles.css'));
  if (await stat(join(root, IMAGES_DIR)).then((s) => s.isDirectory(), () => false)) {
    await cp(join(root, IMAGES_DIR), join(outDir, IMAGES_DIR), { recursive: true });
  }
  await put('index.html', renderIndex(config, events, now, root));
  await put('sitemap.xml', renderSitemap(config, events));
  await put('robots.txt', renderRobots(config));
  const feed = feedPath(config);
  if (feed) await put(feed, renderAtom(config, events));
  const calendar = calendarPath(config);
  const warnings: string[] = [];
  if (calendar) await put(calendar, renderCalendar(config, events));
  for (const e of events) {
    if (calendar) {
      const { ics, reason } = eventCalendar(e);
      if (ics) await put(`events/${e.slug}/event.ics`, ics);
      else warnings.push(`${e.slug}: not added to the calendar (${reason})`);
    }
    await put(`events/${e.slug}/index.html`, renderEventPage(config, e, now, root));
    await copyFile(join(root, e.file), join(outDir, `events/${e.slug}/event.openajang.json`));
  }
  return { events, errors, outDir, warnings };
}
