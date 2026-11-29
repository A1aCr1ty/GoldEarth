import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { BlacklistManager } from '../components/settings/BlacklistManager';
import { Icon } from '../components/ui/Icon';
import { BROWSE_MODES, setBrowseMode, useBrowseMode, type BrowseMode } from '../api/browseMode';
import { useTheme } from '../hooks/useTheme';
import { SQUARE_REFRESH_OPTIONS, useSquareRefreshSetting } from '../hooks/useSquareRefresh';
import { useLayoutSettings, type NavLayout, type ReadingMode, type SplitRatio } from '../hooks/useLayoutSettings';

export function SettingsPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { theme, toggleTheme } = useTheme();
  const { seconds, setSeconds } = useSquareRefreshSetting();
  const { navLayout, readingMode, splitRatio, setNavLayout, setReadingMode, setSplitRatio } = useLayoutSettings();
  const browseMode = useBrowseMode();
  const activeBrowseMode = BROWSE_MODES.find((m) => m.key === browseMode) ?? BROWSE_MODES[0];

  return (
    <div className="content-col settings-page">
      <header className="topbar">
        <button className="back" onClick={() => navigate(-1)} aria-label="返回">
          <Icon name="back" size={20} />
        </button>
        <span className="title">设置</span>
      </header>

      <section className="settings-section">
        <div className="settings-section-title">外观</div>
        <button className="settings-row" onClick={toggleTheme}>
          <span className="settings-row-icon"><Icon name={theme === 'dark' ? 'sun' : 'moon'} size={20} /></span>
          <span className="settings-row-main">
            <strong>{theme === 'dark' ? '浅色模式' : '深色模式'}</strong>
            <small>当前使用{theme === 'dark' ? '深色' : '浅色'}主题</small>
          </span>
          <span className={`theme-switch ${theme === 'dark' ? 'on' : ''}`} aria-hidden="true"><i /></span>
        </button>
      </section>

      <section className="settings-section">
        <div className="settings-section-title">布局</div>
        <div className="settings-card settings-layout-card">
          <div className="settings-layout-row">
            <div className="settings-refresh-main">
              <strong>导航栏布局</strong>
              <p>桌面端可将左侧导航收起为图标，给内容留出更多空间。</p>
            </div>
            <select
              className="settings-select"
              aria-label="导航栏布局"
              value={navLayout}
              onChange={(event) => setNavLayout(event.target.value as NavLayout)}
            >
              <option value="expanded">展开导航</option>
              <option value="collapsed">仅显示图标</option>
            </select>
          </div>

          <div className="settings-layout-row">
            <div className="settings-refresh-main">
              <strong>阅读方式</strong>
              <p>双栏模式下，点击帖子会在右侧打开详情，窄屏会自动使用抽屉。</p>
            </div>
            <select
              className="settings-select"
              aria-label="阅读方式"
              value={readingMode}
              onChange={(event) => setReadingMode(event.target.value as ReadingMode)}
            >
              <option value="navigate">单栏跳转</option>
              <option value="split">双栏阅读</option>
            </select>
          </div>

          {readingMode === 'split' ? (
            <div className="settings-layout-row">
              <div className="settings-refresh-main">
                <strong>双栏比例</strong>
                <p>左侧为信息流，右侧为帖子详情。</p>
              </div>
              <select
                className="settings-select"
                aria-label="双栏比例"
                value={splitRatio}
                onChange={(event) => setSplitRatio(Number(event.target.value) as SplitRatio)}
              >
                <option value={40}>40 : 60</option>
                <option value={50}>50 : 50</option>
                <option value={60}>60 : 40</option>
              </select>
            </div>
          ) : null}
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-title">通用</div>
        <div className="settings-card settings-refresh-card">
          <div className="settings-refresh-main">
            <strong>浏览模式</strong>
            <p>{activeBrowseMode.description}</p>
          </div>
          <select
            className="settings-select"
            aria-label="浏览模式"
            value={browseMode}
            onChange={(event) => {
              const next = event.target.value as BrowseMode;
              setBrowseMode(next);
              // 浏览模式直接改变信息流筛选参数，切换后让已缓存的信息流重新请求
              void qc.invalidateQueries({ queryKey: ['feed'] });
            }}
          >
            {BROWSE_MODES.map((option) => (
              <option key={option.key} value={option.key}>{option.label}</option>
            ))}
          </select>
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-title">信息流</div>
        <div className="settings-card settings-refresh-card">
          <div className="settings-refresh-main">
            <strong>广场更新检测</strong>
            <p>仅停留在广场页面时检测「实时」流的新帖子；无论当前在哪个广场 tab，点击提示都会回到实时查看。默认不检测。</p>
          </div>
          <select
            className="settings-select"
            aria-label="广场更新检测间隔"
            value={seconds}
            onChange={(event) => setSeconds(Number(event.target.value))}
          >
            {SQUARE_REFRESH_OPTIONS.map((option) => (
              <option key={option.seconds} value={option.seconds}>{option.label}</option>
            ))}
          </select>
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-title">隐私与安全</div>
        <div className="settings-card">
          <div className="settings-card-head">
            <div>
              <h2>黑名单管理</h2>
              <p>被拉黑的作者不会继续出现在你的信息流中。</p>
            </div>
            <Icon name="block" size={20} />
          </div>
          <BlacklistManager preview />
        </div>
      </section>
    </div>
  );
}
