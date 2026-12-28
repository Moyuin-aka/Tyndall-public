import { buildRssFeed } from '@utils/rss';

export function GET(context) {
  return buildRssFeed(context, 'en');
}
