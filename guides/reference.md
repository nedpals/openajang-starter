# Technical reference

For setup and customization, see the [developer guide](development.md). For day-to-day event publishing, see the [README](../README.md).

## SEO and structured data

Event pages include Schema.org `Event` JSON-LD (generated via `@openajang/core`'s `toSchemaOrg`) and a `BreadcrumbList`. The index page includes `CollectionPage`, `Organization`, and `ItemList` JSON-LD.

The build writes `robots.txt` and a deterministic `sitemap.xml` using each event's `updated_at`. Both the index and event pages emit Open Graph and Twitter Card tags, and event pages include the cover image when `image.url` is set.

Canonical tags stay conservative: the index page and self-hosted event pages emit a self-canonical `<link rel="canonical">`. When a site lists an event whose canonical `url` is on another host, the canonical tag is omitted.

## Output files

```text
dist/
  index.html
  styles.css
  sitemap.xml
  robots.txt
  events.atom
  events.ics
  events/<slug>/index.html
  events/<slug>/event.openajang.json
  events/<slug>/event.ics   (only when the event can be exported)
  images/<file>             (only when the repository has an images/ directory)
```

`events.atom` is omitted when `feed.enabled` is `false`. `events.ics` and all `event.ics` files are omitted when `calendar.enabled` is `false`.

The Atom feed is rendered with `@openajang/feeds` and uses its plain-text event summaries. The feed keeps every local event without a retention window or size limit. `sitemap.xml` uses the same XML escaping and UTC timestamp helpers from `@openajang/feeds/pure`.

## Time labels and unknown end times

Because the pages are static, build-time labels ("Upcoming", "Happening now", "Started", and "Past") can go stale between builds. Each page embeds the event's time span, and a short inline script uses the viewer's clock to refresh labels, regroup the index, and hide registration links once an event has ended.

Without JavaScript, a `<noscript>` fallback tells visitors that status labels reflect the last build time. The publishing workflow also rebuilds daily (`17 3 * * *` UTC) to keep that static fallback close to current. Document statuses (`cancelled`, `postponed`, `rescheduled`, and `completed`) come from the event JSON and do not change with the clock.

An event with a start time and no `ends_at` has no published end, so the site avoids inventing one. After its start, it appears as "Started" under "Started (end time not published)" and moves to "Past" once `lifecycle.unknown_end_hours` (default 24) have passed. That window controls listing placement only; the page still notes that the end time is not published. Add `ends_at` to get "Happening now" and a move to "Past" at the real end time.

Date-only events use the event's `time_zone` when valid. Without a valid time zone, their span widens from UTC+14 to UTC-12 so they stay conservative around day boundaries.

## Event page display

The event page sets the event's `language` as the `lang` attribute on its content container. Optional fields appear when the document supplies them: `publisher` has its own row, `series.title` links only through a safe `series.url`, `same_as` links appear deduplicated under "Also listed on", and parties can show validated `url` (HTTP/HTTPS), `email`, and `phone` links. A `series.id` is never rendered as a link, and unsafe URL or contact schemes are omitted.

`registration.opens_at` and `registration.closes_at` render as independent `<time>` elements. When `eventActionPolicy` marks the registration state as cautious, the action becomes a quiet "View registration" link with a notice that the published status and deadlines disagree or are invalid.

Ticket links follow the event lifecycle and ticket state. Cancelled, postponed, completed, and past events suppress ticket purchase links; sold-out, unavailable, and not-yet-on-sale tickets also show no link. If a ticket marked available or limited has passed `sales_end`, or its sales window is invalid, the page keeps a cautious "View ticket details" link with a notice. Other tickets show a "Get ticket" link. `sales_start` and `sales_end` render as separate `<time>` elements. Decimal zero prices (`0`, `0.0`, `0.00`) display as Free, and the optional ticket seller is shown with validated contact links.

## Checking edits with check-updated

Run `npm run check-updated` before pushing. It compares event files and `site.config.json` with a base commit (`HEAD~1` by default). To compare uncommitted edits against the latest commit, run `npm run check-updated -- --base HEAD`. Revision classification comes from `@openajang/core`'s `compareEventRevisions`.

These issues exit with status 1:

- A `high-impact` or `important` field changed without advancing `updated_at`.
- `updated_at` moved backwards. Equal instants written in different formats count as equal.
- An event `id` changed, or `feed.id` changed after initial template setup.
- An event file was deleted without advancing `feed.updated_at`.
- `base_url`, `feed.path`, or `feed.enabled` changed without advancing `feed.updated_at`.

These issues print a warning and exit 0:

- A minor field (such as title or description) changed without advancing `updated_at`. Readers and the feed will not notice the edit unless you advance `updated_at`.
- `updated_at` advanced with no other change.
- A file was renamed. The check matches renames by unchanged `id`. The document and page URLs change, and static hosts keep no redirect, so advance `updated_at` and update shared links.
- Feed metadata (`title`, `description`, `language`, or `organization`) changed without advancing `feed.updated_at`.
- An event file was deleted while `feed.updated_at` advanced. Cancelling is still preferred because deletion drops the event from the feed with no notice.

If the base commit is unavailable (first commit, shallow clone, or invalid ref), `check-updated` warns and skips the comparison. Pass `-- --require-base` to turn that into a failure.

## Publishing workflow, feed.updated_at, and npm run verify

`.github/workflows/publish.yml` publishes on pushes to the repository's default branch, daily (`17 3 * * *` UTC), and on manual dispatch from the default branch. Runs on other branches skip publishing. It reads the GitHub Pages URL, verifies any explicitly configured `base_url`, runs `npm test`, runs `npm run check-updated` against the commit before the push, builds `dist/`, and deploys it to Pages. An invalid event file stops the run before deployment. A final job runs `npm run verify -- "$PAGE_URL"` against the live site.

Each Atom entry's `updated` value is its event's `updated_at`. The feed's `updated` value is the newest entry timestamp, or `feed.updated_at` from `site.config.json` if that is later. Entry timestamps cannot record that an entry was removed or that feed metadata changed, and removing the newest entry would otherwise move the feed's `updated` backwards. Setting `feed.updated_at` handles those edits while keeping unchanged rebuilds byte-identical.

`npm run verify [base_url]` defaults to `base_url` from `site.config.json` (it must end with `/`). For each event, it resolves the event page with [`@openajang/resolver`](https://www.npmjs.com/package/@openajang/resolver), which follows the discovery link in `<head>`, checks the JSON media type, and validates the document. Verify checks that:

- the index page advertises the enabled feed in `<head>` with `rel="alternate" type="application/atom+xml"` for autodiscovery;
- the discovered document URL is `events/<slug>/event.openajang.json`;
- the deployed document matches the local file (reporting an older `updated_at` as a stale deploy, or naming differing fields when timestamps match);
- the feed parses with `@openajang/feeds`: parse errors, error-level issues, and unusable entries fail, and warning-level issues print as warnings;
- the feed lists every local event with the expected `updated` time and one document link, and the feed's own `updated` matches (extra IDs in the feed print a warning);
- `events.ics` and each exportable event's `event.ics` match a fresh build byte for byte and are served as `text/calendar` (another content type prints a warning).

The index, feed, CORS, and calendar checks use `fetchSafeResource` from `@openajang/resolver`, sharing the same SSRF and private-IP handling as event page resolution. Each check prints `ok`, `info`, `warn`, or `FAIL`, and any `FAIL` exits 1. A missing `Access-Control-Allow-Origin` header, or a feed served as an XML type other than `application/atom+xml`, prints a warning. Checks retry for about 15 seconds (6 tries with linear backoff starting at 1 second) because a fresh Pages deploy can take a moment to propagate; non-retryable security and XML policy errors fail immediately. The resolver blocks private IP addresses unless `base_url` uses `localhost`, `127.0.0.1`, or `[::1]`.

## Limitations, iCalendar notes, and hosting

- One organization per site, with no moderation queue.
- Calendar export uses `@openajang/core`'s `toICalendar`, which writes exact UTC times and declines events that would require guessing: date-only events, postponed events, and events without `ends_at`. The build leaves declined events out of `events.ics`, writes no `event.ics` or calendar link for them, and prints a warning for each.
- Media types: GitHub Pages serves `.json` as `application/json`. Other hosts may need rules for `.json`, `.atom` (`application/atom+xml`), and `.ics` (`text/calendar`). A GitHub repository file view returns HTML, so publish through GitHub Pages or another static host.
- CORS: GitHub Pages sends `Access-Control-Allow-Origin: *`. On hosts that omit it, browser-based consumers cannot fetch the JSON directly, though server-side consumers can.
- Caching: GitHub Pages sends `Cache-Control: max-age=600`, so readers see updates after about 10 minutes. Consumers compare `updated_at` and the feed's `updated` to detect edits.
- Attribution: pages show "Listed by" with the configured organization, while the Organizer row comes from each event's document. A site can list events organized by someone else, so pages keep the two separate and do not call the listing official.
- Feed history: the feed lists every event with no size limit or retention window. Deleting an event file removes it from the feed with no notice, so cancel events instead.
- The GitHub Actions workflow is optional; plain static hosting of the built output is enough.
