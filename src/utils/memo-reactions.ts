import { supabase, supabaseConfigured } from './supabase';
import '@styles/memo-reactions.css';

interface Reaction {
  memo_id: string;
  reaction_count: number;
  liked: boolean;
}

const storageKey = 'tyndall.memo-reactions.visitor.v1';
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Reading counts doesn't create an identifier. Persist it before the first write
// so a reload can always recover or cancel a successful reaction.
function visitorToken(create = false): string | null {
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved && uuidPattern.test(saved)) return saved;
    if (!create) return null;
    const token = crypto.randomUUID();
    localStorage.setItem(storageKey, token);
    return token;
  } catch {
    if (create) throw new Error('storage-unavailable');
    return null;
  }
}

export async function initMemoReactions(container: HTMLElement) {
  if (!supabaseConfigured) return;
  const cards = Array.from(container.querySelectorAll<HTMLElement>('[data-memo-id]'));
  if (!cards.length) return;
  const en = document.documentElement.lang.startsWith('en');
  const labels = en
    ? { like: 'Like', unlike: 'Unlike', failed: 'Couldn’t save. Please try again.', storage: 'Allow browser storage to like this memo.' }
    : { like: '喜欢', unlike: '取消喜欢', failed: '未能保存，请再试一次。', storage: '请允许浏览器存储后再点赞。' };

  // A missing migration or failed count request must not break the memo feed.
  const { data, error } = await supabase.rpc('get_memo_reactions', {
    p_memo_ids: cards.map(card => card.dataset.memoId),
    p_visitor_token: visitorToken(),
  });
  if (error) {
    console.warn('[memos] reactions unavailable:', error.code);
    return;
  }
  if (!container.isConnected) return;
  const reactions = new Map<string, Reaction>((data as Reaction[] ?? []).map(row => [row.memo_id, row]));

  for (const card of cards) {
    const id = card.dataset.memoId!;
    let state = reactions.get(id);
    if (!state || !card.isConnected) continue;
    const footer = document.createElement('div');
    footer.className = 'memo-footer';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'memo-reaction';
    button.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z"/></svg>';
    const count = document.createElement('span');
    count.className = 'memo-reaction-count';
    count.setAttribute('aria-hidden', 'true');
    button.appendChild(count);
    const status = document.createElement('span');
    status.className = 'memo-reaction-status';
    status.setAttribute('role', 'status');
    const paint = () => {
      button.setAttribute('aria-pressed', String(state!.liked));
      const label = state!.liked ? labels.unlike : labels.like;
      button.title = label;
      button.setAttribute('aria-label', state!.reaction_count > 0
        ? `${label} · ${state!.reaction_count}` : label);
      count.textContent = state!.reaction_count > 0 ? String(state!.reaction_count) : '';
    };
    paint();
    button.addEventListener('click', async () => {
      if (button.disabled) return;
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      status.textContent = '';
      try {
        const { data, error } = await supabase.rpc('set_memo_reaction', {
          p_memo_id: id,
          p_visitor_token: visitorToken(true),
          p_liked: !state!.liked,
        });
        if (error || !data?.[0]) throw new Error('request-failed');
        state = data[0] as Reaction;
        paint();
      } catch (error) {
        // Keep the last confirmed state, allowing an idempotent retry after a
        // timeout even if the server already accepted the previous request.
        status.textContent = error instanceof Error && error.message === 'storage-unavailable'
          ? labels.storage : labels.failed;
      } finally {
        button.disabled = false;
        button.removeAttribute('aria-busy');
      }
    });
    footer.append(button, status);
    card.appendChild(footer);
  }
}
