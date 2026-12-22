import { FieldInput } from "@/components/ui/fields";
import { useEffect, useState } from "react";
import { CloudDownload, Loader2, LogOut, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ledgerSync, mapLedgerPositions, mapLedgerTransactions, type LedgerAccountGroups, type LedgerStatus } from "@/lib/ledgerSync";
import { loadAutoSyncConfig, saveAutoSyncConfig, saveLedgerLink } from "@/lib/ledgerAutoSync";
import type { AccountTransaction, Position } from "@/lib/stockAccountImport";

const STOCK_GROUPS: { key: string; label: string; param: string }[] = [
  { key: "fund_key", label: "股票账户", param: "fundKey" },
  { key: "rzrq_fund_key", label: "融资融券账户", param: "rzrqFundKey" },
  { key: "manual_id", label: "手工记账账户", param: "manualId" },
];

export function LedgerSyncDialog({ accountId, onImported }: { accountId: string; onImported: (positions: Position[], transactions: AccountTransaction[], summary: string) => void }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<LedgerStatus | null>(null);
  const [groups, setGroups] = useState<LedgerAccountGroups | null>(null);
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [autoSync, setAutoSync] = useState(() => loadAutoSyncConfig().enabled);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setError(""); setGroups(null); setStatus(null);
    setAutoSync(loadAutoSyncConfig().enabled);
    void ledgerSync.status().then(async (current) => {
      setStatus(current);
      if (current.connected) await loadAccounts();
    }).catch((e) => setError(String(e)));
  }, [open]);

  async function loadAccounts() {
    setBusy("accounts"); setError("");
    try {
      const result = await ledgerSync.accounts();
      setGroups(result);
      const next: Record<string, string> = {};
      for (const group of STOCK_GROUPS) {
        const first = result[group.key]?.[0];
        if (first) next[group.key] = first.id;
      }
      setSelected(next);
    } catch (e) { setError(`读取账本账户失败：${e}`); }
    finally { setBusy(""); }
  }

  async function connect() {
    setBusy("connect"); setError("");
    try {
      await ledgerSync.connect();
      setStatus({ connected: true, expires_at: 0 });
      await loadAccounts();
    } catch (e) { setError(`连接投资账本失败：${e}`); }
    finally { setBusy(""); }
  }

  async function sync() {
    const input: { fundKey?: string; rzrqFundKey?: string; manualId?: string } = {};
    for (const group of STOCK_GROUPS) {
      if (selected[group.key]) input[group.param as keyof typeof input] = selected[group.key];
    }
    if (!Object.keys(input).length) { setError("请至少勾选一个要同步的账本账户"); return; }
    setBusy("sync"); setError("");
    try {
      const payload = await ledgerSync.stockPositions(input);
      const positions = mapLedgerPositions(payload);
      const transactionPayload = await ledgerSync.stockTransactions(input);
      const transactions = mapLedgerTransactions(transactionPayload);
      // 手动同步成功即建立账本关联，自动同步只处理已关联的账户。
      saveLedgerLink(accountId, input);
      onImported(positions, transactions, `已从投资账本在线同步 ${positions.length} 条持仓、${transactions.length} 条买卖流水（${Object.keys(input).length} 个账本账户）`);
      setOpen(false);
    } catch (e) { setError(`同步账本数据失败：${e}`); }
    finally { setBusy(""); }
  }

  return <>
    <Button size="sm" variant="outline" onClick={() => setOpen(true)}><CloudDownload className="h-3.5 w-3.5" />同步投资账本</Button>
    <Dialog open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>同花顺投资账本 · 在线同步</DialogTitle><DialogDescription>通过投资账本官方远程接口读取持仓和完整历史买卖流水。首次使用会在浏览器中完成 OAuth 授权，凭证只保存在本机，账号密码不经由 GoldEarth 收集。</DialogDescription></DialogHeader>
        <div className="space-y-3 py-1 text-sm">
          {status === null && !error && <p className="flex items-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />正在检查授权状态…</p>}
          {status && !status.connected && <div className="space-y-2">
            <p className="text-muted-foreground">尚未连接投资账本。点击下方按钮后会打开浏览器，请在 180 秒内完成登录授权，然后回到本窗口。</p>
            <Button size="sm" disabled={!!busy} onClick={() => void connect()}>{busy === "connect" ? "等待浏览器授权…" : "打开浏览器授权并连接"}</Button>
          </div>}
          {status?.connected && groups && <div className="space-y-2">
            {STOCK_GROUPS.map((group) => {
              const entries = groups[group.key] ?? [];
              if (!entries.length) return null;
              return <label key={group.key} className="flex items-center gap-2">
                <FieldInput type="checkbox" checked={!!selected[group.key]} disabled={!!busy} onChange={(e) => setSelected((previous) => {
                  const next = { ...previous };
                  if (e.target.checked) next[group.key] = entries[0].id; else delete next[group.key];
                  return next;
                })} />
                <span>{entries[0].name}<span className="ml-1 text-xs text-muted-foreground">（{group.label}）</span></span>
                {entries[0].lastSyncTime && <span className="ml-auto text-xs text-muted-foreground">账本同步 {entries[0].lastSyncTime}</span>}
              </label>;
            })}
            {STOCK_GROUPS.every((group) => !(groups[group.key] ?? []).length) && <div className="space-y-2 rounded-md border p-3">
              <p>当前授权账号下没有可同步的股票账户。</p>
              <p className="text-xs leading-5 text-muted-foreground">请先在同花顺投资账本 PC 端添加并同步股票账户，或新建手工股票账户，完成后点击「刷新账户」。不需要解除授权。</p>
              <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void loadAccounts()}><RefreshCw className={`h-3.5 w-3.5 ${busy === "accounts" ? "animate-spin" : ""}`} />{busy === "accounts" ? "正在刷新…" : "刷新账户"}</Button>
            </div>}
            <p className="text-xs leading-5 text-muted-foreground">同步会替换当前账户的持仓快照，数量与成本以账本为准；买入和卖出流水会合并去重，已有其他流水保留。可用数量接口不提供，显示为"—"。基金账户暂不支持在线同步，可继续用 Excel 导入。</p>
          </div>}
          {status?.connected && <label className="flex items-start gap-2 rounded-md border bg-muted/20 p-2 text-xs leading-5">
            <FieldInput type="checkbox" className="mt-1" checked={autoSync} disabled={!!busy} onChange={(e) => { setAutoSync(e.target.checked); saveAutoSyncConfig({ enabled: e.target.checked }); }} />
            <span>每个交易日自动同步一次（09:00 后、开盘前；应用未打开时当天首次打开补同步）。仅同步已手动同步过的账户，法定节假日不做特殊判断。</span>
          </label>}
          {error && <p role="alert" className="whitespace-pre-wrap text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          {status?.connected && <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void ledgerSync.disconnect().then(() => { setStatus({ connected: false, expires_at: 0 }); setGroups(null); }).catch((e) => setError(String(e)))}><LogOut className="h-3.5 w-3.5" />解除授权</Button>}
          <Button variant="outline" disabled={!!busy} onClick={() => setOpen(false)}>取消</Button>
          <Button disabled={!!busy || !status?.connected || !groups || !STOCK_GROUPS.some((group) => selected[group.key])} onClick={() => void sync()}>{busy === "sync" ? "正在同步…" : "同步持仓和流水到当前账户"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
