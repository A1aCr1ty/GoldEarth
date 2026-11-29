import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiPost } from '../client';
import { EP } from '../endpoints';
import { getPostId, getPublishMode, getReplyRef, pick, unifyPost } from '../normalize';
import type { Raw } from '../types';

interface ReplyReferenceRequest {
  /** 当前信息流帖子 id，用于把 batch 结果回填到对应卡片。 */
  sourcePostId: string;
  /** 直接父回复 id（relation_chain[0].post_id）。 */
  targetPostId: string;
  /** 与 App batch-get 一致的请求对象。 */
  lookup: Raw;
}

export type ReplyReferenceMap = Record<string, Raw>;

const REFERENCE_BATCH_SIZE = 50;
const EMPTY_REPLY_REFERENCES: ReplyReferenceMap = {};

function nonEmptyString(value: unknown): string {
  return value == null ? '' : String(value).trim();
}

/** 当前信息流卡片所在投影的 membership；仅用于 reference_source，不是 context。 */
function sourceMembershipIdOf(p: Raw): string {
  const membership = pick<Raw>(p, ['membership']);
  return nonEmptyString(
    (membership && pick(membership, ['membership_id', 'membershipId'])) ?? pick(p, ['membership_id', 'membershipId']),
  );
}

/**
 * 信息流的 comment_repost 只有 relation_chain，不含 reply_ref 正文。App 将这些
 * 父回复一次性 POST 到 /batch-get；保持同一粒度可避免每个卡片各发一次详情请求。
 */
function collectReplyReferenceRequests(posts: Raw[]): ReplyReferenceRequest[] {
  const byTarget = new Map<string, ReplyReferenceRequest>();
  const sourceToTarget = new Map<string, string>();

  for (const raw of posts) {
    const post = unifyPost(raw) ?? raw;
    if (getPublishMode(post).trim().toLowerCase() !== 'comment_repost') continue;
    const sourcePostId = nonEmptyString(getPostId(post));
    const targetPostId = nonEmptyString(getPostId(getReplyRef(post)));
    if (!sourcePostId || !targetPostId) continue;

    sourceToTarget.set(sourcePostId, targetPostId);
    if (byTarget.has(targetPostId)) continue;

    const lookup: Raw = { post_id: targetPostId };
    const replyRef = getReplyRef(post);
    // `context_membership_id` 是被引用关系本身的上下文，不是当前卡片的
    // membership。将两者混用会被 batch-get 以 90004 拒绝。
    const contextMembershipId = nonEmptyString(
      pick(replyRef, ['context_membership_id', 'contextMembershipId']),
    );
    const sourceMembershipId = sourceMembershipIdOf(post);
    // relation_chain 的关系项通常只有父帖 id / 作者 id。App 会将“承载这条关系的
    // 当前帖子”作为 reference source 补到 batch-get：没有它时，服务端无法在评论
    // 分支中解析父回复，结果就只有「回复 @xxx」而没有 `//` 后的正文。
    const referenceSourcePostId = nonEmptyString(
      pick(post, ['reference_source_post_id', 'referenceSourcePostId']) ?? sourcePostId,
    );
    const referenceSourceMembershipId = nonEmptyString(
      pick(post, ['reference_source_membership_id', 'referenceSourceMembershipId']) ?? sourceMembershipId,
    );
    // App 的请求体固定包含这三个字段；缺少上下文时传空字符串，而不是把 source
    // membership 误填进 context。这样既符合服务端 schema，也不会切换到错误分支。
    lookup.context_membership_id = contextMembershipId;
    lookup.reference_source_post_id = referenceSourcePostId;
    lookup.reference_source_membership_id = referenceSourceMembershipId;
    byTarget.set(targetPostId, { sourcePostId, targetPostId, lookup });
  }

  // 同一个父回复可以被多张信息流卡片引用：请求一次、结果回填到所有 source。
  const requests = [...byTarget.values()];
  for (const [sourcePostId, targetPostId] of sourceToTarget) {
    const request = byTarget.get(targetPostId);
    if (request && request.sourcePostId !== sourcePostId) {
      requests.push({ ...request, sourcePostId });
    }
  }
  return requests;
}

function batchItems(data: Raw | null | undefined): Raw[] {
  if (Array.isArray(data)) return data as Raw[];
  const items = data?.items ?? data?.list ?? data?.posts;
  return Array.isArray(items) ? items as Raw[] : [];
}

async function fetchReplyReferences(requests: ReplyReferenceRequest[]): Promise<ReplyReferenceMap> {
  const unique = new Map<string, ReplyReferenceRequest>();
  for (const request of requests) unique.set(request.targetPostId, request);
  const lookups = [...unique.values()];
  const returned = await Promise.all(
    Array.from({ length: Math.ceil(lookups.length / REFERENCE_BATCH_SIZE) }, (_, index) => {
      const slice = lookups.slice(index * REFERENCE_BATCH_SIZE, (index + 1) * REFERENCE_BATCH_SIZE);
      return apiPost<Raw>(EP.postBatchGet, { items: slice.map((request) => request.lookup) });
    }),
  );

  const byTargetId = new Map<string, Raw>();
  for (const page of returned) {
    for (const raw of batchItems(page)) {
      const post = unifyPost(raw) ?? raw;
      const id = nonEmptyString(getPostId(post));
      if (id) byTargetId.set(id, post);
    }
  }

  const out: ReplyReferenceMap = {};
  for (const request of requests) {
    const resolved = byTargetId.get(request.targetPostId);
    if (resolved) out[request.sourcePostId] = resolved;
  }
  return out;
}

/**
 * 供信息流 / 搜索 / 个人主页复用的父回复批量解析。接口失败时留空，卡片仍显示
 * 自己的正文，不会让一条不可见的父回复阻塞整个 feed。
 */
export function useReplyReferences(posts: Raw[]): ReplyReferenceMap {
  const requests = useMemo(() => collectReplyReferenceRequests(posts), [posts]);
  const signature = useMemo(
    () => requests.map((request) => [
      request.sourcePostId,
      request.targetPostId,
      request.lookup.context_membership_id ?? '',
      request.lookup.reference_source_post_id ?? '',
      request.lookup.reference_source_membership_id ?? '',
    ].join(':')).sort().join('|'),
    [requests],
  );
  const query = useQuery({
    queryKey: ['reply-reference-batch', signature],
    enabled: requests.length > 0,
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: () => fetchReplyReferences(requests),
  });
  return query.data ?? EMPTY_REPLY_REFERENCES;
}
