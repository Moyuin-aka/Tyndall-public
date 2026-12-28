const BOOKMARK_REFRESH_MS = 5 * 60 * 1000;

interface PublicBookmark {
  id: string;
  title: string;
  url: string;
  favicon: string | null;
  createdAt: string;
}

interface BookmarkSnapshot {
  updatedAt: string;
  stale: boolean;
  bookmarks: PublicBookmark[];
}

function bookmarkUrl(value: unknown, allowRelative = false): string | null {
  if (typeof value !== 'string' || value.length > 4096) return null;
  if (allowRelative && value.startsWith('/')) return value;
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

class BookmarkWall extends HTMLElement {
  private copy: Record<string, string> = {};
  private apiUrl = '';
  private snapshot?: BookmarkSnapshot;
  private request?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private lastChecked = 0;
  private failed = false;
  private active = false;

  connectedCallback() {
    if (this.active) return;
    this.active = true;
    this.apiUrl = (this.dataset.api || '').trim();
    try { this.copy = JSON.parse(this.dataset.copy || '{}'); } catch { this.copy = {}; }

    if (!this.apiUrl) {
      this.renderFallback();
      return;
    }

    document.addEventListener('visibilitychange', this.onVisibility);
    this.querySelector('.wall-refresh')?.addEventListener('click', this.refresh);
    void this.refresh();
  }

  private renderFallback() {
    const refreshBtn = this.querySelector<HTMLButtonElement>('.wall-refresh');
    if (refreshBtn) refreshBtn.hidden = true;
    try {
      const data = JSON.parse(this.dataset.fallback || '{}');
      const raw = Array.isArray(data.bookmarks) ? data.bookmarks : [];
      const bookmarks: PublicBookmark[] = raw
        .map((item: PublicBookmark) => {
          const url = bookmarkUrl(item?.url);
          if (!url || typeof item.id !== 'string' || typeof item.title !== 'string') return null;
          return { id: item.id, title: item.title, url, favicon: bookmarkUrl(item.favicon, true), createdAt: item.createdAt };
        })
        .filter((item: PublicBookmark | null): item is PublicBookmark => item !== null);
      this.render({
        updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : new Date().toISOString(),
        stale: false,
        bookmarks,
      });
    } catch {
      this.dataset.state = 'empty';
      this.message('empty');
    } finally {
      this.busy(false);
    }
  }

  disconnectedCallback() {
    this.active = false;
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.querySelector('.wall-refresh')?.removeEventListener('click', this.refresh);
    clearTimeout(this.timer);
    this.request?.abort();
    this.request = undefined;
  }

  private onVisibility = () => {
    clearTimeout(this.timer);
    if (document.hidden) {
      this.request?.abort();
      this.request = undefined;
      this.busy(false);
    } else if (!this.snapshot || this.failed || this.snapshot.stale || Date.now() - this.lastChecked >= BOOKMARK_REFRESH_MS) {
      void this.refresh();
    } else {
      this.schedule(BOOKMARK_REFRESH_MS - (Date.now() - this.lastChecked));
    }
  };

  private schedule(delay: number) {
    clearTimeout(this.timer);
    if (this.active && !document.hidden) this.timer = setTimeout(() => void this.refresh(), Math.max(1000, delay));
  }

  private busy(value: boolean) {
    this.querySelector('.bookmark-grid')?.setAttribute('aria-busy', String(value));
    const button = this.querySelector<HTMLButtonElement>('.wall-refresh');
    if (button) button.disabled = value;
  }

  private message(key: string | null) {
    const message = this.querySelector<HTMLElement>('.wall-message');
    if (!message) return;
    message.textContent = key ? this.copy[key] || '' : '';
    message.hidden = !key;
  }

  private render(snapshot: BookmarkSnapshot) {
    const template = this.querySelector<HTMLTemplateElement>('template');
    const grid = this.querySelector('.bookmark-grid');
    if (!template || !grid) throw new Error('Missing bookmark template');
    const fragment = document.createDocumentFragment();
    for (const item of snapshot.bookmarks) {
      const card = template.content.firstElementChild?.cloneNode(true) as HTMLAnchorElement;
      if (!card) throw new Error('Missing bookmark card');
      const host = new URL(item.url).hostname.replace(/^www\./, '');
      card.href = item.url;
      card.querySelector('.bookmark-title')!.textContent = item.title;
      card.querySelector('.bookmark-host')!.textContent = host;
      const fallback = card.querySelector<HTMLElement>('.favicon-fallback')!;
      const image = card.querySelector<HTMLImageElement>('img')!;
      fallback.textContent = host.charAt(0).toUpperCase();
      if (item.favicon) {
        image.addEventListener('error', () => { image.hidden = true; fallback.hidden = false; }, { once: true });
        image.src = item.favicon;
        image.hidden = false;
        fallback.hidden = true;
      }
      fragment.append(card);
    }
    grid.replaceChildren(fragment);
    const collected = this.querySelector<HTMLTimeElement>('.wall-updated');
    if (collected) {
      const formatted = new Date(snapshot.updatedAt).toLocaleString(this.dataset.lang === 'en' ? 'en-GB' : 'zh-CN', {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
      });
      collected.dateTime = snapshot.updatedAt;
      collected.textContent = `${this.copy.updated || ''} ${formatted}`;
      collected.title = new Date(snapshot.updatedAt).toLocaleString();
      collected.hidden = false;
    }
    this.dataset.state = snapshot.stale ? 'stale' : snapshot.bookmarks.length ? 'ready' : 'empty';
    this.message(snapshot.stale ? 'stale' : snapshot.bookmarks.length ? null : 'empty');
  }

  private refresh = async () => {
    if (!this.active || document.hidden || this.request) return;
    clearTimeout(this.timer);
    const controller = new AbortController();
    this.request = controller;
    const timeout = setTimeout(() => controller.abort(), 10_000);
    this.busy(true);
    if (!this.snapshot) this.message('loading');
    let delay = BOOKMARK_REFRESH_MS;
    try {
      const response = await fetch(this.apiUrl, { credentials: 'omit', redirect: 'error', signal: controller.signal });
      if (!response.ok) throw new Error('Bookmarks unavailable');
      const data = await response.json();
      const collected = Date.parse(data.updatedAt);
      if (!Array.isArray(data.bookmarks) || data.bookmarks.length > 12 || typeof data.stale !== 'boolean'
        || !Number.isFinite(collected) || collected > Date.now() + 60_000) throw new Error('Invalid bookmark response');
      const bookmarks: PublicBookmark[] = data.bookmarks.map((item: PublicBookmark) => {
        const url = bookmarkUrl(item?.url);
        if (!url || typeof item.id !== 'string' || typeof item.title !== 'string') throw new Error('Invalid bookmark');
        return { id: item.id, title: item.title, url, favicon: bookmarkUrl(item.favicon), createdAt: item.createdAt };
      });
      if (!this.active || this.request !== controller || document.hidden) return;
      const stale = data.stale || Date.now() - collected >= BOOKMARK_REFRESH_MS;
      const snapshot = { updatedAt: data.updatedAt, stale, bookmarks };
      this.render(snapshot);
      this.snapshot = snapshot;
      this.lastChecked = Date.now();
      this.failed = false;
      if (stale) delay = 15_000;
    } catch {
      if (!this.active || this.request !== controller || document.hidden) return;
      this.failed = true;
      this.dataset.state = this.snapshot ? 'stale' : 'error';
      this.message('error');
      delay = 60_000;
    } finally {
      clearTimeout(timeout);
      if (this.request === controller) {
        this.request = undefined;
        this.busy(false);
        this.schedule(delay);
      }
    }
  };
}

if (!customElements.get('bookmark-wall')) customElements.define('bookmark-wall', BookmarkWall);
