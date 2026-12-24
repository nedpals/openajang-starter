import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { renderIndex } from '../src/site.ts';
import { config } from './helpers.ts';

test('the published site links to the builder with public site settings', () => {
  const html = renderIndex({ ...config, organization: { name: 'Arts & Culture' } }, [], new Date());
  const href = html.match(/href="([^"]+)"[^>]*>Add an event<\/a>/)?.[1];
  assert.ok(href);
  const url = new URL(href.replaceAll('&amp;', '&'));
  assert.equal(url.origin + url.pathname, 'https://openajang.nedpals.xyz/builder/');
  assert.equal(url.searchParams.get('site'), config.base_url);
  assert.equal(url.searchParams.get('organizer'), 'Arts & Culture');
});
