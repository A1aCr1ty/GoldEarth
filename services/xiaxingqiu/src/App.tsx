import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/shell/AppShell';
import { CenterCard } from './components/ui/Feedback';
import { useAuth } from './hooks/useAuth';
import { HomePage } from './routes/HomePage';
import { LoginPage } from './routes/LoginPage';

// 路由级代码分割：19 个页面全静态引入会把全部页面打进主包。
// 登录页与首页是进应用的第一跳，保持静态；其余页面按需加载，
// 加载中的占位与 App 内「加载中…」一致，加载失败由 AppShell 的 ErrorBoundary 兜底。
const ComposePage = lazy(() => import('./routes/ComposePage').then((m) => ({ default: m.ComposePage })));
const CommentReplyPage = lazy(() => import('./routes/CommentReplyPage').then((m) => ({ default: m.CommentReplyPage })));
const FollowListPage = lazy(() => import('./routes/FollowListPage').then((m) => ({ default: m.FollowListPage })));
const MePage = lazy(() => import('./routes/MePage').then((m) => ({ default: m.MePage })));
const MessagesPage = lazy(() => import('./routes/MessagesPage').then((m) => ({ default: m.MessagesPage })));
const PostDetailPage = lazy(() => import('./routes/PostDetailPage').then((m) => ({ default: m.PostDetailPage })));
const PostEditHistoryPage = lazy(() => import('./routes/PostEditHistoryPage').then((m) => ({ default: m.PostEditHistoryPage })));
const ProfilePage = lazy(() => import('./routes/ProfilePage').then((m) => ({ default: m.ProfilePage })));
const SearchPage = lazy(() => import('./routes/SearchPage').then((m) => ({ default: m.SearchPage })));
const TopicDetailPage = lazy(() => import('./routes/TopicsPage').then((m) => ({ default: m.TopicDetailPage })));
const LabelsPage = lazy(() => import('./routes/LabelsPage').then((m) => ({ default: m.LabelsPage })));
const LabelCollectionPage = lazy(() => import('./routes/LabelsPage').then((m) => ({ default: m.LabelCollectionPage })));
const SettingsPage = lazy(() => import('./routes/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const BlacklistPage = lazy(() => import('./routes/BlacklistPage').then((m) => ({ default: m.BlacklistPage })));
const EnergyTransactionsPage = lazy(() => import('./routes/EnergyTransactionsPage').then((m) => ({ default: m.EnergyTransactionsPage })));
const ProfileContentSearchPage = lazy(() => import('./routes/ProfileContentSearchPage').then((m) => ({ default: m.ProfileContentSearchPage })));
const PortraitPage = lazy(() => import('./routes/PortraitPage').then((m) => ({ default: m.PortraitPage })));
const AiSharePage = lazy(() => import('./routes/AiSharePage').then((m) => ({ default: m.AiSharePage })));

export function App() {
  const { ready, loggedIn } = useAuth();

  if (!ready) return <CenterCard>加载中…</CenterCard>;
  if (!loggedIn) {
    return (
      <Routes>
        <Route path="*" element={<LoginPage />} />
      </Routes>
    );
  }

  const pending = <CenterCard>加载中…</CenterCard>;

  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route path="/" element={<HomePage />} />
        <Route path="/search" element={<Suspense fallback={pending}><SearchPage /></Suspense>} />
        <Route path="/topics" element={<Suspense fallback={pending}><LabelsPage /></Suspense>} />
        <Route path="/topics/:id" element={<Suspense fallback={pending}><TopicDetailPage /></Suspense>} />
        {/* 1.0.11 起话题中心 = LabelTopicHub（App 的 TopicHubScreen 按 labelCollectionsEnabled 切新版），
            /topics 就是新版话题中心；/labels 根路径仅作旧链接跳转，主题集合仍在 /labels/:kind/:id */}
        <Route path="/labels" element={<Navigate to="/topics" replace />} />
        <Route path="/labels/:kind/:id" element={<Suspense fallback={pending}><LabelCollectionPage /></Suspense>} />
        <Route path="/messages" element={<Suspense fallback={pending}><MessagesPage /></Suspense>} />
        <Route path="/me" element={<Suspense fallback={pending}><MePage /></Suspense>} />
        <Route path="/settings" element={<Suspense fallback={pending}><SettingsPage /></Suspense>} />
        <Route path="/settings/blacklist" element={<Suspense fallback={pending}><BlacklistPage /></Suspense>} />
        <Route path="/energy/transactions" element={<Suspense fallback={pending}><EnergyTransactionsPage /></Suspense>} />
        <Route path="/compose" element={<Suspense fallback={pending}><ComposePage /></Suspense>} />
        <Route path="/p/:id/replies/:commentId" element={<Suspense fallback={pending}><CommentReplyPage /></Suspense>} />
        <Route path="/p/:id/history" element={<Suspense fallback={pending}><PostEditHistoryPage /></Suspense>} />
        <Route path="/p/:id" element={<Suspense fallback={pending}><PostDetailPage /></Suspense>} />
        <Route path="/u/:id/search" element={<Suspense fallback={pending}><ProfileContentSearchPage /></Suspense>} />
        <Route path="/u/:id/portrait" element={<Suspense fallback={pending}><PortraitPage /></Suspense>} />
        <Route path="/share/:id" element={<Suspense fallback={pending}><AiSharePage /></Suspense>} />
        <Route path="/u/:id" element={<Suspense fallback={pending}><ProfilePage /></Suspense>} />
        <Route path="/u/:id/:kind" element={<Suspense fallback={pending}><FollowListPage /></Suspense>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
