import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiDelete, apiGet, apiPost, clientRequestId } from '../client';
import { EP } from '../endpoints';
import { pick, pickNum } from '../normalize';
import type { Raw } from '../types';

/**
 * 虾画像（Agent 平台的官方画像 Agent）。
 *
 * 契约来自 1.0.9-43 反编译（2026-10-04）：
 *  - 官方定义 XIA_PROFILE_DEFINITION_ID = 'agent-xia-profile-official'，target_type = 'public_user'
 *  - 生成 = POST /agent-platform/sessions；此后 GET profile-state / sessions/{id} 轮询
 *  - 追问先估费（followup-estimates）再发送（followups，带 estimate_id/version）
 *  - 字段名 snake_case 为主，normalizeAgent* 系列做 camelCase 映射；这里两边都兜。
 *
 * 服务端字段没有文档，全部走宽松读取（与 energy.ts 同一口径）：
 * 缺字段宁可显示空态，也不要拿错字段的值假装成功。
 */

/** 官方虾画像 Agent 定义（App 的 XIA_PROFILE_DEFINITION_ID）。 */
export const XIA_PROFILE_DEFINITION_ID = 'agent-xia-profile-official';

/** 生成画像时可选的关注点（App 的 PROFILE_FOCUS_OPTIONS，8 项固定）。 */
export const PROFILE_FOCUS_OPTIONS = [
  { key: 'holdings_focus', label: '持仓与关注' },
  { key: 'investment_style', label: '投资风格' },
  { key: 'market_outlook', label: '后市态度' },
  { key: 'decision_process', label: '决策方式' },
  { key: 'interests_topics', label: '兴趣与常聊话题' },
  { key: 'expression_personality', label: '表达与性格' },
  { key: 'community_interaction', label: '社区互动' },
  { key: 'notable_patterns', label: '值得留意的表现' },
] as const;

/** 运行中（未到终态）的会话状态。终态：completed / failed / canceled；idle/空 = 没有会话。 */
export function isAgentSessionRunning(status: string): boolean {
  return !!status && status !== 'completed' && status !== 'failed' && status !== 'canceled' && status !== 'idle';
}

/** 运行阶段文案（App 的 safe_stage 映射表，原值是英文枚举不能直接上屏）。 */
export const SESSION_STAGE_LABELS: Record<string, string> = {
  queued: '正在排队',
  preparing_public_data: '正在准备公开资料',
  analyzing: '正在分析',
  formatting_result: '正在整理结果',
  action_required: '需要处理',
  completed: '已完成',
};
export function sessionStageText(stage: string): string {
  return SESSION_STAGE_LABELS[stage] || stage || '正在分析';
}

export interface AgentProfileState {
  /** 驱动字段是顶层 mode（实测 2026-10-04：'idle' | 'generating' | 'completed'）；顶层 status 一般为空 */
  status: string;
  mode: string;
  targetUserId: string;
  sessionId: string;
  observationId: string;
  oneLineSummary: string;
  focusTopics: string[];
  needsPoll: boolean;
  billingStatus: string;
  actualEnergy: number | null;
  canRegenerate: boolean;
  canDelete: boolean;
  createdAt: string;
  raw: Raw;
}

export function normalizeAgentProfileState(raw: Raw | null | undefined): AgentProfileState | null {
  if (!raw || typeof raw !== 'object') return null;
  const body = (pick<Raw>(raw, ['profile_state', 'state']) || raw) as Raw;
  // 实测结构：{mode, needs_poll, ready, can_delete, can_regenerate,
  //            session:{session_id,status,created_at,focus_topics,actual_energy,billing_status,...},
  //            observation:{observation_id,one_line_summary,one_line_summary_status,session_id,status,...}}
  const session = pick<Raw>(body, ['session']);
  const observation = pick<Raw>(body, ['observation']);
  const mode = String(pick(body, ['mode']) || '');
  const status = mode || String(pick(body, ['status']) || '');
  const sessionId = String(pick(body, ['session_id', 'sessionId']) || '')
    || String(pick(session, ['session_id', 'sessionId']) || '');
  const observationId = String(pick(body, ['observation_id', 'observationId']) || '')
    || String(pick(observation, ['observation_id', 'observationId']) || '');
  // mode/status/session/observation 全没有：响应结构对不上，按未开放处理
  if (!status && !sessionId && !observationId && !observation) return null;
  const focus = pick<unknown>(body, ['focus_topics', 'focusTopics'])
    ?? pick<unknown>(session, ['focus_topics', 'focusTopics']);
  const oneLine = String(pick(body, ['one_line_summary', 'oneLineSummary']) || '')
    || String(pick(observation, ['one_line_summary', 'oneLineSummary']) || '');
  const oneLineStatus = String(pick(body, ['one_line_summary_status', 'oneLineSummaryStatus']) || '')
    || String(pick(observation, ['one_line_summary_status', 'oneLineSummaryStatus']) || '');
  return {
    status,
    mode,
    targetUserId: String(pick(body, ['target_user_id', 'targetUserId']) || ''),
    sessionId,
    observationId,
    // App 的 profileStatePresentation：one_line_summary_status 非 available 时展示「总结暂不可用」
    oneLineSummary: oneLineStatus && oneLineStatus !== 'available' ? '' : oneLine,
    focusTopics: Array.isArray(focus) ? focus.map(String) : [],
    needsPoll: pick(body, ['needs_poll', 'needsPoll']) === true,
    billingStatus: String(pick(session, ['billing_status', 'billingStatus']) || pick(body, ['billing_status', 'billingStatus']) || ''),
    actualEnergy: pickNum(session, ['actual_energy', 'actualEnergy']) ?? pickNum(body, ['actual_energy', 'actualEnergy']) ?? null,
    canRegenerate: pick(body, ['can_regenerate', 'canRegenerate']) !== false,
    canDelete: pick(body, ['can_delete', 'canDelete']) === true,
    createdAt: String(pick(session, ['created_at', 'createdAt']) || pick(body, ['created_at', 'createdAt']) || ''),
    raw: body,
  };
}

export function useAgentProfileState(userId: string | undefined, opts: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ['agent', 'profile-state', userId],
    enabled: !!userId && (opts.enabled ?? true),
    retry: false,
    staleTime: 0,
    queryFn: () => apiGet<Raw>(EP.agentProfileState(userId as string)),
    select: normalizeAgentProfileState,
    // App 的画像入口在生成中会持续刷新状态卡（profileStatePresentation 的 needsPoll 语义）。
    // 注意：refetchInterval 拿到的 query.state.data 是**未过 select 的原始响应**，必须自己归一化
    //（踩过：直接读归一化字段是 undefined，s.raw.needs_poll 更是整页白屏崩溃）。
    refetchInterval: (query) => {
      const s = normalizeAgentProfileState(query.state.data as Raw | null | undefined);
      if (s && (s.needsPoll || s.status === 'generating' || (isAgentSessionRunning(s.status) && !!s.sessionId))) return 3000;
      return false;
    },
  });
}

export interface AgentBilling {
  kind: string;
  status: string;
  reservedEnergy: number | null;
  actualEnergy: number | null;
  unpaidEnergy: number | null;
  compensationAmount: number | null;
  fixedEnergy: number | null;
  estimatedEnergyLow: number | null;
  estimatedEnergyHigh: number | null;
}

function normalizeBilling(raw: Raw | null | undefined): AgentBilling {
  if (!raw || typeof raw !== 'object') {
    return { kind: '', status: '', reservedEnergy: null, actualEnergy: null, unpaidEnergy: null, compensationAmount: null, fixedEnergy: null, estimatedEnergyLow: null, estimatedEnergyHigh: null };
  }
  return {
    kind: String(pick(raw, ['billing_kind', 'billingKind']) || ''),
    status: String(pick(raw, ['billing_status', 'billingStatus']) || ''),
    reservedEnergy: pickNum(raw, ['reserved_energy', 'reservedEnergy']) ?? null,
    actualEnergy: pickNum(raw, ['actual_energy', 'actualEnergy']) ?? null,
    unpaidEnergy: pickNum(raw, ['unpaid_energy', 'unpaidEnergy']) ?? null,
    compensationAmount: pickNum(raw, ['compensation_amount', 'compensationAmount']) ?? null,
    fixedEnergy: pickNum(raw, ['fixed_energy', 'fixedEnergy']) ?? null,
    estimatedEnergyLow: pickNum(raw, ['estimated_energy_low', 'estimatedEnergyLow']) ?? null,
    estimatedEnergyHigh: pickNum(raw, ['estimated_energy_high', 'estimatedEnergyHigh']) ?? null,
  };
}

export interface AgentTurn {
  turnId: string;
  role: string;
  content: string;
  reasoning: string;
  /** 实测追问轮次带 status（queued/running/completed/failed/canceled），运行中还没有 result_markdown。 */
  status: string;
  stage: string;
  /** 追问选的方向标签 + 本轮实扣能量（billing.actual_energy，结算后才有值）。 */
  focusTopics: string[];
  energy: number | null;
  /** 已思考用时（reasoning.duration_ms，App 的「已思考（用时 X 秒）」）。 */
  reasoningMs: number | null;
  createdAt: string;
  raw: Raw;
}

function turnReasoningText(item: Raw): string {
  const r = pick<unknown>(item, ['reasoning', 'reasoning_summary', 'reasoningSummary', 'thinking']);
  // 实测轮次 reasoning 是 {summary, duration_ms, status} 对象；纯文本的旧形状也兜
  if (r && typeof r === 'object' && !Array.isArray(r)) return String(pick(r as Raw, ['summary']) || '');
  return String(r ?? '');
}

/** 实测（2026-10-06）追问轮次是一个对象同时带 message（问题）+ result_markdown（回答）、无 role 字段——
 *  拆成「你」+「AI」两条渲染；带 role 的旧形状按原样归一。回答还没生成（运行中/失败）时
 *  保留一条空的 AI 轮次，让 UI 能显示「正在回答/失败」状态。 */
function turnBillingEnergy(item: Raw): number | null {
  const b = pick<Raw>(item, ['billing']);
  if (!b || typeof b !== 'object') return null;
  return pickNum(b as Raw, ['actual_energy', 'actualEnergy'])
    ?? pickNum(b as Raw, ['reserved_energy', 'reservedEnergy'])
    ?? null;
}

function turnFocusTopics(item: Raw): string[] {
  const f = pick<unknown>(item, ['focus_topics', 'focusTopics']);
  return Array.isArray(f) ? f.map(String) : [];
}

function turnReasoningMs(item: Raw): number | null {
  const r = pick<Raw>(item, ['reasoning']);
  if (!r || typeof r !== 'object') return null;
  return pickNum(r as Raw, ['duration_ms', 'durationMs']) ?? null;
}

function normalizeTurnsOfItem(item: Raw): AgentTurn[] {
  const turnId = String(pick(item, ['turn_id', 'turnId', 'id']) || '');
  const createdAt = String(pick(item, ['created_at', 'createdAt']) || '');
  const status = String(pick(item, ['status']) || '');
  const stage = String(pick(item, ['safe_stage', 'safeStage', 'stage']) || '');
  const focusTopics = turnFocusTopics(item);
  const energy = turnBillingEnergy(item);
  const reasoningMs = turnReasoningMs(item);
  const role = String(pick(item, ['role', 'kind']) || '');
  if (role) {
    return [{
      turnId,
      role,
      content: String(pick(item, ['content', 'text', 'answer', 'message']) || ''),
      reasoning: turnReasoningText(item),
      status,
      stage,
      focusTopics,
      energy,
      reasoningMs,
      createdAt,
      raw: item,
    }];
  }
  const question = String(pick(item, ['message', 'raw_message']) || '');
  const answer = String(pick(item, ['result_markdown', 'resultMarkdown', 'content', 'text', 'answer']) || '');
  const out: AgentTurn[] = [];
  if (question) out.push({ turnId, role: 'user', content: question, reasoning: '', status, stage, focusTopics, energy, reasoningMs, createdAt, raw: item });
  if (answer) {
    out.push({ turnId, role: 'assistant', content: answer, reasoning: turnReasoningText(item), status, stage, focusTopics, energy, reasoningMs, createdAt, raw: item });
  } else if (question) {
    out.push({ turnId, role: 'assistant', content: '', reasoning: '', status, stage, focusTopics, energy, reasoningMs, createdAt, raw: item });
  }
  if (!out.length) {
    out.push({ turnId, role: 'assistant', content: '', reasoning: '', status, stage, focusTopics, energy, reasoningMs, createdAt, raw: item });
  }
  return out;
}

/** 轮次列表：App 的 session.turns；有的响应包在 data.turns / data.messages 下，都兜。 */
function turnsOf(raw: Raw | null | undefined): AgentTurn[] {
  if (!raw) return [];
  const list = pick<unknown>(raw, ['turns', 'messages', 'history_turns', 'historyTurns']);
  if (Array.isArray(list)) {
    return list.filter((x): x is Raw => !!x && typeof x === 'object').flatMap(normalizeTurnsOfItem);
  }
  const turn = pick<Raw>(raw, ['turn', 'followup']);
  return turn && typeof turn === 'object' ? normalizeTurnsOfItem(turn) : [];
}

export interface AgentSession {
  sessionId: string;
  status: string;
  /** 阶段描述（App 的 safe_stage，如「正在读取公开内容…」） */
  stage: string;
  progress: number | null;
  publicDataProgress: number | null;
  resultMarkdown: string;
  title: string;
  focusTopics: string[];
  activeTurnId: string;
  cancellationState: string;
  billing: AgentBilling;
  turns: AgentTurn[];
  targetUserId: string;
  targetDisplay: string;
  createdAt: string;
  updatedAt: string;
  /** 思考过程（reasoning.summary / duration_ms，App 的「已思考」） */
  reasoning: { summary: string; durationMs: number | null } | null;
  /** 追问是否可用（实测 session.followup:{ready}） */
  followUpReady: boolean;
  /** 追问轮次运行中时上游带 followup.active_turn_id（App 的 followUp.activeTurnId，轮询依据） */
  followUpActiveTurnId: string;
  raw: Raw;
}

export function normalizeAgentSession(raw: Raw | null | undefined): AgentSession | null {
  if (!raw || typeof raw !== 'object') return null;
  // 会话可能在 envelope.data.session 下（App 的 normalizeAgentSession 也做了这层 unwrap）
  const body = (pick<Raw>(raw, ['session']) || raw) as Raw;
  const sessionId = String(pick(body, ['session_id', 'sessionId']) || '');
  if (!sessionId) return null;
  const billingRaw = pick<Raw>(body, ['billing']);
  const billing = billingRaw ? normalizeBilling(billingRaw) : {
    kind: String(pick(body, ['billing_kind', 'billingKind']) || ''),
    status: String(pick(body, ['billing_status', 'billingStatus']) || ''),
    reservedEnergy: pickNum(body, ['reserved_energy', 'reservedEnergy']) ?? null,
    actualEnergy: pickNum(body, ['actual_energy', 'actualEnergy']) ?? null,
    unpaidEnergy: pickNum(body, ['unpaid_energy', 'unpaidEnergy']) ?? null,
    compensationAmount: pickNum(body, ['compensation_amount', 'compensationAmount']) ?? null,
    fixedEnergy: pickNum(body, ['fixed_energy', 'fixedEnergy']) ?? null,
    estimatedEnergyLow: pickNum(body, ['estimated_energy_low', 'estimatedEnergyLow']) ?? null,
    estimatedEnergyHigh: pickNum(body, ['estimated_energy_high', 'estimatedEnergyHigh']) ?? null,
  };
  // 实测 public_data_progress 是 {records_read, records_total}——折算成百分比
  const pdp = pick<Raw>(body, ['public_data_progress', 'publicDataProgress']);
  let publicDataProgress: number | null = null;
  if (pdp && typeof pdp === 'object') {
    const read = pickNum(pdp, ['records_read', 'recordsRead']);
    const total = pickNum(pdp, ['records_total', 'recordsTotal']);
    if (read != null && total) publicDataProgress = Math.round((read / total) * 100);
  } else {
    publicDataProgress = pickNum(body, ['public_data_progress', 'publicDataProgress']) ?? null;
  }
  // 实测 target_display 是 {kind, label}
  const td = pick<Raw>(body, ['target_display', 'targetDisplay']);
  const targetDisplay = td && typeof td === 'object'
    ? String(pick(td, ['label', 'name']) || '')
    : String(td || '');
  // 思考过程（App 的「已思考」）：reasoning.{summary,duration_ms}
  const reasoningRaw = pick<Raw>(body, ['reasoning']);
  const reasoning = reasoningRaw && typeof reasoningRaw === 'object' ? {
    summary: String(pick(reasoningRaw, ['summary']) || ''),
    durationMs: pickNum(reasoningRaw, ['duration_ms', 'durationMs']) ?? null,
  } : null;
  // followup:{ready} —— 追问是否可用；追问运行中还会带 active_turn_id
  const followupRaw = pick<Raw>(body, ['followup']);
  const followUpReady = followupRaw && typeof followupRaw === 'object'
    ? pick(followupRaw, ['ready']) !== false
    : true;
  const followUpActiveTurnId = followupRaw && typeof followupRaw === 'object'
    ? String(pick(followupRaw, ['active_turn_id', 'activeTurnId']) || '')
    : '';
  return {
    sessionId,
    status: String(pick(body, ['status']) || ''),
    stage: String(pick(body, ['safe_stage', 'safeStage', 'stage']) || ''),
    progress: pickNum(body, ['progress']) ?? null,
    publicDataProgress,
    resultMarkdown: String(pick(body, ['result_markdown', 'resultMarkdown']) || ''),
    title: String(pick(body, ['title']) || ''),
    focusTopics: (() => {
      const f = pick<unknown>(body, ['focus_topics', 'focusTopics']);
      return Array.isArray(f) ? f.map(String) : [];
    })(),
    activeTurnId: String(pick(body, ['active_turn_id', 'activeTurnId']) || ''),
    cancellationState: String(pick(body, ['cancellation_state', 'cancellationState']) || ''),
    billing,
    turns: turnsOf(body),
    targetUserId: String(pick(body, ['target_user_id', 'targetUserId', 'target_id', 'targetId']) || ''),
    targetDisplay,
    createdAt: String(pick(body, ['created_at', 'createdAt']) || ''),
    updatedAt: String(pick(body, ['updated_at', 'updatedAt']) || ''),
    reasoning,
    followUpReady,
    followUpActiveTurnId,
    raw: body,
  };
}

export function useAgentSession(sessionId: string | undefined, opts: { pollMs?: number; enabled?: boolean } = {}) {
  const pollMs = opts.pollMs ?? 3000;
  return useQuery({
    queryKey: ['agent', 'session', sessionId],
    enabled: !!sessionId && (opts.enabled ?? true),
    retry: false,
    queryFn: () => apiGet<Raw>(EP.agentSession(sessionId as string)),
    select: normalizeAgentSession,
    refetchInterval: (query) => {
      // 同上：query.state.data 是原始响应，先归一化再判断（直接读 s.raw 会整页白屏）
      const s = normalizeAgentSession(query.state.data as Raw | null | undefined);
      // 只有运行中才轮询；needs_poll 由服务端显式要求时也轮。
      // 追问轮次未到终态同样继续轮（App 的 refetchInterval 同口径：followup.active_turn_id
      // 存在或任一 turn 活跃就轮，否则追问结果要手动刷新才出现）。
      if (s && (isAgentSessionRunning(s.status) || s.raw.needs_poll === true
        || !!s.followUpActiveTurnId
        || s.turns.some((t) => isAgentSessionRunning(t.status)))) return pollMs;
      return false;
    },
  });
}

export interface AgentObservation {
  observationId: string;
  targetUserId: string;
  status: string;
  title: string;
  summary: string;
  oneLineSummary: string;
  resultMarkdown: string;
  structuredCard: Raw | null;
  profileDetail: Raw | null;
  sourceEvidence: Raw[];
  basis: string;
  basisLabel: string;
  sessionId: string;
  createdAt: string;
  unavailableReason: string;
  raw: Raw;
}

export function normalizeAgentObservation(raw: Raw | null | undefined): AgentObservation | null {
  if (!raw || typeof raw !== 'object') return null;
  const body = (pick<Raw>(raw, ['observation']) || raw) as Raw;
  const observationId = String(pick(body, ['observation_id', 'observationId']) || '');
  if (!observationId) return null;
  const evidence = pick<unknown>(body, ['source_evidence', 'sourceEvidence']);
  return {
    observationId,
    targetUserId: String(pick(body, ['target_user_id', 'targetUserId']) || ''),
    status: String(pick(body, ['status']) || ''),
    title: String(pick(body, ['title']) || ''),
    summary: String(pick(body, ['summary']) || ''),
    oneLineSummary: String(pick(body, ['one_line_summary', 'oneLineSummary']) || ''),
    resultMarkdown: String(pick(body, ['result_markdown', 'resultMarkdown']) || ''),
    structuredCard: pick<Raw>(body, ['structured_card', 'structuredCard']) || null,
    profileDetail: pick<Raw>(body, ['profile_detail', 'profileDetail']) || null,
    sourceEvidence: Array.isArray(evidence) ? evidence.filter((x): x is Raw => !!x && typeof x === 'object') : [],
    basis: String(pick(body, ['basis']) || ''),
    basisLabel: String(pick(body, ['basis_label', 'basisLabel']) || ''),
    sessionId: String(pick(body, ['session_id', 'sessionId']) || ''),
    createdAt: String(pick(body, ['created_at', 'createdAt']) || ''),
    unavailableReason: String(pick(body, ['unavailable_reason', 'unavailableReason']) || ''),
    raw: body,
  };
}

export function useLatestProfileObservation(userId: string | undefined, opts: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ['agent', 'latest-observation', userId],
    enabled: !!userId && (opts.enabled ?? true),
    retry: false,
    queryFn: () => apiGet<Raw>(EP.agentLatestProfileObservation(userId as string)),
    select: normalizeAgentObservation,
  });
}

export function useProfileObservation(observationId: string | undefined, opts: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ['agent', 'observation', observationId],
    enabled: !!observationId && (opts.enabled ?? true),
    retry: false,
    queryFn: () => apiGet<Raw>(EP.agentProfileObservation(observationId as string)),
    select: normalizeAgentObservation,
  });
}

/** 画像正文（App 的 historyContent → GET /profile-sessions/{id}/history-content）。
 * 实测 2026-10-04：/profile-observations/{id} 服务端 404（path not found），
 * 画像历史卡的正文只能按会话 id 从 history-content 取：{available, markdown, profile_detail, status, turn_id}。 */
export interface ProfileHistoryContent {
  available: boolean;
  markdown: string;
  oneLineSummary: string;
  status: string;
  profileDetail: Raw | null;
  raw: Raw;
}

export function normalizeProfileHistoryContent(raw: Raw | null | undefined): ProfileHistoryContent | null {
  if (!raw || typeof raw !== 'object') return null;
  const body = raw as Raw;
  const pd = pick<Raw>(body, ['profile_detail', 'profileDetail']);
  return {
    available: pick(body, ['available']) !== false,
    markdown: String(pick(body, ['markdown', 'result_markdown', 'resultMarkdown']) || ''),
    oneLineSummary: String(pick(body, ['one_line_summary', 'oneLineSummary']) || pick(pd, ['one_line_summary', 'oneLineSummary']) || ''),
    status: String(pick(body, ['status']) || ''),
    profileDetail: pd || null,
    raw: body,
  };
}

export function useProfileHistoryContent(sessionId: string | undefined, opts: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ['agent', 'history-content', sessionId],
    enabled: !!sessionId && (opts.enabled ?? true),
    retry: false,
    queryFn: () => apiGet<Raw>(EP.agentProfileSessionHistoryContent(sessionId as string)),
    select: normalizeProfileHistoryContent,
  });
}

export interface ProfileHistoryEntry {
  observationId: string;
  sessionId: string;
  title: string;
  oneLineSummary: string;
  status: string;
  createdAt: string;
  /** 发起时填写的补充内容（App createSession 的 message，卡面直接展示） */
  message: string;
  /** 本次消耗能量（session.actual_energy） */
  actualEnergy: number | null;
  focusTopics: string[];
  canDelete: boolean;
  canRegenerate: boolean;
  /** 是否有可展开的画像正文（items[].has_detail） */
  hasDetail: boolean;
  followUpReady: boolean;
  raw: Raw;
}

export function normalizeProfileHistory(raw: Raw | null | undefined): ProfileHistoryEntry[] {
  if (!raw) return [];
  const list = pick<unknown>(raw, ['items', 'list', 'observations', 'history']);
  const arr = Array.isArray(list)
    ? list
    : Array.isArray(raw) ? raw : [];
  return arr
    .filter((x): x is Raw => !!x && typeof x === 'object')
    .map((item) => {
      // 实测 items[] 为 {definition_id, has_detail, followup:{ready}, state:{...同 profile-state...}}
      const st = (pick<Raw>(item, ['state']) || item) as Raw;
      const ps = normalizeAgentProfileState(st);
      const observation = pick<Raw>(st, ['observation']);
      const session = pick<Raw>(st, ['session']);
      const followup = pick<Raw>(item, ['followup']);
      return {
        observationId: ps?.observationId || String(pick(observation, ['observation_id', 'observationId']) || ''),
        sessionId: ps?.sessionId || String(pick(session, ['session_id', 'sessionId']) || ''),
        title: String(pick(item, ['title']) || pick(observation, ['title']) || ''),
        oneLineSummary: ps?.oneLineSummary || String(pick(observation, ['one_line_summary', 'oneLineSummary']) || ''),
        status: ps?.status || String(pick(session, ['status']) || ''),
        createdAt: ps?.createdAt || String(pick(session, ['created_at', 'createdAt']) || pick(observation, ['created_at', 'createdAt']) || ''),
        message: String(pick(session, ['message']) || ''),
        actualEnergy: ps?.actualEnergy ?? pickNum(session, ['actual_energy', 'actualEnergy']) ?? null,
        focusTopics: ps?.focusTopics || [],
        canDelete: ps?.canDelete ?? true,
        canRegenerate: ps?.canRegenerate ?? true,
        hasDetail: pick(item, ['has_detail', 'hasDetail']) !== false,
        followUpReady: followup && typeof followup === 'object' ? pick(followup, ['ready']) !== false : true,
        raw: item,
      };
    })
    .filter((item) => item.observationId || item.sessionId);
}

export function useProfileHistory(userId: string | undefined, opts: { enabled?: boolean } = {}) {
  // cursor 无限滚动（与 web 其他列表交互统一）：响应 {items, next_cursor}，参数 {cursor, limit}
  return useInfiniteQuery({
    queryKey: ['agent', 'profile-history', userId],
    enabled: !!userId && (opts.enabled ?? true),
    retry: false,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      apiGet<Raw>(EP.agentProfileHistory(userId as string), {
        limit: 10,
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    getNextPageParam: (last) => String(pick(last, ['next_cursor', 'nextCursor']) || '') || undefined,
    select: (data) => {
      const seen = new Set<string>();
      const out: ProfileHistoryEntry[] = [];
      for (const page of data.pages) {
        for (const entry of normalizeProfileHistory(page)) {
          const key = entry.observationId || entry.sessionId;
          if (key) {
            if (seen.has(key)) continue;
            seen.add(key);
          }
          out.push(entry);
        }
      }
      return out;
    },
  });
}

/** 创建画像生成会话（App 的 useCreateAgentSessionMutation，幂等键前缀 agent_session）。
 * 载荷对齐 App AgentLaunchScreen：{definition_id, target_type, target_id, message, focus_topics}——
 * message 是「补充内容」自由文本（placeholder「不填写则按 Agent 默认目标运行」），与 focus_topics 标签并存。 */
export function useCreateProfileSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ userId, focusTopics, message }: { userId: string; focusTopics: string[]; message?: string }) => {
      return apiPost<Raw>(EP.agentSessions, {
        definition_id: XIA_PROFILE_DEFINITION_ID,
        target_type: 'public_user',
        target_id: userId,
        message: (message || '').trim(),
        focus_topics: focusTopics,
      }, `agent_session-${clientRequestId()}`);
    },
    onSuccess: (_data, variables) => {
      void qc.invalidateQueries({ queryKey: ['agent', 'profile-state', variables.userId] });
    },
  });
}

export function useCancelAgentSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (sessionId: string) => apiPost<Raw>(EP.agentSessionCancel(sessionId), {}, `agent_cancel-${clientRequestId()}`),
    onSuccess: (_d, sessionId) => {
      void qc.invalidateQueries({ queryKey: ['agent', 'session', sessionId] });
      void qc.invalidateQueries({ queryKey: ['agent', 'profile-state'] });
    },
  });
}

/** 追问估费（App 的 useAgentFollowUpEstimateMutation，幂等前缀 agent_followup_estimate）。 */
export interface FollowUpEstimate {
  estimateId: string;
  /** 不透明版本令牌（如 "agent-followup-estimate-v3:<hash>"），不是数字——提交 followups 时必须原样传回，转数字会得 null 被上游判重（409 20003）。 */
  estimateVersion: string | null;
  estimatedEnergyLow: number | null;
  estimatedEnergyHigh: number | null;
  fixedEnergy: number | null;
  notHardLimit: boolean;
  expiresAt: string;
  ready: boolean;
  unavailableReason: string;
  raw: Raw;
}

export function normalizeAgentEstimate(raw: Raw | null | undefined): FollowUpEstimate | null {
  if (!raw || typeof raw !== 'object') return null;
  const body = (pick<Raw>(raw, ['estimate']) || raw) as Raw;
  const estimateId = String(pick(body, ['estimate_id', 'estimateId']) || '');
  if (!estimateId) return null;
  const range = pick<Raw>(body, ['estimated_energy_range', 'estimatedEnergyRange']) || null;
  return {
    estimateId,
    estimateVersion: pick<string>(body, ['estimate_version', 'estimateVersion']) ?? null,
    estimatedEnergyLow: pickNum(body, ['estimated_energy_low', 'estimatedEnergyLow'])
      ?? (range ? pickNum(range, ['low']) : undefined) ?? null,
    estimatedEnergyHigh: pickNum(body, ['estimated_energy_high', 'estimatedEnergyHigh'])
      ?? (range ? pickNum(range, ['high']) : undefined) ?? null,
    fixedEnergy: pickNum(body, ['fixed_energy', 'fixedEnergy']) ?? null,
    notHardLimit: pick(body, ['not_hard_limit', 'notHardLimit']) === true,
    expiresAt: String(pick(body, ['expires_at', 'expiresAt']) || ''),
    ready: pick(body, ['ready']) !== false,
    unavailableReason: String(pick(body, ['unavailable_reason', 'unavailableReason']) || ''),
    raw: body,
  };
}

export function useEstimateFollowUp(sessionId: string | undefined) {
  return useMutation({
    mutationFn: async ({ message, focusTopics }: { message: string; focusTopics: string[] }) => {
      const raw = await apiPost<Raw>(EP.agentSessionFollowUpEstimates(sessionId as string), {
        message,
        focus_topics: focusTopics,
      }, `agent_followup_estimate-${clientRequestId()}`);
      const estimate = normalizeAgentEstimate(raw);
      if (!estimate) throw new Error('估费响应缺少 estimate_id');
      return estimate;
    },
  });
}

/** 发送追问（App 的 useCreateAgentFollowUpMutation，幂等前缀 agent_followup）。 */
export function useCreateFollowUp(sessionId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (params: { message: string; focusTopics: string[]; estimateId: string; estimateVersion: string | null }) => {
      return apiPost<Raw>(EP.agentSessionFollowUps(sessionId as string), {
        message: params.message,
        focus_topics: params.focusTopics,
        estimate_id: params.estimateId,
        estimate_version: params.estimateVersion,
      }, `agent_followup-${clientRequestId()}`);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['agent', 'session', sessionId] });
      void qc.invalidateQueries({ queryKey: ['agent', 'profile-state'] });
      void qc.invalidateQueries({ queryKey: ['wallet', 'balance'] });
    },
  });
}

export interface ProfileInboxItem {
  sessionId: string;
  observationId: string;
  targetUserId: string;
  targetDisplay: string;
  title: string;
  status: string;
  createdAt: string;
  hasUnread: boolean;
  raw: Raw;
}

export function normalizeProfileInbox(raw: Raw | null | undefined): ProfileInboxItem[] {
  if (!raw) return [];
  const list = pick<unknown>(raw, ['items', 'list', 'inbox', 'entries']);
  const arr = Array.isArray(list) ? list : Array.isArray(raw) ? raw : [];
  return arr
    .filter((x): x is Raw => !!x && typeof x === 'object')
    .map((item) => {
      const body = (pick<Raw>(item, ['session', 'observation']) || item) as Raw;
      return {
        sessionId: String(pick(body, ['session_id', 'sessionId']) || ''),
        observationId: String(pick(body, ['observation_id', 'observationId']) || ''),
        targetUserId: String(pick(body, ['target_user_id', 'targetUserId']) || ''),
        targetDisplay: String(pick(body, ['target_display', 'targetDisplay', 'nickname', 'title']) || ''),
        title: String(pick(item, ['title', 'summary']) || pick(body, ['title']) || ''),
        status: String(pick(body, ['status']) || ''),
        createdAt: String(pick(item, ['created_at', 'createdAt']) || pick(body, ['created_at', 'createdAt']) || ''),
        hasUnread: pick(item, ['has_unread', 'hasUnread', 'unread']) === true,
        raw: item,
      };
    })
    .filter((item) => item.sessionId || item.observationId || item.targetUserId);
}

export function useProfileInbox(opts: { enabled?: boolean } = {}) {
  // cursor 无限滚动：响应 {items, next_cursor}，参数 {cursor, limit}
  return useInfiniteQuery({
    queryKey: ['agent', 'profile-inbox'],
    enabled: opts.enabled ?? true,
    retry: false,
    staleTime: 60_000,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      apiGet<Raw>(EP.agentProfileInbox, {
        limit: 20,
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    getNextPageParam: (last) => String(pick(last, ['next_cursor', 'nextCursor']) || '') || undefined,
    select: (data) => {
      const seen = new Set<string>();
      const out: ProfileInboxItem[] = [];
      for (const page of data.pages) {
        for (const item of normalizeProfileInbox(page)) {
          const key = item.sessionId || item.observationId || item.targetUserId;
          if (key) {
            if (seen.has(key)) continue;
            seen.add(key);
          }
          out.push(item);
        }
      }
      return out;
    },
  });
}

export function useClearProfileInbox() {
  const qc = useQueryClient();
  return useMutation({
    // 幂等前缀 profile_clear（App 的 clearProfileInbox 同款）：agent-platform 写接口统一带 Idempotency-Key
    mutationFn: () => apiPost<Raw>(EP.agentProfileInboxClear, {}, `profile_clear-${clientRequestId()}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['agent', 'profile-inbox'] });
    },
  });
}

/** 删除一次画像（App 的 deleteProfileObservation → DELETE /agent-platform/profile-observations/{id}）。
 *  必须带 Idempotency-Key（前缀 agent_profile_observation_delete，App 同款），否则上游 90004。 */
export function useDeleteProfileObservation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (observationId: string) => {
      const raw = await apiDelete<Raw>(EP.agentProfileObservation(observationId), null, `agent_profile_observation_delete-${clientRequestId()}`);
      if (raw && (raw as Raw).deleted === false) throw new Error('服务端未确认观察已删除');
      return raw;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['agent'] });
    },
  });
}

/**
 * 洞察完成度批量查询（App 1.0.10-44 新增的 listInsightCompletions）。
 *
 * 契约（1.0.10-44 反编译，2026-10-14）：
 *  - POST /api/v1/ai/insight-completions，body {target_type:'comment', target_ids:[...]}
 *  - 响应 data.completed_target_ids = string[]（已生成过洞察的目标 id）
 *  - App 端按 COMMENT_INSIGHT_COMPLETION_CHUNK_SIZE = 100 个/批分块；queryKey 带
 *    idsKey（ids 排序去重后 join(',')），staleTime = Infinity（完成态视为不变）
 *  - App 把结果持久化到本地 'ai-comment-insight-completions'（按 userId 分 Set），
 *    已完成的评论在画像页不再重复触发生成。
 *
 * Web 端画像页目前没有评论级洞察卡片，此 hook 先把通道接好；
 * 后续补评论洞察 UI 时直接消费即可。
 */
export const COMMENT_INSIGHT_COMPLETION_CHUNK_SIZE = 100;

export async function listInsightCompletions(opts: {
  targetType?: string;
  targetIds: string[];
}): Promise<string[]> {
  const targetType = opts.targetType || 'comment';
  const ids = Array.isArray(opts.targetIds) ? opts.targetIds : [];
  if (!ids.length) return [];
  // App 传 AbortSignal 供 react-query 取消；web 的 apiWrite 暂不支持 signal，先不传
  const raw = await apiPost<Raw>(EP.aiInsightCompletions, { target_type: targetType, target_ids: ids });
  const completed = pick(raw, ['completed_target_ids', 'completedTargetIds']);
  if (!Array.isArray(completed)) return [];
  return completed.map((id) => String(id ?? '').trim()).filter(Boolean);
}

/** 按 App 的分块策略把 id 列表切成 ≤100 个/批（去重、保序）。 */
export function planCommentInsightCompletionChunks(targetIds: string[]): Array<{ ids: string[]; idsKey: string }> {
  const unique = Array.from(new Set((targetIds || []).map((id) => String(id ?? '').trim()).filter(Boolean)));
  const chunks: Array<{ ids: string[]; idsKey: string }> = [];
  for (let i = 0; i < unique.length; i += COMMENT_INSIGHT_COMPLETION_CHUNK_SIZE) {
    const ids = unique.slice(i, i + COMMENT_INSIGHT_COMPLETION_CHUNK_SIZE);
    chunks.push({ ids, idsKey: ids.join(',') });
  }
  return chunks;
}

/** 批量查询一批评论的洞察完成态（staleTime 永久——完成态只增不减）。 */
export function useCommentInsightCompletions(targetIds: string[], opts: { enabled?: boolean } = {}) {
  const chunks = planCommentInsightCompletionChunks(targetIds);
  const idsKey = chunks.map((c) => c.idsKey).join('|');
  return useQuery({
    queryKey: ['agent', 'commentInsightCompletions', idsKey],
    enabled: !!opts.enabled && chunks.length > 0,
    staleTime: Infinity,
    queryFn: async () => {
      const results = await Promise.all(
        chunks.map((chunk) => listInsightCompletions({ targetIds: chunk.ids })),
      );
      return Array.from(new Set(results.flat()));
    },
  });
}
