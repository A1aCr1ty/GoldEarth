import { useEffect, useRef } from "react";
import { ledgerSync, mapLedgerPositions, mapLedgerTransactions } from "./ledgerSync";
import { dayKey, loadAutoSyncConfig, loadLedgerLink, saveAutoSyncConfig, shouldAutoGeneratePlan, shouldAutoSync } from "./ledgerAutoSync";
import { mergeTransactions, type StockAccount } from "./stockAccountImport";

/**
 * 每个交易日 09:00 起自动同步一次投资账本持仓和买卖流水（开盘前）；
 * 若当时应用未运行，则在当天首次打开时补同步。
 * 只处理手动同步过、已保存账本关联的账户；法定节假日不做特殊判断。
 * 开启自动生成后，仅对本轮同步成功的账户调用一次方案生成器。
 */
export function useLedgerAutoSync(
  accountsRef: { current: StockAccount[] },
  persist: (next: StockAccount[]) => void,
  setMessage: (text: string) => void,
  generatePlans?: (accounts: StockAccount[]) => Promise<string>,
) {
  const running = useRef(false);
  const persistRef = useRef(persist);
  persistRef.current = persist;
  const messageRef = useRef(setMessage);
  messageRef.current = setMessage;
  const generatePlansRef = useRef(generatePlans);
  generatePlansRef.current = generatePlans;

  useEffect(() => {
    const tick = async () => {
      if (running.current || document.hidden) return;
      const config = loadAutoSyncConfig();
      const now = new Date();
      if (!shouldAutoSync(now, config.enabled, config.lastAttempt)) return;
      const linked = accountsRef.current.filter((account) => loadLedgerLink(account.id));
      if (!linked.length) return;
      running.current = true;
      // 先记录尝试日期：授权失效或接口报错时当天不再反复请求。
      saveAutoSyncConfig({ lastAttempt: dayKey(now) });
      try {
        const status = await ledgerSync.status();
        if (!status.connected) { messageRef.current("自动同步投资账本：授权已失效，请在「同步投资账本」中重新连接。"); return; }
        const synced: string[] = [];
        const syncedAccounts: StockAccount[] = [];
        const failed: string[] = [];
        const next = [...accountsRef.current];
        for (const account of linked) {
          const link = loadLedgerLink(account.id);
          if (!link) continue;
          try {
            const payload = await ledgerSync.stockPositions(link);
            const positions = mapLedgerPositions(payload);
            const transactionPayload = await ledgerSync.stockTransactions(link);
            const transactions = mapLedgerTransactions(transactionPayload);
            const index = next.findIndex((item) => item.id === account.id);
            if (index < 0) continue;
            const now = new Date().toLocaleString("zh-CN", { hour12: false });
            next[index] = {
              ...next[index], positions,
              transactions: mergeTransactions(next[index].transactions ?? [], transactions), transactionsImportedAt: now,
              sourceFile: "同花顺投资账本（在线同步）", sourceSheet: "自动同步",
              syncedAt: now,
            };
            synced.push(account.name);
            syncedAccounts.push(next[index]);
          } catch { failed.push(account.name); }
        }
        if (synced.length) {
          persistRef.current(next);
          saveAutoSyncConfig({ lastSuccess: dayKey(now) });
        }
        const parts: string[] = [];
        if (synced.length) parts.push(`已自动同步投资账本：${synced.join("、")}`);
        if (failed.length) parts.push(`${failed.join("、")}同步失败，可打开「同步投资账本」手动重试`);
        if (parts.length) messageRef.current(parts.join("；"));

        if (generatePlansRef.current && shouldAutoGeneratePlan(now, config, synced.length)) {
          // 无论成功失败，当天只自动尝试一次，避免 AI 任务每分钟重复启动。
          saveAutoSyncConfig({ lastPlanAttempt: dayKey(now) });
          messageRef.current([...parts, "正在自动生成本日操作方案…"].join("；"));
          try {
            const planMessage = await generatePlansRef.current(syncedAccounts);
            if (planMessage) parts.push(planMessage);
          } catch (error) {
            parts.push(`本日操作方案自动生成失败：${error instanceof Error ? error.message : String(error)}`);
          }
        }
        if (parts.length) messageRef.current(parts.join("；"));
      } catch (e) {
        messageRef.current(`自动同步投资账本失败：${e}，可打开「同步投资账本」手动重试。`);
      } finally {
        running.current = false;
      }
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 60_000);
    const onVisible = () => { if (!document.hidden) void tick(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [accountsRef]);
}
