import type { StockAccount } from "./stockAccountImport";

const pad = (n: number) => String(n).padStart(2, "0");

/** 生成可直接作为笔记标题 / 文件名的方案标题，剔除 Windows 文件名非法字符。 */
export function planDocumentTitle(accountName: string, asOf = new Date()): string {
  const safe = accountName.replace(/[\\/:*?"<>|]/g, "-").trim() || "股票账户";
  return `持仓操作方案-${safe}-${asOf.getFullYear()}${pad(asOf.getMonth() + 1)}${pad(asOf.getDate())}-${pad(asOf.getHours())}${pad(asOf.getMinutes())}`;
}

export interface PlanDocumentInput {
  account: StockAccount;
  /** AI 持仓分析输出原文 */
  output: string;
  agentName?: string;
  asOf?: Date;
}

/**
 * 把一次 AI 持仓分析整理成可保存、可打印的 Markdown 操作方案文件。
 * 只写入账户名称与持仓快照，账号（account.number）永不写入文件。
 */
export function buildPlanDocumentMarkdown({ account, output, agentName, asOf = new Date() }: PlanDocumentInput): string {
  const time = `${asOf.getFullYear()}-${pad(asOf.getMonth() + 1)}-${pad(asOf.getDate())} ${pad(asOf.getHours())}:${pad(asOf.getMinutes())}`;
  const lines: string[] = [
    `# 持仓操作方案｜${account.name}`,
    "",
    `- 生成时间：${time}`,
    `- 分析助手：${agentName || "未记录"}`,
    "- 数据口径：持仓数量与成本来自最近导入的账本快照；行情时效与缺失情况以 AI 分析原文为准。",
    "",
    "## 一、持仓快照（最近导入）",
    "",
    "| 证券 | 代码 | 持仓数量 | 成本价 |",
    "| --- | --- | ---: | ---: |",
  ];
  if (account.positions.length) {
    for (const p of account.positions) {
      lines.push(`| ${p.name} | ${p.code} | ${p.quantity.toLocaleString("zh-CN")} | ${p.cost == null ? "—" : p.cost.toFixed(3)} |`);
    }
  } else {
    lines.push("| （当前无持仓） | — | — | — |");
  }
  lines.push(
    "",
    "## 二、AI 持仓分析原文",
    "",
    output.trim(),
    "",
    "## 三、执行前核对",
    "",
    "- [ ] 已重新导入最新账本，持仓数量与可用数量未发生变化",
    "- [ ] 文中价位已对照最新行情复核，未直接沿用旧报价",
    "- [ ] 每笔操作已写明触发条件与止损，不追高、触发止损当日执行",
    "- [ ] 单只证券与同方向板块合计仓位未超过自己设定的上限",
    "",
    "> 本文件由 GoldEarth 根据本机持仓与 AI 分析生成，仅为个人操作框架记录，不构成投资建议；AI 输出可能存在错误，执行前请独立核实。",
    "",
  );
  return lines.join("\n");
}
