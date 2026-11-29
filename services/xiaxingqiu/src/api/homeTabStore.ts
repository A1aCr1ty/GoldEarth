import type { FeedTab, SquareTab } from './queries/feed';

/**
 * 记住首页上次所在的 tab（关注/推荐/广场 + 广场子 tab）：
 * 点导航「首页」时回到上次的位置，与 App 的首页记忆一致。
 * 存 sessionStorage——刷新/关标签页内保留，新标签页仍从「关注」开始。
 */
export interface HomeTabState {
  tab: FeedTab;
  sub: SquareTab;
}

const STORAGE_KEY = 'xiaxingqiu-home-tab';
const DEFAULT_STATE: HomeTabState = { tab: 'following', sub: 'latest' };

function read(): HomeTabState {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_STATE;
    const parsed = JSON.parse(raw) as Partial<HomeTabState>;
    return {
      tab: parsed.tab === 'recommend' || parsed.tab === 'square' ? parsed.tab : 'following',
      sub: parsed.sub === 'hot_24h' || parsed.sub === 'hot_3d' ? parsed.sub : 'latest',
    };
  } catch {
    return DEFAULT_STATE;
  }
}

let state: HomeTabState = read();
const listeners = new Set<() => void>();

export function getHomeTabState(): HomeTabState {
  return state;
}

export function setHomeTabState(next: HomeTabState): void {
  if (state.tab === next.tab && state.sub === next.sub) return;
  state = next;
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // 存储不可用时仅本次会话内记忆
  }
  for (const listener of listeners) listener();
}

export function subscribeHomeTab(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 首页链接的 query 串：与 HomePage 的 URL 约定一致（following 不带 tab、latest 不带 sub）。 */
export function homeTabSearch(s: HomeTabState = state): string {
  const params = new URLSearchParams();
  if (s.tab !== 'following') params.set('tab', s.tab);
  if (s.tab === 'square' && s.sub !== 'latest') params.set('sub', s.sub);
  const query = params.toString();
  return query ? `?${query}` : '';
}
