import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { getPostId } from '../api/normalize';
import { useReplyReferences } from '../api/queries/replyReferences';
import {
  HOME_LABEL_TOPICS,
  LABEL_HUB_EMPTY,
  LABEL_HUB_HINTS,
  LABEL_HUB_TABS,
  LABEL_RECENT_MODE_HINTS,
  LABEL_RECENT_MODES,
  recordLabelTopicVisit,
  useLabelCollectionPage,
  useLabelHub,
  useLabelSearch,
  useLabelTopics,
  type LabelHubTab,
  type LabelRecentMode,
  type LabelTopicRef,
} from '../api/queries/labels';
import { PostCard } from '../components/post/PostCard';
import { Icon } from '../components/ui/Icon';
import { Empty, ErrorBox, Spinner } from '../components/ui/Feedback';
import { useInfiniteScroll } from '../hooks/useInfiniteScroll';
import { useToast } from '../hooks/useToast';

function isHubTab(value: string | null): value is LabelHubTab {
  return value === 'hot' || value === 'recent' || value === 'directory';
}

function isRecentMode(value: string | null): value is LabelRecentMode {
  return value === 'clicked' || value === 'related';
}

function rowSubtitle(row: LabelTopicRef): string {
  if (row.kind === 'object') return '对象 · 相关帖子';
  // path 通常以自身名称结尾，副标题只展示上层路径
  return row.path.slice(0, -1).join(' · ');
}

function LabelTopicRow({
  row,
  onClick,
  rank,
}: {
  row: LabelTopicRef;
  onClick: (row: LabelTopicRef) => void;
  /** 热门榜序号（App 的 rankText）：两位数展示，前三名红色 */
  rank?: number;
}) {
  const sub = rowSubtitle(row);
  return (
    <div className="list-item label-topic-row" onClick={() => onClick(row)}>
      {rank !== undefined ? (
        <span className={`label-rank-no${rank <= 3 ? ' top' : ''}`}>{String(rank).padStart(2, '0')}</span>
      ) : (
        <span className="label-row-icon" aria-hidden="true">
          {row.kind === 'object' ? <Icon name="topic" size={20} /> : '#'}
        </span>
      )}
      <div className="li-main">
        <div className="li-title">{row.name}</div>
        {sub ? <div className="li-sub">{sub}</div> : null}
      </div>
      <Icon name="chevronRight" size={18} className="label-row-chevron" />
    </div>
  );
}

/**
 * 主题中心（App 1.0.11 的 LabelTopicHub）。
 * tabs：最热 / 最近（点击过的 / 相关主题）/ 全部主题（分类 + 分组目录），
 * 搜索入口在右上角，另支持按关键词搜索主题。
 */
export function LabelsPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const rawTab = params.get('tab');
  // 旧链接可能还带 tab=clicked；归一到「最近 + 点击过的」
  const legacyClicked = rawTab === 'clicked';
  const tab: LabelHubTab = isHubTab(rawTab) ? rawTab : legacyClicked ? 'recent' : 'hot';
  const recentMode: LabelRecentMode = isRecentMode(params.get('mode'))
    ? (params.get('mode') as LabelRecentMode)
    : 'clicked';
  const [searchOpen, setSearchOpen] = useState(false);
  const [keyword, setKeyword] = useState('');
  // 「全部主题」的分类筛选（App 的目录分类行：全部 / 投资 / 学习 / 生活 / 娱乐）
  const [dirCat, setDirCat] = useState('全部');
  const q = keyword.trim();
  const searchSentinel = useRef<HTMLDivElement>(null);

  const hub = useLabelHub(tab, recentMode, !q);
  const directory = useLabelTopics(tab === 'directory' && !q);
  const search = useLabelSearch(q);

  useInfiniteScroll(searchSentinel, () => {
    if (q && search.hasNextPage && !search.isFetchingNextPage) void search.fetchNextPage();
  });

  const openTopic = (row: LabelTopicRef) => {
    // 访问上报失败不影响导航（App 同样不阻塞，只提示）
    if (row.kind === 'topic') {
      recordLabelTopicVisit(row.id).catch(() => toast('相关主题记录同步失败，话题内容仍可浏览'));
    }
    navigate(`/labels/${encodeURIComponent(row.kind)}/${encodeURIComponent(row.id)}`);
  };

  const closeSearch = () => {
    setSearchOpen(false);
    setKeyword('');
  };

  const switchingTab = (next: LabelHubTab) => {
    // 切 tab 清掉搜索词，回到 tab 内容
    setKeyword('');
    const nextParams = new URLSearchParams(params);
    if (next === 'hot') {
      nextParams.delete('tab');
      nextParams.delete('mode');
    } else {
      nextParams.set('tab', next);
      if (next === 'recent' && !isRecentMode(nextParams.get('mode'))) nextParams.set('mode', 'clicked');
      if (next !== 'recent') nextParams.delete('mode');
    }
    setParams(nextParams, { replace: true });
  };

  const switchingRecentMode = (next: LabelRecentMode) => {
    const nextParams = new URLSearchParams(params);
    nextParams.set('tab', 'recent');
    nextParams.set('mode', next);
    setParams(nextParams, { replace: true });
  };

  const rows: LabelTopicRef[] = q ? (search.data ?? []) : (hub.data ?? []);
  const groups = (directory.data?.groups ?? []).filter((g) => dirCat === '全部' || g.parent === dirCat);

  const loading = q ? search.isLoading : tab === 'directory' ? directory.isLoading : hub.isLoading;
  const error = q ? search.error : tab === 'directory' ? directory.error : hub.error;
  const hasError = q ? search.isError : tab === 'directory' ? directory.isError : hub.isError;
  const refetch = () => {
    if (q) void search.refetch();
    else if (tab === 'directory') void directory.refetch();
    else void hub.refetch();
  };

  return (
    <div className="content-col">
      {/* 大标题 + 右上角搜索（App 的 LabelTopicHub 头部） */}
      <header className="label-hub-hero">
        <div className="label-hub-hero-row">
          <h1>话题</h1>
          <button
            className="icon-btn label-hub-search-btn"
            aria-label={searchOpen ? '关闭搜索' : '搜索话题'}
            onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
          >
            <Icon name={searchOpen ? 'close' : 'search'} size={20} />
          </button>
        </div>
        <p>发现共同关注，连接每一种兴趣</p>
      </header>

      {searchOpen ? (
        <div className="label-hub-search">
          <Icon name="search" size={18} className="label-hub-search-icon" />
          <input
            value={keyword}
            placeholder="搜索话题"
            autoFocus
            onChange={(event) => setKeyword(event.target.value)}
          />
          {q ? (
            <button className="label-hub-search-clear" aria-label="清空搜索" onClick={() => setKeyword('')}>
              <Icon name="close" size={16} />
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="label-hub-tabs" role="tablist" aria-label="话题分类">
        {LABEL_HUB_TABS.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={t.key === tab}
            className={`label-hub-tab${t.key === tab ? ' active' : ''}`}
            onClick={() => switchingTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* App 的 recentModes：选「最近」后再分「点击过的 / 相关主题」 */}
      {!q && tab === 'recent' ? (
        <>
          <div className="label-recent-modes" role="tablist" aria-label="最近话题范围">
            {LABEL_RECENT_MODES.map((mode) => (
              <button
                key={mode.key}
                role="tab"
                aria-selected={mode.key === recentMode}
                className={`label-recent-mode${mode.key === recentMode ? ' active' : ''}`}
                onClick={() => switchingRecentMode(mode.key)}
              >
                {mode.label}
              </button>
            ))}
          </div>
          <p className="label-hub-hint">{LABEL_RECENT_MODE_HINTS[recentMode]}</p>
        </>
      ) : null}

      {!q && tab === 'hot' ? <p className="label-hub-hint">{LABEL_HUB_HINTS.hot}</p> : null}
      {q ? <p className="label-hub-hint">搜索结果</p> : null}

      {/* 全部主题：分类筛选（全部 / 投资 / 学习 / 生活 / 娱乐） */}
      {!q && tab === 'directory' ? (
        <div className="chip-row label-dir-cats" role="tablist" aria-label="主题分类筛选">
          {HOME_LABEL_TOPICS.map((c) => (
            <button
              key={c.id || 'all'}
              role="tab"
              aria-selected={c.name === dirCat}
              className={`label-dir-cat${c.name === dirCat ? ' active' : ''}`}
              onClick={() => setDirCat(c.name)}
            >
              {c.name}
            </button>
          ))}
        </div>
      ) : null}

      <div className="feed">
        {loading ? <Spinner /> : null}
        {hasError ? <ErrorBox message="话题暂时无法读取" error={error} onRetry={refetch} /> : null}

        {!q && tab === 'directory' && !hasError ? (
          groups.map((group) => (
            <section className="label-dir-group" key={`${group.parent}/${group.title}`}>
              <div className="label-dir-head">
                <span className="label-dir-title">{group.title}</span>
                {group.parent ? <span className="label-dir-parent">{group.parent}</span> : null}
              </div>
              <div className="label-dir-topics">
                {group.topics.map((row) => (
                  <button
                    key={`${row.kind}:${row.id}`}
                    className="label-dir-topic"
                    onClick={() => openTopic(row)}
                  >
                    {row.kind === 'object' ? row.name : `#${row.name}`}
                  </button>
                ))}
              </div>
            </section>
          ))
        ) : (
          rows.map((row, i) => (
            <LabelTopicRow key={`${row.kind}:${row.id}`} row={row} onClick={openTopic} rank={tab === 'hot' && !q ? i + 1 : undefined} />
          ))
        )}

        {!loading && !hasError && !(tab === 'directory' && !q ? groups.length : rows.length) ? (
          <Empty
            text={
              q
                ? '没有找到相关话题，试试其他关键词'
                : tab === 'directory'
                  ? dirCat === '全部'
                    ? LABEL_HUB_EMPTY.directory
                    : '该分类下暂无主题'
                  : tab === 'recent'
                    ? LABEL_HUB_EMPTY[recentMode]
                    : LABEL_HUB_EMPTY[tab]
            }
          />
        ) : null}

        {q && search.isFetchingNextPage ? <Spinner text="加载更多…" /> : null}
        {q ? <div ref={searchSentinel} className="sentinel" /> : null}
        {!q && tab === 'directory' && directory.data?.truncated ? (
          <div className="empty" style={{ padding: 16 }}>当前仅展示部分分类</div>
        ) : null}
      </div>
    </div>
  );
}

/** 主题集合详情：某个主题 / 对象标签下的帖子流。 */
export function LabelCollectionPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const { kind = '', id = '' } = useParams<{ kind: string; id: string }>();
  const [params, setParams] = useSearchParams();
  // App 的 LabelCollectionDetail 两个 tab：最新 / 最热，默认最新
  const tab = params.get('tab') === 'hot' ? 'hot' : 'latest';
  const query = useLabelCollectionPage(kind, id, tab);
  const sentinel = useRef<HTMLDivElement>(null);

  const switchCollectionTab = (next: 'latest' | 'hot') => {
    const nextParams = new URLSearchParams(params);
    if (next === 'latest') nextParams.delete('tab');
    else nextParams.set('tab', next);
    setParams(nextParams, { replace: true });
  };

  // 打开主题集合时上报一次访问（对象标签不记）
  useEffect(() => {
    if (kind === 'topic' && id) {
      recordLabelTopicVisit(id).catch(() => toast('相关主题记录同步失败，话题内容仍可浏览'));
    }
  }, [kind, id]);

  useInfiniteScroll(sentinel, () => {
    if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
  });

  const posts = query.data?.posts ?? [];
  const replyReferences = useReplyReferences(posts);
  // 标题用接口返回的展示名；canonical_collection_id 是 labelname:v1:<hash> 身份串，
  // 不能拿来当标题（否则页面会显示一长串 hash）。
  const title = query.data?.name || id;

  return (
    <div className="content-col">
      <header className="topbar">
        <button className="back" onClick={() => navigate(-1)} aria-label="返回">
          ‹
        </button>
        <span className="title">{title}</span>
      </header>

      {/* source_at（索引生成时间）App 不展示，这里也只解析不渲染 */}

      <div className="seg seg-control label-collection-tabs" role="tablist" aria-label="主题内容排序">
        {([
          { key: 'latest', label: '最新' },
          { key: 'hot', label: '最热' },
        ] as const).map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={t.key === tab}
            className={`seg-item${t.key === tab ? ' active' : ''}`}
            onClick={() => switchCollectionTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="feed">
        {query.isLoading ? <Spinner /> : null}
        {query.isError ? (
          <ErrorBox message="话题内容读取失败，请刷新" error={query.error} onRetry={() => void query.refetch()} />
        ) : null}
        {!query.isLoading && !query.isError && !posts.length ? (
          <Empty text={query.data?.modeHidden ? '当前浏览模式已隐藏相关内容' : '暂时还没有相关帖子'} />
        ) : null}
        {posts.map((post, i) => (
          <PostCard key={getPostId(post) || i} post={post} replyReference={replyReferences[getPostId(post) || '']} />
        ))}
        <div ref={sentinel} className="sentinel" />
        {query.isFetchingNextPage ? <Spinner text="加载更多…" /> : null}
        {!query.hasNextPage && posts.length > 0 ? (
          <div className="empty" style={{ padding: 16 }}>没有更多了</div>
        ) : null}
      </div>
    </div>
  );
}
