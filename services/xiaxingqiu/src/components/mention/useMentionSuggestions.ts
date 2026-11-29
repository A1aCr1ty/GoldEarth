import { useQuery } from '@tanstack/react-query';
import { apiGet } from '../../api/client';
import { EP } from '../../api/endpoints';
import { extractUser, pick } from '../../api/normalize';
import type { Raw } from '../../api/types';
import { useAuth } from '../../hooks/useAuth';
import { loadRecentMentionIds } from './recentMentions';
import { useMentionUsers } from './useMentionUsers';
import type { MentionUser } from './mentionParser';

/** App 里两处候选列表都用 limit/size = 20。 */
const LIMIT = 20;

export interface MentionSection {
  title: string;
  users: MentionUser[];
}

/**
 * 用户搜索结果 → 候选用户。
 *
 * 实测响应（2026-09-15）：GET /api/v1/search/users?keyword&page&size
 *   data = { list: [{ bio, followed, user: { user_id, nickname, avatar, is_real_name } }],
 *            pagination: { current_page, has_more, page_size, total } }
 * 用户对象嵌在 item.user 里，交给 extractUser 统一解包（它也兼容扁平的推荐创作者形态）。
 */
function toMentionUser(item: Raw): MentionUser | null {
  const u = extractUser(item);
  return u.id && u.nickname ? { id: u.id, name: u.nickname, avatar: u.avatar } : null;
}

function dedupe(users: MentionUser[]): MentionUser[] {
  const seen = new Set<string>();
  const out: MentionUser[] = [];
  for (const u of users) {
    if (!u.id || seen.has(u.id)) continue;
    seen.add(u.id);
    out.push(u);
  }
  return out;
}

/**
 * @提及 的候选用户。
 *
 * **发帖输入框和评论输入框的候选来源不一样，这里按 App 区分**：
 *   - 发帖（`withRecent`）：最近@的人 / 关注 / 搜索结果
 *     —— 对应 App 的 `usePublisherMentionSuggestions` + `buildMentionSections`
 *   - 评论与回复：关注的人 / 搜索结果，**没有**「最近@的人」
 *     —— 对应 App 的 `useCommentMentionSuggestions`，只挂了 followings + search 两个 query；
 *        存储 key 本身也叫 `@publisher_recent_mentions`，是发帖专用的。
 *
 * 关注来自 `userApi.getFollowings({limit:20})`，搜索来自 `publisherApi.searchUsers`
 * （即 `/api/v1/search/users`，page/size 分页），最近的 id 存本地、读时逐个回源补昵称。
 */
export function useMentionSuggestions(
  keyword: string,
  enabled: boolean,
  withRecent: boolean,
): {
  sections: MentionSection[];
  isLoading: boolean;
} {
  const { meId } = useAuth();
  const trimmed = keyword.trim();

  // 最近@的人：只有发帖输入框要，id 存本地、昵称按 id 回源（与作者缓存共用 query key）
  const recentIds = enabled && withRecent ? loadRecentMentionIds() : [];
  const recentUsers = useMentionUsers(recentIds);

  const followings = useQuery({
    queryKey: ['mention', 'followings', meId],
    enabled: enabled && !!meId,
    staleTime: 60_000,
    queryFn: async () => {
      const d = await apiGet<Raw>(EP.userFollowings(meId as string), { limit: LIMIT });
      // 实测 data = { list: [{user_id, nickname, avatar, ...}], cursor: {...} }，是扁平用户对象
      const list = (pick<Raw[]>(d, ['list', 'items', 'followings', 'users']) || []) as Raw[];
      return dedupe(list.map(toMentionUser).filter((u): u is MentionUser => !!u));
    },
  });

  const search = useQuery({
    queryKey: ['mention', 'search', trimmed],
    enabled: enabled && trimmed.length > 0,
    staleTime: 30_000,
    queryFn: async () => {
      const d = await apiGet<Raw>(EP.searchUsers, { keyword: trimmed, page: 1, size: LIMIT });
      const list = (pick<Raw[]>(d, ['list', 'items', 'users']) || []) as Raw[];
      return dedupe(list.map(toMentionUser).filter((u): u is MentionUser => !!u));
    },
  });

  const sections: MentionSection[] = [];
  if (trimmed) {
    // 有关键词时只给搜索结果，避免用户以为候选里没有匹配的人
    if (search.data?.length) sections.push({ title: '搜索结果', users: search.data });
  } else {
    if (recentUsers.length) sections.push({ title: '最近@的人', users: recentUsers });
    // 发帖的那一栏 App 叫「关注」，评论的叫「关注的人」
    if (followings.data?.length) {
      sections.push({ title: withRecent ? '关注' : '关注的人', users: followings.data });
    }
  }

  return { sections, isLoading: search.isFetching || followings.isFetching };
}
