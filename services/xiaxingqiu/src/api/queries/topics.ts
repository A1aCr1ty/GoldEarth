import { apiGet } from '../client';
import { EP } from '../endpoints';
import type { Raw } from '../types';

export interface TopicHit {
  /** 已存在的话题：用 id 提交 */
  id?: string;
  /** 新话题：提交时用 NAME 字符串（上游 __create 机制） */
  name: string;
}

/** 话题搜索：参数名必须是 keyword（q/query 会返回 90004）。 */
function toTopicHits(d: Raw | null): TopicHit[] {
  const raw = ((d?.list || d?.items || (Array.isArray(d) ? d : [])) as Raw[]) || [];
  return raw
    .map((t) => {
      const name = String(t?.name ?? t?.topic_name ?? t?.title ?? '');
      const id = t?.topic_id ?? t?.topicId ?? t?.id;
      return name ? { name, id: id != null ? String(id) : undefined } : null;
    })
    .filter(Boolean) as TopicHit[];
}

/**
 * 发帖器话题联想：App 的 publisherApi.searchTopics → /api/v1/topics/search，只带 keyword。
 * 返回是全量话题对象（name/post_count…），无分页。
 */
export async function searchTopics(keyword: string): Promise<TopicHit[]> {
  const d = await apiGet<Raw>(EP.topicSearch, { keyword });
  return toTopicHits(d);
}

/**
 * 模糊话题搜索：App 搜索页话题 tab 用的 /api/v1/search/topics（keyword/page/size），
 * 返回 topic_name/heat_score + 分页。web 的话题名→id 解析（resolveTopicId）也走它。
 */
export async function searchTopicsFuzzy(keyword: string, limit = 20): Promise<TopicHit[]> {
  const d = await apiGet<Raw>(EP.searchTopics, { keyword, page: 1, size: limit });
  return toTopicHits(d);
}

/** 话题详情：/api/v1/topics/{id}。 */
export function topicIdOf(t: Raw): string {
  return String(t?.topic_id ?? t?.topicId ?? t?.id ?? '');
}

export function topicNameOf(t: Raw): string {
  return String(t?.name ?? t?.topic_name ?? t?.topicName ?? t?.title ?? '');
}

/**
 * 把 URL 里的 key 解析成话题 id。
 * 话题帖子流接口要的是 topic id（/api/v2/feed/topic/{id}），但链接里可能带的是话题名，
 * 所以名字要先经话题搜索换成 id。
 */
export async function resolveTopicId(key: string): Promise<{ id: string; topic: Raw | null }> {
  const k = key.trim();
  if (!k) return { id: '', topic: null };

  // 纯数字视为 id，直接取详情
  if (/^\d+$/.test(k)) {
    try {
      const t = await apiGet<Raw>(EP.topic(k));
      return { id: topicIdOf(t) || k, topic: t };
    } catch {
      return { id: k, topic: null };
    }
  }

  // 名字：先用 name 直接试详情接口（上游部分版本支持按名查）。
  // EP.topic 内部已 encodeURIComponent，这里不能再包一层（否则中文名双编码必 404）。
  try {
    const t = await apiGet<Raw>(EP.topic(k));
    const id = topicIdOf(t);
    if (id) return { id, topic: t };
  } catch {
    /* 落到搜索 */
  }

  // 再走话题搜索，**只接受同名命中**。不能退回 hits[0]：搜索对任意关键词都会返回
  // 相关话题，实测 /topics/不存在的话题xyz123 会命中「莫大不忘初心」这种无关话题，
  // 话题名与内容对不上比显示「不存在」更糟。
  try {
    const hits = await searchTopicsFuzzy(k, 20);
    const exact = hits.find((h) => h.name === k);
    if (exact?.id) {
      let topic: Raw | null = null;
      try {
        topic = await apiGet<Raw>(EP.topic(exact.id));
      } catch {
        /* 详情失败不影响取 id */
      }
      return { id: exact.id, topic };
    }
  } catch {
    /* 忽略 */
  }
  return { id: '', topic: null };
}

/** 话题榜单 / 最近话题（话题中心用）。 */
export async function fetchTopicRankings(): Promise<Raw[]> {
  const d = await apiGet<Raw>(EP.topicRankings);
  return ((d?.list || d?.items || (Array.isArray(d) ? d : [])) as Raw[]) || [];
}

export async function fetchRecentTopics(): Promise<Raw[]> {
  const d = await apiGet<Raw>(EP.topicRecent);
  return ((d?.list || d?.items || (Array.isArray(d) ? d : [])) as Raw[]) || [];
}
