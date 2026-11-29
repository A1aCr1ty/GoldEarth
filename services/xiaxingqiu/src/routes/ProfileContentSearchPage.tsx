import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useProfileContentSearch } from '../api/queries/users';
import { useReplyReferences } from '../api/queries/replyReferences';
import { getPostId } from '../api/normalize';
import { PostCard } from '../components/post/PostCard';
import { Empty, ErrorBox, Spinner } from '../components/ui/Feedback';
import { Icon } from '../components/ui/Icon';
import { useInfiniteScroll } from '../hooks/useInfiniteScroll';
import { useAuth } from '../hooks/useAuth';

/** 在指定用户的帖子与回复中搜索，对齐 App 的 ProfileContentSearchScreen。 */
export function ProfileContentSearchPage() {
  const navigate = useNavigate();
  const { id: userId } = useParams<{ id: string }>();
  const { meId } = useAuth();
  const [params, setParams] = useSearchParams();
  const keyword = params.get('q') || '';
  const [input, setInput] = useState(keyword);
  const query = useProfileContentSearch(userId, keyword, !!userId);
  const items = query.data ?? [];
  const replyReferences = useReplyReferences(items);
  const sentinel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setInput(keyword);
  }, [keyword]);

  useInfiniteScroll(
    sentinel,
    () => {
      if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
    },
    '300px',
  );

  const runSearch = (value: string) => {
    const term = value.trim();
    if (!term) {
      setParams({});
      return;
    }
    setParams({ q: term });
  };

  const isSelf = !!userId && !!meId && userId === meId;
  const placeholder = isSelf ? '搜索我的帖子和回复' : '搜索 TA 的帖子和回复';
  const back = () => navigate(-1);

  return (
    <div className="content-col profile-page profile-content-search-page">
      <header className="topbar profile-topbar">
        <button className="back" onClick={back} aria-label="返回主页" title="返回主页">
          <Icon name="back" size={20} />
        </button>
        <input
          className="profile-search-input"
          autoFocus
          value={input}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') runSearch(input);
          }}
        />
        <button className="profile-search-submit" onClick={() => runSearch(input)} disabled={!input.trim()}>
          搜索
        </button>
      </header>

      <div className="feed profile-search-feed">
        {!keyword.trim() ? <Empty text="输入关键词搜索该用户的帖子和回复" /> : null}
        {keyword.trim() && query.isLoading ? <Spinner /> : null}
        {keyword.trim() && query.isError ? (
          <ErrorBox message={(query.error as Error)?.message || '搜索失败'} error={query.error} onRetry={() => void query.refetch()} />
        ) : null}
        {keyword.trim() && !query.isLoading && !query.isError && !items.length ? (
          <Empty text={`没有找到与“${keyword.trim()}”相关的内容`} />
        ) : null}
        {items.length ? (
          <>
            <div className="profile-search-result-label">帖子和回复</div>
            {items.map((item, index) => (
              <PostCard
                key={getPostId(item) || `profile-search-${index}`}
                post={item}
                replyReference={replyReferences[getPostId(item) || '']}
              />
            ))}
          </>
        ) : null}
        <div ref={sentinel} className="sentinel" />
        {query.isFetchingNextPage ? <Spinner text="加载更多…" /> : null}
      </div>
    </div>
  );
}
