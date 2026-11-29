import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

interface ReadingPaneValue {
  postId: string | null;
  /** 消息跳转带来的目标评论 id，交给面板里的帖子详情定位。 */
  focusCommentId: string | null;
  /** 列表评论按钮的「打开即滚到评论区」请求（URL 参数 reading_comments=1）。 */
  focusComments: boolean;
  open: (postId: string, focusCommentId?: string, opts?: { comments?: boolean }) => void;
  close: () => void;
}

const ReadingPaneContext = createContext<ReadingPaneValue | null>(null);

export function ReadingPaneProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const queryPostId = new URLSearchParams(location.search).get('reading_post');
  const queryFocusId = new URLSearchParams(location.search).get('reading_focus');
  const queryComments = new URLSearchParams(location.search).get('reading_comments') === '1';
  const previousPathRef = useRef(location.pathname);
  const [postId, setPostId] = useState<string | null>(queryPostId);

  useEffect(() => {
    if (queryPostId) {
      setPostId(queryPostId);
    } else if (previousPathRef.current === location.pathname) {
      // 同一路径下通过浏览器后退或关闭按钮移除了参数，关闭阅读栏。
      setPostId(null);
    }
    previousPathRef.current = location.pathname;
  }, [location.pathname, queryPostId]);

  // replace 而非 push：阅读栏是「当前正在看的那条帖子」的独立面板，切帖子不进历史栈。
  // 不然在个人主页连点几条帖子后，主页左上角的返回会一格一格回退帖子详情，而不是回到广场。
  const open = useCallback((nextPostId: string, nextFocusCommentId?: string, opts?: { comments?: boolean }) => {
    const params = new URLSearchParams(location.search);
    params.set('reading_post', nextPostId);
    if (nextFocusCommentId) params.set('reading_focus', nextFocusCommentId);
    else params.delete('reading_focus');
    if (opts?.comments) params.set('reading_comments', '1');
    else params.delete('reading_comments');
    setPostId(nextPostId);
    navigate({ search: `?${params.toString()}` }, { replace: true });
  }, [location.search, navigate]);

  const close = useCallback(() => {
    const params = new URLSearchParams(location.search);
    params.delete('reading_post');
    params.delete('reading_focus');
    params.delete('reading_comments');
    setPostId(null);
    navigate({ search: params.toString() ? `?${params.toString()}` : '' }, { replace: true });
  }, [location.search, navigate]);
  const value = useMemo(
    () => ({ postId, focusCommentId: queryFocusId, focusComments: queryComments, open, close }),
    [close, open, postId, queryFocusId, queryComments],
  );
  return <ReadingPaneContext.Provider value={value}>{children}</ReadingPaneContext.Provider>;
}

export function useReadingPane(): ReadingPaneValue {
  const value = useContext(ReadingPaneContext);
  if (!value) throw new Error('useReadingPane must be used inside ReadingPaneProvider');
  return value;
}
