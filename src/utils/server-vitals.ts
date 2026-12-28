const STORAGE_KEY = 'tyndall:server-vitals:v3';
const SNAPSHOT_MAX_AGE = 2 * 60_000;
const REFRESH_MS = 60_000;
const STALE_MS = 5 * 60_000;
const METRICS = ['cpu', 'mem', 'disk'] as const;
type Metric = typeof METRICS[number];
type HistoryPoint = Record<Metric, number | null>;
type Server = HistoryPoint & {
  id: string;
  name: string;
  status: string;
  updated: string | null;
  stale: boolean;
  historyUnavailable: boolean;
  historyLoaded: boolean;
  history: HistoryPoint[];
};

function metric(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function parseServers(value: unknown): Server[] {
  if (!value || typeof value !== 'object' || !('systems' in value) || !Array.isArray(value.systems)) {
    throw new Error('Invalid server response');
  }
  return value.systems.map((server) => {
    if (!server || typeof server.id !== 'string' || typeof server.name !== 'string' || !Array.isArray(server.history)) {
      throw new Error('Invalid server record');
    }
    return {
      id: server.id,
      name: server.name,
      status: typeof server.status === 'string' ? server.status : 'unknown',
      updated: typeof server.updated === 'string' ? server.updated : null,
      stale: server.stale === true,
      historyUnavailable: server.historyUnavailable === true,
      historyLoaded: server.historyLoaded !== false,
      cpu: metric(server.cpu), mem: metric(server.mem), disk: metric(server.disk),
      history: server.history.slice(-24).map((point: Partial<HistoryPoint> | null) => ({
        cpu: metric(point?.cpu), mem: metric(point?.mem), disk: metric(point?.disk),
      })),
    };
  });
}

function sparkline(history: HistoryPoint[], key: Metric) {
  const values = history.map((point) => point[key]).filter((value): value is number => value !== null);
  if (!values.length) return { line: '', area: '', last: null, min: null, max: null };
  const min = Math.min(...values);
  const max = Math.max(...values);
  // Keep at least one percentage point of range so tiny changes aren't exaggerated.
  const span = Math.max(1, max - min);
  const padding = (span - (max - min)) / 2 + span * 0.1;
  const low = Math.max(0, min - padding);
  const high = Math.min(Math.max(100, max), max + padding);
  const points = history.map((point, index) => point[key] === null ? null : {
    x: 3 + index * 114 / Math.max(1, history.length - 1),
    y: 4 + (1 - (point[key] - low) / (high - low)) * 36,
  });
  const lines: string[] = [];
  const areas: string[] = [];
  let segment: { x: number; y: number }[] = [];
  let last: { x: number; y: number } | null = null;
  const flush = () => {
    if (!segment.length) return;
    const line = segment.map((point, index) => `${index ? 'L' : 'M'}${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ');
    lines.push(line);
    if (segment.length > 1) areas.push(`${line} L${segment[segment.length - 1].x.toFixed(1)},44 L${segment[0].x.toFixed(1)},44 Z`);
    segment = [];
  };
  for (const point of points) {
    if (!point) flush();
    else { segment.push(point); last = point; }
  }
  flush();
  return { line: lines.join(' '), area: areas.join(' '), last, min, max };
}

class ServerVitals extends HTMLElement {
  private apiUrl = '';
  private timer?: number;
  private request?: AbortController;
  private generation = 0;
  private systems: Server[] = [];
  private failed = false;
  private copy: Record<string, string> = {};
  private historyRequests = new Map<string, AbortController>();
  private historyCache = new Map<string, { savedAt: number; history: HistoryPoint[]; historyUnavailable: boolean }>();

  connectedCallback() {
    this.apiUrl = (this.dataset.api || '').replace(/\/+$/, '');
    this.copy = JSON.parse(this.dataset.copy || '{}');
    if (!this.apiUrl) {
      this.renderFallback();
      return;
    }
    document.addEventListener('visibilitychange', this.onVisibility);
    this.addEventListener('toggle', this.onToggle, true);
    this.querySelector('.vitals-refresh')?.addEventListener('click', this.onRefresh);
    this.restoreSnapshot();
    this.resume();
  }

  private renderFallback() {
    const refreshButton = this.querySelector<HTMLButtonElement>('.vitals-refresh');
    if (refreshButton) refreshButton.hidden = true;
    try {
      const data = JSON.parse(this.dataset.fallback || '{}');
      const now = new Date().toISOString();
      this.systems = parseServers(data).map((system) => ({
        ...system,
        updated: now,
        stale: false,
        historyLoaded: true,
        historyUnavailable: system.history.length === 0,
      }));
      this.render();
      this.message(this.systems.length ? '' : this.copy.empty);
    } catch {
      this.message(this.copy.empty);
    } finally {
      this.querySelector('.vitals-grid')?.setAttribute('aria-busy', 'false');
    }
  }

  disconnectedCallback() {
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.removeEventListener('toggle', this.onToggle, true);
    this.querySelector('.vitals-refresh')?.removeEventListener('click', this.onRefresh);
    this.pause();
  }

  private onVisibility = () => {
    if (document.hidden) this.pause();
    else this.resume();
  };

  private onRefresh = () => {
    this.historyCache.clear();
    void this.refresh();
  };

  private onToggle = (event: Event) => {
    const card = event.target;
    if (card instanceof HTMLDetailsElement && card.matches('.vitals-card') && card.open && card.dataset.id) {
      void this.loadHistory(card.dataset.id);
    }
  };

  private restoreSnapshot() {
    try {
      const stored = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || 'null');
      if (!stored || !Number.isFinite(stored.savedAt) || stored.savedAt > Date.now() || Date.now() - stored.savedAt > SNAPSHOT_MAX_AGE) return;
      this.systems = parseServers(stored);
      this.render();
      this.message(this.systems.length ? '' : this.copy.empty);
    } catch { /* Storage can be unavailable in private browsing. Fetch normally. */ }
  }

  private saveSnapshot() {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
        savedAt: Date.now(),
        systems: this.systems.map((system) => ({ ...system, history: [], historyLoaded: false, historyUnavailable: false })),
      }));
    } catch { /* Caching is an optimization, not a requirement. */ }
  }

  private pause() {
    this.generation++;
    window.clearInterval(this.timer);
    this.timer = undefined;
    this.request?.abort();
    this.request = undefined;
    this.historyRequests.forEach((controller) => controller.abort());
    this.historyRequests.clear();
  }

  private resume() {
    this.pause();
    if (document.hidden || !this.isConnected) return;
    // Re-evaluate age immediately on return, before the new response arrives.
    if (this.systems.length) this.render();
    void this.refresh();
    this.timer = window.setInterval(() => {
      this.render();
      void this.refresh();
    }, REFRESH_MS);
  }

  private async refresh() {
    if (this.request || document.hidden || !this.isConnected) return;
    const generation = this.generation;
    const controller = new AbortController();
    this.request = controller;
    const refreshButton = this.querySelector<HTMLButtonElement>('.vitals-refresh');
    if (refreshButton) refreshButton.disabled = true;
    const timeout = window.setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await fetch(`${this.apiUrl}/current`, { credentials: 'omit', signal: controller.signal });
      if (!response.ok) throw new Error('Server metrics unavailable');
      const systems = parseServers(await response.json());
      if (generation !== this.generation || !this.isConnected) return;
      this.systems = systems;
      for (const system of systems) {
        const history = this.historyCache.get(system.id);
        if (history && Date.now() - history.savedAt < REFRESH_MS) {
          Object.assign(system, { history: history.history, historyUnavailable: history.historyUnavailable, historyLoaded: true });
        }
      }
      this.failed = false;
      this.saveSnapshot();
      this.render();
      this.message(systems.length ? '' : this.copy.empty);
    } catch {
      if (generation !== this.generation || !this.isConnected) return;
      this.failed = true;
      this.render();
      this.message(this.copy.error);
    } finally {
      window.clearTimeout(timeout);
      if (this.request === controller) {
        this.request = undefined;
        if (refreshButton) refreshButton.disabled = false;
        this.querySelector('.vitals-grid')?.setAttribute('aria-busy', 'false');
      }
    }
  }

  private message(text: string) {
    const target = this.querySelector<HTMLElement>('.vitals-message');
    if (target) { target.textContent = text; target.hidden = !text; }
  }

  private async loadHistory(id: string) {
    const system = this.systems.find((item) => item.id === id);
    if (!system || system.historyLoaded || this.historyRequests.has(id) || document.hidden || !this.isConnected) return;
    const generation = this.generation;
    const controller = new AbortController();
    this.historyRequests.set(id, controller);
    this.querySelectorAll<HTMLDetailsElement>('.vitals-card').forEach((card) => {
      if (card.dataset.id === id) {
        const section = card.querySelector<HTMLElement>('.system-history')!;
        section.dataset.state = 'loading';
        section.setAttribute('aria-busy', 'true');
      }
    });
    const timeout = window.setTimeout(() => controller.abort(), 12_000);
    let result: { history: HistoryPoint[]; historyUnavailable: boolean };
    try {
      const response = await fetch(`${this.apiUrl}/history/${encodeURIComponent(id)}`, { credentials: 'omit', signal: controller.signal });
      if (!response.ok) throw new Error('History unavailable');
      const data = await response.json();
      if (data.id !== id || !Array.isArray(data.history)) throw new Error('Invalid history response');
      const parsed = parseServers({ systems: [{ ...system, ...data }] })[0];
      result = { history: parsed.history, historyUnavailable: parsed.historyUnavailable };
    } catch {
      result = { history: [], historyUnavailable: true };
    } finally {
      window.clearTimeout(timeout);
      if (this.historyRequests.get(id) === controller) this.historyRequests.delete(id);
    }
    if (generation !== this.generation || !this.isConnected) return;
    const current = this.systems.find((item) => item.id === id);
    if (!current) return;
    this.historyCache.set(id, { savedAt: Date.now(), ...result });
    Object.assign(current, result, { historyLoaded: true });
    this.render();
  }

  private render() {
    const grid = this.querySelector('.vitals-grid');
    const template = this.querySelector('template');
    if (!grid || !template) return;
    const expanded = new Set([...grid.querySelectorAll<HTMLDetailsElement>('.vitals-card[open]')].map((card) => card.dataset.id));
    const focused = document.activeElement?.closest<HTMLElement>('.vitals-card')?.dataset.id;
    const fragment = document.createDocumentFragment();
    for (const system of this.systems) {
      const card = template.content.firstElementChild!.cloneNode(true) as HTMLDetailsElement;
      card.dataset.id = system.id;
      card.open = expanded.has(system.id);
      const sampled = Date.parse(system.updated || '');
      const stale = this.failed || system.stale || !Number.isFinite(sampled) || Date.now() - sampled > STALE_MS || sampled > Date.now() + 60_000;
      card.dataset.stale = String(stale);
      const status = stale ? 'unknown' : ['up', 'down', 'paused', 'pending'].includes(system.status) ? system.status : 'unknown';
      card.querySelector('.system-name')!.textContent = system.name;
      const statusLabel = stale ? this.copy.stale : this.copy[status];
      const statusText = card.querySelector<HTMLElement>('.system-status')!;
      statusText.textContent = statusLabel;
      statusText.hidden = status === 'up' && !stale;
      const dot = card.querySelector<HTMLElement>('.status-dot')!;
      dot.className = `status-dot ${status === 'up' || status === 'down' ? status : 'unknown'}`;
      dot.title = statusLabel;
      card.querySelector('summary')!.setAttribute('aria-label', `${system.name} · ${statusLabel}`);
      const updated = card.querySelector<HTMLElement>('.system-updated')!;
      updated.textContent = Number.isFinite(sampled)
        ? `${this.copy.updated} ${new Date(sampled).toLocaleString(this.dataset.lang === 'en' ? 'en-GB' : 'zh-CN')}`
        : `${this.copy.updated} —`;
      const historyStatus = card.querySelector<HTMLElement>('.system-history-status')!;
      historyStatus.hidden = !system.historyUnavailable;
      historyStatus.textContent = system.historyUnavailable ? this.copy.history_unavailable : '';
      const historySection = card.querySelector<HTMLElement>('.system-history')!;
      historySection.dataset.state = system.historyLoaded ? 'ready' : this.historyRequests.has(system.id) ? 'loading' : 'idle';
      historySection.setAttribute('aria-busy', String(!system.historyLoaded));
      for (const key of METRICS) {
        const row = card.querySelector<HTMLElement>(`[data-metric="${key}"]`)!;
        const value = system[key];
        row.querySelector('.metric-number')!.textContent = value === null ? '—' : value.toFixed(1);
        const unit = row.querySelector<HTMLElement>('.metric-unit')!;
        unit.hidden = value === null;
        unit.textContent = value === null ? '' : '%';
        row.dataset.level = value !== null && value >= 95 ? 'critical' : value !== null && value >= 80 ? 'warning' : 'normal';
        const meter = row.querySelector<HTMLElement>('.metric-meter')!;
        row.querySelector<HTMLElement>('.metric-fill')!.style.width = `${value === null ? 0 : Math.min(100, value)}%`;
        if (value !== null) {
          meter.setAttribute('role', 'meter');
          meter.setAttribute('aria-valuemin', '0');
          meter.setAttribute('aria-valuemax', '100');
          meter.setAttribute('aria-valuenow', String(Math.min(100, value)));
          meter.setAttribute('aria-valuetext', `${value.toFixed(1)}%`);
        }
        const historyRow = card.querySelector<HTMLElement>(`[data-history="${key}"]`)!;
        const chart = sparkline(system.history, key);
        historyRow.querySelector('.spark-line')!.setAttribute('d', chart.line);
        historyRow.querySelector('.spark-area')!.setAttribute('d', chart.area);
        const point = historyRow.querySelector('.spark-point')!;
        point.setAttribute('visibility', chart.last ? 'visible' : 'hidden');
        if (chart.last) {
          point.setAttribute('cx', chart.last.x.toFixed(1));
          point.setAttribute('cy', chart.last.y.toFixed(1));
        }
        const range = historyRow.querySelector('.metric-range')!;
        if (!system.historyLoaded) range.textContent = '';
        else if (chart.min === null || chart.max === null) range.textContent = this.copy.no_history;
        else if (chart.min === chart.max) range.textContent = `${this.copy.steady} · ${chart.min.toFixed(1)}%`;
        else {
          const digits = chart.max - chart.min < 0.1 ? 2 : 1;
          range.textContent = `${this.copy.range} ${chart.min.toFixed(digits)}–${chart.max.toFixed(digits)}%`;
        }
      }
      fragment.append(card);
    }
    grid.replaceChildren(fragment);
    this.dataset.state = 'ready';
    for (const card of grid.querySelectorAll<HTMLDetailsElement>('.vitals-card')) {
      if (card.dataset.id === focused) card.querySelector('summary')?.focus({ preventScroll: true });
      if (card.open && card.dataset.id) void this.loadHistory(card.dataset.id);
    }
  }
}

if (!customElements.get('server-vitals')) customElements.define('server-vitals', ServerVitals);
