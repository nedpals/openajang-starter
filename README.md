# OpenAjang starter

This template gives your community or organization an event website you can publish on GitHub Pages, calendar subscription links (`.ics`), and an [OpenAjang](https://github.com/nedpals/openajang) event feed (`events.atom`) following the [OpenAjang feed profile](https://github.com/nedpals/openajang/blob/master/FEEDS.md). Each event is one JSON file in `events/`. You can set up the site and publish events from GitHub's web interface without installing anything locally.

## Quick start

1. Select **[Use this template](https://github.com/nedpals/openajang-starter/generate)** on GitHub to create your repository. Keep it public so [GitHub Pages is available on GitHub Free](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages). The included workflow publishes from your repository's default branch.
2. Open `site.config.json` in your new repository. Replace `title`, `description`, and `organization.name` with your own details. Replace `organization.url` with your website, or remove that property if you do not have one. Set `language` to your site's language tag, such as `en`. Leave the example `base_url` and `feed.id` unchanged for automatic Pages configuration, then commit the change.
3. Open **Settings**, go to **Pages**, and set the source to **GitHub Actions**. If an earlier workflow run failed before Pages was enabled, rerun it from the **Actions** tab. When it finishes, open your site from the Pages link in your repository settings.
4. Your site starts empty. On your published site, select **Add an event** to create your first real event. Fill in the details in the OpenAjang builder and choose **Download JSON**. For calendar export, include a time zone and both start and end dates and times. Date-only events and events without an end time still get a page and feed entry, but are left out of the calendar.
5. Open the `events` folder on GitHub, choose **Add file**, select **Upload files**, upload the downloaded file, and commit it. The Action builds and publishes the event page, calendar, and feed automatically.

If you plan to use a custom domain, configure it in GitHub Pages before creating events with that address. The publishing Action reads the public site URL from GitHub Pages. The example URL and feed ID are resolved during the build; the configuration file keeps its placeholder values. By default, the feed ID uses your GitHub repository ID (`tag:github.com,2008:repository/<id>/events`), so it stays stable if the site later moves to a custom domain. The **Add an event** link passes your site URL and organization name to the builder.

If publishing fails, open **Actions**, select the latest **Publish site** run, and expand the failed step. Invalid event files are reported by filename and field. Correct the file and commit it again; your last successful deployment stays online.

## Managing events

### Editing an event

Download the event's `.openajang.json` file from `events/`, reopen it in the builder, save your edits, and upload the replacement using the same filename. The builder keeps the event ID and advances `updated_at`. Event filenames must use lowercase letters, digits, and hyphens before `.openajang.json`. Renaming a file changes the page URL and breaks links you already shared.

### Cover images

Create an `images/` folder in your repository and upload your image files there, then set `image.url` in the event JSON to `<base_url>images/<filename>`. The build copies `images/` to `dist/images/`. Both index cards and event pages display the cover image and include it in Open Graph and Twitter preview tags.

If an event's `image.url` points to a path under `images/` on your site and that file is missing from the repository, the build fails and names the event. Image URLs on other hosts are not checked.

### Editing rules

- Keep `id` permanent after publishing. Readers and aggregators use it to match updates to the same event.
- Advance `updated_at` whenever dates, venue, status, organizer, co-organizers, event URL, registration, tickets, or extension data change. The builder updates it when you reopen a file, change it, and download it again.
- To cancel an event, set `status` to `cancelled` and explain why in `status_note`. Leave the file in `events/` so subscribers see the cancellation.
- To reschedule an event, set `status` to `rescheduled`, put the new times in `starts_at` and `ends_at`, and record the old start time in `previous_starts_at`.
- For a new edition of a recurring event, create a new file with a new `id`.
- To remove an event published by mistake, delete its file and set `feed.updated_at` in `site.config.json` to the current UTC time (RFC 3339, such as `2026-11-05T08:00:00Z`). Deleting an event drops it from the feed with no notice, so cancel real events instead.

### Event page display

Event pages show optional document fields when they are present: the event `language`, the `publisher` as a separate row, the `series` title with a link only when `series.url` is safe, `same_as` links under "Also listed on", and validated contact links for parties. The publisher and contact links stay separate from the organizer section and the site's "Listed by" footer.

Registration deadlines and ticket sales windows appear as separate `<time>` elements. If a registration status conflicts with its deadline, or a ticket sales window has elapsed or is invalid, the page shows a cautious link and a notice instead of an active button. Cancelled and past events, sold-out and unavailable tickets, and tickets before their sales start have no purchase link. Decimal zero prices such as `0.00` display as Free, and ticket sellers appear with the ticket details they publish.

## How people subscribe

- Calendar apps can subscribe to `<base_url>events.ics` or use the index page's `webcal://` link. Google Calendar requires pasting the `https://` `.ics` address under "From URL". Each exportable event page also has an **Add to calendar** link to its own `event.ics`.
- Feed readers can subscribe to `<base_url>events.atom`. The index page advertises it for autodiscovery.
- OpenAjang apps accept the feed URL or any event page URL. Each event page links to its JSON document with `<link rel="alternate" type="application/vnd.openajang+json">`.

## Customization and development

The site uses `@openajang/feeds` for Atom feed output, feed verification, and HTML feed autodiscovery. Use the [developer guide](guides/development.md) for local setup, configuration options, templates, and styling. Choose [GitHub CLI or giget](guides/development.md#create-your-repository) to create your copy, then use the [guided setup](guides/development.md#local-setup) to configure it.

The [technical reference](guides/reference.md) covers generated files, event time labels, update checks, deployment verification, and hosting limitations.

## License

The starter's code, templates, and documentation use the [MIT License](LICENSE). Keep the copyright and license notice when reusing them. Dependencies retain their own licenses. Choose appropriate licenses for event content and images you add.
