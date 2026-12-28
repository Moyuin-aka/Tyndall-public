import { getPublicMemos, type Memo } from './supabase';
import { initMemoReactions } from './memo-reactions';

// Fallback autospace for browsers that don't support `text-autospace`.
// Only spaces between CJK and ASCII alnum are inserted.
function autoSpaceCjkLatin(text: string): string {
  return String(text || '')
    .replace(
      /([\u2e80-\u2eff\u2f00-\u2fdf\u3040-\u30ff\u3100-\u312f\u3200-\u32ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff])([A-Za-z0-9])/g,
      '$1 $2',
    )
    .replace(
      /([A-Za-z0-9])([\u2e80-\u2eff\u2f00-\u2fdf\u3040-\u30ff\u3100-\u312f\u3200-\u32ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff])/g,
      '$1 $2',
    );
}

function renderPlaintext(content: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  const lines = String(content || '').split('\n');
  lines.forEach((line, idx) => {
    frag.appendChild(document.createTextNode(autoSpaceCjkLatin(line)));
    if (idx < lines.length - 1) frag.appendChild(document.createElement('br'));
  });
  return frag;
}

function fmtTime(input: string | number | Date): string {
  const d = new Date(input);
  const lang = document.documentElement.lang || navigator.language || 'zh-CN';
  if (Number.isNaN(d.getTime())) return String(input ?? '');
  return d.toLocaleString(lang, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export async function renderMemos(
  loadingId: string,
  contentId: string,
  errorId: string,
  notFoundMsg = 'No memos found.',
  failedMsg = 'Failed to load memos.'
) {
  const loading = document.getElementById(loadingId);
  const container = document.getElementById(contentId);
  const errorBox = document.getElementById(errorId);
  if (!loading || !container || !errorBox) return;

  try {
    loading.style.display = 'flex';
    container.innerHTML = '';
    errorBox.textContent = '';

    // 从 Supabase 获取 memos
    const memos = await getPublicMemos(50);

    if (!memos.length) {
      errorBox.textContent = notFoundMsg;
      return;
    }

    // 将 Supabase 数据转换为渲染格式
    memos.forEach((memo: Memo) => {
      const card = document.createElement('div');
      card.className = 'memo-card';
      card.dataset.memoId = memo.id;

      const header = document.createElement('div');
      header.className = 'memo-header';

      const timeEl = document.createElement('time');
      timeEl.className = 'memo-time';
      const dt = new Date(memo.created_at);
      if (!Number.isNaN(dt.getTime())) timeEl.dateTime = dt.toISOString();
      timeEl.textContent = fmtTime(dt);
      header.appendChild(timeEl);

      const body = document.createElement('div');
      body.className = 'memo-body markdown-content';
      
      // Supabase 的 memos 直接使用纯文本 content
      body.appendChild(renderPlaintext(memo.content));

      card.appendChild(header);
      card.appendChild(body);

      // 处理图片资源
      if (memo.resources && memo.resources.length > 0) {
        const imgResources = memo.resources.filter((r) => 
          r.type?.startsWith('image/') || /(\.png|\.jpe?g|\.gif|\.webp|\.svg)$/i.test(r.filename || '')
        );
        
        if (imgResources.length) {
          const gallery = document.createElement('div');
          gallery.className = 'memo-attachments';
          
          imgResources.forEach((resource) => {
            const link = document.createElement('a');
            link.href = resource.url;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';

            const img = document.createElement('img');
            img.className = 'memo-img';
            img.loading = 'lazy';
            img.src = resource.url;
            if (resource.filename) img.alt = resource.filename;

            link.appendChild(img);
            gallery.appendChild(link);
          });
          
          card.appendChild(gallery);
        }
      }

      container.appendChild(card);
    });
    void initMemoReactions(container).catch(() => {
      console.warn('[memos] reactions unavailable');
    });
  } catch (e) {
    console.error('[memos] fetch failed:', e);
    errorBox.textContent = failedMsg;
  } finally {
    loading.style.display = 'none';
  }
}


function run() {
  const root = document.querySelector<HTMLElement>('.memos-container');
  if (!root) return;

  const notFoundMsg = root.dataset.notFound;
  const failedMsg = root.dataset.failed;

  renderMemos(
    'memos-loading',
    'memos-content',
    'memos-error',
    notFoundMsg,
    failedMsg
  );
}

export function initMemos() {
  // @ts-ignore
  if (window.__memosRun) {
    // @ts-ignore
    document.removeEventListener('astro:page-load', window.__memosRun);
  }
  // @ts-ignore
  window.__memosRun = run;

  document.addEventListener('astro:page-load', run);
}
