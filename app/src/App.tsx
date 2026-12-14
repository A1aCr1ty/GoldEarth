import BilibiliPage from "@/pages/BilibiliPage";
import MacroFinancePage from "@/pages/MacroFinancePage";
import ResearchReportsPage from "@/pages/ResearchReportsPage";
import { HashRouter, Route, Routes, Navigate } from "react-router-dom";
import { AppShell } from "@/components/layout/AppShell";
import CategoriesPage from "@/pages/CategoriesPage";
import NotesPage from "@/pages/NotesPage";
import AgentsPage from "@/pages/AgentsPage";
import SettingsPage from "@/pages/SettingsPage";
import StocksPage from "@/pages/StocksPage";
import StockAccountsPage from "@/pages/StockAccountsPage";
import HomePage from "@/pages/HomePage";
import LibraryPage from "@/pages/LibraryPage";
import ExplorePage from "@/pages/ExplorePage";
import PricePage from "@/pages/PricePage";
import ArchifyPage from "@/pages/ArchifyPage";
import FileSearchPage from "@/pages/FileSearchPage";
import HousingPage from "@/pages/HousingPage";
import TrackerPage from "@/pages/TrackerPage";
import NbaPage from "@/pages/NbaPage";
import RoboticsPage from "@/pages/RoboticsPage";
import MusicPage from "@/pages/MusicPage";
import RecipesPage from "@/pages/RecipesPage";
import WorkoutPage from "@/pages/WorkoutPage";
import CocktailsPage from "@/pages/CocktailsPage";
import XiaxingqiuPage from "@/pages/XiaxingqiuPage";
import VideoStudioPage from "@/pages/VideoStudioPage";
export default function App() {
  return (
    <HashRouter>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<Navigate to="/home" replace />} />
          <Route path="/home" element={<HomePage />} />
          <Route path="/cocktails" element={<CocktailsPage />} />
          <Route path="/recipes" element={<RecipesPage />} />
          <Route path="/workout" element={<WorkoutPage />} />
          <Route path="/bilibili" element={<BilibiliPage />} />
          <Route path="/macro-finance" element={<MacroFinancePage />} />
          <Route path="/research-reports" element={<ResearchReportsPage />} />
          <Route path="/music" element={<MusicPage />} />
          <Route path="/nba" element={<NbaPage />} />
          <Route path="/robotics" element={<RoboticsPage />} />
          <Route path="/categories" element={<CategoriesPage />} />
          <Route path="/notes" element={<NotesPage />} />
          <Route path="/library" element={<LibraryPage />} />
          <Route path="/stocks" element={<StocksPage />} />
          <Route path="/stock-accounts" element={<StockAccountsPage />} />
          <Route path="/explore" element={<ExplorePage />} />
          <Route path="/xiaxingqiu" element={<XiaxingqiuPage />} />
          <Route path="/video-studio" element={<VideoStudioPage />} />
          <Route path="/prices" element={<PricePage />} />
          <Route path="/agents" element={<AgentsPage />} />
          <Route path="/archify" element={<ArchifyPage />} />
          <Route path="/files" element={<FileSearchPage />} />
          <Route path="/housing" element={<HousingPage />} />
          <Route path="/cars" element={<TrackerPage key="cars" domain="cars" />} />
          <Route path="/metals" element={<TrackerPage key="metals" domain="metals" />} />
          <Route path="/settings" element={<SettingsPage />} />
        </Route>
      </Routes>
    </HashRouter>
  );
}
