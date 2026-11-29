import { useRef, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { apiGet, retryTransient } from '../api/client';
import { EP } from '../api/endpoints';
import { resolveTopicId, topicNameOf } from '../api/queries/topics';
import { useReplyReferences } from '../api/queries/replyReferences';
import { fmtNum, fmtTime, getPostId, unifyPost, unwrapNextCursor } from '../api/normalize';
import type { Raw } from '../api/types';
import { AgentMarkdown } from '../components/ai/AgentMarkdown';
import { PostCard } from '../components/post/PostCard';
import { Empty, ErrorBox, Spinner } from '../components/ui/Feedback';
import { useInfiniteScroll } from '../hooks/useInfiniteScroll';

/** 话题内容页签（App 的 TopicContentTabBar）：最新 / 最热 / 付费。 */
type TopicFeedTab = 'latest' | 'hot' | 'paid';
const TOPIC_TABS: { key: TopicFeedTab; label: string }[] = [
  { key: 'latest', label: '最新' },
  { key: 'hot', label: '最热' },
  { key: 'paid', label: '付费' },
];

/**
 * 话题详情（1.0.11 改版，App 的 LegacyTopicDetailScreen）：
 * 头部话题信息 + 热点背景（AI 摘要）+ 最新/最热/付费 三页签 + 「发表想法」快捷发布。
 * 话题中心已改版为 LabelTopicHub（见 LabelsPage）。
 */
export function TopicDetailPage() {
  const navigate = useNavigate();
  const { id: key } = useParams<{ id: string }>();
  // useParams 已解码路径段（react-router decodePath），这里不能再 decodeURIComponent
  // ——话题名含 % 时二次解码会抛 URIError 把页面打崩。
  const raw = key || '';
  const sentinel = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<TopicFeedTab>('latest');
  const [bgOpen, setBgOpen] = useState(false);

  // URL 里可能是 id 也可能是话题名；话题接口只认 id，所以先解析
  const resolved = useQuery({
    queryKey: ['topic-resolve', raw],
    enabled: !!raw,
    queryFn: () => resolveTopicId(raw),
    staleTime: 5 * 60_000,
  });

  const topicId = resolved.data?.id || '';
  const topic = resolved.data?.topic as Raw | undefined;
  const topicName = (topic && topicNameOf(topic)) || (/^\d+$/.test(raw) ? '' : raw);

  // 话题信息（App 的 useTopicDetailQuery）：讨论量/浏览量/热点标志
  const detail = useQuery({
    queryKey: ['topic-detail', topicId],
    enabled: !!topicId,
    queryFn: () => apiGet<Raw>(EP.topic(topicId)),
    staleTime: 5 * 60_000,
    retry: retryTransient,
  });

  // 热点背景（App 的 useTopicSummaryQuery）：AI 摘要，{content, updated_at, source_ids}
  const summary = useQuery({
    queryKey: ['topic-summary', topicId],
    enabled: !!topicId,
    queryFn: () => apiGet<Raw>(EP.topicSummary(topicId)),
    staleTime: 5 * 60_000,
    retry: retryTransient,
  });

  const feed = useInfiniteQuery({
    queryKey: ['topic-feed', topicId, tab],
    enabled: !!topicId,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      // App 的 contentV2.feed(variant, sub) + TopicContentTabBar 的 tab（latest/hot/paid）
      const params: Record<string, unknown> = { limit: 15, tab };
      if (pageParam) params.cursor = pageParam;
      const d = await apiGet<Raw>(EP.feed('topic', topicId), params);
      const list = (d?.list || d?.items || d?.posts || (Array.isArray(d) ? d : [])) as Raw[];
      return { items: list, nextCursor: unwrapNextCursor(d) };
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: retryTransient,
  });

  useInfiniteScroll(sentinel, () => {
    if (feed.hasNextPage && !feed.isFetchingNextPage) void feed.fetchNextPage();
  });

  const items = (feed.data?.pages || []).flatMap((p) => p.items).map(unifyPost).filter(Boolean) as Raw[];
  const replyReferences = useReplyReferences(items);
  // 解析完成但没有 id（话题确实不存在）时要落到「不存在」空态，
  // 不能算 resolving——否则 Spinner 永远转、空态永远出不来。
  const resolving = resolved.isLoading;
  const detailData = detail.data;
  const discussionCount =
    detailData?.discussion_count ?? detailData?.discussionCount ?? detailData?.post_count ?? detailData?.postCount;
  const bgContent = String(summary.data?.content ?? '').trim();
  const bgUpdatedAt = (summary.data?.updated_at ?? summary.data?.updatedAt ?? null) as string | null;
  const showBackground = summary.isLoading || !!bgContent;

  return (
    <div className="content-col">
      <header className="topbar">
        <button className="back" onClick={() => navigate(-1)}>
          ‹
        </button>
        <span className="title">#{topicName || raw}</span>
      </header>

      {discussionCount !== undefined && discussionCount !== null ? (
        <div className="li-sub topic-meta" style={{ padding: '8px 16px 0' }}>
          {fmtNum(Number(discussionCount))} 讨论量
        </div>
      ) : null}

      {/* 热点背景（App 的 HotBackgroundSection）：AI 摘要 + 更新时间 + 展开/收起 */}
      {showBackground ? (
        <section className="hot-background">
          <div className="hot-bg-head">
            <strong>热点背景</strong>
            {bgUpdatedAt ? <small>更新于 {fmtTime(bgUpdatedAt)}</small> : null}
          </div>
          {summary.isLoading ? (
            <p className="hot-bg-hint">正在聚合话题背景，稍后将结合站内热帖补充。</p>
          ) : summary.isError ? (
            <ErrorBox
              message="内容刷新失败，点击重试"
              error={summary.error}
              onRetry={() => void summary.refetch()}
            />
          ) : bgContent ? (
            <>
              <div className={`hot-bg-body${bgOpen ? ' open' : ''}`}>
                <AgentMarkdown text={bgContent} />
              </div>
              <button className="link hot-bg-toggle" onClick={() => setBgOpen((v) => !v)}>
                {bgOpen ? '收起' : '展开'}
              </button>
            </>
          ) : (
            <p className="hot-bg-hint">话题背景正在生成中，当前先展示站内讨论内容。</p>
          )}
        </section>
      ) : null}

      {/* 发表想法（App 的 TopicQuickPublishBar）：快捷进发帖器并带上话题 */}
      <button
        className="topic-quick-publish"
        onClick={() =>
          navigate(`/compose?topic=${encodeURIComponent(topicId)}&topicName=${encodeURIComponent(topicName || raw)}`)
        }
      >
        发表想法.....
      </button>

      <div className="seg seg-control" role="tablist" aria-label="话题内容排序">
        {TOPIC_TABS.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={t.key === tab}
            className={`seg-item${t.key === tab ? ' active' : ''}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="feed">
        {resolving || feed.isLoading ? <Spinner /> : null}
        {resolved.isError ? <ErrorBox message="话题不存在或已删除" /> : null}
        {!resolving && resolved.isSuccess && !topicId ? <Empty text="话题不存在或已删除" /> : null}
        {feed.isError ? <ErrorBox message={(feed.error as Error).message} error={feed.error} onRetry={() => void feed.refetch()} /> : null}
        {!feed.isLoading && !feed.isError && topicId && !items.length ? (
          <Empty text={tab === 'paid' ? '该话题下暂无付费内容' : '该话题下暂无帖子'} />
        ) : null}
        {items.map((p, i) => (
          <PostCard key={getPostId(p) || i} post={p} replyReference={replyReferences[getPostId(p) || '']} />
        ))}
        <div ref={sentinel} className="sentinel" />
        {feed.isFetchingNextPage ? <Spinner text="加载更多…" /> : null}
      </div>
    </div>
  );
}
