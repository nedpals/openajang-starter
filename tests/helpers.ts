import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const config = {
  base_url: 'https://example.org/events/',
  title: 'Test & Co',
  organization: { name: 'Org', url: 'https://example.org' },
  feed: { id: 'https://example.org/events/events.atom' }
};

export const doc = (over: Record<string, unknown> = {}) => ({
  $schema: 'https://openajang.nedpals.xyz/schema/0.1/event.json',
  openajang: '0.1',
  type: 'event',
  url: 'https://example.org/e/one',
  title: 'One',
  status: 'scheduled',
  starts_at: '2026-11-14T10:00:00+08:00',
  location: { type: 'physical', physical: { name: 'Hall' } },
  organizer: { name: 'Org' },
  updated_at: '2026-10-01T00:00:00Z',
  ...over
});

export async function project(files: Record<string, unknown>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'oa-'));
  await mkdir(join(root, 'events'));
  await writeFile(join(root, 'site.config.json'), JSON.stringify(config));
  for (const [name, d] of Object.entries(files)) await writeFile(join(root, 'events', `${name}.openajang.json`), typeof d === 'string' ? d : JSON.stringify(d));
  return root;
}
