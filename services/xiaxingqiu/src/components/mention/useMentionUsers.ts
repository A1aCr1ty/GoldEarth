import { useQueries } from '@tanstack/react-query';
import { apiGet } from '../../api/client';
import { EP } from '../../api/endpoints';
import { authorFields } from '../../api/normalize';
import type { Raw } from '../../api/types';
import type { MentionUser } from './mentionParser';

/** 昵称缓存有效期，与 useAuthor 保持一致。 */
const STALE = 10 * 60_000;

/**
 * 把 mentions 里的用户 id 解析成昵称。
 *
 * 上游只给 id 数组（实测 post.mentions = ["2060836133218029568"]），昵称必须回源
 * /api/v1/users/{id}——App 的「最近@的人」也是这么做的（userApi.getUser 逐个补）。
 *
 * queryKey 特意用 ['author', id]，和 useAuthor 共用同一份缓存：同一个人在这里解析昵称、
 * 在作者头像那边解析昵称，只会发一次请求。react-query 的 useQueries 负责并发与去重。
 */
export function useMentionUsers(ids: readonly string[]): MentionUser[] {
  const unique = Array.from(new Set(ids.filter(Boolean)));

  const results = useQueries({
    queries: unique.map((id) => ({
      queryKey: ['author', id],
      queryFn: () => apiGet<Raw>(EP.user(id)),
      staleTime: STALE,
    })),
  });

  // 只保留解析出昵称的：拿不到昵称就没法在正文里对齐，宁可不渲染成提及（与 App 一致）
  const users: MentionUser[] = [];
  for (let i = 0; i < unique.length; i += 1) {
    const data = results[i]?.data;
    const name = data ? authorFields(data).name : '';
    if (name) users.push({ id: unique[i], name });
  }
  return users;
}
