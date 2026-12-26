# Developer guide

For publishing events through GitHub's web interface, follow the [quick start](../README.md#quick-start).

## Create your repository

Local development requires Node.js 22.18 or newer and npm. Choose one way to get your own copy of the starter.

### GitHub CLI

Use [GitHub CLI](https://cli.github.com/manual/gh_repo_create) to create a public repository from the template and clone it locally. Install Git and GitHub CLI, sign in with `gh auth login`, then run:

```sh
gh repo create community-events --template nedpals/openajang-starter --public --clone
cd community-events
```

This creates a repository under your signed-in account and sets its local `origin` remote. Setup uses that remote to suggest your GitHub Pages URL.

If you already created your repository with **Use this template**, clone your own repository instead:

```sh
gh repo clone YOUR_ACCOUNT/community-events
cd community-events
```

Replace `YOUR_ACCOUNT` with your GitHub account name.

### Local copy with giget

[giget](https://www.unjs.dev/packages/giget/) downloads the starter without its Git history. It preserves the lockfile and hidden files, including `.github/workflows/publish.yml`, `.gitignore`, and `events/.gitkeep`.

```sh
npx giget@3.3.2 gh:nedpals/openajang-starter#main community-events
cd community-events
```

Choose a new destination directory. This copies the files locally; you still need to create a repository if you want GitHub Pages. You can also build the files for another static host.

## Local setup

Run these commands from your new repository or local copy:

```sh
npm ci
npm run setup -- --interactive
```

The guided mode asks for your public site URL, site title, description, organization name, organization website, and language. Press Enter to accept a suggested URL or language. Title and organization name are required. Leave the optional description and organization website blank to omit them. Invalid answers repeat the current question so you can correct them without restarting setup.

The site URL must use HTTPS and end with `/`. If your copy has a GitHub `origin` remote, setup suggests its GitHub Pages URL. Otherwise, enter your intended public URL. Choose your custom domain now if you plan to use one.

Setup writes `site.config.json` only after all answers pass validation. Ctrl+C or closing the input at a prompt leaves the file unchanged. It refuses an already configured site to protect its feed identity.

For scripts, use the existing noninteractive mode:

```sh
npm run setup
```

This derives the URL from a GitHub `origin` remote. Without that remote, or for a custom domain, supply the URL:

```sh
npm run setup -- --url https://events.example.org/
```

You can also pass `--url` with `--interactive` to suggest that address in the guided mode. Interactive mode requires a terminal; omit `--interactive` in automation.

Run one setup variant on a fresh copy. Noninteractive mode only sets the URL and feed ID; edit `title`, `description`, `organization.name`, `organization.url`, and `language` yourself. Remove the optional `description` and `organization.url` properties if you do not need them.

Both modes replace only the original example URL and feed ID. They write a URL-based `feed.id`, which must stay unchanged after first publication. The browser-only Pages workflow instead resolves the untouched examples at build time and uses a repository-ID-based feed ID. Choose your setup path before publishing.

```sh
npm run validate
npm run build
npm run preview
```

Open `http://127.0.0.1:4173/`. The site starts with no events; use **Add an event**, download the event document, save it in `events/`, and rebuild to see it locally. Event URLs should use your public site address.

Preview serves the last build; it does not rebuild on file changes. Leave it running in one terminal, run `npm run build` in another after each edit, and refresh the browser. Press Ctrl+C to stop preview. Calendar subscription links and canonical event URLs use your public site address, while the local event pages, JSON, Atom feed, and calendar downloads can be checked in preview.

While preview is running, use `npm run verify -- http://127.0.0.1:4173/` in another terminal to check the served pages, event data, feed, and calendars. Preview omits CORS headers, so a CORS warning is expected locally. Run verification against the published URL as well to check the host's response headers.

## Publish your site

For a repository created from the GitHub template, commit your configuration and push it to the repository's default branch, then follow the [Pages configuration step](../README.md#quick-start). The workflow follows that branch regardless of its name. If the first build ran before Pages was enabled, rerun it from the **Actions** tab; for a manual run, select the default branch.

For a giget copy that you want to publish on GitHub, create a repository after configuring your site:

```sh
git init -b main
git add .
git commit -m "chore: configure event site"
gh repo create community-events --public --source=. --remote=origin --push
```

Then enable Pages as described above. The repository name must match the GitHub Pages URL you entered during setup.

For another static host, deploy the contents of `dist/` and check the [hosting requirements](reference.md#limitations-icalendar-notes-and-hosting).

## Configuration (`site.config.json`)

Besides `base_url`, `title`, `description`, `language`, and `organization` (`name` and optional `url`), `site.config.json` supports these options:

| Setting | Purpose |
| --- | --- |
| `branding.accent` | `#rrggbb` link and button color in the light scheme (background `#faf9f6`). Must reach at least a 4.5:1 WCAG contrast ratio or config loading fails. |
| `branding.accent_dark` | `#rrggbb` link and button color in the dark scheme (background `#141413`). Must reach at least a 4.5:1 WCAG contrast ratio or config loading fails. |
| `footer_note` | Plain text shown in every page footer, such as a contact address or code of conduct. |
| `feed.path` | Relative output path ending in `.atom`. Defaults to `events.atom`. |
| `feed.enabled` | Set to `false` to skip generating the Atom feed and its links. |
| `feed.updated_at` | Manual RFC 3339 timestamp floor for the feed's `updated` element (see [feed timestamps](reference.md#publishing-workflow-feedupdated_at-and-npm-run-verify)). |
| `calendar.path` | Relative output path ending in `.ics`. Defaults to `events.ics`. |
| `calendar.enabled` | Set to `false` to skip generating `events.ics`, per-event `event.ics` files, and calendar links. Independent of the feed. |
| `lifecycle.unknown_end_hours` | Hours after start before an event with no `ends_at` moves from "Started" to "Past". Positive number up to `336` (14 days); defaults to `24`. |

After publishing, keep any explicitly configured `feed.id` unchanged.

## Templates and styles

HTML pages are rendered with [LiquidJS](https://liquidjs.com/) from `templates/` (`layout.liquid`, `index.liquid`, `event.liquid`, and `partials/event-card.liquid`) with auto-escaping enabled. The event template shows optional registration deadlines, ticket sales windows, seller details, publisher, series, `same_as` links, and party contact links as described in [event page display](reference.md#event-page-display).

Styling lives in `templates/styles.css` as CSS custom properties for surface, ink, muted text, borders, accent colors, typography, and dark mode. There are no external font requests.

## Command reference

| Command | What it does |
| --- | --- |
| `npm ci` | Installs dependencies from `package-lock.json`. |
| `npm run build` | Builds the static site into `dist/`. |
| `npm run preview` | Serves `dist/` locally at `http://127.0.0.1:4173/`. Accepts `-- --port <port>` and `-- --dir <dir>`. |
| `npm run validate` | Validates `site.config.json` and every event file in `events/`. |
| `npm run verify -- <base-url>` | Checks served output against local events, including feed autodiscovery, feed content, and calendar content. The URL must end with `/`. |
| `npm run check-updated` | Compares edits with a base commit (default `HEAD~1`). Accepts `-- --base <ref>` and `-- --require-base`. |
| `npm test` | Runs the unit and integration tests. |
| `npm run typecheck` | Runs TypeScript type checking (`tsc --noEmit`). |
| `npm run setup` | Replaces the untouched example `base_url` and `feed.id` from a GitHub `origin` remote, or pass `-- --url <https-url>`. Add `-- --interactive` for guided configuration. |

See the [technical reference](reference.md) for output formats, update checks, and deployment verification.
