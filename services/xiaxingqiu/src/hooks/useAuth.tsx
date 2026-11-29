import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { fetchAuthStatus, type LoginMode, type ServerAuthUser } from '../api/client';
import { resetClientState } from '../api/queryClient';
import { setUserScope } from '../api/userStore';

interface AuthValue {
  /** 登录态是否已确定（/auth/status 已返回） */
  ready: boolean;
  loggedIn: boolean;
  me: ServerAuthUser | null;
  /** 当前用户 id（判断是否本人主页、底部「我的」跳转都依赖它） */
  meId: string | null;
  /** 登录方式：phone=手机登录可自动续期；token=粘贴 token 过期只能重新登录 */
  loginMode: LoginMode | null;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthValue>({
  ready: false,
  loggedIn: false,
  me: null,
  meId: null,
  loginMode: null,
  refresh: async () => {},
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [loggedIn, setLoggedIn] = useState(false);
  const [me, setMe] = useState<ServerAuthUser | null>(null);
  const [loginMode, setLoginMode] = useState<LoginMode | null>(null);
  // 上一次成功登录的用户 id：换账号时清 react-query 缓存与 metaStore，防跨账号串号。
  // 只在成功拿到用户时更新——/auth/status 临时失败不应把缓存清掉。
  const lastUserIdRef = useRef<string | null>(null);

  /**
   * 当前用户信息来自 /auth/status（服务端从会话 cookie 里解出来的登录响应快照）。
   *
   * 这里**不要**再去请求任何「当前用户」接口：上游没有 /api/v1/users/me，
   * 它会被 /api/v1/users/{id} 以 id="me" 捕获并返回「用户不存在」。
   * 会话里缺用户快照的情况（例如手动粘贴 token 登录）由服务端在 /auth/status 里懒补齐——
   * 与 App 一致：MyProfileScreen 用的是 useAuthSession().userId，不打「me」接口。
   */
  const refresh = useCallback(async () => {
    try {
      const j = await fetchAuthStatus();
      const nextId = j.user && j.user.id ? String(j.user.id) : null;
      // 切换账号（含退出后换人登录）时清掉上一账号的缓存与 metaStore 注册表。
      if (nextId && lastUserIdRef.current && nextId !== lastUserIdRef.current) {
        resetClientState();
      }
      if (nextId) lastUserIdRef.current = nextId;
      // 内容类本地存储（草稿/搜索历史/最近@表情）按用户分桶（见 userStore）。
      // 必须在 ready 置位前定好桶：App 的 ready 门控保证子组件的本地读写都在其后。
      setUserScope(nextId);
      setLoggedIn(!!j.loggedIn);
      setMe(j.user || null);
      setLoginMode(j.loginMode || null);
    } catch {
      setUserScope(null);
      setLoggedIn(false);
      setMe(null);
      setLoginMode(null);
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const value = useMemo<AuthValue>(
    () => ({ ready, loggedIn, me, meId: (me && me.id) || null, loginMode, refresh }),
    [ready, loggedIn, me, loginMode, refresh],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}
