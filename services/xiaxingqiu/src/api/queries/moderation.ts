import { useMutation, useQueryClient } from '@tanstack/react-query';
import { apiPost } from '../client';
import { EP } from '../endpoints';

export const REPORT_REASONS = [
  { value: '1', label: '垃圾广告' },
  { value: '2', label: '违法违规' },
  { value: '3', label: '色情低俗' },
  { value: '4', label: '人身攻击' },
  { value: '5', label: '侵犯权益' },
  { value: '6', label: '其他' },
] as const;

export interface ReportPayload {
  /** App 的 buildReportPayload target_type 枚举：post / comment / circle */
  targetType: 'post' | 'comment';
  targetId: string;
  reasonType: string;
  description: string;
}

// App 的 buildReportPayload 显式把入参转成 snake_case 再发送，screenshots 恒为空数组
export function useReport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ targetType, targetId, reasonType, description }: ReportPayload) =>
      apiPost(EP.reports, {
        target_type: targetType,
        target_id: targetId,
        reason_type: reasonType,
        description,
        screenshots: [],
      }),
    onSuccess: (_data, variables) => {
      if (variables.targetType === 'post') {
        void qc.invalidateQueries({ queryKey: ['post', variables.targetId] });
      }
    },
  });
}
