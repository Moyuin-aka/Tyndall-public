import type { CollectionEntry } from 'astro:content';

const DEFAULT_LOCALE = 'zh';
export const NOTES_CATEGORY = 'notes';
export type ContentSection = 'blog' | 'notes';

export const stripLangPrefix = (slug: string) => slug.replace(/^en\//, '');

export const getTranslationKey = (post: CollectionEntry<'blog'>) =>
  post.data.translationKey ?? stripLangPrefix(post.slug);

export const getPostCategory = (post: CollectionEntry<'blog'>) =>
  post.data.category ?? 'uncategorized';

export const isNotesPost = (post: CollectionEntry<'blog'>) =>
  getPostCategory(post) === NOTES_CATEGORY;

export const isBlogPost = (post: CollectionEntry<'blog'>) =>
  !isNotesPost(post);

export const filterPostsBySection = (
  posts: CollectionEntry<'blog'>[],
  section: ContentSection
) => posts.filter((post) => (section === 'notes' ? isNotesPost(post) : isBlogPost(post)));

export const getSectionBasePath = (
  section: ContentSection,
  locale: string | undefined
) => (locale === 'en' ? `/en/${section}` : `/${section}`);

export const getSectionPostUrl = (
  key: string,
  section: ContentSection,
  locale: string | undefined
) => `${getSectionBasePath(section, locale)}/${key}`;

// Mirrors getSectionPostUrl's locale-prefix convention so an OG image path can always
// be derived from a post's own URL: swap the section for "og" and append ".png".
export const getOgImagePath = (key: string, locale: string | undefined) =>
  `${locale === 'en' ? '/en' : ''}/og/${key}.png`;

export const CATEGORY_DISPLAY_NAMES: Record<string, { zh: string; en: string }> = {
  ctf: { zh: 'CTF', en: 'CTF' },
  notes: { zh: '笔记', en: 'Notes' },
  record: { zh: '记录', en: 'Records' },
  thoughts: { zh: '随笔', en: 'Thoughts' },
  weekly: { zh: '周记', en: 'Weekly' },
  tech: { zh: '技术', en: 'Tech' },
  life: { zh: '生活', en: 'Life' },
  uncategorized: { zh: '未分类', en: 'Uncategorized' },
};

export const getCategoryDisplayName = (category: string, locale: string | undefined) =>
  CATEGORY_DISPLAY_NAMES[category]?.[locale === 'en' ? 'en' : 'zh'] ?? category;

export const getNoteTopicLabel = (post: CollectionEntry<'blog'>) => {
  const segments = stripLangPrefix(post.slug).split('/').slice(0, -1);
  return segments.length > 0 ? segments.join(' / ') : null;
};

type Bucket = {
  first?: CollectionEntry<'blog'>;
  preferred?: CollectionEntry<'blog'>;
  fallback?: CollectionEntry<'blog'>;
};

const buildBuckets = (
  posts: CollectionEntry<'blog'>[],
  preferredLocale: string,
  fallbackLocale = DEFAULT_LOCALE
) => {
  const byKey = new Map<string, Bucket>();
  for (const post of posts) {
    const key = getTranslationKey(post);
    const bucket = byKey.get(key) ?? {};
    if (!bucket.first) bucket.first = post;
    if (post.data.lang === preferredLocale) bucket.preferred = post;
    if (post.data.lang === fallbackLocale && !bucket.fallback) bucket.fallback = post;
    byKey.set(key, bucket);
  }
  return byKey;
};

export const resolvePostForLocale = (
  posts: CollectionEntry<'blog'>[],
  key: string,
  preferredLocale: string,
  fallbackLocale = DEFAULT_LOCALE
) => {
  const bucket = buildBuckets(posts, preferredLocale, fallbackLocale).get(key);
  if (!bucket) return { post: null, isFallback: false };
  const post = bucket.preferred ?? bucket.fallback ?? bucket.first ?? null;
  const isFallback = !!post && post.data.lang !== preferredLocale;
  return { post, isFallback };
};

export type LocalizedPost = {
  key: string;
  post: CollectionEntry<'blog'>;
  isFallback: boolean;
};

export const localizePosts = (
  posts: CollectionEntry<'blog'>[],
  preferredLocale: string,
  fallbackLocale = DEFAULT_LOCALE
): LocalizedPost[] => {
  const byKey = buildBuckets(posts, preferredLocale, fallbackLocale);
  return Array.from(byKey.entries())
    .map(([key, bucket]) => {
      const post = bucket.preferred ?? bucket.fallback ?? bucket.first;
      if (!post) return null;
      return { key, post, isFallback: post.data.lang !== preferredLocale };
    })
    .filter(Boolean) as LocalizedPost[];
};

export const sortByPubDateDesc = <T extends { post: CollectionEntry<'blog'> }>(
  items: T[]
) => items.sort((a, b) => b.post.data.pubDate.valueOf() - a.post.data.pubDate.valueOf());

export const BLOG_PAGE_SIZE = 10;

export function generatePageNumbers(current: number, total: number): (number | 'ellipsis')[] {
  if (total <= 5) return Array.from({ length: total }, (_, i) => i + 1);

  const pages: (number | 'ellipsis')[] = [1];
  if (current <= 2) {
    pages.push(2, 'ellipsis', total);
  } else if (current >= total - 1) {
    pages.push('ellipsis', total - 1, total);
  } else {
    pages.push('ellipsis', current, 'ellipsis', total);
  }
  return pages;
}

export function buildBlogPaginationPaths(
  allPosts: CollectionEntry<'blog'>[],
  locale: string,
  pageSize = BLOG_PAGE_SIZE
) {
  const sortedPosts = sortByPubDateDesc(
    localizePosts(filterPostsBySection(allPosts, 'blog'), locale)
  );
  const totalPages = Math.ceil(sortedPosts.length / pageSize);

  return Array.from({ length: totalPages }, (_, index) => {
    const pageNum = index + 1;
    const start = index * pageSize;
    return {
      params: { page: String(pageNum) },
      props: {
        posts: sortedPosts.slice(start, start + pageSize),
        currentPage: pageNum,
        totalPages,
      },
    };
  });
}

export function buildSectionSlugPaths(
  allPosts: CollectionEntry<'blog'>[],
  section: ContentSection
) {
  const keys = new Set(filterPostsBySection(allPosts, section).map(getTranslationKey));
  return Array.from(keys).map((key) => ({
    params: { slug: key },
    props: { translationKey: key },
  }));
}

export function buildCategoryPaths(allPosts: CollectionEntry<'blog'>[]) {
  const blogPosts = filterPostsBySection(allPosts, 'blog');
  const categories = new Set<string>();
  for (const post of blogPosts) {
    categories.add(getPostCategory(post));
  }
  return Array.from(categories).map((category) => ({
    params: { category },
  }));
}
