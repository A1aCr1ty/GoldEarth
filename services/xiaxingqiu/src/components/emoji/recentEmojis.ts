import { localGet, localSet } from '../../api/userStore';
import { ALL_EMOJIS } from './emojis';

/**
 * 最近使用的表情。
 *
 * 与 App 一致（App 的模块初始化 / hydrateRecentEmojis / recordRecentEmoji 三段逻辑）：
 *   - storage key `@comment_emoji_recent`（网页版按用户 id 分桶存，见 userStore）
 *   - 最多存 30 个（RECENT_EMOJI_STORAGE_LIMIT）
 *   - 面板只显示前 8 个（RECENT_EMOJI_DISPLAY_LIMIT）
 *   - 新用的插到最前并去重
 *   - 一条记录都没有时，回落到表情表的前 8 个（getDisplayedRecentEmojis 的行为）
 *
 * 纯本地，不涉及任何接口——表情本身就是纯客户端功能。
 */
const KEY = '@comment_emoji_recent';

/** App 的 RECENT_EMOJI_STORAGE_LIMIT = 30 */
export const RECENT_EMOJI_STORAGE_LIMIT = 30;
/** App 的 RECENT_EMOJI_DISPLAY_LIMIT = 8（面板 8 列，正好一行） */
export const RECENT_EMOJI_DISPLAY_LIMIT = 8;

/**
 * 读本地记录。
 *
 * 会过滤掉不在表情表里的条目：存储可能残留旧版本的表情，或被人手工改过，
 * 直接渲染可能显示成豆腐块。App 的 normalizeRecentEmojis 也做了同样的过滤。
 */
export function loadRecentEmojis(): string[] {
  try {
    const raw = localGet(KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const known = new Set(ALL_EMOJIS);
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      const emoji = typeof item === 'string' ? item : '';
      if (!emoji || seen.has(emoji) || !known.has(emoji)) continue;
      seen.add(emoji);
      out.push(emoji);
      if (out.length >= RECENT_EMOJI_STORAGE_LIMIT) break;
    }
    return out;
  } catch {
    // 隐私模式 / 存储被禁用 / 内容损坏都不该让输入框挂掉
    return [];
  }
}

/** 记一个刚用过的表情（置顶、去重、截断），返回新列表；写入失败也不影响插入。 */
export function recordRecentEmoji(emoji: string): string[] {
  const next = [emoji, ...loadRecentEmojis().filter((e) => e !== emoji)].slice(0, RECENT_EMOJI_STORAGE_LIMIT);
  localSet(KEY, JSON.stringify(next));
  return next;
}

/** 面板「最近使用」那一行要显示的内容；空记录时用表情表前 8 个兜底。 */
export function getDisplayedRecentEmojis(): string[] {
  const recent = loadRecentEmojis();
  const source = recent.length ? recent : ALL_EMOJIS;
  return source.slice(0, RECENT_EMOJI_DISPLAY_LIMIT);
}
