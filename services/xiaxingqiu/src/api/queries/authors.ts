import { useQuery } from '@tanstack/react-query';
import { apiGet } from '../client';
import { EP } from '../endpoints';
import { authorFields } from '../normalize';
import type { Raw } from '../types';

export interface AuthorInfo {
  id: string;
  name: string;
  avatar: string | null;
}

/**
 * 帖子/评论的作者信息。
 *
 * **不是所有列表接口都带完整的作者**：
 *   - v2 feed / 详情 / 用户内容：条目是 {post:{...}}，内部有完整的 author 对象（App 的 normalizeContentV2Post）
 *   - /api/v1/feed/recommend、搜索结果：扁平的 author_id，有的带内联 author、有的只给 id
 *   - 讨论列表：条目是 {item_kind, comment:{...}}
 *   - 通知/回复：只有扁平的 author_nickname / sender_avatar 一类字段
 * 字段名与嵌套形态都在 normalize 的 authorFields 里穷举过了（对照 App 的实际下发），这里只负责
 * 「内联拿不到就按 id 回源 /api/v1/users/{id}」——与 App 的 userApi.getUser + QUERY_KEYS.user.profile 一致。
 * react-query 负责缓存去重：同一作者在多处出现只发一次请求。
 */
export function useAuthor(item: Raw | null | undefined): AuthorInfo {
  const inline = authorFields(item);
  const id = inline.id;

  // 昵称或头像任一缺失就回源补齐
  const needFetch = !!id && (!inline.name || !inline.avatar);

  const q = useQuery({
    queryKey: ['author', id],
    enabled: needFetch,
    staleTime: 10 * 60_000,
    queryFn: () => apiGet<Raw>(EP.user(id)),
  });

  const fetched = q.data ? authorFields(q.data) : null;

  return {
    id,
    name: inline.name || fetched?.name || '用户',
    avatar: inline.avatar || fetched?.avatar || null,
  };
}

/**
 * 按 id 解析作者（虾画像收件箱等只有 target_user_id 的场景）。
 * 与 useAuthor 共用 ['author', id] 缓存键，同一作者多处出现只发一次请求。
 */
export function useAuthorById(id: string | null | undefined): AuthorInfo {
  const q = useQuery({
    queryKey: ['author', id],
    enabled: !!id,
    staleTime: 10 * 60_000,
    retry: false,
    queryFn: () => apiGet<Raw>(EP.user(id as string)),
  });
  const fetched = q.data ? authorFields(q.data) : null;
  return {
    id: id || '',
    name: fetched?.name || '用户',
    avatar: fetched?.avatar || null,
  };
}
