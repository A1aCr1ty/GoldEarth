import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { AppearanceCard } from "@/components/settings/AppearanceCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { tauri } from "@/lib/tauri";
import { open as pickDirectory } from "@tauri-apps/plugin-dialog";
import { FolderOpen, HardDrive } from "lucide-react";
interface StorageInfo { root: string; totalNotes: number; totalCategories: number; }
export default function SettingsPage() {
  const [info, setInfo] = useState<StorageInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [binPath, setBinPath] = useState("");
  const [birthDate, setBirthDate] = useState("");
  const [minimaxApiKey, setMinimaxApiKey] = useState("");
  const [minimaxMusicModel, setMinimaxMusicModel] = useState("MiniMax-M3");
  const [aceStepApiUrl, setAceStepApiUrl] = useState("http://127.0.0.1:8001");
  const [saved, setSaved] = useState(false);
  const [changingStorage, setChangingStorage] = useState(false);
  useEffect(() => {
    tauri.getStorageInfo().then(setInfo).catch((e) => setError(String(e)));
    tauri.getSettings()
      .then((s) => {
        setBinPath(s.agentBinPath ?? "");
        setBirthDate(s.birthDate ?? "");
        setMinimaxApiKey(s.minimaxApiKey ?? "");
        setMinimaxMusicModel(s.minimaxMusicModel ?? "MiniMax-M3");
        setAceStepApiUrl(s.aceStepApiUrl ?? "http://127.0.0.1:8001");
      })
      .catch((e) => setError(String(e)));
  }, []);
  async function handleSaveBinPath() {
    try {
      const s = await tauri.updateSettings({ agentBinPath: binPath.trim() });
      setBinPath(s.agentBinPath ?? "");
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } catch (e) {
      setError(String(e));
    }
  }
  async function handleSaveBirthDate() {
    try {
      const s = await tauri.updateSettings({ birthDate: birthDate.trim() });
      // 后端会校验并规范化（补零、挡掉 2 月 30 号），回填存下来的那份
      setBirthDate(s.birthDate ?? "");
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } catch (e) {
      setError(String(e));
    }
  }
  async function handleSaveMinimax() {
    try {
      const s = await tauri.updateSettings({
        minimaxApiKey: minimaxApiKey.trim(),
        minimaxMusicModel: minimaxMusicModel.trim() || "MiniMax-M3",
        aceStepApiUrl: aceStepApiUrl.trim() || "http://127.0.0.1:8001",
      });
      setMinimaxApiKey(s.minimaxApiKey ?? "");
      setMinimaxMusicModel(s.minimaxMusicModel ?? "MiniMax-M3");
      setAceStepApiUrl(s.aceStepApiUrl ?? "http://127.0.0.1:8001");
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } catch (e) {
      setError(String(e));
    }
  }
  async function handleChangeStorageLocation() {
    if (changingStorage) return;
    setError(null);
    try {
      const selected = await pickDirectory({ directory: true, multiple: false, title: "选择新的本地存储文件夹" });
      if (!selected || Array.isArray(selected)) return;
      if (!window.confirm(`将现有数据复制到：\n${selected}\n\n目标文件夹必须为空。复制完成后应用会自动重启；当前存储目录会保留作备份。`)) return;
      setChangingStorage(true);
      await tauri.changeStorageLocation(selected);
    } catch (e) {
      setError(String(e));
      setChangingStorage(false);
    }
  }
  return (
    <div className="h-full overflow-y-auto p-6">
      <h1 className="mb-4 text-lg font-semibold">设置</h1>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="md:col-span-2">
          <AppearanceCard />
        </div>
        <Card>
          <CardHeader>
            <CardTitle>本地存储</CardTitle>
            <CardDescription>所有数据保存在本机，按需备份。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {error && <p className="text-destructive">{error}</p>}
            {info && (
              <>
                <p><span className="text-muted-foreground">存储根目录：</span><code className="ml-1 rounded bg-muted px-1 py-0.5 text-xs">{info.root}</code></p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => { void tauri.openStorageFolder().catch((e) => setError(String(e))); }}>
                    <FolderOpen className="h-4 w-4" /> 打开文件夹
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => void handleChangeStorageLocation()} disabled={changingStorage}>
                    <HardDrive className="h-4 w-4" /> {changingStorage ? "正在迁移并重启…" : "更改存储位置"}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">更改时会复制笔记、知识库和设置到所选空文件夹，原位置保留为备份。</p>
                <p><span className="text-muted-foreground">分类数：</span><Badge variant="secondary" className="ml-1">{info.totalCategories}</Badge></p>
                <p><span className="text-muted-foreground">笔记数：</span><Badge variant="secondary" className="ml-1">{info.totalNotes}</Badge></p>
              </>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>每日推送</CardTitle>
            <CardDescription>填生日后，首页的运势只显示你本人的星座。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="space-y-1.5">
              <Label htmlFor="birth-date">生日（可选）</Label>
              <Input
                id="birth-date"
                type="date"
                value={birthDate}
                onChange={(e) => setBirthDate(e.target.value)}
                className="max-w-[12rem]"
              />
              <p className="text-xs text-muted-foreground">
                只用来推算星座（月日即可，年份仅用于校验日期是否合法），不会上传到任何地方。
                留空时首页运势会轮播十二星座。
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button size="sm" onClick={handleSaveBirthDate}>保存</Button>
              {saved && <span className="text-xs text-muted-foreground">已保存</span>}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>AI 音乐创作</CardTitle>
            <CardDescription>MiniMax M3 负责写词，ACE-Step 1.5 在本机生成歌曲。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="space-y-1.5">
              <Label htmlFor="minimax-api-key">MiniMax API Key / Token Plan 订阅 Key（自动写词）</Label>
              <Input
                id="minimax-api-key"
                type="password"
                value={minimaxApiKey}
                onChange={(e) => setMinimaxApiKey(e.target.value)}
                placeholder="sk-..."
                autoComplete="off"
              />
              <p className="text-xs text-muted-foreground">
                仅保存在本机。只有歌词留空时才调用 MiniMax；手动填写歌词或创作纯音乐无需配置。视频剪辑使用独立的 MiniMax Code 登录，不读取此 Key。
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="minimax-music-model">MiniMax 写词模型</Label>
              <Input
                id="minimax-music-model"
                value={minimaxMusicModel}
                onChange={(e) => setMinimaxMusicModel(e.target.value)}
                placeholder="MiniMax-M3"
                className="max-w-[20rem]"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ace-step-api-url">ACE-Step 本地服务地址</Label>
              <Input
                id="ace-step-api-url"
                value={aceStepApiUrl}
                onChange={(e) => setAceStepApiUrl(e.target.value)}
                placeholder="http://127.0.0.1:8001"
                className="max-w-[20rem]"
              />
              <p className="text-xs text-muted-foreground">
                运行 <code>services/acestep/start.ps1</code> 后使用默认地址。首次启动会自动下载模型。
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button size="sm" onClick={handleSaveMinimax}>保存</Button>
              {saved && <span className="text-xs text-muted-foreground">已保存</span>}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>外部 Agent 运行时</CardTitle>
            <CardDescription>指定 Agent 命令的实际地址，避免依赖系统 PATH。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="space-y-1.5">
              <Label htmlFor="agent-bin-path">可执行文件地址（可选）</Label>
              <Input
                id="agent-bin-path"
                value={binPath}
                onChange={(e) => setBinPath(e.target.value)}
                placeholder="留空自动发现官方 CLI，或填写完整路径如 C:\\Users\\name\\.kimi-code\\bin\\kimi.exe"
              />
              <p className="text-xs text-muted-foreground">
                可填可执行文件本身（如 <code>kimi.exe</code>、<code>codex.cmd</code>），也可填它所在的目录。留空时 App 会自动发现 Kimi Code 官方安装目录和 PATH，并兼容 npm 生成的 <code>.cmd</code> 启动器。
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button size="sm" onClick={handleSaveBinPath}>保存</Button>
              {saved && <span className="text-xs text-muted-foreground">已保存</span>}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>关于</CardTitle>
            <CardDescription>GoldEarth · 个人事务管理</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm text-muted-foreground">
            <p>前端：React + Vite + TypeScript + Tailwind + shadcn/ui</p>
            <p>后端：Rust + Tauri 2</p>
            <p>笔记格式：Markdown / 纯文本 / 待办</p>
            <p>Agent：可调用本地 CLI（如 Codex）</p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
