import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  clearHistory,
  loadHistory,
  pushHistory,
  useDiscovery,
  useSearch,
  useTopicSearch,
} from '../api/queries/search';
import { useAuthor } from '../api/queries/authors';
import { useReplyReferences } from '../api/queries/replyReferences';
import { fmtNum, getPostId, pick, unifyPost } from '../api/normalize';
import type { Raw } from '../api/types';

import { PostCard } from '../components/post/PostCard';
import { Avatar } from '../components/ui/Avatar';
import { Empty, ErrorBox, Spinner } from '../components/ui/Feedback';
import { useInfiniteScroll } from '../hooks/useInfiniteScroll';

type Scope = 'all' | 'users' | 'posts' | 'topics';

const SCOPES: { key: Scope; label: string }[] = [
  { key: 'all', label: '综合' },
  { key: 'users', label: '用户' },
  { key: 'posts', label: '帖子' },
  { key: 'topics', label: '话题' },
];

/**
 * 单条用户行。
 *
 * 必须走 useAuthor：**推荐用户（/api/v1/search/discovery/creators）只返回
 * {creator_id, fan_count, score}，既没有昵称也没有头像**，只能按 id 回源 /api/v1/users/{id}
 * ——App 也是这么做的（App 的 ensureUserProfile → userApi.getUser）。
 * 搜索结果里的用户虽然内联了 {user:{nickname, avatar}}，走同一条路也一样正确。
 */
function UserRow({ item, subtitle }: { item: Raw; subtitle?: string }) {
  const navigate = useNavigate();
  const u = useAuthor(item);
  return (
    <div className="list-item" onClick={() => u.id && navigate(`/u/${u.id}`)}>
      <Avatar name={u.name} url={u.avatar} userId={u.id} size={40} />
      <div className="li-main">
        <div className="li-title">{u.name}</div>
        {subtitle ? <div className="li-sub">{subtitle}</div> : null}
      </div>
    </div>
  );
}

export function SearchPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const keyword = params.get('q') || '';
  const rawScope = params.get('scope');
  const scope: Scope = rawScope === 'users' || rawScope === 'posts' || rawScope === 'topics' ? rawScope : 'all';

  const [input, setInput] = useState(keyword);
  const [history, setHistory] = useState<string[]>(() => loadHistory());

  useEffect(() => {
    setInput(keyword);
  }, [keyword]);

  const active = keyword.trim().length > 0;
  const wantUsers = active && (scope === 'all' || scope === 'users');
  const wantPosts = active && (scope === 'all' || scope === 'posts');
  const wantTopics = active && (scope === 'all' || scope === 'topics');

  const users = useSearch('users', keyword, wantUsers);
  const posts = useSearch('posts', keyword, wantPosts);
  const topics = useTopicSearch(keyword, wantTopics);
  const discovery = useDiscovery(!active);

  const sentinel = useRef<HTMLDivElement>(null);
  const morePosts = posts.hasNextPage && !posts.isFetchingNextPage;
  useInfiniteScroll(
    sentinel,
    () => {
      if (scope === 'users' && users.hasNextPage) void users.fetchNextPage();
      else if (scope === 'topics' && topics.hasNextPage) void topics.fetchNextPage();
      else if (scope !== 'users' && morePosts) void posts.fetchNextPage();
    },
    '300px',
  );

  const runSearch = (q: string) => {
    const k = q.trim();
    if (!k) return;
    setHistory(pushHistory(k));
    setParams({ q: k, ...(scope !== 'all' ? { scope } : {}) });
  };

  const userItems = users.data ?? [];
  const postItems = posts.data ?? [];
  const replyReferences = useReplyReferences(postItems);
  const topicItems = topics.data ?? [];
  const nothingFound =
    active &&
    !users.isLoading &&
    !posts.isLoading &&
    !topics.isLoading &&
    !users.isError &&
    !posts.isError &&
    !topics.isError &&
    !userItems.length &&
    !postItems.length &&
    !topicItems.length;

  return (
    <div className="content-col">
      <header className="topbar">
        <button className="back" onClick={() => navigate('/')}>
          ‹
        </button>
        <input
          autoFocus={!active}
          value={input}
          placeholder="搜索感兴趣的话题或人"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') runSearch(input);
          }}
        />
        <button className="link" onClick={() => runSearch(input)}>
          搜索
        </button>
      </header>

      {active ? (
        <div className="seg">
          {SCOPES.map((s) => (
            <button
              key={s.key}
              className={`seg-item${s.key === scope ? ' active' : ''}`}
              onClick={() => setParams({ q: keyword, ...(s.key !== 'all' ? { scope: s.key } : {}) })}
            >
              {s.label}
            </button>
          ))}
        </div>
      ) : null}

      <div className="feed">
        {/* 空态：搜索历史 + 发现推荐 */}
        {!active ? (
          <>
            {history.length ? (
              <div className="search-block">
                <div className="search-block-head">
                  <span>搜索历史</span>
                  <button
                    className="link"
                    onClick={() => {
                      if (confirm('确认清空搜索历史？')) {
                        clearHistory();
                        setHistory([]);
                      }
                    }}
                  >
                    清空
                  </button>
                </div>
                <div className="chip-row wrap">
                  {history.map((h) => (
                    <button key={h} className="chip" onClick={() => runSearch(h)}>
                      {h}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {discovery.topics.length ? (
              <div className="search-block">
                <div className="search-block-head">
                  <span>推荐话题</span>
                </div>
                <div className="chip-row wrap">
                  {discovery.topics.map((t, i) => {
                    const name = String(pick(t, ['name', 'topic_name', 'title']) || '');
                    return name ? (
                      <button key={name + i} className="chip" onClick={() => navigate(`/topics/${encodeURIComponent(name)}`)}>
                        #{name}
                      </button>
                    ) : null;
                  })}
                </div>
              </div>
            ) : null}

            {discovery.creators.length ? (
              <div className="search-block">
                <div className="search-block-head">
                  <span>能量博主</span>
                </div>
                {discovery.creators.map((c, i) => {
                  // App 的发现页配置：{'key': 'creators', 'label': '能量博主'}；score 是能量值（只显示数字，不带 e）
                  const score = pick<number>(c, ['score', 'energy', 'energy_score']);
                  return (
                    <UserRow
                      key={String(pick(c, ['creator_id', 'user_id', 'userId']) ?? i)}
                      item={c}
                      subtitle={score != null ? fmtNum(score) : undefined}
                    />
                  );
                })}
              </div>
            ) : null}

            {discovery.isLoading ? <Spinner /> : null}
            {!discovery.isLoading && !history.length && !discovery.topics.length && !discovery.creators.length ? (
              <Empty text="输入关键词开始搜索" />
            ) : null}
          </>
        ) : null}

        {/* 用户结果 */}
        {active && (scope === 'all' || scope === 'users') ? (
          userItems.length ? (
            <div className="search-block">
              <div className="search-block-head">
                <span>用户</span>
              </div>
              {userItems.map((u0, i) => (
                <UserRow
                  key={String(pick(u0, ['user_id', 'userId', 'id']) ?? i)}
                  item={u0}
                  subtitle={String(pick(u0, ['bio']) || '') || undefined}
                />
              ))}
            </div>
          ) : users.isLoading ? (
            <Spinner />
          ) : users.isError ? (
            <ErrorBox message="用户搜索失败" error={users.error} onRetry={() => void users.refetch()} />
          ) : scope === 'users' ? (
            <Empty text="没有找到相关用户" />
          ) : null
        ) : null}

        {/* 话题结果 */}
        {active && (scope === 'all' || scope === 'topics') ? (
          topicItems.length ? (
            <div className="search-block">
              <div className="search-block-head">
                <span>话题</span>
              </div>
              {topicItems.map((t, i) => {
                const name = String(pick(t, ['name', 'topic_name', 'title']) || '');
                const tid = String(pick(t, ['topic_id', 'topicId', 'id']) || '');
                // /search/topics 返回 heat_score/updated_at_label（App 显示「热度值 X」）；
                // /topics/search 返回 post_count（显示「N 条内容」）。两种形状都兜。
                const heat = pick(t, ['heat_score', 'heatScore']);
                const count = pick(t, ['post_count', 'postCount', 'discussion_count']);
                const updated = String(pick(t, ['updated_at_label', 'updatedAtLabel']) || '');
                // 优先用话题 id 跳转：话题流接口只认 id
                const target = tid || name;
                return name ? (
                  <div className="list-item" key={target + i} onClick={() => navigate(`/topics/${encodeURIComponent(target)}`)}>
                    <div className="li-main">
                      <div className="li-title">#{name}</div>
                      {heat != null ? (
                        <div className="li-sub">热度值 {String(heat)}</div>
                      ) : count != null ? (
                        <div className="li-sub">{count} 条内容</div>
                      ) : updated ? (
                        <div className="li-sub">{updated}</div>
                      ) : null}
                    </div>
                  </div>
                ) : null;
              })}
            </div>
          ) : topics.isError ? (
            <ErrorBox message="话题搜索失败" error={topics.error} onRetry={() => void topics.refetch()} />
          ) : scope === 'topics' && !topics.isLoading ? (
            <Empty text="没有找到相关话题" />
          ) : null
        ) : null}

        {/* 帖子结果 */}
        {active && (scope === 'all' || scope === 'posts') ? (
          postItems.length ? (
            <>
              <div className="search-block-head" style={{ padding: '0 4px' }}>
                <span>帖子</span>
              </div>
              {postItems.map((p, i) => (
                <PostCard
                  key={getPostId(unifyPost(p)) || i}
                  post={p}
                  replyReference={replyReferences[getPostId(unifyPost(p)) || '']}
                />
              ))}
              {posts.isFetchingNextPage ? <Spinner text="加载更多…" /> : null}
            </>
          ) : posts.isLoading ? (
            <Spinner />
          ) : posts.isError ? (
            <ErrorBox message="帖子搜索失败" error={posts.error} onRetry={() => void posts.refetch()} />
          ) : scope === 'posts' ? (
            <Empty text="没有找到相关帖子" />
          ) : null
        ) : null}

        {/* 翻页哨兵放在所有结果块之后：users/topics/posts 三种 scope 都要能触发翻页。
            之前哨兵只在帖子块里，users/topics scope 下根本不存在，那两个分支是死代码。 */}
        {active ? (
          <>
            <div ref={sentinel} className="sentinel" />
            {(scope === 'users' && users.isFetchingNextPage) || (scope === 'topics' && topics.isFetchingNextPage) ? (
              <Spinner text="加载更多…" />
            ) : null}
          </>
        ) : null}

        {nothingFound ? <Empty text="没有找到相关内容" /> : null}
      </div>
    </div>
  );
}
