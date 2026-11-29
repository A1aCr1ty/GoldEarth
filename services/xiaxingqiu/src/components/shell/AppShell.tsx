import type { CSSProperties } from 'react';
import { useSyncExternalStore } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { getHomeTabState, homeTabSearch, subscribeHomeTab } from '../../api/homeTabStore';
import { useUnread } from '../../hooks/useUnread';
import { Icon, type IconName } from '../ui/Icon';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { AiPanel } from '../ai/AiPanel';
import { AiPanelProvider, useAiPanel } from '../ai/AiPanelContext';
import { SquareRefreshProvider } from '../../hooks/useSquareRefresh';
import { useLayoutSettings } from '../../hooks/useLayoutSettings';
import { ReadingPane } from './ReadingPane';
import { ReadingPaneProvider, useReadingPane } from './ReadingPaneContext';
import { ReadAloudPlayer } from '../speech/ReadAloudPlayer';
import { ReadAloudProvider } from '../speech/ReadAloudContext';

const NAV: { to: string; icon: IconName; label: string; end?: boolean }[] = [
  { to: '/', icon: 'home', label: '首页', end: true },
  { to: '/topics', icon: 'topic', label: '话题' },
  { to: '/messages', icon: 'bell', label: '消息' },
  { to: '/me', icon: 'user', label: '我的' },
  { to: '/settings', icon: 'settings', label: '设置' },
];

/**
 * 应用外壳：< 768px 用底部 Tab，>= 768px 用左侧导航栏（纯 CSS 切换，同一套 DOM）。
 */
export function AppShell() {
  return (
    <AiPanelProvider>
      <SquareRefreshProvider>
        <ReadingPaneProvider>
          <ReadAloudProvider>
            <AppShellContent />
          </ReadAloudProvider>
        </ReadingPaneProvider>
      </SquareRefreshProvider>
    </AiPanelProvider>
  );
}

function AppShellContent() {
  const navigate = useNavigate();
  const unread = useUnread().data?.total ?? 0;
  const ai = useAiPanel();
  const layout = useLayoutSettings();
  const split = layout.readingMode === 'split';
  const readingPane = useReadingPane();
  const activeSplit = split && Boolean(readingPane.postId);

  const itemCls = (isActive: boolean) => `nav-item${isActive ? ' active' : ''}`;

  // 「首页」回到上次所在的 tab（关注/推荐/广场），与 App 一致；首次进入默认关注。
  const homeTab = useSyncExternalStore(subscribeHomeTab, getHomeTabState, getHomeTabState);
  const homeTo = `/${homeTabSearch(homeTab)}`;

  return (
    <div className={`app-shell ${ai.isOpen ? 'ai-shell-open' : 'ai-shell-closed'}${layout.navLayout === 'collapsed' ? ' nav-collapsed' : ''}${activeSplit ? ' reading-split' : ''}`}>
        <nav className="side-nav">
          <div className="brand" title="虾星球">虾星球</div>
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to === '/' ? homeTo : n.to} end={n.end} title={n.label} className={({ isActive }) => itemCls(isActive)}>
              {n.to === '/messages' ? (
                <span className="nav-icon-wrap">
                  <Icon name={n.icon} size={20} />
                  {unread > 0 ? <i className="nav-badge" /> : null}
                </span>
              ) : (
                <Icon name={n.icon} size={20} />
              )}
              <span>{n.label}</span>
            </NavLink>
          ))}
          <button className="nav-item publish" title="发布" onClick={() => navigate('/compose')} style={{ marginTop: 'auto' }}>
            <Icon name="plus" size={20} />
            <span>发布</span>
          </button>
        </nav>

        <main className="app-body">
          <div
            className={`app-frame${ai.isOpen ? ' ai-open' : ' ai-closed'}${activeSplit ? ' reading-split-frame' : ''}`}
            style={activeSplit ? {
              '--reading-left': `${layout.splitRatio}fr`,
              '--reading-right': `${100 - layout.splitRatio}fr`,
            } as CSSProperties : undefined}
          >
            <div className="app-main-column"><ErrorBoundary><Outlet /></ErrorBoundary></div>
            {activeSplit ? <ReadingPane /> : null}
            <AiPanel />
          </div>
        </main>

        <nav className="bottom-nav">
          <NavLink to={homeTo} end className={({ isActive }) => itemCls(isActive)}>
            <Icon name="home" size={22} />
            <span>首页</span>
          </NavLink>
          <NavLink to="/topics" className={({ isActive }) => itemCls(isActive)}>
            <Icon name="topic" size={22} />
            <span>话题</span>
          </NavLink>
          <button className="nav-item publish" onClick={() => navigate('/compose')} aria-label="发布">
            <span className="nav-publish">
              <Icon name="plus" size={18} />
            </span>
          </button>
          <NavLink to="/messages" className={({ isActive }) => itemCls(isActive)}>
            <span className="nav-icon-wrap">
              <Icon name="bell" size={22} />
              {unread > 0 ? <i className="nav-badge" /> : null}
            </span>
            <span>消息</span>
          </NavLink>
          <NavLink to="/me" className={({ isActive }) => itemCls(isActive)}>
            <Icon name="user" size={22} />
            <span>我的</span>
          </NavLink>
        </nav>
        <ReadAloudPlayer />
    </div>
  );
}
