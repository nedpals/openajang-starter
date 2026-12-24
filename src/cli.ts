import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { loadConfig } from './config.ts';
import { loadEvents } from './events.ts';
import { build } from './build.ts';
import { checkUpdated } from './check-updated.ts';
import { setup } from './setup.ts';

type Failure = { file: string; messages: string[] };

function report(errors: Failure[]): void {
  for (const e of errors) {
    console.error(e.file);
    for (const m of e.messages) console.error(`  ${m}`);
  }
}

const USAGE = `Usage: node src/cli.ts <command>
  setup [--interactive] [--url <https-url>]      configure a new site; optionally prompt for details
  validate
  build
  preview [--port <port>] [--dir <dir>]          serve built site locally (default 4173, dist)
  check-updated [--base <ref>] [--require-base]   default base HEAD~1
`;

async function main(cmd: string | undefined, argv: string[]): Promise<number> {
  const root = process.cwd();
  if (cmd === 'setup') {
    const { values } = parseArgs({ args: argv, options: { url: { type: 'string' }, interactive: { type: 'boolean' } } });
    if (!values.interactive) {
      console.log(`Configured ${await setup(root, values.url)}. Edit the title, description, organization, and language in site.config.json.`);
      return 0;
    }
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      throw new Error('--interactive requires a terminal. Omit it for noninteractive URL setup.');
    }
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    const controller = new AbortController();
    const cancel = () => controller.abort();
    terminal.once('SIGINT', cancel);
    terminal.once('close', cancel);
    try {
      const url = await setup(root, values.url, async (label, initial) => {
        const answer = await terminal.question(`${label}${initial ? ` [${initial}]` : ''}: `, { signal: controller.signal });
        return answer.trim() || initial || '';
      });
      console.log(`Configured ${url}. Run npm run validate, then npm run build.`);
    } catch (error) {
      if (controller.signal.aborted) throw new Error('Setup cancelled. No configuration was written.');
      throw error;
    } finally {
      terminal.close();
    }
    return 0;
  }
  if (cmd === 'validate') {
    const { events, errors } = await loadEvents(root, await loadConfig(root));
    if (errors.length) return report(errors), 1;
    console.log(`${events.length} events valid`);
    return 0;
  }
  if (cmd === 'build') {
    const { events, errors, outDir, warnings } = await build(root);
    if (errors.length) return report(errors), 1;
    for (const w of warnings) console.warn(`warning: ${w}`);
    console.log(`Built ${events.length} events into ${outDir}`);
    return 0;
  }
  if (cmd === 'preview') {
    const { values } = parseArgs({ args: argv, options: { port: { type: 'string' }, dir: { type: 'string' } } });
    const dir = values.dir ?? 'dist';
    const portRaw = values.port ?? '4173';
    const port = Number(portRaw);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Invalid port "${portRaw}"; expected an integer between 1 and 65535.`);
    }
    const { default: sirv } = await import('sirv');
    const serve = sirv(resolve(root, dir), { dev: true });
    const server = createServer((req, res) => {
      serve(req, res, () => {
        res.statusCode = 404;
        res.end('Not found');
      });
    });
    await new Promise<void>((ok, fail) => {
      server.once('error', fail);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', fail);
        ok();
      });
    });
    console.log(`Serving ${dir} at http://127.0.0.1:${port}/`);
    await new Promise<void>((ok) => {
      const stop = () => {
        server.close(() => ok());
        server.closeAllConnections?.();
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });
    return 0;
  }
  if (cmd === 'check-updated') {
    const { values } = parseArgs({ args: argv, options: { base: { type: 'string' }, 'require-base': { type: 'boolean' } } });
    const { baseline, findings } = await checkUpdated(root, values.base ?? 'HEAD~1');
    if (baseline.status === 'unavailable') {
      console.error(`warning: no baseline to compare against: ${baseline.reason}. Lifecycle checks were skipped.`);
      return values['require-base'] ? 1 : 0;
    }
    for (const f of findings) console.error(`${f.level}: ${f.file}: ${f.message}`);
    const errors = findings.filter((f) => f.level === 'error').length;
    if (findings.some((f) => f.stamp)) console.error('Reopen the event in the builder and download it again to advance updated_at.');
    if (errors) return 1;
    console.log(findings.length ? `updated_at check passed with ${findings.length} warning(s)` : 'updated_at check passed');
    return 0;
  }
  console.error(USAGE);
  return 2;
}

main(process.argv[2], process.argv.slice(3)).then(
  (code) => { process.exitCode = code; },
  (err) => { console.error(err instanceof Error ? err.message : err); process.exitCode = 1; }
);
