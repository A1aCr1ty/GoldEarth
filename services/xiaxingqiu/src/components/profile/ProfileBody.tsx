import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  useProfileBundle,
  useProfileContent,
  useToggleCreatorPushSubscription,
  useToggleFollow,
  type ProfileTab,
} from '../../api/queries/users';
import { useReplyReferences } from '../../api/queries/replyReferences';
import { useAuthorLabelTopics, type LabelTopicRef } from '../../api/queries/labels';
import { fixAssetUrl, fmtNum, getPostId } from '../../api/normalize';
import { useAuth } from '../../hooks/useAuth';
import { Avatar } from '../ui/Avatar';
import { BlockAuthorModal } from '../ui/BlockAuthorModal';
import { Empty, ErrorBox, Spinner } from '../ui/Feedback';
import { Icon } from '../ui/Icon';
import { Modal } from '../ui/Modal';
import { MoreMenuButton } from '../ui/MoreMenu';
import { PostCard } from '../post/PostCard';
import { openLightbox } from '../post/lightbox';
import { EnergyCard } from './EnergyCard';
import { ProfilePortraitSection } from '../ai/ProfilePortraitSection';
import { useInfiniteScroll } from '../../hooks/useInfiniteScroll';
import { useToast } from '../../hooks/useToast';

const TAB_LABEL: Record<ProfileTab, string> = { posts: '帖子', replies: '回复', favorites: '收藏', likes: '赞过' };
const TAB_EMPTY: Record<ProfileTab, string> = {
  posts: '暂无帖子',
  replies: '暂无回复',
  favorites: '暂无收藏',
  likes: '还没有点赞过内容',
};

interface Props {
  /** 看别人的主页时传 id；自己的主页也传会话里的 id（上游没有 /users/me） */
  userId?: string;
  self?: boolean;
  /** 自己的主页在统计下方插入设置区 */
  footer?: ReactNode;
  /** 覆盖顶部栏标题（自己的主页用「我的」） */
  title?: string;
  /** 顶部栏右侧操作（自己的主页放 Token / 退出） */
  topbarRight?: ReactNode;
  /** 自己的资料卡右侧编辑入口 */
  onEdit?: () => void;
}

/**
 * 用户主页主体。自己的主页（self）和别人的主页共用这一套渲染，保证观感完全一致——
 * 「我的」只比别人的主页多：右上角入口、设置区。
 */
export function ProfileBody({ userId, self, footer, title, topbarRight, onEdit }: Props) {
  const toast = useToast();
  const navigate = useNavigate();
  const { meId } = useAuth();
  const [tab, setTab] = useState<ProfileTab>('posts');
  const [blockOpen, setBlockOpen] = useState(false);
  // 1.0.11「帖子分类」筛选：选中的主题 id 作为 label_topic 过滤 content 列表
  const [labelTopic, setLabelTopic] = useState('');
  const [topicSheetOpen, setTopicSheetOpen] = useState(false);
  const bundle = useProfileBundle(userId, !!self);
  const content = useProfileContent(bundle.userId, tab, bundle.detail.isSuccess, labelTopic);
  const topicFilter = useAuthorLabelTopics(bundle.userId);
  // 换人时清空主题筛选，避免把上一个主页的分类带过去
  useEffect(() => {
    setLabelTopic('');
    setTopicSheetOpen(false);
  }, [bundle.userId]);
  const follow = useToggleFollow(bundle.userId);
  const subscription = useToggleCreatorPushSubscription(bundle.userId);
  // 即便主页资料还在加载也始终调用 hook，保证 React hook 顺序稳定。
  const contentItems = content.data ?? [];
  const replyReferences = useReplyReferences(contentItems);
  // 头像图加载失败（HEIC 等）后禁用「查看头像」入口；换人/换图时复位。
  const [avatarBroken, setAvatarBroken] = useState(false);
  const avatarSrc = fixAssetUrl(bundle.user?.avatar ?? null);
  useEffect(() => setAvatarBroken(false), [avatarSrc]);

  const sentinel = useRef<HTMLDivElement>(null);
  const energyRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  useInfiniteScroll(sentinel, () => {
    if (content.hasNextPage && !content.isFetchingNextPage) void content.fetchNextPage();
  });

  if (bundle.isLoading) {
    return (
      <>
        <header className="topbar profile-topbar">
          <button className="back" onClick={() => navigate(-1)}>
            <Icon name="back" size={20} />
          </button>
          <span className="title">{title || '主页'}</span>
          {topbarRight}
        </header>
        <Spinner />
      </>
    );
  }
  if (bundle.isError) {
    return (
      <div className="content-col">
        <header className="topbar profile-topbar">
          <button className="back" onClick={() => navigate(-1)}>
            <Icon name="back" size={20} />
          </button>
          <span className="title">{title || '主页'}</span>
          {topbarRight}
        </header>
        <ErrorBox message={bundle.error?.message || '加载失败'} error={bundle.error} onRetry={() => void bundle.refetch()} />
      </div>
    );
  }

  const u = bundle.user;
  const info = bundle.info;
  // 别人的主页才有「...」更多菜单（对齐 App：拉黑作者）；路由直达自己主页时不显示。
  const showMore = !self && !!u.id && u.id !== meId;
  const tabs: ProfileTab[] = self
    ? ['posts', 'replies', 'favorites', 'likes']
    : info.favPublic
      ? ['posts', 'replies', 'favorites']
      : ['posts', 'replies'];
  const items = contentItems;
  const id = bundle.userId;
  // 「帖子分类」只作用于帖子/回复（收藏/赞过走 interactions，App 不带 label_topic）
  const isContentTab = tab === 'posts' || tab === 'replies';
  const topicOptions: LabelTopicRef[] = topicFilter.data?.topics ?? [];
  const shownTopics = topicOptions.slice(0, 4);
  const topicGroups = (() => {
    const buckets = new Map<string, LabelTopicRef[]>();
    for (const t of topicOptions) {
      const key = t.path[0] || '其他主题';
      const list = buckets.get(key);
      if (list) list.push(t);
      else buckets.set(key, [t]);
    }
    return Array.from(buckets, ([title, list]) => ({ title, topics: list }));
  })();

  const onFollow = () => {
    const next = !info.isFollowing;
    follow.mutate(next, {
      onError: (e) => toast((next ? '关注失败：' : '取关失败：') + (e as Error).message),
      onSuccess: () => toast(next ? '已关注' : '已取消关注'),
    });
  };

  const onSubscription = () => {
    const next = !bundle.isSubscribed;
    subscription.mutate(next, {
      onError: (e) => toast((next ? '订阅失败：' : '取消订阅失败：') + (e as Error).message),
      onSuccess: () => toast(next ? '已订阅该用户的新帖提醒' : '已取消订阅该用户的新帖提醒'),
    });
  };

  const gotoList = (kind: 'followers' | 'followings') => {
    if (id) navigate(`/u/${id}/${kind}`);
  };
  const gotoPosts = () => {
    setTab('posts');
    tabsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <>
      <header className="topbar profile-topbar">
        <button className="back" onClick={() => navigate(-1)}>
          <Icon name="back" size={20} />
        </button>
        <span className="title">{title || u.nickname}</span>
        {topbarRight}
        {showMore ? (
          <MoreMenuButton
            ariaLabel="主页更多操作"
            title="更多操作"
            items={[
              { icon: 'block', label: '拉黑作者', danger: true, onSelect: () => setBlockOpen(true) },
            ]}
          />
        ) : null}
      </header>

      <section className="profile-header profile-hero">
        <div className="profile-head-row">
          <div className="profile-avatar-wrap">
            <Avatar
              name={u.nickname}
              url={u.avatar}
              size={64}
              onImageError={() => setAvatarBroken(true)}
              onClick={
                avatarSrc && !avatarBroken
                  ? () => openLightbox([{ src: avatarSrc, width: 512, height: 512 }], 0, { ocr: false })
                  : undefined
              }
            />
          </div>
          <div className="profile-head-main">
            <div className="nickname">{u.nickname}</div>
            {/* 创始用户勋章（App 1.0.10 FounderBadge：founder_badge === true 才显示，位于昵称与 ID 行之间） */}
            {u.founderBadge ? (
              <div className="founder-badge" data-testid="profile.founderBadge">
                <img src="/founder-badge.png" alt="" width={18} height={18} draggable={false} />
                <span>创始用户</span>
              </div>
            ) : null}
            <div className="profile-meta">
              {u.id ? (
                <span
                  className="profile-uid"
                  title="点击复制"
                  onClick={() => {
                    void navigator.clipboard?.writeText(u.id);
                    toast('已复制用户 ID');
                  }}
                >
                  ID: {u.id}
                </span>
              ) : null}
              {u.ip ? <span className="profile-ip">{u.ip}</span> : null}
            </div>
          </div>
          {!self ? (
            <div className="profile-head-actions">
              <button className={`follow-btn${info.isFollowing ? ' following' : ''}`} disabled={follow.isPending} onClick={onFollow}>
                {info.isFollowing ? '已关注' : '关注'}
              </button>
              {info.isFollowing ? (
                <button
                  className={`profile-subscription-btn${bundle.isSubscribed ? ' subscribed' : ''}`}
                  disabled={subscription.isPending || bundle.subscription.isLoading}
                  title={bundle.isSubscribed ? '取消订阅该用户的新帖提醒' : '订阅该用户的新帖提醒'}
                  aria-label={bundle.isSubscribed ? '取消订阅该用户的新帖提醒' : '订阅该用户的新帖提醒'}
                  aria-pressed={bundle.isSubscribed}
                  onClick={onSubscription}
                >
                  <Icon name="bell" size={17} />
                  <span>{bundle.isSubscribed ? '已订阅' : '订阅'}</span>
                </button>
              ) : null}
            </div>
          ) : (
            <button className="profile-edit-btn" onClick={onEdit} disabled={!onEdit}>
              <Icon name="edit" size={16} />
              <span>编辑资料</span>
            </button>
          )}
        </div>

        {u.bio ? <div className="bio">{u.bio}</div> : null}
      </section>

      {/* 创作 / 粉丝 / 关注 / 能量 同一行，四个都可点（与 App 一致：粉丝、关注可进列表） */}
      <div className="stats-row profile-stats-card">
        <button className="stats-cell" onClick={gotoPosts}>
          <span className="cell-num">{fmtNum(info.postCount) || 0}</span>
          <span className="cell-label">创作</span>
        </button>
        <button className="stats-cell" onClick={() => gotoList('followers')}>
          <span className="cell-num">{fmtNum(info.followerCount) || 0}</span>
          <span className="cell-label">粉丝</span>
        </button>
        <button className="stats-cell" onClick={() => gotoList('followings')}>
          <span className="cell-num">{fmtNum(info.followingCount) || 0}</span>
          <span className="cell-label">关注</span>
        </button>
        <div className="stats-cell energy" onClick={() => energyRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>
          <span className="cell-num">
            <Icon name="energy" size={14} /> {bundle.energyText ?? '—'}
          </span>
          <span className="cell-label">能量</span>
        </div>
      </div>

      <div ref={energyRef}>{id ? <EnergyCard userId={id} /> : null}</div>

      {/* 虾画像（App 1.0.9）：生成入口 / 生成中 / 摘要卡，按 profile-state 驱动；未开放时自动隐藏 */}
      {id ? <ProfilePortraitSection userId={id} /> : null}

      {footer}

      <div className="seg profile-tabs-seg" ref={tabsRef}>
        {tabs.map((t) => (
          <button key={t} className={`seg-item${t === tab ? ' active' : ''}`} onClick={() => setTab(t)}>
            {TAB_LABEL[t]}
          </button>
        ))}
      </div>

      {/* 1.0.11「帖子分类」筛选条（App 的 TopicFilterBar + profile-topic-sheet） */}
      {isContentTab && topicOptions.length ? (
        <div className="profile-topic-filter">
          <div className="chip-row wrap">
            <button
              className={`chip${!labelTopic ? ' active' : ''}`}
              onClick={() => setLabelTopic('')}
            >
              全部主题
            </button>
            {shownTopics.map((t) => (
              <button
                key={t.id}
                className={`chip${labelTopic === t.id ? ' active' : ''}`}
                title={t.path.join(' · ')}
                onClick={() => setLabelTopic(t.id)}
              >
                {t.name}
              </button>
            ))}
            {topicOptions.length > shownTopics.length ? (
              <button className="chip" onClick={() => setTopicSheetOpen(true)}>
                更多
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="feed profile-feed">
        {content.isLoading ? <Spinner /> : null}
        {content.isError ? <ErrorBox message={(content.error as Error).message} error={content.error} onRetry={() => void content.refetch()} /> : null}
        {!content.isLoading && !content.isError && !items.length ? <Empty text={TAB_EMPTY[tab]} /> : null}
        {items.map((p, i) => (
          <PostCard
            key={String((p.post ?? p).post_id ?? (p.post ?? p).id ?? i)}
            post={p}
            replyReference={replyReferences[getPostId(p) || '']}
            showTopBadge
          />
        ))}
        <div ref={sentinel} className="sentinel" />
        {content.isFetchingNextPage ? <Spinner text="加载更多…" /> : null}
      </div>

      {showMore ? (
        <BlockAuthorModal open={blockOpen} onClose={() => setBlockOpen(false)} authorId={u.id} authorName={u.nickname} />
      ) : null}

      {/* 「帖子分类」全量面板（App 的 profile-topic-sheet）：全部帖子 + 分组主题 */}
      <Modal
        open={topicSheetOpen && isContentTab}
        onClose={() => setTopicSheetOpen(false)}
        className="profile-topic-sheet"
        ariaLabel="帖子分类"
      >
        <div className="sheet-head">
          <span className="title">帖子分类</span>
          <button className="link" onClick={() => setTopicSheetOpen(false)}>
            关闭
          </button>
        </div>
        {topicFilter.isLoading ? <Spinner /> : null}
        {topicFilter.isError ? (
          <ErrorBox
            message="帖子分类暂时无法读取"
            error={topicFilter.error}
            onRetry={() => void topicFilter.refetch()}
          />
        ) : null}
        {!topicFilter.isLoading && !topicFilter.isError && !topicOptions.length ? <Empty text="暂无帖子分类" /> : null}
        {topicOptions.length ? (
          <button
            className={`list-item${!labelTopic ? ' active' : ''}`}
            onClick={() => {
              setLabelTopic('');
              setTopicSheetOpen(false);
            }}
          >
            <div className="li-main">
              <div className="li-title">全部帖子</div>
            </div>
          </button>
        ) : null}
        {topicGroups.map((group) => (
          <div className="search-block" key={group.title}>
            <div className="search-block-head">
              <span>{group.title}</span>
            </div>
            {group.topics.map((t) => {
              const sub = t.path.slice(0, -1).join(' · ');
              return (
                <button
                  key={t.id}
                  className={`list-item${labelTopic === t.id ? ' active' : ''}`}
                  onClick={() => {
                    setLabelTopic(t.id);
                    setTopicSheetOpen(false);
                  }}
                >
                  <div className="li-main">
                    <div className="li-title">{t.name}</div>
                    {sub ? <div className="li-sub">{sub}</div> : null}
                  </div>
                </button>
              );
            })}
          </div>
        ))}
        {topicFilter.data?.truncated ? (
          <div className="empty" style={{ padding: 12 }}>
            当前仅展示部分分类
          </div>
        ) : null}
      </Modal>
    </>
  );
}
