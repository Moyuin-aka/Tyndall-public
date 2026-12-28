// Run with: node scripts/check-cjk-emphasis.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import config from '../astro.config.mjs';

// Use the Markdown renderer shipped with the installed Astro version.
const require = createRequire(import.meta.url);
const astroRequire = createRequire(require.resolve('astro/package.json'));
const { createMarkdownProcessor } = await import(pathToFileURL(astroRequire.resolve('@astrojs/markdown-remark')).href);
const renderer = await createMarkdownProcessor({ ...config.markdown, syntaxHighlight: false });
const cases = [
  ['括号紧接中文', '关注**比例份额（Proportional Share）**调度', '<strong>比例份额（Proportional Share）</strong>调度'],
  ['中文句号', '**这是重点。**接着读', '<strong>这是重点。</strong>接着读'],
  ['中文引号', '这是**「重点」**内容', '<strong>「重点」</strong>内容'],
  ['中文斜体', '这是*（重点）*内容', '<em>（重点）</em>内容'],
  ['英文加粗', 'A **bold** word.', '<strong>bold</strong>'],
  ['嵌套强调', '**中文与*斜体*。**后文', '<strong>中文与<em>斜体</em>。</strong>'],
  ['行内代码', '`**中文。**后文`', '<code>**中文。**后文</code>'],
  ['代码块', '```text\n**中文。**后文\n```', '<code class="language-text">**中文。**后文\n</code>'],
  ['转义符', '\\*\\*中文。\\*\\*后文', '<p>**中文。**后文</p>'],
  ['公式兼容', '公式 $x^2$ 与**（重点）**内容', 'class="katex"'],
  ['链接兼容', '**[中文（链接）](https://example.com)**后文', '<strong><a href="https://example.com">中文（链接）</a></strong>'],
  // Whitespace inside emphasis delimiters is a separate Markdown syntax issue.
  ['保留无效内侧空格', '关注**比例份额（Proportional Share） **调度', '<p>关注**比例份额（Proportional Share） **调度</p>'],
];
for (const [name, markdown, expected] of cases) {
  const { code } = await renderer.render(markdown);
  assert.ok(code.includes(expected), `${name}: ${code}`);
  console.log(`PASS ${name}`);
}
