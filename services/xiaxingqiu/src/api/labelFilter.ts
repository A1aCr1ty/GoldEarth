import type { Raw } from './types';

/**
 * 1.0.11 主题筛选（label_topic）契约，对应 App 的 labelTopicParams / checkedFilterMeta /
 * filterNextCursor（反汇编 #15641/#15642/#15643，实测 2026-11-02）：
 *
 * - 请求：筛选激活时游标走 `filter_cursor`（不是 `cursor`），实测推荐流只发 page 翻页会
 *   400「invalid label topic/filter cursor」，必须用响应里的游标续页。
 * - 响应：`filter_meta = {topic, index_revision, refresh_required, scan_limited, applied_by}`
 *   回显当前筛选；`refresh_required` 或 topic 对不上要提示刷新（服务端索引更新后旧游标
 *   会 409 LABEL_FILTER_REFRESH_REQUIRED）。
 */

/** App 的 labelTopicParams：无筛选返回 {}，有筛选返回 {label_topic, filter_cursor}。 */
export function labelTopicParams(
  labelTopic: string,
  cursor?: string | null,
): Record<string, unknown> {
  if (!labelTopic) return {};
  return { label_topic: labelTopic, ...(cursor ? { filter_cursor: cursor } : {}) };
}

/**
 * App 的 checkedFilterMeta：筛选时校验 filter_meta 回显。
 * topic 对不上 / index_revision 缺失 →「主题筛选响应不一致，请刷新」；
 * refresh_required →「主题索引已更新，请刷新」。无筛选直接放行。
 */
export function checkedFilterMeta(data: Raw | null | undefined, labelTopic: string): void {
  if (!labelTopic) return;
  const meta = (data?.filter_meta ?? null) as Raw | null;
  const topic = meta == null ? undefined : (meta.topic as unknown);
  const revision = meta == null ? undefined : (meta.index_revision as unknown);
  if (topic !== labelTopic || typeof revision !== 'string' || !revision) {
    throw new Error('主题筛选响应不一致，请刷新');
  }
  if (meta && meta.refresh_required) {
    throw new Error('主题索引已更新，请刷新');
  }
}

/**
 * App 的 filterNextCursor：筛选时的续页游标 = pagination.filter_cursor ?? next_cursor，
 * 非空且非字符串报「主题分页游标无效」。无筛选时返回 null（调用方走普通游标）。
 */
export function filterNextCursor(data: Raw | null | undefined, labelTopic: string): string | null {
  if (!labelTopic) return null;
  const pagination = (data?.pagination ?? null) as Raw | null;
  const raw =
    (pagination ? (pagination.filter_cursor as unknown) : undefined) ??
    (data?.next_cursor as unknown) ??
    (data?.nextCursor as unknown) ??
    null;
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string') throw new Error('主题分页游标无效');
  return raw;
}
