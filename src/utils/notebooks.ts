import type { CollectionEntry } from 'astro:content';
import { localizePosts, stripLangPrefix } from './posts';

export type NoteEntry = ReturnType<typeof localizePosts>[number];

// Group by the source file path: custom slugs and translation keys may omit folders.
export function getNotebookId(post: CollectionEntry<'blog'>) {
  const folders = stripLangPrefix(post.id).split('/').slice(0, -1);
  return folders.join('/') || 'unfiled';
}

const NOTEBOOK_EN_LABELS: Record<string, string> = {
  '学习': 'Study',
  '读书笔记': 'Reading Notes',
  '算法': 'Algorithms',
  '密码学': 'Cryptography',
  '数据结构': 'Data Structures',
  '操作系统': 'Operating Systems',
  '数字电路': 'Digital Circuits',
  '模拟电路': 'Analog Circuits',
  '离散数学': 'Discrete Math',
  '计算机系统': 'Computer Systems',
  '计算机网络': 'Computer Networks',
  '生活': 'Life',
  '杂谈': 'Thoughts',
  '记录': 'Records',
};

function translateSegment(segment: string, locale: string): string {
  if (locale !== 'en') return segment;
  return NOTEBOOK_EN_LABELS[segment] ?? segment;
}

export function getNotebookLabel(id: string, locale = 'zh') {
  if (id === 'unfiled') return locale === 'en' ? 'Loose Notes' : '随手记';
  return translateSegment(id.split('/').at(-1)!, locale);
}

export function groupNotebooks(entries: NoteEntry[], locale = 'zh') {
  const groups = new Map<string, NoteEntry[]>();
  for (const entry of entries) {
    const id = getNotebookId(entry.post);
    const notes = groups.get(id) ?? [];
    notes.push(entry);
    groups.set(id, notes);
  }
  return Array.from(groups, ([id, notes]) => ({
    id,
    title: getNotebookLabel(id, locale),
    parent: id === 'unfiled' ? '' : id.split('/').slice(0, -1).map((seg) => translateSegment(seg, locale)).join(' / '),
    // Study notes read in course order; publication date provides a stable default.
    notes: notes.sort((a, b) => a.post.data.pubDate.valueOf() - b.post.data.pubDate.valueOf() || a.key.localeCompare(b.key, locale, { numeric: true })),
    updated: new Date(Math.max(...notes.map(({ post }) => (post.data.updatedDate ?? post.data.pubDate).valueOf()))),
  })).sort((a, b) => a.title.localeCompare(b.title, locale, { numeric: true }));
}

export function getNotebookUrl(id: string, locale = 'zh') {
  return `${locale === 'en' ? '/en' : ''}/notes?notebook=${encodeURIComponent(id)}#notebook-contents`;
}
