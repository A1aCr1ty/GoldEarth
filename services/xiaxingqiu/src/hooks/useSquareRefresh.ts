import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import { apiGet } from '../api/client';
import { EP } from '../api/endpoints';
import { browseModeParams } from '../api/browseMode';
import { getPostId, unifyPost } from '../api/normalize';
import type { Raw } from '../api/types';

const STORAGE_KEY = 'xiaxingqiu-square-refresh-seconds';
const CHANGE_EVENT = 'xiaxingqiu-square-refresh-change';
const TIMER_HEARTBEAT_MS = 30_000;

export const SQUARE_REFRESH_OPTIONS = [
  { seconds: 0, label: '不检测' },
  { seconds: 30, label: '30秒' },
  { seconds: 60, label: '1分钟' },
  { seconds: 120, label: '2分钟' },
  { seconds: 180, label: '3分钟' },
  { seconds: 240, label: '4分钟' },
  { seconds: 300, label: '5分钟' },
  { seconds: 360, label: '6分钟' },
  { seconds: 420, label: '7分钟' },
  { seconds: 480, label: '8分钟' },
  { seconds: 540, label: '9分钟' },
  { seconds: 600, label: '10分钟' },
] as const;

export type SquareRefreshSeconds = (typeof SQUARE_REFRESH_OPTIONS)[number]['seconds'];

function isRefreshSeconds(value: number): value is SquareRefreshSeconds {
  return SQUARE_REFRESH_OPTIONS.some((item) => item.seconds === value);
}

function readSeconds(): SquareRefreshSeconds {
  try {
    const value = Number(window.localStorage.getItem(STORAGE_KEY));
    return isRefreshSeconds(value) ? value : 0;
  } catch {
    return 0;
  }
}

/** 广场更新检测设置，默认不检测，并同步同一窗口内的设置变化。 */
export function useSquareRefreshSetting() {
  const [seconds, setSeconds] = useState<SquareRefreshSeconds>(() => readSeconds());

  useEffect(() => {
    const sync = () => setSeconds(readSeconds());
    window.addEventListener('storage', sync);
    window.addEventListener(CHANGE_EVENT, sync);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener(CHANGE_EVENT, sync);
    };
  }, []);

  const update = (value: number) => {
    const next = isRefreshSeconds(value) ? value : 0;
    setSeconds(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, String(next));
    } catch {
      // 隐私模式或存储被禁用时只影响持久化，本页面仍然按新设置检测。
    }
    // 事件必须无条件派发：检测器不读这次写入的结果，它只靠事件同步。
    window.dispatchEvent(new Event(CHANGE_EVENT));
  };

  return { seconds, setSeconds: update };
}

function contentId(item: Raw): string {
  const post = unifyPost(item) || item;
  const id = getPostId(post);
  return id == null ? '' : String(id);
}

function createdAtMillis(item: Raw): number | null {
  const post = unifyPost(item) || item;
  // 新帖检测只认发布时间，不能回退到 updated_at，否则编辑旧帖会被误判成新帖。
  const value = post.created_at ?? post.published_at ?? post.createdAt ?? post.publishedAt;
  if (value == null || value === '') return null;
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return numeric < 1_000_000_000_000 ? numeric * 1000 : numeric;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : null;
}

async function fetchLatestSquarePosts(): Promise<Raw[]> {
  // 新帖检测只对「实时」流有意义（热门流按热度排序，时间基准不适用）。
  // 广场是 ostrich 作用面：探测也要带浏览模式参数，提示条数才和实际可见数一致。
  const data = await apiGet<Raw>(EP.feed('square'), { limit: 10, tab: 'latest', ...browseModeParams() });
  const raw = (data?.list || data?.items || data?.posts || []) as Raw[];
  return raw.map(unifyPost).filter(Boolean) as Raw[];
}

interface SquareFeedCache {
  items?: Raw[];
  pages?: Array<{ items?: Raw[] }>;
}

/** 基准：已见识过的最新发布时间 + 已见识过的帖子 id。 */
interface SquareBaseline {
  newestAt: number | null;
  knownIds: Set<string>;
}

interface SquareRefreshNoticeValue {
  newPostCount: number;
  resetAfterRefresh: () => void;
}

const SquareRefreshNoticeContext = createContext<SquareRefreshNoticeValue | null>(null);

function squareItems(queryClient: ReturnType<typeof useQueryClient>): Raw[] {
  // 检测目标流固定是「实时」，基准/合并一律优先取实时流缓存（确定性，不依赖缓存注册顺序）：
  // 重置基准时若拿到热门流缓存，newestAt 会偏旧，之后可能把已看过的帖子再报一遍。
  const latest = queryClient.getQueryData<SquareFeedCache>(['feed', 'square', 'latest']);
  if (latest) {
    if (latest.items?.length) return latest.items;
    const flat = latest.pages?.flatMap((page) => page.items ?? []) ?? [];
    if (flat.length) return flat;
  }
  // 实时缓存不存在（本会话还没看过实时 tab）时退回任意一份广场缓存
  const caches = queryClient.getQueriesData<SquareFeedCache>({ queryKey: ['feed', 'square'] });
  for (const [, cache] of caches) {
    if (cache?.items?.length) return cache.items;
    const flat = cache?.pages?.flatMap((page) => page.items ?? []) ?? [];
    if (flat.length) return flat;
  }
  return [];
}

function newestPublishedAt(items: Raw[]): number | null {
  return items.slice(0, 3).reduce<number | null>((latest, item) => {
    const createdAt = createdAtMillis(item);
    return createdAt !== null && (latest === null || createdAt > latest) ? createdAt : latest;
  }, null);
}

function baselineFromItems(items: Raw[]): SquareBaseline {
  const newest = newestPublishedAt(items);
  return {
    // 发布时间不可能晚于此刻。若上游时钟偏移或存在预约帖，max() 会把基准顶到未来，
    // 之后所有新帖都“不比基准新”，检测会永久失效；这里以本地时间封顶。
    newestAt: newest === null ? null : Math.min(newest, Date.now()),
    knownIds: new Set(items.map(contentId).filter(Boolean)),
  };
}

/**
 * 挂在 AppShell 中，路由切换时不会销毁检测器。
 * 开启检测后计时器始终保留；离开广场或页面进入后台时只休眠，回到广场/前台后立即唤醒。
 */
export function SquareRefreshProvider({ children }: { children: ReactNode }) {
  const { seconds } = useSquareRefreshSetting();
  const location = useLocation();
  const queryClient = useQueryClient();
  const [newPosts, setNewPosts] = useState<Raw[]>([]);
  const baselineRef = useRef<SquareBaseline>({ newestAt: null, knownIds: new Set() });
  const lastCheckAtRef = useRef<number | null>(null);
  // 换代计数：reset 重建基准后，基于旧基准在途探测的比较结果不再可信，探测凭代号自弃。
  const generationRef = useRef(0);
  const isSquare = location.pathname === '/' && new URLSearchParams(location.search).get('tab') === 'square';
  const isSquareRef = useRef(isSquare);
  const secondsRef = useRef(seconds);
  const checkNowRef = useRef<() => void>(() => {});
  isSquareRef.current = isSquare;
  secondsRef.current = seconds;

  const resetAfterRefresh = useCallback(() => {
    generationRef.current += 1;
    baselineRef.current = baselineFromItems(squareItems(queryClient));
    setNewPosts([]);
  }, [queryClient]);

  useEffect(() => {
    if (seconds <= 0) {
      // 不检测：清空基准与提示，重新开启时不会把此前已在列表里的帖子当成新帖。
      baselineRef.current = { newestAt: null, knownIds: new Set() };
      lastCheckAtRef.current = null;
      checkNowRef.current = () => {};
      // 默认就是不检测，这里避免每次路由切换都用新数组触发一次无谓重渲染。
      setNewPosts((previous) => (previous.length ? [] : previous));
      return;
    }

    let cancelled = false;
    let probing = false;
    let timer: number | null = null;

    /** 一次探测：先并入已见识过的帖子，再比对上游返回的最新列表。 */
    const probe = async () => {
      const generation = generationRef.current;
      const currentItems = squareItems(queryClient);
      if (baselineRef.current.newestAt === null) {
        // 首次探测顺带建立基准：屏幕上的帖子都算已见识过，
        // 这样本次探测依然有效，不会白白吃掉一个间隔。
        baselineRef.current = baselineFromItems(currentItems);
      } else {
        for (const id of currentItems.map(contentId).filter(Boolean)) baselineRef.current.knownIds.add(id);
      }
      if (baselineRef.current.newestAt === null) return; // 列表还没加载出来，下一个间隔再试

      const latest = await fetchLatestSquarePosts();
      // 等待期间用户刷新/点击提示导致基准重建（resetAfterRefresh 换代）的话，本次结果作废：
      // 旧探测的 unseen 是按旧基准算的，并入新基准会把已在屏幕上的帖子再报一遍。
      if (cancelled || generation !== generationRef.current) return;
      const baseline = baselineRef.current;
      const baselineTime = baseline.newestAt;
      if (baselineTime === null) return;
      const unseen = latest.filter((item) => {
        const id = contentId(item);
        const createdAt = createdAtMillis(item);
        return Boolean(id) && !baseline.knownIds.has(id)
          && createdAt !== null && createdAt > baselineTime;
      });
      if (!unseen.length) return;
      for (const item of unseen) baseline.knownIds.add(contentId(item));
      setNewPosts((previous) => {
        const seen = new Set(previous.map(contentId));
        return [...previous, ...unseen.filter((item) => !seen.has(contentId(item)))].slice(0, 10);
      });
    };

    /**
     * 唯一的到期判断入口：定时器、窗口恢复、路由回到广场都走这里。
     * 事件本身不强制请求，只有达到配置间隔才会调用接口。
     */
    const checkIfDue = async () => {
      if (cancelled) return;

      // 每次心跳都重新读取当前设置状态；关闭检测时立即停止当前定时器。
      const configuredSeconds = secondsRef.current;
      if (configuredSeconds <= 0) {
        if (timer !== null) window.clearInterval(timer);
        timer = null;
        return;
      }

      const now = Date.now();
      const lastCheckAt = lastCheckAtRef.current;
      if (lastCheckAt !== null && now - lastCheckAt < configuredSeconds * 1000) return;

      // 页面不在广场或浏览器页面处于后台时，不更新时间，回来后继续按实际间隔判断。
      if (!isSquareRef.current || document.visibilityState === 'hidden' || probing) return;

      // 在请求开始前记录时间，防止 focus 和 visibilitychange 连续触发重复请求。
      lastCheckAtRef.current = now;
      probing = true;
      try {
        await probe();
      } catch {
        // 新帖探测失败不打扰用户，下一个心跳到期后继续尝试。
      } finally {
        probing = false;
      }
    };

    const tick = () => { void checkIfDue(); };
    checkNowRef.current = tick;

    // 只保留一个心跳定时器。浏览器后台降频时，恢复后由事件触发同一个到期判断入口。
    timer = window.setInterval(tick, TIMER_HEARTBEAT_MS);
    lastCheckAtRef.current = Date.now();
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('focus', tick);

    return () => {
      cancelled = true;
      if (timer !== null) window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('focus', tick);
      if (checkNowRef.current === tick) checkNowRef.current = () => {};
    };
  }, [queryClient, seconds]);

  // 主 effect 不依赖路由，因此路由切换不会重建定时器；回到广场后仅触发一次到期判断。
  useEffect(() => {
    checkNowRef.current();
  }, [isSquare]);

  const value = useMemo(() => ({ newPostCount: newPosts.length, resetAfterRefresh }), [newPosts.length, resetAfterRefresh]);
  return createElement(SquareRefreshNoticeContext.Provider, { value }, children);
}

export function useSquareRefreshNotice(): SquareRefreshNoticeValue {
  const value = useContext(SquareRefreshNoticeContext);
  if (!value) throw new Error('useSquareRefreshNotice must be used inside SquareRefreshProvider');
  return value;
}
