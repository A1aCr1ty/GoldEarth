import type { ReactNode } from 'react';
import { isAuthError, isSessionExpiredError, logout } from '../../api/client';
import { useAuth } from '../../hooks/useAuth';
import { Button } from './Button';

export function Spinner({ text = '加载中…' }: { text?: string }) {
  return <div className="loading">{text}</div>;
}

export function Empty({ text = '暂无内容' }: { text?: string }) {
  return <div className="empty">{text}</div>;
}

export function ErrorBox({ message, onRetry, error }: { message: string; onRetry?: () => void; error?: unknown }) {
  const { loginMode, refresh } = useAuth();
  // 只有两种「确定要重新登录」的情形才换按钮：
  //  1) 粘贴 token 的会话没有 refresh_token，过期后续不上（loginMode='token' + 鉴权失败）；
  //  2) 服务端刷新被上游明确拒绝并清了会话（session_expired，连续两次被拒才会打）。
  // 手机登录的普通过期由服务端代理自动续期，临时故障也保留会话——这些都保持「重试」，
  // 不把用户送回登录页。
  const needRelogin = (isAuthError(error) && loginMode === 'token') || isSessionExpiredError(error);
  const expiredHint = isSessionExpiredError(error)
    ? '登录已失效：登录状态已过期'
    : '登录已失效：token 已过期且无法自动续期';
  return (
    <div className="error">
      {needRelogin ? expiredHint : <>加载失败：{message}</>}
      {needRelogin || onRetry ? (
        <>
          <br />
          <Button
            variant="text"
            size="sm"
            onClick={needRelogin ? () => void logout().catch(() => {}).then(refresh) : onRetry}
          >
            {needRelogin ? '重新登录' : '重试'}
          </Button>
        </>
      ) : null}
    </div>
  );
}

export function CenterCard({ children }: { children: ReactNode }) {
  return <div style={{ textAlign: 'center', padding: '48px 16px', color: 'var(--sub)' }}>{children}</div>;
}
