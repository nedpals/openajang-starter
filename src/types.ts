import type { OpenAjangEvent } from '@openajang/core';

export type { SiteConfig } from './config.ts';

export interface LoadedEvent {
  /** Source path relative to the starter root, e.g. `events/build-night-2026.openajang.json`. */
  file: string;
  /** Filename without `.openajang.json`; used for output paths. */
  slug: string;
  /** Effective Event ID (`id` ?? `url`). */
  id: string;
  event: OpenAjangEvent;
  /** Absolute URL of the published JSON document. */
  document_url: string;
  /** Absolute URL of the generated HTML page. */
  page_url: string;
}

/** `started`: the start has passed and no end is published, so the event is neither ongoing nor over. */
export type Timing = 'upcoming' | 'ongoing' | 'started' | 'past';
