import { useSyncExternalStore } from 'react';

/**
 * 浏览模式（App 1.0.11 的 Ostrich 内容筛选）。
 * 与 App 的 localStorage key 保持一致，四个模式的说明文案取自 App 的设置页原文。
 */
export type BrowseMode = 'all' | 'exclude-investment' | 'investment-only' | 'investment-value';

export interface BrowseModeOption {
  key: BrowseMode;
  label: string;
  description: string;
}

export const BROWSE_MODES: BrowseModeOption[] = [
  { key: 'all', label: '默认', description: '按原有规则浏览社区内容' },
  {
    key: 'exclude-investment',
    label: '不看投资',
    description: '隐藏投资内容及相关互动，暂不展示尚未完成识别的帖子',
  },
  { key: 'investment-only', label: '专注投资', description: '只看投资内容及相关互动' },
  { key: 'investment-value', label: '专注价值', description: '只看获得推荐资格的投资主帖和回复' },
];

const STORAGE_KEY = 'xia.ostrich-mode.v1';
const VALID = new Set<BrowseMode>(BROWSE_MODES.map((m) => m.key));

function read(): BrowseMode {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw && VALID.has(raw as BrowseMode)) return raw as BrowseMode;
  } catch {
    // localStorage 不可用（隐私模式等）：按默认模式处理
  }
  return 'all';
}

let mode: BrowseMode = read();
const listeners = new Set<() => void>();

export function getBrowseMode(): BrowseMode {
  return mode;
}

export function setBrowseMode(next: BrowseMode): void {
  if (mode === next || !VALID.has(next)) return;
  mode = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // 存储不可用时仅本次会话内生效
  }
  for (const listener of listeners) listener();
}

export function subscribeBrowseMode(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 组件里订阅浏览模式变化：切换设置后信息流会重新请求。 */
export function useBrowseMode(): BrowseMode {
  return useSyncExternalStore(subscribeBrowseMode, getBrowseMode, getBrowseMode);
}

/**
 * 与 App 的 routeOstrichRequest 一致：把浏览模式翻译成信息流筛选参数。
 * App 会先删掉这三个参数再按模式重新赋值，所以这里只返回该模式应有的参数，
 * 未设置的模式不返回对应字段（不会被误当成 false）。
 */
export function browseModeParams(current: BrowseMode = mode): Record<string, unknown> {
  switch (current) {
    case 'exclude-investment':
      return { exclude_label_topic: 'investment' };
    case 'investment-only':
      return { include_label_topic: 'investment' };
    case 'investment-value':
      return { include_label_topic: 'investment', label_recommended_only: true };
    default:
      return {};
  }
}

export function browseModeLabel(current: BrowseMode = mode): string {
  return BROWSE_MODES.find((m) => m.key === current)?.label ?? '默认';
}
