import { useRef } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  FOLLOW_EMPTY,
  FOLLOW_TITLE,
  followItemKey,
  isFollowingItem,
  useFollowList,
  useToggleFollowUser,
  type FollowKind,
} from '../api/queries/follows';
import { useAuthor } from '../api/queries/authors';
import { pick } from '../api/normalize';
import type { Raw } from '../api/types';
import { Avatar } from '../components/ui/Avatar';
import { Empty, ErrorBox, Spinner } from '../components/ui/Feedback';
import { Icon } from '../components/ui/Icon';
import { useInfiniteScroll } from '../hooks/useInfiniteScroll';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';

function FollowRow({ item, onOpen }: { item: Raw; onOpen: (id: string) => void }) {
  const toast = useToast();
  const u = useAuthor(item);
  const toggle = useToggleFollowUser();
  const following = isFollowingItem(item);
  const nested = (pick<Raw>(item, ['user']) as Raw) || {};
  const bio = String(pick(item, ['bio', 'signature']) || pick(nested, ['bio', 'signature']) || '');
  // 互相关注（App 的 FollowListItem 读 is_mutual，列表也把互关的排前面）
  const mutual = !!(pick(item, ['is_mutual', 'isMutual']) ?? pick(nested, ['is_mutual', 'isMutual']));

  const onToggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!u.id) return;
    const next = !following;
    toggle.mutate(
      { userId: u.id, next },
      {
        onError: (err) => toast((next ? '关注失败：' : '取关失败：') + (err as Error).message),
        onSuccess: () => toast(next ? '已关注' : '已取消关注'),
      },
    );
  };

  return (
    <div className="list-item" onClick={() => u.id && onOpen(u.id)}>
      <Avatar name={u.name} url={u.avatar} userId={u.id} size={44} />
      <div className="li-main">
        <div className="li-title">{u.name}</div>
        {mutual || bio ? (
          <div className="li-sub">
            {mutual ? <span className="mutual-tag">互关</span> : null}
            {bio}
          </div>
        ) : null}
      </div>
      <button className={`follow-btn small${following ? ' following' : ''}`} disabled={toggle.isPending} onClick={onToggle}>
        {following ? '已关注' : '关注'}
      </button>
    </div>
  );
}

/** 粉丝 / 关注列表（App 的 FollowListScreen：标题「粉丝列表 / 关注列表」，触底加载）。 */
export function FollowListPage() {
  const { id, kind } = useParams<{ id: string; kind: string }>();
  const navigate = useNavigate();
  const { meId } = useAuth();
  const listKind: FollowKind = kind === 'followings' ? 'followings' : 'followers';
  const q = useFollowList(id, listKind);

  const sentinel = useRef<HTMLDivElement>(null);
  useInfiniteScroll(sentinel, () => {
    if (q.hasNextPage && !q.isFetchingNextPage) void q.fetchNextPage();
  });

  const items = q.data ?? [];

  return (
    <div className="content-col">
      <header className="topbar">
        <button className="back" onClick={() => navigate(-1)}>
          <Icon name="back" size={20} />
        </button>
        <span className="title">{FOLLOW_TITLE[listKind]}</span>
      </header>

      <div className="feed">
        {q.isLoading ? <Spinner /> : null}
        {q.isError ? <ErrorBox message={(q.error as Error).message} error={q.error} onRetry={() => void q.refetch()} /> : null}
        {!q.isLoading && !q.isError && !items.length ? <Empty text={FOLLOW_EMPTY[listKind]} /> : null}
        {items.map((it, i) => {
          const key = followItemKey(it) || String(i);
          // 自己的行不显示关注按钮
          if (meId && String(pick(it, ['user_id', 'userId', 'id'])) === String(meId)) {
            return (
              <div className="list-item" key={key}>
                <SelfRow item={it} onOpen={(uid) => navigate(`/u/${uid}`)} />
              </div>
            );
          }
          return <FollowRow key={key} item={it} onOpen={(uid) => navigate(`/u/${uid}`)} />;
        })}
        <div ref={sentinel} className="sentinel" />
        {q.isFetchingNextPage ? <Spinner text="加载更多…" /> : null}
      </div>
    </div>
  );
}

function SelfRow({ item, onOpen }: { item: Raw; onOpen: (id: string) => void }) {
  const u = useAuthor(item);
  return (
    <>
      <Avatar name={u.name} url={u.avatar} userId={u.id} size={44} />
      <div className="li-main" onClick={() => u.id && onOpen(u.id)}>
        <div className="li-title">
          {u.name} <span className="li-sub">（我）</span>
        </div>
      </div>
    </>
  );
}
