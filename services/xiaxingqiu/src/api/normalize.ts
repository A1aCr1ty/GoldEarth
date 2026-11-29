import type { Raw } from './types';

/** 多别名取值：字段名在不同接口版本间漂移，按候选顺序取第一个非空值。 */
export function pick<T = any>(obj: Raw | null | undefined, keys: string[]): T | undefined {
  if (!obj) return undefined;
  for (const k of keys) {
    const v = obj[k];
    if (v !== undefined && v !== null) return v as T;
  }
  return undefined;
}

export function pickNum(obj: Raw | null | undefined, keys: string[]): number | undefined {
  const v = pick(obj, keys);
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

// ---- 统一内容 V2 解包 ----
// feed/discussion 会把帖子包一层 {post:{...}, membership:{...}}，详情接口则直接返回帖子对象。
// 引用块（quote_ref）、回复关系（relation_chain）和部分互动元数据可能在包装层，
// 解包时合并到 post 上，避免列表和详情状态不一致。
export function unifyPost(item: Raw | null | undefined): Raw | null {
  if (!item || typeof item !== 'object') return null;
  // 讨论列表的条目是 {item_kind, comment:{...}}；feed/详情/用户内容则是 {post:{...}}。
  let p: Raw | null = null;
  if (item.post && typeof item.post === 'object') p = item.post as Raw;
  else if (item.comment && typeof item.comment === 'object') p = item.comment as Raw;
  if (!p) p = item;
  if (p !== item) {
    const innerViewer = pick<Raw>(p, ['viewer_state', 'viewerState']);
    const outerViewer = pick<Raw>(item, ['viewer_state', 'viewerState']);
    const outerStats = pick<Raw>(item, ['counters', 'stats']);
    if (innerViewer || outerViewer) {
      p = { ...p, viewer_state: { ...(innerViewer || {}), ...(outerViewer || {}) } };
    }
    if (outerStats && !pick<Raw>(p, ['counters', 'stats'])) {
      p = { ...p, counters: outerStats };
    }
  }
  // v2 feed 的关系字段有时也在包装层。只保留 quote_ref 会让 comment_repost
  // 退化成一条普通正文，丢掉 App 展示所需的“回复谁 + 被回复内容”上下文。
  const relationKeys = [
    'quote_ref', 'quoteRef', 'quoted_ref', 'quotedRef', 'forward_ref', 'forwardRef',
    'reply_ref', 'replyRef', 'reply_target_ref', 'replyTargetRef',
    'relation_chain', 'relationChain', 'publish_mode', 'publishMode',
    'reply_to_post_id', 'replyToPostId', 'repost_parent_post_id', 'repostParentPostId',
    'context_membership_id', 'contextMembershipId',
    'reference_source_post_id', 'referenceSourcePostId',
    'reference_source_membership_id', 'referenceSourceMembershipId',
    'ai_share_attachment', 'aiShareAttachment',
    'membership',
  ];
  for (const key of relationKeys) {
    if (item[key] !== undefined && item[key] !== null && (p[key] === undefined || p[key] === null)) {
      p = { ...p, [key]: item[key] };
    }
  }
  return p;
}

// ---- 帖子字段 ----
export function getPostId(p: Raw | null | undefined): string | undefined {
  return pick<string>(p, ['post_id', 'postId', 'id', 'feed_post_id', 'feedPostId']);
}

export function postAuthor(p: Raw | null | undefined): Raw | null {
  return p && p.author && typeof p.author === 'object' ? (p.author as Raw) : null;
}

export function getAuthorId(p: Raw | null | undefined): string | undefined {
  const a = postAuthor(p);
  if (a && (a.user_id || a.id)) return (a.user_id || a.id) as string;
  return pick<string>(p, ['author_id', 'authorId', 'user_id', 'userId', 'sender_id']);
}

export function getTitle(p: Raw | null | undefined): string | undefined {
  return pick<string>(p, ['title']);
}

// 付费帖 content 为空，真实可看的预览在 preview_content；v2 正文在 body_raw
export function getContent(p: Raw | null | undefined): string {
  const c = pick<string>(p, [
    'content', 'text', 'body', 'body_raw', 'bodyRaw', 'preview_body_raw', 'previewBodyRaw', 'summary',
  ]);
  if (c) return String(c);
  return String(pick<string>(p, ['preview_content', 'previewContent']) || '');
}

/** 统一内容 V2 的发布类型；comment_repost 是“回复并同时转发”为帖子。 */
export function getPublishMode(p: Raw | null | undefined): string {
  const post = unifyPost(p) || p;
  return String(pick(post, ['publish_mode', 'publishMode']) || '');
}

/**
 * App 的 canViewPublicEditHistory：评论类内容（comment_only / comment_repost）
 * 不显示“查看编辑历史”入口——/api/v2/posts/{id}/versions 对这两种内容返回
 * 40004“当前内容不支持此操作”（转发本质是回复，回复编辑没有公开历史）。
 *
 * 注意：这只用于门控“历史入口”。详情页的“已编辑”标记是网页端独有的展示，
 * App 里根本没有这个标记，所以它只看 edit_version，不受发布类型影响。
 * 两者不一致是有意的，不要为了让它们一致而互相改动——除非 App 也跟着调整。
 */
const COMMENT_EDIT_PUBLISH_MODES = new Set(['comment_only', 'comment_repost']);

export function canViewPublicEditHistory(p: Raw | null | undefined): boolean {
  return !COMMENT_EDIT_PUBLISH_MODES.has(getPublishMode(p).trim().toLowerCase());
}

/** App 的 isCommentEditPublishMode：发布类型是评论（含“回复并转发”）。 */
export function isCommentEditPublishMode(p: Raw | null | undefined): boolean {
  return COMMENT_EDIT_PUBLISH_MODES.has(getPublishMode(p).trim().toLowerCase());
}

// ---- 主页置顶（App 的 FeedPostCard isTop 判定链 / getPostMoreActionItems 的 canPin）----
// App 在卡片正文前渲染「[置顶] 」徽标（topBadgeText：brandPalette.redOrange + 700）。
// 置顶判定是 raw/normalized 双侧的真值链（_raw.is_pinned → _raw.is_top → isPinned →
// is_pinned → isTop → is_top），任何别名命中即算置顶；包装层 {post:{...}} 也要看，
// 因为字段可能落在包装层而不是 post 实体上。
function pinFlagTrue(obj: Raw | null | undefined): boolean {
  if (!obj || typeof obj !== 'object') return false;
  return !!(obj.is_pinned || obj.isPinned || obj.is_top || obj.isTop);
}

export function isPostPinned(item: Raw | null | undefined): boolean {
  if (!item || typeof item !== 'object') return false;
  return (
    pinFlagTrue(item) ||
    pinFlagTrue(item.post as Raw) ||
    pinFlagTrue(item.comment as Raw) ||
    pinFlagTrue(item._raw as Raw)
  );
}

/** can_pin → canPin：置顶入口的门控（App 只在“作者分支”里按 canPin 显示）。
 *  字段实际在 viewer_state 里（App 归一化 canPin = Boolean(viewerState.canPin)，
 *  viewer_state.can_pin → canPin），不在帖子顶层——只查顶层会永远查不到。 */
function canPinFlagTrue(obj: Raw | null | undefined): boolean {
  if (!obj || typeof obj !== 'object') return false;
  const vs = pick<Raw>(obj, ['viewer_state', 'viewerState']);
  return Boolean(
    pick(obj, ['can_pin', 'canPin']) ??
    (vs ? pick(vs, ['can_pin', 'canPin']) : undefined),
  );
}

export function canPinPost(item: Raw | null | undefined): boolean {
  if (!item || typeof item !== 'object') return false;
  return (
    canPinFlagTrue(item) ||
    canPinFlagTrue(item.post as Raw) ||
    canPinFlagTrue(item.comment as Raw) ||
    canPinFlagTrue(item._raw as Raw)
  );
}

// ---- 编辑策略（App 的 postEditPolicy 模块）----
// 帖子：POST_EDIT_WINDOW_HOURS = 24（windowMs LoadConstInt 86400000），
// POST_EDIT_MAX_COUNT = 5，POST_EDIT_EXPIRED_MESSAGE = 「帖子发布超过 24 小时后不可编辑」。
// 评论：COMMENT_EDIT_WINDOW_MINUTES = 5（windowMs 300000），maxEditCount 为 null
// （NewObjectWithBuffer 里只有 expiredMessage 被覆盖，次数不限）， expiredMessage = 「评论发布超过 5 分钟后不可编辑」。
const POST_EDIT_WINDOW_MS = 86_400_000;
const POST_EDIT_MAX_COUNT = 5;
const COMMENT_EDIT_WINDOW_MS = 300_000;
const POST_EDIT_EXPIRED_MESSAGE = '帖子发布超过 24 小时后不可编辑';
const COMMENT_EDIT_EXPIRED_MESSAGE = '评论发布超过 5 分钟后不可编辑';

export interface PostEditPolicy {
  expiredMessage: string;
  /** null 表示不限次数（评论只有时间窗）。 */
  maxEditCount: number | null;
  windowMs: number;
}

/** App 的 getPostEditPolicy：评论按 5 分钟窗口、不限次数；其它内容按 24 小时 / 5 次。 */
export function getPostEditPolicy(p: Raw | null | undefined): PostEditPolicy {
  if (isCommentEditPublishMode(p)) {
    return { expiredMessage: COMMENT_EDIT_EXPIRED_MESSAGE, maxEditCount: null, windowMs: COMMENT_EDIT_WINDOW_MS };
  }
  return { expiredMessage: POST_EDIT_EXPIRED_MESSAGE, maxEditCount: POST_EDIT_MAX_COUNT, windowMs: POST_EDIT_WINDOW_MS };
}

/**
 * App 的 getPostEditVersion：editVersion / edit_version，缺省 0；非有限数或 <=0 一律算 0。
 * 上游发布时版本从 1 开始，所以“已编辑”标记看 > 1。
 */
export function getPostEditVersion(p: Raw | null | undefined): number {
  const raw = pick<unknown>(p, ['editVersion', 'edit_version', 'edit_version_number']);
  let v = Number(raw);
  // App 的 resolvePostEditVersion 还会翻 _raw.edit_version（搜索结果等场景的原始响应）。
  if (!Number.isFinite(v) || v <= 0) {
    const inner = p && typeof p === 'object' ? (p as Raw)._raw : undefined;
    if (inner && typeof inner === 'object') v = Number(pick<unknown>(inner as Raw, ['edit_version', 'editVersion']));
  }
  if (!Number.isFinite(v) || v <= 0) return 0;
  return v;
}

/**
 * 编辑窗口的起算时间。App 的 hasExpiredPostEditWindow 优先用 original_created_at
 * （内容首次发布时间，而不是最后一次编辑的时间），拿不到才退回 created_at。
 */
function getOriginalCreatedAtMs(p: Raw | null | undefined): number {
  const post = unifyPost(p) || p;
  const raw = pick<string>(post, [
    'original_created_at', 'originalCreatedAt',
    'created_at', 'createdAt',
    'published_at', 'publishedAt',
  ]);
  const ms = Date.parse(String(raw || ''));
  return Number.isFinite(ms) ? ms : NaN;
}

/** App 的 hasExpiredPostEditWindow：now - 首次发布时间 > windowMs。时间不可解析时不判过期。 */
export function hasExpiredPostEditWindow(p: Raw | null | undefined, now: number = Date.now()): boolean {
  const created = getOriginalCreatedAtMs(p);
  if (!Number.isFinite(created) || !Number.isFinite(now)) return false;
  return now - created > getPostEditPolicy(p).windowMs;
}

/** App 的 hasReachedPostEditLimit：maxEditCount 为 null 时不限次数，否则已编辑版本号 > 上限。 */
export function hasReachedPostEditLimit(p: Raw | null | undefined): boolean {
  const { maxEditCount } = getPostEditPolicy(p);
  if (maxEditCount == null) return false;
  return getPostEditVersion(p) > maxEditCount;
}

export interface EditUnavailableReason {
  title: string;
  message: string;
  type: 'expired' | 'limit';
}

/**
 * App 的 getPostEditUnavailableReason：先判时间窗、再判次数。
 * 返回 null 表示可以编辑；否则 reason.title / reason.message 直接弹给用户。
 */
export function getPostEditUnavailableReason(
  p: Raw | null | undefined,
  now: number = Date.now(),
): EditUnavailableReason | null {
  if (hasExpiredPostEditWindow(p, now)) {
    return { title: '无法继续编辑', message: getPostEditPolicy(p).expiredMessage, type: 'expired' };
  }
  if (hasReachedPostEditLimit(p)) {
    return { title: '无法继续编辑', message: `该帖子最多可编辑 ${POST_EDIT_MAX_COUNT} 次`, type: 'limit' };
  }
  return null;
}

export interface EditPayloadData {
  title?: string;
  /** 正文（App 的 data.content 映射到 payload.body）。 */
  content?: string;
  image_assets?: unknown;
  mentions?: unknown;
}

/**
 * App 的 buildCanonicalEditPayload：PUT /api/v2/posts/{id} 的请求体。
 * expected_edit_version 必须是正整数，否则客户端直接抛 TypeError；title/body 一律 trim，
 * image_assets 只保留对象项，mentions 去重为字符串数组。
 */
export function buildEditPayload(data: EditPayloadData, expectedEditVersion: number): Raw {
  const version = Number(expectedEditVersion);
  if (!Number.isInteger(version) || version <= 0) {
    throw new TypeError('expectedEditVersion 必须是正整数');
  }

  const mentions = Array.isArray(data.mentions)
    ? Array.from(new Set(data.mentions.map((m) => String(m ?? '').trim()).filter(Boolean)))
    : [];

  return {
    expected_edit_version: version,
    title: String(data.title ?? '').trim(),
    body: String(data.content ?? '').trim(),
    image_assets: normalizeImageAssetsForSubmit(data.image_assets),
    mentions,
  };
}

/**
 * App 的 getIgnoredMentionIds：编辑/发布结果里被服务端丢弃的提及 id
 * （因关系限制无法被提及的用户），保存后要提示用户。
 * 兼容 {data|post|comment|...} 包裹层和两种拼写。
 */
export function getIgnoredMentionIds(result: unknown): string[] {
  const outer = (result && typeof result === 'object' ? result : {}) as Raw;
  const innerRaw = outer.data ?? outer.post ?? outer.comment ?? outer;
  const inner = (innerRaw && typeof innerRaw === 'object' ? innerRaw : {}) as Raw;
  const raw = pick<unknown>(inner, ['ignored_mention_ids', 'ignoredMentionIds']);
  return Array.isArray(raw) ? raw.filter(Boolean).map(String) : [];
}

/**
 * V2 feed 不会把“父回复”的完整对象塞进 post.reply_ref，而是在 wrapper 的
 * relation_chain[0] 里给出它的 post_id / author_id / relation_type。App 也是
 * 先读这条关系、再批量补全父帖；这里保留其原始形态供后续查找与拼接使用。
 */
export function getRelationChain(p: Raw | null | undefined): Raw[] {
  const post = unifyPost(p) || p;
  const chain = pick<unknown>(post, ['relation_chain', 'relationChain']);
  return Array.isArray(chain) ? chain.filter((entry): entry is Raw => !!entry && typeof entry === 'object') : [];
}

function immediateReplyRelation(p: Raw | null | undefined): Raw | null {
  const first = getRelationChain(p)[0];
  if (!first) return null;
  const kind = String(pick(first, ['relation_type', 'relationType']) || '').trim().toLowerCase();
  return !kind || kind === 'reply' ? first : null;
}

/** comment_repost 的直接回复引用。不同接口/版本使用不同别名。 */
export function getReplyRef(p: Raw | null | undefined): Raw | null {
  const post = unifyPost(p) || p;
  const direct = pick<Raw>(post, ['reply_ref', 'replyRef']);
  const target = pick<Raw>(post, ['reply_target_ref', 'replyTargetRef']);
  const relation = immediateReplyRelation(post);
  // `relation_chain[0]` 是 V2 feed 的唯一父回复线索；其正文由 batch-get 补全。
  const refs = [target, relation, direct].filter((ref): ref is Raw => !!ref && typeof ref === 'object');
  if (!refs.length) return null;
  // reply_ref 负责“回复谁”，reply_target_ref 在部分响应里才带正文；relation_chain
  // 则给 parent id / author id。按此顺序合并，使直连字段优先且不丢失关系元数据。
  const ref = refs.reduce<Raw>((merged, current) => ({ ...merged, ...current }), {});

  // 对“回复的回复”，relation_chain[1] 是父回复再往上的目标。App 用它补出
  // `回复 @xxx：` 中的第二个昵称；保留为 reply_to_uid，后续可走作者缓存解析。
  const replyToId = pick(ref, [
    'reply_to_uid', 'replyToUid', 'reply_to_user_id', 'replyToUserId', 'reply_to_author_id', 'replyToAuthorId',
  ]);
  const ancestor = getRelationChain(post)[1];
  const ancestorAuthorId = ancestor && pick(ancestor, ['author_id', 'authorId', 'user_id', 'userId']);
  return !replyToId && ancestorAuthorId ? { ...ref, reply_to_uid: ancestorAuthorId } : ref;
}

export function getReplyRefAuthorId(ref: Raw | null | undefined): string {
  if (!ref) return '';
  return String(
    pick(ref, ['author_id', 'authorId', 'user_id', 'userId']) ||
    pick<Raw>(ref, ['author'])?.user_id ||
    pick<Raw>(ref, ['author'])?.userId ||
    pick<Raw>(ref, ['author'])?.id ||
    '',
  );
}

export function getReplyRefAuthorName(ref: Raw | null | undefined): string {
  if (!ref) return '';
  return String(
    pick(ref, ['author_nickname', 'authorNickname', 'nickname', 'nick_name', 'author_name', 'authorName']) ||
    pick<Raw>(ref, ['author'])?.nickname ||
    pick<Raw>(ref, ['author'])?.name ||
    '',
  );
}

export function getReplyRefReplyToAuthorId(ref: Raw | null | undefined): string {
  if (!ref) return '';
  const replyTo = pick<Raw>(ref, ['reply_to_user', 'replyToUser']);
  return String(
    pick(ref, ['reply_to_uid', 'replyToUid', 'reply_to_user_id', 'replyToUserId', 'reply_to_author_id', 'replyToAuthorId']) ||
    (replyTo && pick(replyTo, ['user_id', 'userId', 'author_id', 'authorId', 'id'])) ||
    '',
  );
}

export function getReplyRefReplyToAuthorName(ref: Raw | null | undefined): string {
  if (!ref) return '';
  const replyTo = pick<Raw>(ref, ['reply_to_user', 'replyToUser']);
  return String(
    pick(ref, ['reply_to_nickname', 'replyToNickname', 'reply_to_author_nickname', 'replyToAuthorNickname']) ||
    (replyTo && pick(replyTo, ['nickname', 'nick_name', 'name'])) ||
    '',
  );
}

/** reply_ref 通常只有 content_preview；也兼容详情接口下发的完整正文。 */
export function getReplyRefContent(ref: Raw | null | undefined): string {
  return String(
    pick<string>(ref, ['content_preview', 'contentPreview', 'content', 'text', 'body', 'body_raw', 'bodyRaw', 'preview_content', 'previewContent']) ||
    '',
  ).trim();
}

function startsWithReplyPrefix(value: string): boolean {
  return /^回复\s*@/.test(value.trim());
}

export interface CommentRepostDisplayNames {
  replyRefAuthorName?: string;
  replyToAuthorName?: string;
  /** relation_chain 批量补全得到的父回复；覆盖仅含 id 的原始关系对象。 */
  replyRef?: Raw | null;
}

/**
 * App 对 comment_repost 的信息流正文：自己的回复前面带上直接回复对象，
 * 后面用 ` // ` 接上被引用回复的内容。这样一条“回复并转发”的帖子不会
 * 在网页上退化成只有当前用户输入的半句话。
 */
export function getCommentRepostDisplayContent(
  p: Raw | null | undefined,
  names: CommentRepostDisplayNames = {},
): string {
  const post = unifyPost(p) || p;
  const ownContent = getContent(post).trim();
  if (getPublishMode(post).trim().toLowerCase() !== 'comment_repost') return ownContent;

  const rawRef = getReplyRef(post);
  const ref = names.replyRef
    ? { ...(rawRef || {}), ...names.replyRef }
    : rawRef;
  if (!ref) return ownContent;

  // 被回复的对象和被转发的引用是同一条帖子时（reply_to_post_id === quote_root_post_id），
  // 卡片本来就会渲染可点的引用块（QuotedRef）。详情接口比信息流多带一个 reply_target_ref，
  // 若照常拼接，正文里「 // 」后面那份父帖正文和引用块就是同一份内容显示两遍。
  // 信息流没这个字段、不会拼接，所以之前列表正常、详情显得多余。
  const quotedTargetId = quotedRefTargetId(getQuotedRef(post));
  if (quotedTargetId && quotedTargetId === getPostId(ref)) return ownContent;

  const refContent = getReplyRefContent(ref);
  const refName = String(names.replyRefAuthorName || getReplyRefAuthorName(ref)).trim();
  const replyToName = String(names.replyToAuthorName || getReplyRefReplyToAuthorName(ref)).trim();

  let own = ownContent;
  if (own && refName && !startsWithReplyPrefix(own)) own = `回复 @${refName}：${own}`;

  if (!refContent) return own;

  let referenced = refContent;
  if (!startsWithReplyPrefix(referenced) && replyToName) referenced = `回复 @${replyToName}：${referenced}`;
  if (refName) referenced = `@${refName}：${referenced}`;

  return [own, referenced].filter(Boolean).join(' // ');
}

/**
 * @提及 的用户 id 列表。
 *
 * 上游把提及拆成两半存：正文里是字面的 `@昵称`，id 单独放这个字段。
 * 实测（2026-09-15）：帖子 2098709180717215744 正文含「@莫大韭菜 」，
 * mentions = ["2060836133218029568"]，该 id 查出来的昵称正好是「莫大韭菜」；
 * 正文里同一昵称出现两次时 id 只留一份（服务端已去重）。
 * 没有提及时字段存在且为 null。
 *
 * App 读这个字段有三个别名（getPostVersionMentions：mentions → mention_users
 * → mentionUsers），早期版本还用过对象数组，所以这里同时接受字符串和 {user_id} 形态。
 */
export function getMentions(p: Raw | null | undefined): string[] {
  const raw = pick<unknown>(p, ['mentions', 'mention_users', 'mentionUsers']);
  if (!Array.isArray(raw)) return [];
  const ids: string[] = [];
  for (const item of raw) {
    if (item === null || item === undefined) continue;
    const id = item && typeof item === 'object'
      ? pick<string>(item as Raw, ['user_id', 'userId', 'id', 'creator_id', 'creatorId'])
      : String(item);
    if (id) ids.push(String(id));
  }
  return Array.from(new Set(ids));
}

/** 帖子带付费墙（无论当前用户能否看正文）。App 归一化 isPaywalled 直接取 is_paywalled。 */
export function hasPaywall(p: Raw | null | undefined): boolean {
  return !!(p && (p.is_paywalled ?? p.isPaywalled));
}

/** App 归一化 canViewContent：只有显式 false 才算不可见（字段缺失视为可见）。 */
export function canViewPostContent(p: Raw | null | undefined): boolean {
  return pick(p, ['can_view_content', 'canViewContent']) !== false;
}

/** 对当前用户锁定的付费帖（is_paywalled 且看不了正文）——显示「解锁」门。 */
export function isPaywalled(p: Raw | null | undefined): boolean {
  return hasPaywall(p) && !canViewPostContent(p);
}

// 付费金额：v1=paywall_amount_e，v2=paywall_amount
export function paywallAmountE(p: Raw | null | undefined): number | null {
  const v = pickNum(p, ['paywall_amount_e', 'paywallAmountE', 'paywall_amount', 'paywallAmount']);
  return v ?? null;
}

/**
 * 付费金额（解锁价格）。只返回数字本身：上游字段名里的 `_e` 是「能量」的记法，
 * 不是要显示的货币符号；「解锁」二字由调用方的文案负责，避免拼出「解锁 解锁」。
 */
export function paywallLabel(p: Raw | null | undefined): string {
  const v = paywallAmountE(p);
  return v != null ? String(v) : '';
}

// 阅读数：上游按 viewer 鉴权下发（can_view_read_count=false 时 counters.views 恒为 0，一般仅自己的帖子开放）。
// v1 feed 老接口已被上游下线，没有别的数据源，所以拿不到就不显示。
export function getDisplayViews(p: Raw | null | undefined): number | null {
  if (!p) return null;
  const vs = (p.viewer_state as Raw) || p;
  const stats = getStats(p);
  if (vs.can_view_read_count !== false && typeof stats.views === 'number' && stats.views > 0) return stats.views;
  return null;
}

export interface PostStats {
  likes?: number;
  comments?: number;
  forwards?: number;
  views?: number;
  favorites?: number;
  superLikes?: number;
}

export function getStats(p: Raw | null | undefined): PostStats {
  // 互动接口返回的计数有时直接位于响应顶层，有时位于 counters/stats。
  const c = (pick<Raw>(p, ['counters', 'stats', 'counter_values', 'counterValues']) || p || {}) as Raw;
  return {
    likes: pickNum(c, ['likes', 'like_count', 'likes_count', 'likeCount']),
    // v2 评论/讨论量在 discussions（或直接回复数）；v1 recommend 用 comments
    comments: pickNum(c, ['discussions', 'direct_replies', 'comments', 'comment_count']),
    // v2 转发量在 direct_reposts；v1 用 forwards/shares
    forwards: pickNum(c, ['direct_reposts', 'forwards', 'forward_count', 'shares', 'share_count']),
    views: pickNum(c, ['views', 'views_count', 'view_count']),
    favorites: pickNum(c, ['favorites', 'favorite_count', 'favorites_count', 'favoriteCount']),
    superLikes: pickNum(c, ['super_likes', 'super_likes_count', 'superLikeCount', 'superLikes']),
  };
}

export function getTopics(p: Raw | null | undefined): string[] {
  const names = pick(p, ['topic_names', 'topicNames']);
  if (Array.isArray(names)) return names.filter(Boolean).map(String);
  const ids = pick(p, ['topics', 'topic_ids', 'topicIds']);
  if (Array.isArray(ids)) {
    return ids
      .map((t) => (t && typeof t === 'object' ? pick<string>(t, ['name', 'topic_name', 'title']) : t))
      .filter(Boolean)
      .map(String);
  }
  const one = pick<string>(p, ['topic', 'topic_name']);
  return one ? [String(one)] : [];
}

export function getCreated(p: Raw | null | undefined): string | undefined {
  return pick<string>(p, ['created_at', 'published_at', 'createdAt', 'publishedAt', 'updated_at']);
}

/** 内容自身携带的 IP 属地；不使用作者资料里的当前 IP，避免历史内容被错误回填。 */
export function getIpLocation(p: Raw | null | undefined): string {
  const normalized = unifyPost(p);
  const value = pick<unknown>(normalized, ['ip_location', 'ipLocation'])
    ?? (normalized !== p ? pick<unknown>(p, ['ip_location', 'ipLocation']) : undefined);
  return value == null ? '' : String(value).trim();
}

// 回复指向的父评论 id：V2 只下发 reply_to_post_id，没有父评论昵称字段
// （App 里 replyToUser.nickname 来自 reply_ref/reply_to_nickname，讨论接口并不返回），
// 所以渲染「回复 @xxx」时必须靠这个 id 在本地已取到的节点里反查昵称。
export function getReplyToPostId(p: Raw | null | undefined): string {
  const post = unifyPost(p) || p;
  return pick<string>(post, ['reply_to_post_id', 'replyToPostId']) || '';
}

/** 整条回复子树的大小（counters.discussions），用于「查看全部 N 条回复」。 */
export function getDiscussionCount(p: Raw | null | undefined): number {
  const post = (unifyPost(p) || p) as Raw | null;
  const counters = (post && (post.counters as Raw)) || {};
  for (const src of [counters, post]) {
    if (!src) continue;
    const n = Number(pick(src, ['discussions', 'discussion_count', 'discussionCount']));
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

/**
 * 直接回复数（counters.direct_replies）。递归兜底时用它判断某个回复是否还有下级，
 * 避免对没有下级的节点白跑一次请求。
 */
export function getReplyCount(p: Raw | null | undefined): number {
  const post = (unifyPost(p) || p) as Raw | null;
  const counters = (post && (post.counters as Raw)) || {};
  for (const src of [counters, post]) {
    if (!src) continue;
    for (const key of ['direct_replies', 'directReplies', 'replies', 'reply_count', 'replyCount']) {
      const n = Number(src[key]);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return 0;
}

/** relation_chain[0].author_id：父评论作者 id，昵称回源 /api/v1/users/{id} 时用得上。 */
export function getReplyTargetAuthorId(p: Raw | null | undefined): string {
  const first = getRelationChain(p)[0];
  return first ? String(pick(first, ['author_id', 'authorId', 'user_id', 'userId']) || '') : '';
}

// 当前 viewer 与该帖的互动状态（点赞/收藏/超赞）
export interface ViewerState {
  liked: boolean;
  favorited: boolean;
  superLiked: boolean;
  unlocked: boolean;
}

export function getViewerState(p: Raw | null | undefined): ViewerState {
  const vs = (pick<Raw>(p, ['viewer_state', 'viewerState']) || {}) as Raw;
  const src = Object.keys(vs).length ? vs : (p || {});
  return {
    liked: !!(pick(src, ['liked', 'is_liked', 'isLiked', 'has_liked']) ?? false),
    favorited: !!(pick(src, ['favorited', 'is_favorited', 'isFavorited', 'has_favorited']) ?? false),
    superLiked: !!(pick(src, ['super_liked', 'is_super_liked', 'superLiked']) ?? false),
    unlocked: !!(pick(src, ['unlocked', 'is_unlocked', 'can_view_content']) ?? false),
  };
}

// ---- 引用块 ----
export function getQuotedRef(p: Raw | null | undefined): Raw | null {
  return (pick<Raw>(p, ['quoted_ref', 'quotedRef', 'forward_ref', 'forwardRef', 'quote_ref']) || null) as Raw | null;
}

/** AI 问答分享附件（App 帖子上的 ai_share_attachment → 引用问答卡片）。 */
export function getAiShareAttachment(p: Raw | null | undefined): Raw | null {
  const raw = (pick<Raw>(p, ['ai_share_attachment', 'aiShareAttachment']) || null) as Raw | null;
  if (!raw) return null;
  const shareId = pick<string>(raw, ['share_id', 'shareId']);
  return shareId ? raw : null;
}

export function quotedRefTargetId(qr: Raw | null | undefined): string | undefined {
  // kind=POST 时 id 即帖子 id；评论类用 post_id 指向所属帖子
  return pick<string>(qr, ['post_id', 'postId']) || pick<string>(qr, ['id']);
}

export function quotedRefAuthorId(qr: Raw | null | undefined): string | undefined {
  if (!qr) return undefined;
  return (
    pick<string>(qr, ['author_id', 'authorId', 'user_id', 'userId']) ||
    pick<string>(qr.author as Raw, ['user_id', 'userId', 'author_id', 'authorId']) ||
    pick<string>(qr.user as Raw, ['user_id', 'userId', 'author_id', 'authorId'])
  );
}

export function quotedRefThumbs(qr: Raw | null | undefined): string[] {
  const v = pick(qr, ['thumbnails', 'thumbs', 'image_assets', 'imageAssets', 'images', 'media_urls']);
  if (!v) return [];
  const arr = Array.isArray(v) ? v : [v];
  return arr
    .map((x) => (typeof x === 'string' ? x : pick<string>(x, ['url', 'uri', 'thumbnail_url', 'thumbnailUrl', 'src'])))
    .filter(Boolean)
    .map(String);
}

// ---- 图片 ----
export function getImages(p: Raw | null | undefined): Raw[] {
  const v = pick(p, ['images', 'image_assets', 'imageAssets', 'media_urls', 'mediaUrls', 'medias', 'media']);
  if (!v) return [];
  return Array.isArray(v) ? (v as Raw[]) : [v as Raw];
}

// 服务端偶尔返回 app 开发环境本地域名（.local），公网解析不了。
// 返回 null 让调用方走“无头像/无图”分支，不再发起该网络请求。
export function fixAssetUrl(u: unknown): string | null {
  if (!u || typeof u !== 'string') return null;
  if (u.indexOf('static.002192app.local') !== -1) return null;
  return forceTranscodeHeic(u);
}

/**
 * HEIC/HEIF 原图（iPhone 相册直传没转码）Chromium 系浏览器解不了码——
 * Safari 和 App 都能解，所以表现为“部分人头像空白”。实测 CDN 的 auth_key
 * 只签路径、不签查询串，给 x-oss-process 追加 format,jpg 即可让 CDN 转码输出
 * jpg（2026-09-23 实测追加后返回 image/jpeg）。只处理 heic/heif：
 * gif 动图、带透明的 png 保持原格式。重复调用幂等。
 */
function forceTranscodeHeic(url: string): string {
  if (!/\.(?:heic|heif)(?:\?|$)/i.test(url)) return url;
  try {
    const u = new URL(url);
    const proc = u.searchParams.get('x-oss-process') || 'image';
    if (!/\/format,/i.test(proc)) u.searchParams.set('x-oss-process', `${proc}/format,jpg`);
    return u.toString();
  } catch {
    return url;
  }
}

/** 取原图 URL（灯箱放大、编辑预览用）。列表网格请用 thumbUrl / detailUrl。 */
export function mediaUrl(item: Raw | string | null | undefined): string | null {
  if (typeof item === 'string') return fixAssetUrl(item);
  if (item && typeof item === 'object') {
    return fixAssetUrl(
      pick(item, ['original_url', 'originalUrl', 'url', 'uri', 'access_url', 'accessUrl', 'detail_url', 'detailUrl', 'thumbnail_url', 'thumbnailUrl', 'src']),
    );
  }
  return null;
}

// 上游给每个图片资源同时下发了三档（实测 2026-11-27）：
//   thumbnail_url  x-oss-process=…/resize,w_720/quality,q_75
//   detail_url     x-oss-process=…/resize,w_1200/quality,q_88
//   original_url   不转码
// 信息流一屏 20 张图直出原图是 19.5 MB，缩略图只有它的 ~19%。
//
// 但转码不是无条件更小：OSS 会重新编码，原图本来就窄时反而会变大
// （实测 1320×2868 的图：原图 572 KB，w_1200 转码后 829 KB）。所以按声明
// 宽度卡阈值——窄图直接给原图，别为了“看起来省”反而多下字节。
const THUMB_MIN_WIDTH = 900;
const DETAIL_MIN_WIDTH = 1600;

function pickVariant(
  item: Raw | string | null | undefined,
  keys: string[],
  minWidth: number,
): string | null {
  if (typeof item === 'string') return fixAssetUrl(item);
  if (!item || typeof item !== 'object') return null;
  const url = pick<string>(item, keys);
  if (!url) return null;
  const w = pickNum(item, ['width', 'w']);
  // 宽度未知时照用：列表格子里尺寸本来就小，宁可清晰度略降也不拉原图
  if (w && w < minWidth) return null;
  return fixAssetUrl(url);
}

/** 列表网格用的小图（CDN w_720）。窄图自动退回详情图/原图。 */
export function thumbUrl(item: Raw | string | null | undefined): string | null {
  const url =
    pickVariant(item, ['thumbnail_url', 'thumbnailUrl', 'thumb_url', 'thumbUrl'], THUMB_MIN_WIDTH) ??
    detailUrl(item);
  return url ? preferWebp(url, item) : null;
}

/** 单图卡片 / 帖子详情页用的大图（CDN w_1200）。窄图自动退回原图。 */
export function detailUrl(item: Raw | string | null | undefined): string | null {
  const url = pickVariant(item, ['detail_url', 'detailUrl'], DETAIL_MIN_WIDTH) ?? mediaUrl(item);
  return url ? preferWebp(url, item) : null;
}

// PNG 是唯一还在浪费带宽的格式：JPEG 已经是有损压缩，再转一次只掉画质；
// PNG 转 webp 则是无损 → 有损，收益极大。实测同一张 1920×2560 的截图：
//   w_1200 png  2658 KB  →  w_1200 webp q85  100 KB（31×）
//   原图 png    6929 KB  →  原图 webp q80    156 KB
// 阈值以下的小图不折腾：多一个 URL 变体就多一份 CDN 缓存条目，几十 KB 的图不值。
const WEBP_MIN_BYTES = 300 * 1024;
const WEBP_QUALITY = 85;

/**
 * 把大 PNG 的转码链改成输出 webp。转码仍然由上游 OSS 完成，我们只改参数：
 * auth_key 只签路径，查询串可以自由改写（见 forceTranscodeHeic 的实测）。
 * 只处理 png——接口里 format/mime_type 与 URL 后缀任一对得上即可，宁可漏判不误判。
 */
function preferWebp(url: string, item: Raw | string | null | undefined): string {
  if (!item || typeof item !== 'object') return url;
  const fmt = String(pick(item, ['format', 'mime_type', 'mimeType']) || '').toLowerCase();
  const isPng = fmt.includes('png') || /\.png(\?|$)/i.test(url);
  if (!isPng) return url;
  const size = pickNum(item, ['size_bytes', 'sizeBytes', 'size']);
  if (!size || size < WEBP_MIN_BYTES) return url;
  try {
    const u = new URL(url);
    const proc = u.searchParams.get('x-oss-process') || 'image';
    if (/\/format,/i.test(proc)) return url; // 已经是转码过的，别叠第二遍
    const trimmed = proc.replace(/\/quality,q_\d+/i, '');
    u.searchParams.set('x-oss-process', `${trimmed}/format,webp/quality,q_${WEBP_QUALITY}`);
    return u.toString();
  } catch {
    return url;
  }
}

/**
 * 头像按显示尺寸取图。上游存的是原图，实测有 1 MB 的 PNG 被塞进 36px 的圆圈里。
 * OSS 的 auth_key 只签路径、不签查询串（见 forceTranscodeHeic 的实测记录），
 * 所以可以安全追加 x-oss-process 让 CDN 现转小图；按档取整是为了让同类头像
 * 共用一个 URL，浏览器缓存才有意义。
 * 只对自有域生效：外部头像（如第三方登录给的）不认识的参数通常会被忽略，但没必要赌。
 */
export function avatarUrl(url: string | null | undefined, cssSize: number): string | null {
  const base = fixAssetUrl(url);
  if (!base) return null;
  try {
    const u = new URL(base);
    if (!/(^|\.)xiaxingqiu\.cn$/i.test(u.hostname)) return base;
    const need = Math.ceil((cssSize > 0 ? cssSize : 48) * 2); // 2x 屏
    const w = need <= 96 ? 96 : need <= 192 ? 192 : need <= 384 ? 384 : 512;
    const proc = u.searchParams.get('x-oss-process') || 'image';
    // 已有的转码链（HEIC → jpg、接口自带的 w_512 等）原样保留，只补缩放
    if (!/\/resize,/i.test(proc)) u.searchParams.set('x-oss-process', `${proc}/resize,w_${w},m_lfit`);
    return u.toString();
  } catch {
    return base;
  }
}

/** 图片宽高（PhotoSwipe 需要）；拿不到就给兜底尺寸。 */
export function imageSize(item: Raw): { width: number; height: number } {
  const w = pickNum(item, ['width', 'w']);
  const h = pickNum(item, ['height', 'h']);
  return {
    width: w && w > 0 ? w : 1200,
    height: h && h > 0 ? h : 800,
  };
}

// ---- 用户 ----
export interface UserFields {
  id: string;
  nickname: string;
  avatar: string | null;
  ip: string;
  bio: string;
  /** 创始用户勋章（1.0.10 新增，GET /users/{id} 资料对象上的 founder_badge；App 仅在 === true 时渲染） */
  founderBadge: boolean;
}

export const AVATAR_KEYS = ['avatar', 'avatar_url', 'avatarUrl', 'head_img', 'headimgurl'];

function firstStr(objs: Raw[], keys: string[]): string {
  for (const o of objs) {
    if (!o || typeof o !== 'object') continue;
    for (const k of keys) {
      const v = o[k];
      if (typeof v === 'string' && v.trim()) return v;
      if (typeof v === 'number') return String(v);
    }
  }
  return '';
}

export function userFields(user: Raw | null | undefined, fallbackId = ''): UserFields {
  const founderRaw = pick(user, ['founder_badge', 'founderBadge']);
  return {
    id: String(pick(user, ['user_id', 'userId', 'id', 'uid']) || fallbackId || ''),
    nickname: String(pick(user, ['nickname', 'name', 'nick_name', 'username']) || '用户'),
    avatar: fixAssetUrl(pick(user, AVATAR_KEYS)),
    ip: String(pick(user, ['ip', 'ip_location', 'ipLocation', 'region']) || ''),
    bio: String(pick(user, ['bio', 'signature', 'description', 'intro']) || ''),
    // App 的 FounderBadge 只认严格 === true，这里放宽到常见的真值形态防服务端改类型
    founderBadge: founderRaw === true || founderRaw === 1 || founderRaw === '1' || founderRaw === 'true',
  };
}

// ---- 作者字段（逐条对照 App 的实际下发，不要凭猜测增删）----
// normalizeContentV2Post：post.author = {nickname, avatar, user_id, is_real_name}，另有扁平 author_id
// transformPostSearchItem：item.author_id + item.author.{nickname, avatar}
// transformUserSearchItem：item.user.{user_id, nickname, avatar|avatar_url|avatarUrl}，或扁平同名字段
// transformDiscoveryCreatorItem：item.creator_id|user_id|user.user_id + item.nickname|user.nickname + avatar 系列
// buildReplyQuotedRef / 通知：扁平 author_nickname / sender_nickname / sender_avatar(_url)
// 这些接口的作者信息既有内联对象也有扁平冗余字段，缺一个就会出现「有的列表有名字、有的没有」。
const NESTED_AUTHOR_KEYS = ['author', 'user', 'sender', 'creator', 'owner', 'reply_to_user'];
const NESTED_ID_KEYS = ['user_id', 'userId', 'author_id', 'authorId', 'creator_id', 'creatorId', 'uid', 'id'];
const NESTED_NAME_KEYS = ['nickname', 'nick_name', 'name', 'display_name', 'displayName', 'username'];
const FLAT_ID_KEYS = [
  'author_id', 'authorId', 'user_id', 'userId', 'sender_id', 'senderId',
  'creator_id', 'creatorId', 'owner_id', 'ownerId',
];
const FLAT_NAME_KEYS = ['author_nickname', 'authorNickname', 'sender_nickname', 'senderNickname', 'nickname', 'nick_name'];
const FLAT_AVATAR_KEYS = [
  'author_avatar', 'authorAvatar', 'author_avatar_url', 'authorAvatarUrl',
  'sender_avatar', 'senderAvatar', 'sender_avatar_url', 'senderAvatarUrl',
  ...AVATAR_KEYS,
];

export interface AuthorFields {
  id: string;
  /** 未找到时为空串，由调用方决定占位文案 */
  name: string;
  avatar: string | null;
}

/** 嵌套的作者对象（author/user/sender/creator），按优先级排列。 */
function nestedAuthors(src: Raw): Raw[] {
  const out: Raw[] = [];
  for (const k of NESTED_AUTHOR_KEYS) {
    const v = src[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) out.push(v as Raw);
  }
  return out;
}

/**
 * 从任意帖子/评论/用户列表项里取出作者（昵称/头像/用户 id）。
 *
 * 所有需要渲染作者的组件都必须走这里：先剥掉 {post|comment:{...}} 包装，
 * 再按「内联对象 → 扁平冗余字段」的顺序取值。这样不管接口给的是哪种形态都能显示。
 */
export function authorFields(item: Raw | null | undefined): AuthorFields {
  const src = (unifyPost(item) || (item as Raw)) as Raw | null;
  if (!src || typeof src !== 'object') return { id: '', name: '', avatar: null };

  const nested = nestedAuthors(src);
  // id：内联对象里的 id 最可信；只在条目本身取扁平 author_id 一类，避免误用帖子自身的 id
  const id = firstStr(nested, NESTED_ID_KEYS) || firstStr([src], FLAT_ID_KEYS);
  const name = firstStr(nested, NESTED_NAME_KEYS) || firstStr([src], FLAT_NAME_KEYS);
  const avatar = fixAssetUrl(firstStr(nested, AVATAR_KEYS) || firstStr([src], FLAT_AVATAR_KEYS));
  return { id, name, avatar };
}

/**
 * 从任意形状的列表项里挖出用户（含简介/地区）。
 * 搜索用户、推荐创作者、关注列表都走这里——搜索用户是 {user:{...}}，推荐创作者可能只有 creator_id。
 */
export function extractUser(raw: Raw | null | undefined): UserFields {
  if (!raw || typeof raw !== 'object') return userFields(null);
  const a = authorFields(raw);
  const nested = nestedAuthors(raw);
  const objs = [...nested, raw];
  const f = userFields(raw);
  const nestedUser = nested.length ? userFields(nested[0]) : null;
  f.id = a.id || nestedUser?.id || f.id;
  f.nickname = a.name || nestedUser?.nickname || f.nickname;
  f.avatar = a.avatar || nestedUser?.avatar || f.avatar;
  f.bio = firstStr(objs, ['bio', 'signature', 'description', 'intro']) || f.bio;
  f.ip = firstStr(objs, ['ip', 'ip_location', 'ipLocation', 'region']) || f.ip;
  return f;
}

// ---- 图片提交（发帖/评论/转发）----
// App 的 normalizeImageAssetSubmitList：提交前必须把 media/complete 的响应归一成 canonical 形状
// {original_url, thumbnail_url, detail_url, viewer_url, width, height, size_bytes, format, mime_type}
// 数字字段用 Number() 强制转换（complete 响应里 width/height/size_bytes 可能是字符串，
// 原样提交会被上游 Go 绑定器拒绝：90004 "request body must be valid JSON"）
export function normalizeImageAssetsForSubmit(list: unknown): Raw[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((a) => a && typeof a === 'object')
    .map((a) => {
      const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
      const num = (v: unknown) => {
        const n = Number(v);
        return Number.isFinite(n) && n > 0 ? n : 0;
      };
      return {
        original_url: str(
          pick(a, ['access_url', 'accessUrl', 'original_url', 'originalUrl', 'url', 'uri', 'file_url', 'fileUrl', 'src']),
        ),
        thumbnail_url: str(pick(a, ['thumbnail_url', 'thumbnailUrl', 'thumb_url', 'thumbUrl', 'preview_url', 'previewUrl'])),
        detail_url: str(pick(a, ['detail_url', 'detailUrl', 'detailUri'])),
        viewer_url: str(pick(a, ['viewer_url', 'viewerUrl', 'viewerUri'])),
        width: num(pick(a, ['width'])),
        height: num(pick(a, ['height'])),
        size_bytes: num(pick(a, ['size_bytes', 'sizeBytes'])),
        format: str(a.format),
        mime_type: str(pick(a, ['mime_type', 'mimeType'])),
      };
    })
    .filter((a) => a.original_url);
}

// ---- 展示格式化 ----
/**
 * 按 Unicode 码点计数，与 App 的 countUnicodeCodePoints（Array.from(value).length）一致。
 *
 * 不能用 String.length：那是 UTF-16 单元数，😀 会算成 2，带 ZWJ 的组合表情（👨‍👩‍👧）算成 5，
 * 于是同样一条内容在网页版会比 App 更早触达字数上限，而且 textarea 的 maxLength 也是按
 * UTF-16 单元截断的，会把表情直接切坏。上限一律用这个函数自己判断。
 */
export function countChars(value: unknown): number {
  return Array.from(String(value ?? '')).length;
}

export function fmtNum(n: unknown): string {
  if (n === null || n === undefined || n === '') return '';
  const v = Number(n);
  if (!Number.isFinite(v)) return '';
  if (v >= 10000) return (v / 10000).toFixed(1) + 'w';
  return String(v);
}

type DateInput = string | number | null | undefined;

function parseDateInput(input: DateInput): number | null {
  if (input === null || input === undefined || input === '') return null;
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return null;
    // 兼容部分接口返回 Unix 秒级时间戳。
    const ms = input > 0 && input < 1e12 ? input * 1000 : input;
    return Number.isFinite(ms) ? ms : null;
  }

  const value = String(input).trim();
  if (!value) return null;
  if (/^\d+(?:\.\d+)?$/.test(value)) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return null;
    return numeric > 0 && numeric < 1e12 ? numeric * 1000 : numeric;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function formatDate(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function formatTimeHM(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function formatDateTime(date: Date, withSeconds: boolean): string {
  const time = formatTimeHM(date);
  return `${formatDate(date)} ${time}${withSeconds ? `:${pad2(date.getSeconds())}` : ''}`;
}

/** 详情页使用的完整时间，与 App 的 formatFullDateTime 一致。 */
export function fmtFullDateTime(input: DateInput): string {
  const t = parseDateInput(input);
  return t === null ? '' : formatDateTime(new Date(t), true);
}

/**
 * 列表时间，与 App 的 formatFriendlyListTime 一致：
 * 刚刚（<1 分钟）→ N分钟前（<1 小时）→ N小时前（当天）→ 昨天HH:mm（昨天，
 * 无空格）→ 详细时间（2 天及以上或未来时间：同年 `MM-DD HH:mm`，跨年 `YYYY-MM-DD HH:mm`）。
 * 天数差按自然日（当天 0 点）取整，与 App 的 getDayDiff 相同。
 */
export function fmtTime(input: DateInput): string {
  const t = parseDateInput(input);
  if (t === null) return '';

  const now = new Date();
  const date = new Date(t);
  const diff = now.getTime() - t;
  const min = 60 * 1000;
  if (diff >= 0 && diff < min) return '刚刚';
  if (diff >= 0 && diff < 60 * min) return Math.floor(diff / min) + '分钟前';

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const dayDiff = Math.round((startOfToday - startOfDate) / (24 * min));
  if (dayDiff === 0 && diff >= 0) return Math.floor(diff / (60 * min)) + '小时前';
  if (dayDiff === 1) return '昨天' + formatTimeHM(date);

  const time = formatTimeHM(date);
  return date.getFullYear() === now.getFullYear()
    ? `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${time}`
    : `${formatDate(date)} ${time}`;
}

const AVATAR_COLORS = ['#ff7043', '#4ec0e9', '#f6a821', '#7c8ae0', '#66bb6a', '#ef5350', '#ab47bc', '#26a69a', '#5c6bc0', '#ffa726'];

export function avatarColor(name: unknown): string {
  let h = 0;
  const s = String(name || '');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

export function avatarChar(name: unknown): string {
  return String(name || '').trim().charAt(0) || '虾';
}

// ---- 列表分页解包 ----
// v2 用 {list, next_cursor}；部分接口把 cursor 包在 {cursor:{next_cursor}}。
export function unwrapList(data: Raw | null | undefined): Raw[] {
  if (!data) return [];
  const l = pick(data, ['list', 'items', 'posts']);
  return Array.isArray(l) ? (l as Raw[]) : [];
}

export function unwrapNextCursor(data: Raw | null | undefined): string | null {
  if (!data) return null;
  const direct = pick<string>(data, ['next_cursor', 'nextCursor']);
  if (direct) return direct;
  const cur = pick<Raw>(data, ['cursor']);
  const nested = cur ? pick<string>(cur, ['next_cursor', 'nextCursor']) : undefined;
  return nested || null;
}

export function hasMoreFrom(data: Raw | null | undefined): boolean {
  if (!data) return false;
  const h = pick(data, ['has_more', 'hasMore']);
  if (typeof h === 'boolean') return h;
  return !!unwrapNextCursor(data);
}
