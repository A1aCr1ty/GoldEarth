// 上游返回的“包装层”元数据缓存：这些字段在 {post:{...}} 外层的 wrapper 上，
// 发评论/转发时必须回传，但不在帖子对象里，所以单独存一份。
// 不放进 react-query 是因为它不属于某个查询的结果，而是跨查询累积的补充信息。
const contextMembership = new Map<string, string>();

export function setContextMembership(postId: string, membershipId: string): void {
  if (postId && membershipId) contextMembership.set(postId, membershipId);
}

export function getContextMembership(postId: string | null | undefined): string | undefined {
  if (!postId) return undefined;
  return contextMembership.get(postId);
}

// 每条评论的 membership / context_membership_id，评论回复与转发时需要
const commentMembership = new Map<string, unknown>();

export function setCommentMembership(commentId: string, membership: unknown): void {
  if (commentId && membership) commentMembership.set(commentId, membership);
}

export function getCommentMembership(commentId: string | null | undefined): unknown {
  if (!commentId) return undefined;
  return commentMembership.get(commentId);
}

/** 从评论 membership wrapper 中取出 App 回复查询需要的 membership id。 */
export function getCommentMembershipId(commentId: string | null | undefined): string | undefined {
  const membership = getCommentMembership(commentId);
  if (typeof membership === 'string' || typeof membership === 'number') return String(membership);
  if (!membership || typeof membership !== 'object') return undefined;
  const value = membership as Record<string, unknown>;
  const id = value.membership_id ?? value.membershipId ?? value.id;
  return id === undefined || id === null ? undefined : String(id);
}

const commentContextMembership = new Map<string, string>();

export function setCommentContextMembership(commentId: string, membershipId: string): void {
  if (commentId && membershipId) commentContextMembership.set(commentId, membershipId);
}

export function getCommentContextMembership(commentId: string | null | undefined): string | undefined {
  if (!commentId) return undefined;
  return commentContextMembership.get(commentId);
}

// 回复对话接口（/discussion/conversation）要的 focus_membership_id 是**投影 membership**：
// 同一条评论在不同讨论里的 membership_id 不同，必须用「列出它的那份讨论列表」里的
// item.membership.membership_id，而不是它自己详情里的 membership（那两个值不一样，
// 传错就会拿到 30021「评论不在该讨论链中」/ 40013）。
const commentBranchMembership = new Map<string, string>();

/** 讨论列表 item.membership.membership_id —— 权威来源，覆盖写入。 */
export function setCommentBranchMembership(commentId: string, membershipId: string): void {
  if (commentId && membershipId) commentBranchMembership.set(commentId, membershipId);
}

/** 详情接口的 navigation_context_membership_id —— 兜底来源，已有值时不覆盖。 */
export function setCommentBranchMembershipIfAbsent(commentId: string, membershipId: string): void {
  if (commentId && membershipId && !commentBranchMembership.has(commentId)) {
    commentBranchMembership.set(commentId, membershipId);
  }
}

export function getCommentBranchMembership(commentId: string | null | undefined): string | undefined {
  if (!commentId) return undefined;
  return commentBranchMembership.get(commentId);
}

// 评论 id → 作者昵称。上游的回复条目只给 reply_to_post_id（没有父评论昵称），
// 所以「昵称 回复 @目标昵称：」里的目标昵称只能靠这张表反查。
// 讨论列表、回复子树、评论详情里见到的每条评论都会登记，覆盖率足够。
const commentAuthorName = new Map<string, string>();

export function setCommentAuthorName(commentId: string, name: string): void {
  if (commentId && name && !commentAuthorName.has(commentId)) commentAuthorName.set(commentId, name);
}

export function getCommentAuthorName(commentId: string | null | undefined): string | undefined {
  if (!commentId) return undefined;
  return commentAuthorName.get(commentId);
}

/**
 * 退出登录 / 切换账号时清空所有注册表。
 * 这些 membership 是账号相关的投影 id，跨账号复用会触发
 * 30021「评论不在该讨论链中」/ 40013，昵称表也会串人。
 */
export function resetMetaStores(): void {
  contextMembership.clear();
  commentMembership.clear();
  commentContextMembership.clear();
  commentBranchMembership.clear();
  commentAuthorName.clear();
}
