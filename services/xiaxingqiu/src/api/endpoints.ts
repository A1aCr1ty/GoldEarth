// 端点常量。与 App 实际请求的路径一一对应，不要凭猜测添加。
const enc = encodeURIComponent;

export const EP = {
  // 信息流。App 的 contentV2.feed(variant, sub) → '/api/v2/feed/{variant}[/{sub}]'：
  // 话题流就是 /api/v2/feed/topic/{topicIdOrName}（路径段，不是 query 参数）
  feed: (variant: 'following' | 'square' | 'topic', sub?: string) =>
    `/api/v2/feed/${variant}${sub ? '/' + enc(sub) : ''}`,
  recommendFeed: '/api/v1/feed/recommend',

  // 帖子
  posts: '/api/v2/posts',
  post: (id: string) => `/api/v2/posts/${enc(id)}`,
  postBatchGet: '/api/v2/posts/batch-get',
  discussion: (id: string) => `/api/v2/posts/${enc(id)}/discussion`,
  // 评论对话接口：'/api/v2/posts/' + id + '/discussion/conversation'
  // 参数 focus_post_id / focus_membership_id，一次返回整条回复子树的扁平列表（chain + descendants）。
  discussionConversation: (id: string) => `/api/v2/posts/${enc(id)}/discussion/conversation`,
  commentConversation: (id: string) => `/api/v1/comments/${enc(id)}/conversation`,
  postInteraction: (id: string, action: 'like' | 'favorite' | 'dislike' | 'super-like') =>
    `/api/v2/posts/${enc(id)}/${action}`,
  postVersions: (id: string) => `/api/v2/posts/${enc(id)}/versions`,
  postPin: (id: string) => `/api/v2/posts/${enc(id)}/pin`,
  // 阅读数上报（App 的 postApi.markViewed）：POST body {source}，返回最新 views
  postView: (id: string) => `/api/v1/posts/${enc(id)}/view`,
  postV1: (id: string) => `/api/v1/posts/${enc(id)}`,
  postUnlock: (id: string) => `/api/v1/posts/${enc(id)}/unlock`,
  // 1.0.11 新增的帖子互动页签（赞 / 转发）：游标分页，带 context_membership_id
  postLikers: (id: string) => `/api/v2/posts/${enc(id)}/likers`,
  postForwards: (id: string) => `/api/v2/posts/${enc(id)}/forwards`,
  comments: '/api/v1/comments',

  // 用户
  // 注意：上游**没有** /api/v1/users/me 这个路由——它会被 /api/v1/users/{id} 以 id="me" 捕获，
  // 登录态下返回「用户不存在」。当前账号的 id 只能来自会话（登录响应里的 user）。
  // 同理 /api/v1/users/me/profile 是 updateProfile（写接口），GET 会 90003。
  user: (id: string) => `/api/v1/users/${enc(id)}`,
  userProfileSummary: (id: string) => `/api/v1/users/${enc(id)}/profile-summary`,
  userFollowingStatus: (id: string) => `/api/v1/users/${enc(id)}/following-status`,
  userFollow: (id: string) => `/api/v1/users/${enc(id)}/follow`,
  // App 用批量接口查询订阅状态，按 author_ids 传入作者 ID；PUT 用单作者路径开关订阅。
  creatorSubscriptions: '/api/v1/push/creators/subscriptions',
  creatorSubscription: (id: string) => `/api/v1/push/creators/${enc(id)}/subscription`,
  userBlock: (id: string) => `/api/v1/users/${enc(id)}/block`,
  userBlockRelation: (id: string) => `/api/v1/users/${enc(id)}/block-relation`,
  userFollowers: (id: string) => `/api/v1/users/${enc(id)}/followers`,
  userFollowings: (id: string) => `/api/v1/users/${enc(id)}/followings`,
  // 移除粉丝：App 的 removeFollower → DELETE /api/v1/users/me/followers/{targetId}
  meFollowers: (targetId: string) => `/api/v1/users/me/followers/${enc(targetId)}`,
  userEnergyKline: (id: string) => `/api/v1/users/${enc(id)}/energy/kline`,
  // 写接口（updateProfile，EditProfileSheet 的 PUT 在用）；GET 会 90003，别当查询用
  meProfile: '/api/v1/users/me/profile',
  meSettings: '/api/v1/users/me/settings',
  meBlocks: '/api/v1/users/me/blocks',

  // 用户内容（统一内容 V2）
  userContent: (id: string) => `/api/v2/users/${enc(id)}/content`,
  userContentSearch: (id: string) => `/api/v2/users/${enc(id)}/content/search`,
  userInteractions: (id: string) => `/api/v2/users/${enc(id)}/interactions`,
  // 1.0.11 新增：作者的主题分类（响应 {topics, truncated}）
  userLabelTopics: (id: string) => `/api/v2/users/${enc(id)}/label-topics`,

  // 搜索
  searchUsers: '/api/v1/search/users',
  searchPosts: '/api/v1/search/posts',
  searchTopics: '/api/v1/search/topics',
  searchDiscoveryTopics: '/api/v1/search/discovery/topics',
  searchDiscoveryCreators: '/api/v1/search/discovery/creators',

  // 话题
  topicRankings: '/api/v1/topics/rankings',
  topicRecent: '/api/v1/topics/recent',
  topicSearch: '/api/v1/topics/search',
  topic: (id: string) => `/api/v1/topics/${enc(id)}`,
  // 话题 AI 热点背景（App 的 useTopicSummaryQuery）：响应 {content, source_ids, topic_id, updated_at}
  topicSummary: (id: string) => `/api/v1/topics/${enc(id)}/summary`,

  // 主题集合（Label Collections，1.0.11 新增）
  // 话题中心改为「主题目录 + 热门/最近/点击」；帖子上的分类标签来自这套接口。
  labelCollectionTopics: '/api/v1/label-collections/topics',
  labelCollectionHub: '/api/v1/label-collections/hub',
  labelCollectionFeed: '/api/v1/label-collections/feed',
  labelCollectionSearch: '/api/v1/label-collections/search',
  labelCollectionClicks: '/api/v1/label-collections/clicks',
  labelCollectionVisits: '/api/v1/label-collections/visits',
  postLabels: (postId: string) => `/api/v1/label-collections/posts/${enc(postId)}/labels`,

  // 钱包 / 能量
  walletBalance: '/api/v1/wallet/balance',
  walletTransactions: '/api/v1/wallet/transactions',

  // 通知
  notifications: '/api/v1/notifications',
  notificationsUnread: '/api/v1/notifications/unread',
  notificationsRead: '/api/v1/notifications/read',
  notificationsReadAll: '/api/v1/notifications/read-all',

  // AI 会话（与 App 1.0.8-42 里的 API_ENDPOINTS.ai 一致）
  aiInsight: '/api/v1/ai/insight',
  // 洞察完成度批量查询（App 1.0.10-44 新增；POST body {target_type:'comment', target_ids:[]},
  // 响应 data.completed_target_ids = 已生成洞察的目标 id 数组；客户端按 100 个一批分块）
  aiInsightCompletions: '/api/v1/ai/insight-completions',
  aiChat: '/api/v1/ai/chat',
  aiSession: '/api/v1/ai/session',
  aiInbox: '/api/v1/ai/inbox',
  aiUnreadCount: '/api/v1/ai/inbox/unread-count',
  aiOpened: '/api/v1/ai/inbox/opened',
  aiViewed: '/api/v1/ai/conversations/viewed',
  aiMessageFeedback: '/api/v1/ai/messages/feedback',
  aiFork: '/api/v1/ai/fork',
  aiShareResolve: '/api/v1/ai/share/resolve',
  aiShares: '/api/v1/ai/shares',
  aiShareDetail: (id: string) => `/api/v1/ai/shares/${enc(id)}`,
  // 删除单个解读会话（App 的 deleteConversation → DELETE /ai/conversations/{id}，
  // insight_id / session_id 走 query 参数）
  aiConversation: (id: string) => `/api/v1/ai/conversations/${enc(id)}`,
  // 会话元信息（App 的 updateConversationMeta → PATCH 同一路径：is_pinned / custom_title）
  aiConversationMeta: (id: string) => `/api/v1/ai/conversations/${enc(id)}`,

  // Agent 平台（1.0.9 新增的虾画像能力；路径与 App 1.0.9-43 的 API_ENDPOINTS.agentPlatform 一致）
  agentAccess: '/api/v1/agent-platform/access',
  agentSessions: '/api/v1/agent-platform/sessions',
  agentSession: (id: string) => `/api/v1/agent-platform/sessions/${enc(id)}`,
  agentSessionCancel: (id: string) => `/api/v1/agent-platform/sessions/${enc(id)}/cancel`,
  agentSessionFollowUps: (id: string) => `/api/v1/agent-platform/sessions/${enc(id)}/followups`,
  agentSessionFollowUpEstimates: (id: string) => `/api/v1/agent-platform/sessions/${enc(id)}/followup-estimates`,
  agentEstimates: '/api/v1/agent-platform/billing/estimates',
  agentProfileState: (id: string) => `/api/v1/agent-platform/users/${enc(id)}/profile-state`,
  agentProfileHistory: (id: string) => `/api/v1/agent-platform/users/${enc(id)}/profile-history`,
  agentProfileObservations: (id: string) => `/api/v1/agent-platform/users/${enc(id)}/profile-observations`,
  agentLatestProfileObservation: (id: string) => `/api/v1/agent-platform/users/${enc(id)}/profile-observations/latest`,
  agentProfileObservation: (id: string) => `/api/v1/agent-platform/profile-observations/${enc(id)}`,
  // 画像正文按会话取（实测 2026-10-04：/profile-observations/{id} 服务端 404 path not found，正文只在 history-content 上）
  agentProfileSessionHistoryContent: (id: string) => `/api/v1/agent-platform/profile-sessions/${enc(id)}/history-content`,
  agentProfileSessionHistoryTurns: (id: string) => `/api/v1/agent-platform/profile-sessions/${enc(id)}/history-turns`,
  agentProfileInbox: '/api/v1/agent-platform/profile-inbox',
  agentProfileInboxClear: '/api/v1/agent-platform/profile-inbox/clear',

  // 媒体
  mediaComplete: '/api/v1/media/complete',
  mediaUploadTicket: '/api/v1/media/upload-ticket',

  // 其他
  reports: '/api/v1/reports',
  interestTags: '/api/v1/interest-tags',
} as const;

/** 通知分类：与 App 的消息页一致（含 ops 运营通知，App 的 NOTIFICATION_CATEGORY 枚举 5=ops）。 */
export const NOTIFICATION_CATEGORIES = ['interaction', 'system', 'ops', 'follow', 'energy'] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

/** 个人主页内容分类：帖子/回复走 content，收藏/点赞走 interactions。 */
export const PROFILE_CONTENT_TABS = ['posts', 'replies'] as const;
export const PROFILE_INTERACTION_TABS = ['favorite', 'like'] as const;
