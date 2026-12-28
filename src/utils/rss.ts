import rss from '@astrojs/rss';
import type { APIContext } from 'astro';
import { getCollection } from 'astro:content';
import { marked } from 'marked';
import sanitizeHtml from 'sanitize-html';
import { filterPostsBySection, getTranslationKey } from '@utils/posts';
import { SITE } from '@data/site';

marked.setOptions({
  breaks: true,
  gfm: true,
});

function sanitizeXmlContent(str: string): string {
  if (!str) return '';
  return str.replace(/[\x00-\x08\x0B-\x0C\x0E-\x1F]/g, '');
}

function markdownToHtml(markdown: string): string {
  if (!markdown) return '';
  const rawHtml = marked.parse(markdown, { async: false });
  const cleanHtml = sanitizeHtml(rawHtml, {
    allowedTags: sanitizeHtml.defaults.allowedTags.concat([
      'img', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
      'pre', 'code', 'blockquote', 'hr', 'table', 'thead',
      'tbody', 'tr', 'th', 'td', 'del', 'ins', 'sup', 'sub',
    ]),
    allowedAttributes: {
      ...sanitizeHtml.defaults.allowedAttributes,
      img: ['src', 'alt', 'title', 'width', 'height'],
      a: ['href', 'title', 'target', 'rel'],
      code: ['class'],
      pre: ['class'],
      '*': ['id', 'class'],
    },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  });
  return sanitizeXmlContent(cleanHtml);
}

const RSS_LOCALE_CONFIG = {
  zh: {
    description: SITE.rss.zhDescription,
    linkPrefix: '/blog/',
    author: SITE.author,
    language: 'zh-cn',
    selfPath: 'rss.xml',
    feedId: SITE.rss.zhFeedId,
  },
  en: {
    description: SITE.rss.enDescription,
    linkPrefix: '/en/blog/',
    author: `${SITE.author} - en`,
    language: 'en-us',
    selfPath: 'en/rss.xml',
    feedId: SITE.rss.enFeedId,
  },
} as const;

export async function buildRssFeed(context: APIContext, locale: 'zh' | 'en') {
  const cfg = RSS_LOCALE_CONFIG[locale];
  const blog = await getCollection('blog', ({ data }) => data.published !== false);
  const posts = filterPostsBySection(blog, 'blog')
    .filter((post) => post.data.lang === locale)
    .sort((a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf());

  const lastBuildDate = posts.length > 0 ? posts[0].data.pubDate : new Date();
  const followChallenge =
    cfg.feedId && SITE.rss.followUserId
      ? `\n    <follow_challenge>\n    <feedId>${cfg.feedId}</feedId>\n    <userId>${SITE.rss.followUserId}</userId>\n    </follow_challenge>`
      : '';

  return rss({
    title: SITE.rss.title,
    description: cfg.description,
    site: context.site!,
    xmlns: {
      content: 'http://purl.org/rss/1.0/modules/content/',
      dc: 'http://purl.org/dc/elements/1.1/',
      atom: 'http://www.w3.org/2005/Atom',
      slash: 'http://purl.org/rss/1.0/modules/slash/',
    },
    items: posts.map((post) => ({
      title: sanitizeXmlContent(post.data.title),
      description: sanitizeXmlContent(post.data.description || ''),
      content: markdownToHtml(post.body),
      pubDate: post.data.pubDate,
      link: `${cfg.linkPrefix}${getTranslationKey(post)}/`,
      categories: post.data.category ? [post.data.category] : [],
      author: cfg.author,
      customData: `<dc:creator>${SITE.author}</dc:creator>
        <slash:comments>0</slash:comments>`,
    })),
    customData: `<language>${cfg.language}</language>
    <atom:link href="${context.site}${cfg.selfPath}" rel="self" type="application/rss+xml" />
    <copyright><![CDATA[© ${new Date().getFullYear()} ${SITE.author}. All rights reserved.]]></copyright>
    <webMaster>${SITE.rss.webMaster}</webMaster>
    <lastBuildDate>${lastBuildDate.toUTCString()}</lastBuildDate>
    <pubDate>${lastBuildDate.toUTCString()}</pubDate>${followChallenge}
    <generator><![CDATA[Astro Feed Generator (Tyndall)]]></generator>`,
  });
}
