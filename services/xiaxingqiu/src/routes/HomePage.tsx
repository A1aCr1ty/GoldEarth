import { useCallback, useEffect, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useFeed, SQUARE_TABS, type FeedTab, type SquareTab } from '../api/queries/feed';
import { setHomeTabState } from '../api/homeTabStore';
import { useReplyReferences } from '../api/queries/replyReferences';
import { getPostId } from '../api/normalize';
import { PostCard } from '../components/post/PostCard';
import { Empty, ErrorBox, Spinner } from '../components/ui/Feedback';
import { Icon } from '../components/ui/Icon';
import { useInfiniteScroll } from '../hooks/useInfiniteScroll';
import { useSquareRefreshNotice } from '../hooks/useSquareRefresh';
import { useToast } from '../hooks/useToast';

const TABS: { key: FeedTab; label: string }[] = [
  { key: 'following', label: '关注' },
  { key: 'recommend', label: '推荐' },
  { key: 'square', label: '广场' },
];

export function HomePage() {
  // tab 放 URL query：刷新可复原、浏览器后退可用
  const [params, setParams] = useSearchParams();
  const raw = params.get('tab');
  const tab: FeedTab = raw === 'recommend' || raw === 'square' ? raw : 'following';
  // 广场子 tab（App 的 SquareFeedFilterBar）：默认实时
  const rawSub = params.get('sub');
  const squareTab: SquareTab =
    rawSub === 'hot_24h' || rawSub === 'hot_3d' ? rawSub : 'latest';

  // 记住上次所在 tab：点导航「首页」时回到这里（App 同款行为），首次进入默认关注。
  useEffect(() => {
    setHomeTabState({ tab, sub: squareTab });
  }, [tab, squareTab]);

  const qc = useQueryClient();
  const toast = useToast();
  const { data, isLoading, isError, error, isFetching, refetch, fetchNextPage, hasNextPage, isFetchingNextPage } =
    useFeed(tab, squareTab);
  const { newPostCount, resetAfterRefresh } = useSquareRefreshNotice();
  const sentinel = useRef<HTMLDivElement>(null);
  useInfiniteScroll(sentinel, () => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  });

  const items = data?.items ?? [];
  const replyReferences = useReplyReferences(items);

  const switchTab = (nextTab: FeedTab) => {
    const nextParams = new URLSearchParams(params);
    if (nextTab === 'following') nextParams.delete('tab');
    else nextParams.set('tab', nextTab);
    nextParams.delete('sub');
    // 保留 reading_post，让首页 Tab 切换不会关闭右侧正在阅读的帖子。
    setParams(nextParams, { replace: true });
  };

  const switchSquareTab = (next: SquareTab) => {
    const nextParams = new URLSearchParams(params);
    if (next === 'latest') nextParams.delete('sub');
    else nextParams.set('sub', next);
    setParams(nextParams, { replace: true });
  };

  const onRefresh = useCallback(async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['feed'] }),
      qc.invalidateQueries({ queryKey: ['notifications'] }),
    ]);
    await refetch();
    if (tab === 'square') resetAfterRefresh();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    toast('已刷新');
  }, [qc, refetch, resetAfterRefresh, tab, toast]);

  /**
   * 新帖提示点击。探测目标流固定是「实时」，与当前在哪个广场 tab 无关：
   * 实时 tab 上原地刷新（沿用 onRefresh）；热门 tab 上先重取实时流、再切回去、最后重建检测基准。
   * 顺序不能反——切过去再等重取的话，reset 会拿到旧缓存做基准，下个间隔会把同一批帖子再报一次。
   * 实时缓存原本不存在时 refetchQueries 无目标（直接落在热门 tab 的会话），切过去后由挂载拉取兜底，
   * 下个探测会把已看到的帖子并入基准，不会重复提示。
   */
  const viewNewPosts = useCallback(async () => {
    if (squareTab !== 'latest') {
      try {
        // type:'all'：实时缓存此刻还未挂载（非 active），也要重取
        await qc.refetchQueries({ queryKey: ['feed', 'square', 'latest'], type: 'all' });
      } catch {
        // 重取失败也照常切回实时（展示缓存或错误态），不能卡在热门 tab
      }
      switchSquareTab('latest');
      resetAfterRefresh();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    await onRefresh();
  }, [squareTab, qc, switchSquareTab, resetAfterRefresh, onRefresh]);

  return (
    <div className="content-col">
      <header className="topbar">
        <div className="tabs">
          {TABS.map((t) => (
            <button
              key={t.key}
              className={`tab${t.key === tab ? ' active' : ''}`}
              onClick={() => switchTab(t.key)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <button className="link icon-btn" title="刷新" onClick={() => void onRefresh()} disabled={isFetching}>
          <Icon name="refresh" size={19} className={isFetching ? 'spinning' : undefined} />
        </button>
        <Link to="/search" className="link icon-btn" title="搜索">
          <Icon name="search" size={20} />
        </Link>
      </header>

      {/* App 的 SquareFeedFilterBar：横排 tab + 下边框，默认「实时」 */}
      {tab === 'square' ? (
        <div className="square-filter-bar" role="tablist" aria-label="广场排序">
          {SQUARE_TABS.map((t) => (
            <button
              key={t.key}
              role="tab"
              aria-selected={t.key === squareTab}
              className={`square-filter-tab${t.key === squareTab ? ' active' : ''}`}
              onClick={() => switchSquareTab(t.key)}
            >
              {t.label}
            </button>
          ))}
        </div>
      ) : null}

      {/* 新帖提示：探测目标流固定是实时，任何广场 tab 下都显示，热门 tab 点击后跳回实时 */}
      {tab === 'square' && newPostCount > 0 ? (
        <button className="new-posts-notice" onClick={() => void viewNewPosts()} disabled={isFetching}>
          <Icon name="refresh" size={15} />
          <span>实时新增 {newPostCount >= 10 ? '10+' : newPostCount} 条帖子，点击查看</span>
        </button>
      ) : null}

      <div className="feed">
        {isLoading ? <Spinner /> : null}
        {isError ? <ErrorBox message={(error as Error).message} error={error} onRetry={() => void refetch()} /> : null}
        {!isLoading && !isError && !items.length ? (
          <Empty text={squareTab === 'hot_24h' ? '最近24小时暂无内容' : squareTab === 'hot_3d' ? '最近3天暂无内容' : undefined} />
        ) : null}
        {items.map((p, i) => (
          <PostCard
            key={String(p.post_id ?? p.postId ?? p.id ?? i)}
            post={p}
            replyReference={replyReferences[getPostId(p) || '']}
            trackSeen={tab === 'recommend'}
          />
        ))}
        <div ref={sentinel} className="sentinel" />
        {isFetchingNextPage ? <Spinner text="加载更多…" /> : null}
        {!hasNextPage && items.length > 0 ? (
          <div className="empty" style={{ padding: 16 }}>
            没有更多了
          </div>
        ) : null}
      </div>
    </div>
  );
}
