import { QueryClient } from '@tanstack/react-query';
import { ApiError } from './client';
import { resetMetaStores } from './metaStore';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // 与 App 的 useProfileSummaryQuery 一致：60s 内不重复请求
      staleTime: 60_000,
      retry: (failureCount, error) => {
        // 业务错误（code!==0）重试无意义；网络/服务端错误重试 2 次
        if (error instanceof ApiError && error.code > 0) return false;
        return failureCount < 2;
      },
      refetchOnWindowFocus: false,
    },
  },
});

/**
 * 退出登录 / 切换账号时清空客户端状态：react-query 缓存 + metaStore 注册表。
 * 不清的话新账号会看到旧账号的帖子/资料（staleTime 60s 内直接命中旧缓存），
 * 跨账号的投影 membership 还会把评论写到错误上下文。
 */
export function resetClientState(): void {
  queryClient.clear();
  resetMetaStores();
}
