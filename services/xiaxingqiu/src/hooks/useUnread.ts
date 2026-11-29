import { useQuery } from '@tanstack/react-query';
import { apiGet } from '../api/client';
import { EP } from '../api/endpoints';
import type { Raw } from '../api/types';

export interface UnreadBreakdown {
  total: number;
  interaction: number;
  system: number;
  ops: number;
  follow: number;
  energy: number;
}

/** 未读通知数：与 App 一致，走 /api/v1/notifications/unread。返回各分类 + 总数。 */
export function useUnread() {
  return useQuery({
    queryKey: ['notifications', 'unread'],
    queryFn: async () => {
      const d = await apiGet<Raw>(EP.notificationsUnread);
      const num = (k: string) => {
        const v = Number(d?.[k]);
        return Number.isFinite(v) ? v : 0;
      };
      const breakdown: UnreadBreakdown = {
        total: num('total'),
        interaction: num('interaction'),
        system: num('system'),
        ops: num('ops'),
        follow: num('follow'),
        energy: num('energy'),
      };
      return breakdown;
    },
    refetchInterval: 120_000,
    // 保留旧缓存，避免切换页面时角标闪烁归零
    placeholderData: (prev) => prev,
  });
}
