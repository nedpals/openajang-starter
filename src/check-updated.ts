import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { compareEventRevisions, eventId, parseJsonStrict } from '@openajang/core';
import stringify from 'safe-stable-stringify';
import { EVENT_SUFFIX } from './events.ts';
import { EXAMPLE_BASE } from './setup.ts';

const run = promisify(execFile);
const git = async (root: string, args: string[]): Promise<string> => (await run('git', args, { cwd: root, maxBuffer: 64 * 1024 * 1024 })).stdout;

type Doc = Record<string, unknown>;
const parse = (text: string | null): Doc | null => {
  if (text === null) return null;
  try {
    const d = parseJsonStrict(text) as Doc;
    return d && typeof d === 'object' ? d : null;
  } catch {
    return null;
  }
};
const FEED_LINK_SETTINGS = ['base_url'] as const;
const FEED_META_SETTINGS = ['title', 'description', 'language', 'organization'] as const;

export interface Finding {
  file: string;
  level: 'error' | 'warning';
  message: string;
  stamp?: true;
}

export type Baseline = { status: 'ok' } | { status: 'unavailable'; reason: string };

export interface CheckResult {
  baseline: Baseline;
  findings: Finding[];
}

const instant = (v: unknown): number => (typeof v === 'string' ? Date.parse(v) : NaN);

function compareEvent(file: string, before: Doc, after: Doc): Finding[] {
  const out: Finding[] = [];
  const bt = instant(before.updated_at);
  const at = instant(after.updated_at);
  const cmp = compareEventRevisions(before, after);
  if (!cmp.sameId) {
    out.push({ file, level: 'error', message: `Event id changed from ${String(eventId(before as never))} to ${String(eventId(after as never))}; ids must survive every change` });
  }
  if (Number.isNaN(bt) || Number.isNaN(at)) return out; // validate reports a missing or malformed updated_at
  if (at < bt) {
    out.push({ file, level: 'error', stamp: true, message: `updated_at moved backwards (${String(before.updated_at)} to ${String(after.updated_at)}); it must only advance` });
  } else if (!cmp.changed) {
    if (at > bt) out.push({ file, level: 'warning', message: `updated_at advanced but nothing else changed; unchanged content should keep its timestamp` });
  } else if (cmp.staleUpdatedAt || at === bt) {
    if (cmp.impact === 'high-impact' || cmp.impact === 'important') {
      out.push({ file, level: 'error', stamp: true, message: `Material change (${cmp.changedFields.join(', ')}) but updated_at is still ${String(after.updated_at)}; advance updated_at` });
    } else {
      out.push({
        file,
        level: 'warning',
        stamp: true,
        message: `Edited ${cmp.changedFields.join(', ')} without advancing updated_at; readers and the feed will not notice. Advance it if the edit matters to them`
      });
    }
  }
  return out;
}

export async function checkUpdated(root: string, baseRef: string): Promise<CheckResult> {
  try {
    await git(root, ['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`]);
  } catch {
    return { baseline: { status: 'unavailable', reason: `"${baseRef}" is not a commit in this repository (first commit, shallow clone, or a wrong ref)` }, findings: [] };
  }
  const prefix = (await git(root, ['rev-parse', '--show-prefix'])).trim();
  const findings: Finding[] = [];
  const show = async (file: string): Promise<string | null> => {
    try {
      return await git(root, ['show', `${baseRef}:${prefix}${file}`]);
    } catch {
      return null;
    }
  };
  const current = new Set((await readdir(join(root, 'events')).catch(() => [] as string[])).filter((n) => n.endsWith(EVENT_SUFFIX)).map((n) => `events/${n}`));
  // ls-tree resolves a path argument relative to the working directory, so this also works when the starter is a subdirectory.
  const baseFiles = (await git(root, ['ls-tree', '--name-only', baseRef, 'events/']).catch(() => ''))
    .split('\n')
    .filter((n) => n.startsWith('events/') && n.endsWith(EVENT_SUFFIX));

  const feedAdvanced = await feedTimestampAdvanced(root, show);
  const initialConfig = parse(await show('site.config.json'));
  const currentConfig = parse(await readFile(join(root, 'site.config.json'), 'utf8').catch(() => null));
  const initializing = initialConfig?.base_url === EXAMPLE_BASE && (initialConfig.feed as Doc | undefined)?.id === `${EXAMPLE_BASE}events.atom` && currentConfig?.base_url !== EXAMPLE_BASE;
  const sampleIds = new Set(['urn:uuid:6f1c2a4e-3b7d-4c58-9a21-5d0e8b7a1f34', 'urn:uuid:b3e94d0a-71c2-4f6e-8d15-2a9c4e6f0b78', 'urn:uuid:b3d9e5a2-8c14-4f7a-a6d0-2e91c4f58b17']);
  const currentDocs = new Map<string, Doc | null>();
  for (const file of current) currentDocs.set(file, parse(await readFile(join(root, file), 'utf8')));
  const baseDocs = new Map<string, Doc | null>();
  for (const file of baseFiles) baseDocs.set(file, parse(await show(file)));

  // A file that vanished and a new file that carries the same Event ID are one event under a new name.
  const added = [...current].filter((f) => !baseDocs.has(f));
  const idOf = (d: Doc | null): string | undefined => {
    if (!d) return undefined;
    const id = eventId(d as never);
    return typeof id === 'string' ? id : undefined;
  };
  const renamedTo = new Map<string, string>();
  for (const file of baseFiles.filter((f) => !current.has(f))) {
    const id = idOf(baseDocs.get(file) ?? null);
    const target = id ? added.find((f) => idOf(currentDocs.get(f) ?? null) === id && ![...renamedTo.values()].includes(f)) : undefined;
    if (target) renamedTo.set(file, target);
  }

  for (const file of baseFiles.filter((f) => !current.has(f)).sort()) {
    const target = renamedTo.get(file);
    if (!target && initializing && sampleIds.has(idOf(baseDocs.get(file) ?? null) ?? '')) continue;
    if (target) {
      findings.push({
        file: target,
        level: 'warning',
        message: `Renamed from ${file}. The id is kept, but the published document and page URLs change and the old ones stop working on static hosts without redirects. Advance updated_at so indexers refetch, and update any links you shared`
      });
      const before = baseDocs.get(file);
      const after = currentDocs.get(target);
      if (before && after) findings.push(...compareEvent(target, before, after));
    } else if (feedAdvanced) {
      findings.push({ file, level: 'warning', message: 'Event file was removed; feed.updated_at advanced, so readers can see the feed changed. Cancelling is still preferred, since a removed event stops being listed with no notice' });
    } else {
      findings.push({ file, level: 'error', message: 'Event file was deleted; set status cancelled instead. If removal is intended (for example it was published by mistake), also advance feed.updated_at in site.config.json' });
    }
  }

  for (const file of [...current].sort()) {
    if (!baseDocs.has(file)) continue;
    const before = baseDocs.get(file);
    const after = currentDocs.get(file);
    if (before && after) findings.push(...compareEvent(file, before, after));
  }

  findings.push(...(await compareConfig(root, show, feedAdvanced, initializing)));
  return { baseline: { status: 'ok' }, findings };
}

async function feedTimestampAdvanced(root: string, show: (f: string) => Promise<string | null>): Promise<boolean> {
  const now = parse(await readFile(join(root, 'site.config.json'), 'utf8').catch(() => null));
  const before = parse(await show('site.config.json'));
  if (!now || !before) return false;
  const at = instant((now.feed as Doc | undefined)?.updated_at);
  const bt = instant((before.feed as Doc | undefined)?.updated_at);
  if (Number.isNaN(at)) return false;
  return Number.isNaN(bt) || at > bt;
}

async function compareConfig(root: string, show: (f: string) => Promise<string | null>, feedAdvanced: boolean, initializing: boolean): Promise<Finding[]> {
  const file = 'site.config.json';
  const now = parse(await readFile(join(root, file), 'utf8').catch(() => null));
  const before = parse(await show(file));
  if (!now || !before) return [];
  const out: Finding[] = [];
  const feedOf = (c: Doc) => (c.feed ?? {}) as Doc;
  if (!initializing && feedOf(before).id !== feedOf(now).id) {
    out.push({ file, level: 'error', message: `feed.id changed from ${String(feedOf(before).id)} to ${String(feedOf(now).id)}; the feed id must be permanent` });
  }
  const differs = (keys: readonly string[]) => keys.filter((k) => stringify(before[k]) !== stringify(now[k]));
  const pathChanged = (feedOf(before).path ?? 'events.atom') !== (feedOf(now).path ?? 'events.atom') || feedOf(before).enabled !== feedOf(now).enabled;
  const links = [...(initializing ? [] : differs(FEED_LINK_SETTINGS)), ...(pathChanged ? ['feed.path'] : [])];
  const meta = differs(FEED_META_SETTINGS);
  if (!feedAdvanced) {
    if (links.length) out.push({ file, level: 'error', message: `Feed links changed (${links.join(', ')}) but feed.updated_at did not advance; every entry link moved, so set feed.updated_at to a current timestamp` });
    else if (meta.length) out.push({ file, level: 'warning', message: `Feed metadata changed (${meta.join(', ')}); advance feed.updated_at if subscribers should notice` });
  }
  return out;
}
