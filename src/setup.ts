import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const EXAMPLE_BASE = 'https://example-community.github.io/community-events/';
export type SetupPrompt = (label: string, initial?: string) => Promise<string>;

function siteUrlProblem(url: string): string | undefined {
  const parsed = URL.parse(url);
  if (!parsed || parsed.protocol !== 'https:' || !url.endsWith('/') || parsed.search || parsed.hash) {
    return 'The site URL must be an https URL ending in /, with no query or fragment.';
  }
}

function websiteProblem(url: string): string | undefined {
  const parsed = URL.parse(url);
  if (url && (!parsed || !['https:', 'http:'].includes(parsed.protocol))) {
    return 'Organization website must be an absolute http or https URL.';
  }
}

export function pagesUrlFromRemote(remote: string): string | null {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(remote.trim());
  if (!match) return null;
  const [, owner, repo] = match;
  const path = repo.toLowerCase() === `${owner.toLowerCase()}.github.io` ? '' : `${repo}/`;
  return `https://${owner.toLowerCase()}.github.io/${path}`;
}

export async function setup(root: string, suppliedUrl?: string, prompt?: SetupPrompt): Promise<string> {
  const file = join(root, 'site.config.json');
  const config = JSON.parse(await readFile(file, 'utf8'));
  if (config.base_url !== EXAMPLE_BASE || config.feed?.id !== `${EXAMPLE_BASE}events.atom`) {
    throw new Error('Setup only replaces the original example base_url and feed.id. Edit site.config.json manually if already configured; keep feed.id stable after publishing.');
  }
  const ask = async (label: string, validate?: (value: string) => string | undefined, initial?: string): Promise<string> => {
    let problem: string | undefined;
    for (;;) {
      const answer = (await prompt!(`${problem ? `${problem}\n` : ''}${label}`, initial)).trim();
      problem = validate?.(answer);
      if (!problem) return answer;
    }
  };
  const remote = suppliedUrl ? '' : await run('git', ['remote', 'get-url', 'origin'], { cwd: root }).then((r) => r.stdout).catch(() => '');
  const inferred = suppliedUrl ?? pagesUrlFromRemote(remote);
  const url = prompt ? await ask('Site URL', siteUrlProblem, inferred ?? undefined) : inferred;
  if (!url) throw new Error('Could not infer a GitHub Pages URL from origin. Set a GitHub origin or pass --url https://your-site.example/');
  const problem = siteUrlProblem(url);
  if (problem) throw new Error(problem);
  if (prompt) {
    config.title = await ask('Site title', (value) => value ? undefined : 'Site title must not be empty.');
    config.description = await ask('Description (optional)') || undefined;
    config.organization.name = await ask('Organization name', (value) => value ? undefined : 'Organization name must not be empty.');
    config.organization.url = await ask('Organization website (optional)', websiteProblem) || undefined;
    config.language = await ask('Language', (value) => value ? undefined : 'Language must not be empty.', config.language ?? 'en');
  }
  config.base_url = url;
  config.feed.id = `${url}${config.feed.path ?? 'events.atom'}`;
  await writeFile(file, JSON.stringify(config, null, 2) + '\n');
  return url;
}
