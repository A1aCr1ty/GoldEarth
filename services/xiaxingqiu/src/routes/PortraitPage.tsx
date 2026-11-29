import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { aiErrorAlert } from '../api/client';
import {
  PROFILE_FOCUS_OPTIONS,
  isAgentSessionRunning,
  sessionStageText,
  useAgentProfileState,
  useAgentSession,
  useCancelAgentSession,
  useCreateProfileSession,
  useEstimateFollowUp,
  useCreateFollowUp,
  useLatestProfileObservation,
  useProfileHistory,
  useProfileHistoryContent,
  type AgentObservation,
  type AgentSession,
  type AgentTurn,
  type FollowUpEstimate,
  type ProfileHistoryEntry,
} from '../api/queries/agentPlatform';
import type { Raw } from '../api/types';
import { Avatar } from '../components/ui/Avatar';
import { Empty, ErrorBox, Spinner } from '../components/ui/Feedback';
import { Icon } from '../components/ui/Icon';
import { Modal } from '../components/ui/Modal';
import { AgentMarkdown } from '../components/ai/AgentMarkdown';
import { ProfileObservationActions } from '../components/ai/ProfileObservationActions';
import { useProfileBundle } from '../api/queries/users';
import { useInfiniteScroll } from '../hooks/useInfiniteScroll';

/** 计费状态的界面文案（App 侧话术：已结算 / 待结算 / 对账中 / 已取消…）。 */
function billingStatusText(status: string): string {
  const key = status.toLowerCase();
  if (key === 'settled' || key === 'finalized') return '已结算';
  if (key === 'pending' || key === 'unpaid') return '待结算';
  if (key === 'reconciling' || key === 'reconciliation' || key === 'reconciliation_required') return '对账中';
  if (key === 'canceled' || key === 'cancelled') return '已取消';
  return status || '';
}

function formatEnergy(value: number | null): string {
  if (value == null) return '';
  return value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

function formatTime(value: string): string {
  if (!value) return '';
  const t = Date.parse(value);
  if (!Number.isFinite(t)) return value;
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function PortraitPage() {
  const { id: userId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedObsId = searchParams.get('obs') || '';
  const state = useAgentProfileState(userId);
  const bundle = useProfileBundle(userId, false);
  const history = useProfileHistory(userId);
  // 历史接口空/漏数据时兜底：拿最新一条补进列表（卡片必有正文可展开）
  const latest = useLatestProfileObservation(userId, { enabled: !history.data?.length });

  const runningSessionId = state.data?.sessionId && isAgentSessionRunning(state.data.status) && state.data.status !== 'idle'
    ? state.data.sessionId : '';
  const runningSession = useAgentSession(runningSessionId || undefined, { pollMs: 3000, enabled: !!runningSessionId });

  // 生成的会话到终态时刷新画像列表：RunningSessionCard 会随 runningSessionId 清空而消失，
  // 不重取历史的话新画像要手动刷新页面才出现（实测踩过：重新生成完成后列表少一条）。
  // profile-state 和会话查询各自停止轮询的时机不同，两个来源都盯，任一翻到终态就刷。
  const qc = useQueryClient();
  const lastRunStatus = useRef('');
  const lastStateStatus = useRef('');
  const sessionStatus = runningSession.data?.status || '';
  const stateStatus = state.data?.status || '';
  useEffect(() => {
    const terminal = (v: string) => v === 'completed' || v === 'failed' || v === 'canceled';
    const wasRunning = (v: string) => isAgentSessionRunning(v) && v !== '' && v !== 'idle';
    if ((wasRunning(lastRunStatus.current) && terminal(sessionStatus))
      || (wasRunning(lastStateStatus.current) && terminal(stateStatus))) {
      void qc.invalidateQueries({ queryKey: ['agent', 'profile-history'] });
      void qc.invalidateQueries({ queryKey: ['agent', 'latest-observation'] });
      void qc.invalidateQueries({ queryKey: ['agent', 'profile-state'] });
    }
    lastRunStatus.current = sessionStatus;
    lastStateStatus.current = stateStatus;
  }, [sessionStatus, stateStatus, qc]);

  // 画像卡片列表（App 的 ProfileObservationHistoryScreen FlatList 同款多卡模型）：新的在上
  const entries = useMemo(() => {
    const list = history.data ? [...history.data] : [];
    const l = latest.data;
    if (l && !list.some((e) => e.observationId === l.observationId)) {
      list.unshift(entryFromObservation(l, state.data?.focusTopics || [], state.data?.canDelete ?? true, state.data?.canRegenerate ?? true));
    }
    return list.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
  }, [history.data, latest.data, state.data]);

  // 手风琴：一次只展开一张（App ProfileHistoryCard 的 expanded 语义）。
  // null=自动（?obs= 或最新一张），''=用户收起全部，其余=展开指定 id
  const [expandedOverride, setExpandedOverride] = useState<string | null>(null);
  const activeExpandedId = expandedOverride !== null
    ? expandedOverride
    : (selectedObsId || entries[0]?.observationId || '');

  // 滚动翻页（与 web 其他列表交互统一）：哨兵进视口拉下一页
  const sentinel = useRef<HTMLDivElement>(null);
  useInfiniteScroll(sentinel, () => {
    if (history.hasNextPage && !history.isFetchingNextPage) void history.fetchNextPage();
  });

  const errorMessage = (state.error as Error | null)?.message || '';

  return (
    <div className="content-col portrait-page">
      <header className="topbar profile-topbar">
        <button className="back" onClick={() => navigate(-1)}>
          <Icon name="back" size={20} />
        </button>
        <div className="portrait-title-block">
          <span className="title">虾画像</span>
          <span className="portrait-subtitle">{bundle.user ? `目标：${bundle.user.nickname || ''}` : '内容由AI生成'}</span>
        </div>
        {/* App 同款「查看用户主页」入口（person 图标 + 主页） */}
        <button
          className="portrait-home-btn"
          aria-label="查看用户主页"
          title="查看用户主页"
          onClick={() => navigate(`/u/${encodeURIComponent(userId as string)}`)}
        >
          {bundle.user ? <Avatar name={bundle.user.nickname} url={bundle.user.avatar} size={20} /> : <Icon name="user" size={16} />}
          <span>主页</span>
        </button>
      </header>

      {state.isLoading ? <Spinner text="正在确认画像状态…" /> : null}

      {state.isError && errorMessage ? (
        <ErrorBox message={errorMessage} error={state.error} onRetry={() => void state.refetch()} />
      ) : null}

      {state.data && runningSessionId ? (
        <RunningSessionCard
          session={runningSession.data || null}
          sessionLoading={runningSession.isLoading}
          sessionError={runningSession.error as Error | null}
          onRetry={() => void runningSession.refetch()}
        />
      ) : null}

      {/* 画像历史：多张卡片纵向铺开，每张自包含正文/思考/轨迹/追问（App 列表布局 + 我们的详情深度） */}
      {entries.length ? (
        <div className="portrait-list">
          {entries.map((entry) => {
            const id = entry.observationId || entry.sessionId;
            return (
              <PortraitCard
                key={id}
                entry={entry}
                userId={userId as string}
                expanded={id === activeExpandedId}
                onToggle={() => setExpandedOverride((prev) => {
                  const cur = prev !== null ? prev : (selectedObsId || entries[0]?.observationId || '');
                  return cur === id ? '' : id;
                })}
                onDeleted={() => {
                  setExpandedOverride(null);
                  setSearchParams({});
                }}
              />
            );
          })}
          <div ref={sentinel} className="sentinel" />
          {history.isFetchingNextPage ? <Spinner text="加载更多画像…" /> : null}
          {!history.hasNextPage && entries.length > 1 ? (
            <div className="empty" style={{ padding: 12 }}>没有更多了</div>
          ) : null}
        </div>
      ) : !state.isLoading && !(state.data && runningSessionId) ? (
        // 任何非「生成中」的状态都必须渲染内容（画像页不允许出现空白页）
        history.isLoading ? (
          <Spinner text="正在读取画像…" />
        ) : history.isError ? (
          <ErrorBox message="画像历史加载失败" error={history.error} onRetry={() => void history.refetch()} />
        ) : (
          <IdleGenerateCard userId={userId as string} focusTopics={state.data?.focusTopics || []} />
        )
      ) : null}
    </div>
  );
}

/** 历史条目缺漏时用「最新观察」合成一张卡（接口偶发只回 latest 不回 history 的兜底）。 */
function entryFromObservation(obs: AgentObservation, focusTopics: string[], canDelete: boolean, canRegenerate: boolean): ProfileHistoryEntry {
  return {
    observationId: obs.observationId,
    sessionId: obs.sessionId,
    title: obs.title,
    oneLineSummary: obs.oneLineSummary,
    status: obs.status,
    createdAt: obs.createdAt,
    message: '',
    actualEnergy: null,
    focusTopics,
    canDelete,
    canRegenerate,
    hasDetail: true,
    followUpReady: true,
    raw: {},
  };
}

/** 生成中：轮询会话，展示阶段/进度/已产生轮次，可取消。 */
function RunningSessionCard({ session, sessionLoading, sessionError, onRetry }: {
  session: AgentSession | null;
  sessionLoading: boolean;
  sessionError: Error | null;
  onRetry: () => void;
}) {
  const qc = useQueryClient();
  const cancel = useCancelAgentSession();
  if (sessionLoading && !session) return <Spinner text="正在启动画像运行…" />;
  if (sessionError && !session) {
    return <ErrorBox message={sessionError.message} error={sessionError} onRetry={onRetry} />;
  }
  if (!session) return null;
  const running = isAgentSessionRunning(session.status) && session.status !== '';
  const progress = session.progress != null ? Math.round(session.progress) : null;
  return (
    <section className="portrait-running card">
      <div className="portrait-running-head">
        <Icon name="sparkles" size={18} />
        <strong>虾画像</strong>
        <span className="portrait-running-stage">{sessionStageText(session.stage)}</span>
      </div>
      {progress != null ? (
        <div className="portrait-progress"><div className="portrait-progress-bar" style={{ width: `${Math.min(100, progress)}%` }} /></div>
      ) : null}
      {session.publicDataProgress != null ? (
        <p className="portrait-running-sub">公开内容读取进度 {session.publicDataProgress}%</p>
      ) : null}
      {session.reasoning?.summary ? (
        <details className="ai-thinking portrait-thinking">
          <summary>正在思考{session.reasoning.durationMs ? ` · ${Math.round(session.reasoning.durationMs / 1000)} 秒` : ''}</summary>
          <p>{session.reasoning.summary}</p>
        </details>
      ) : null}
      {session.turns.length ? (
        <div className="portrait-running-turns">
          {session.turns.map((t, i) => (
            <p key={t.turnId || i} className="portrait-running-turn">{t.content}</p>
          ))}
        </div>
      ) : null}
      <BillingLine session={session} />
      {running ? (
        <button
          className="text-btn portrait-cancel-btn"
          disabled={cancel.isPending}
          onClick={() => cancel.mutate(session.sessionId, {
            onSuccess: () => {
              void qc.invalidateQueries({ queryKey: ['agent'] });
            },
          })}
        >
          {cancel.isPending ? '正在提交取消…' : '取消本次运行'}
        </button>
      ) : (
        <p className="portrait-running-sub">{session.status === 'canceled' ? '已取消' : '本次运行已结束'}</p>
      )}
    </section>
  );
}

/** 一张画像卡（App ProfileHistoryCard 的自包含模型 + 我们的详情深度）：
 *  收起=标题+主画像摘要，展开=正文/来源/思考/轨迹/账单/追问，全部内嵌在这张卡里。 */
function PortraitCard({ entry, userId, expanded, onToggle, onDeleted }: {
  entry: ProfileHistoryEntry;
  userId: string;
  expanded: boolean;
  onToggle: () => void;
  onDeleted: () => void;
}) {
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [trajectoryOpen, setTrajectoryOpen] = useState(false);
  // 展开才拉正文与会话详情（列表页不给每张卡都打详情接口）。
  // 正文按会话 id 取 history-content（/profile-observations/{id} 服务端无路由，实测 404）
  const content = useProfileHistoryContent(entry.sessionId || undefined, { enabled: expanded && !!entry.sessionId });
  const session = useAgentSession(entry.sessionId || undefined, { pollMs: 3000, enabled: expanded && !!entry.sessionId });
  const sessionData = session.data || null;

  const markdown = content.data?.markdown || '';
  const oneLineSummary = content.data?.oneLineSummary || entry.oneLineSummary || '';
  // structured_card 实测是 {format, ready, source_evidence_count} 元信息，不是可展示的键值卡
  const pd = content.data?.profileDetail && typeof content.data.profileDetail === 'object'
    ? content.data.profileDetail as Record<string, unknown>
    : undefined;
  const corpus = pd?.corpus_scope as Record<string, unknown> | undefined;
  const postCount = corpus && typeof corpus === 'object' ? (corpus as Record<string, unknown>).current_public_post_count : undefined;
  const sourceEvidence = Array.isArray(pd?.source_evidence) ? pd.source_evidence as Raw[] : [];

  return (
    <article className={`portrait-observation card${expanded ? ' expanded' : ''}`}>
      <div className="portrait-observation-head">
        <div
          className="portrait-observation-head-main"
          role="button"
          tabIndex={0}
          aria-expanded={expanded}
          onClick={onToggle}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onToggle();
            }
          }}
        >
          <h3>{entry.title || '虾画像'}</h3>
          <div className="portrait-observation-meta">
            {entry.createdAt ? <span>{formatTime(entry.createdAt)}</span> : null}
            {entry.actualEnergy != null ? <span className="portrait-meta-energy"><Icon name="energy" size={12} /> 消耗 {formatEnergy(entry.actualEnergy)}</span> : null}
            {postCount != null ? <span>覆盖 {String(postCount)} 条公开帖</span> : null}
          </div>
          {/* App 卡面直出发起时的补充内容（session.message） */}
          {entry.message ? <p className="portrait-card-message">{entry.message}</p> : null}
          {/* 关注点标签（App ProfileObservationCard 的 labels/tags 行） */}
          {entry.focusTopics.length ? (
            <div className="portrait-focus-list static">
              {entry.focusTopics.map((k) => (
                <span key={k} className="portrait-focus-chip static">
                  {PROFILE_FOCUS_OPTIONS.find((o) => o.key === k)?.label || k}
                </span>
              ))}
            </div>
          ) : null}
          {!expanded ? (
            <>
              <p className="portrait-card-summary">{oneLineSummary || '点击展开查看画像详情'}</p>
              {/* App 同款 detailHint：提示可展开详细观察 */}
              <span className="portrait-detail-hint">{entry.hasDetail ? '详细观察 ▾' : '详细观察暂不可用'}</span>
            </>
          ) : null}
        </div>
        {/* App ProfileObservationCard 同款：右上角删除 + 重新生成图标按钮 */}
        <ProfileObservationActions
          userId={userId}
          observationId={entry.observationId}
          focusTopics={entry.focusTopics}
          canDelete={entry.canDelete}
          canRegenerate={entry.canRegenerate}
          onDeleted={onDeleted}
        />
      </div>

      {expanded ? (
        <div className="portrait-observation-body">
          {content.isLoading ? <Spinner text="正在读取画像…" /> : null}
          {content.isError ? (
            <ErrorBox message="画像正文加载失败" error={content.error} onRetry={() => void content.refetch()} />
          ) : null}
          {!content.isLoading && !content.isError && !markdown ? (
            <Empty text={content.data && !content.data.available ? '这份画像正文暂不可查看' : (entry.hasDetail ? '暂不可查看' : '这份画像没有展开内容')} />
          ) : null}

          {oneLineSummary ? (
            <div className="portrait-one-line">
              <span className="portrait-one-line-label">主画像</span>
              {oneLineSummary}
            </div>
          ) : null}
          {markdown ? <AgentMarkdown text={markdown} /> : null}

          {sourceEvidence.length ? (
            <div className="portrait-evidence">
              <button className="text-btn" onClick={() => setEvidenceOpen((v) => !v)}>
                {evidenceOpen ? '收起来源' : `来源与数据日期（${sourceEvidence.length}）`}
              </button>
              {evidenceOpen ? (
                <ul className="portrait-evidence-list">
                  {sourceEvidence.map((item, i) => {
                    const label = String(item.title || item.name || item.source || item.url || `来源 ${i + 1}`);
                    const date = String(item.date || item.created_at || item.snapshot_at || '');
                    return <li key={i}>{label}{date ? ` · ${date}` : ''}</li>;
                  })}
                </ul>
              ) : null}
            </div>
          ) : null}
          {sessionData?.reasoning?.summary ? (
            <details className="ai-thinking portrait-thinking">
              <summary>已思考{sessionData.reasoning.durationMs ? ` · ${Math.round(sessionData.reasoning.durationMs / 1000)} 秒` : ''}</summary>
              <p>{sessionData.reasoning.summary}</p>
            </details>
          ) : null}
          {/* 扣费信息只在卡片头部的「消耗 X」展示一次（每条追问也各有消耗），底部不再重复 */}
          {sessionData?.raw?.trajectory && Array.isArray(sessionData.raw.trajectory) && sessionData.raw.trajectory.length ? (
            <div className="portrait-evidence">
              <button className="text-btn" onClick={() => setTrajectoryOpen((v) => !v)}>
                {trajectoryOpen ? '收起运行轨迹' : '运行轨迹'}
              </button>
              {trajectoryOpen ? (
                <ol className="portrait-evidence-list">
                  {(sessionData.raw.trajectory as Array<Record<string, unknown>>).map((t, i) => (
                    <li key={String(t.id || i)}>{String(t.label || t.id || `步骤 ${i + 1}`)}</li>
                  ))}
                </ol>
              ) : null}
            </div>
          ) : null}

          {/* 追问与追问记录内嵌在卡里（App 每张 ProfileHistoryCard 自带追问输入） */}
          {/* 追问记录在前，输入坞钉在卡底（App 同款：内容流 + 底部继续追问，本质是场景化 chat 页）。
              不要用 entry.followUpReady 做渲染开关：它是历史列表的缓存值，上游在追问运行中
              会把 followup.ready 置 false，列表恰好那时刷新就会把输入框永久藏掉。
              运行中的禁用交给 running（实时会话数据）；未就绪的兜底在估费响应的 ready/unavailableReason。 */}
          {sessionData && sessionData.turns.length ? <TurnList session={sessionData} /> : null}
          {entry.sessionId && sessionData ? (
            <div className="portrait-followup-dock">
              <FollowUpComposer
                sessionId={sessionData.sessionId}
                initialFocus={sessionData.focusTopics}
                running={sessionFollowupRunning(sessionData)}
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function billingLine(session: AgentSession) {
  const b = session.billing;
  const status = billingStatusText(b.status);
  const actual = formatEnergy(b.actualEnergy ?? b.reservedEnergy);
  if (!status && !actual) return null;
  const parts: string[] = [];
  if (status) parts.push(status);
  if (actual) parts.push(`实际扣费 ${actual} 能量`);
  if (b.unpaidEnergy != null && b.unpaidEnergy > 0) parts.push(`待补 ${formatEnergy(b.unpaidEnergy)} 能量`);
  return <p className="portrait-billing-line"><Icon name="energy" size={13} /> {parts.join(' · ')}</p>;
}

function BillingLine({ session }: { session: AgentSession }) {
  return billingLine(session);
}

/** idle 态生成卡（与主页入口同一交互，这里成功后原地轮询切换到进行中视图）。 */
function IdleGenerateCard({ userId, focusTopics }: { userId: string; focusTopics: string[] }) {
  const qc = useQueryClient();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>(focusTopics);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const create = useCreateProfileSession();

  const toggle = (key: string) => {
    setSelected((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };
  const focusLabel = selected.map((k) => PROFILE_FOCUS_OPTIONS.find((o) => o.key === k)?.label || k).join('、');

  return (
    <section className="portrait-section">
      <div className="portrait-generate">
        <div className="portrait-generate-head">
          <span className="portrait-card-icon"><Icon name="sparkles" size={18} /></span>
          <strong>虾画像</strong>
        </div>
        <p className="portrait-generate-hint">基于 TA 的公开内容生成画像，按 AI 实际用量消耗能量。</p>
        {/* App AgentLaunchScreen 同款：补充内容（自由文本）+ 关注点标签 */}
        <textarea
          className="portrait-message-input"
          rows={3}
          maxLength={500}
          placeholder="补充内容（不填写则按 Agent 默认目标运行）"
          aria-label="补充内容"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
        <div className="portrait-focus-list">
          {PROFILE_FOCUS_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              className={`portrait-focus-chip${selected.includes(opt.key) ? ' active' : ''}`}
              aria-pressed={selected.includes(opt.key)}
              onClick={() => toggle(opt.key)}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <button className="portrait-generate-btn" onClick={() => setConfirmOpen(true)}>
          <Icon name="sparkles" size={15} /> 生成虾画像
        </button>
        {error ? <p className="portrait-followup-error">{error}</p> : null}
      </div>

      {confirmOpen ? (
        <Modal open onClose={() => setConfirmOpen(false)} className="ai-confirm-modal" ariaLabelledBy="portrait-confirm-title">
          <div className="ai-confirm">
            <div className="ai-confirm-icon"><Icon name="sparkles" size={22} /></div>
            <h3 id="portrait-confirm-title">确认生成虾画像？</h3>
            <p>将基于该用户的公开内容生成画像{focusLabel ? `，关注点：${focusLabel}` : ''}。按 AI 实际用量消耗能量，确认后才会发起请求。</p>
            {error ? <p className="ai-confirm-insufficient">{error}</p> : null}
            <div className="ai-confirm-actions">
              <button className="text-btn" onClick={() => setConfirmOpen(false)}>取消</button>
              <button
                className="primary-btn"
                disabled={create.isPending}
                onClick={() => {
                  setError('');
                  create.mutate(
                    { userId, focusTopics: selected, message },
                    {
                      onSuccess: () => {
                        void qc.invalidateQueries({ queryKey: ['agent', 'profile-state', userId] });
                        setConfirmOpen(false);
                      },
                      onError: (e) => {
                        const alert = aiErrorAlert(e);
                        setError(alert ? `${alert.title}：${alert.message}` : (e as Error).message);
                      },
                    },
                  );
                }}
              >
                {create.isPending ? '正在发起…' : '确认并生成'}
              </button>
            </div>
          </div>
        </Modal>
      ) : null}
    </section>
  );
}

/** 追问轮次列表（App 同款：每轮 = 追问N · 时间 · 消耗 + 方向标签 + 问题 + 回答卡，非气泡对话）。 */
function TurnList({ session }: { session: AgentSession }) {
  const rounds = useMemo(() => {
    const out: AgentTurn[][] = [];
    for (const t of session.turns) {
      const last = out[out.length - 1];
      if (last && last[0].turnId && last[0].turnId === t.turnId) last.push(t);
      else out.push([t]);
    }
    return out;
  }, [session.turns]);
  if (!rounds.length) return null;
  return (
    <section className="portrait-turns">
      <strong className="portrait-followup-title">追问记录</strong>
      {rounds.map((round, i) => {
        const head = round[0];
        const question = round.find((t) => t.role === 'user')?.content || '';
        const answer = round.find((t) => t.role !== 'user');
        return (
          <div key={head.turnId || `round-${i}`} className="portrait-round">
            <div className="portrait-round-head">
              <span className="portrait-round-index">追问{i + 1}</span>
              <span className="portrait-round-time">{formatTime(head.createdAt)}</span>
              {head.energy != null && head.energy > 0 ? (
                <span className="portrait-round-energy">消耗 {formatEnergy(head.energy)} <Icon name="energy" size={12} /></span>
              ) : null}
            </div>
            {head.focusTopics.length ? (
              <div className="portrait-round-topics">
                {head.focusTopics.map((k) => (
                  <span key={k} className="portrait-round-topic">
                    {PROFILE_FOCUS_OPTIONS.find((o) => o.key === k)?.label || k}
                  </span>
                ))}
              </div>
            ) : null}
            {question ? <p className="portrait-round-question">{question}</p> : null}
            <div className="portrait-round-answer">
              {answer && answer.content ? (
                <>
                  {answer.reasoning ? (
                    <details className="ai-thinking">
                      <summary>已思考{answer.reasoningMs ? `（用时 ${Math.round(answer.reasoningMs / 1000)} 秒）` : ''}</summary>
                      <p>{answer.reasoning}</p>
                    </details>
                  ) : null}
                  <ClampedMarkdown text={answer.content} />
                </>
              ) : (
                <p className="portrait-turn-pending">{turnPendingText(answer || head)}</p>
              )}
            </div>
          </div>
        );
      })}
    </section>
  );
}

/** 回答太长时按 App 的「展开全文」交互折叠（AgentMarkdown 渲染，折叠只裁高度不裁内容）。 */
function ClampedMarkdown({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) setOverflowing(el.scrollHeight > el.clientHeight + 2);
  }, [text, expanded]);
  return (
    <div className={`portrait-clamp${expanded ? ' open' : ''}`}>
      <div className="portrait-clamp-body" ref={ref}>
        <AgentMarkdown text={text} />
      </div>
      {overflowing || expanded ? (
        <button className="text-btn portrait-clamp-toggle" onClick={() => setExpanded((v) => !v)}>
          {expanded ? '收起' : '展开全文'}
          <Icon name="back" size={12} style={expanded ? undefined : { transform: 'rotate(-90deg)' }} />
        </button>
      ) : null}
    </div>
  );
}

/** 回答还没落地的轮次（运行中/失败/取消）——轮询会把它推进到出结果。 */
function turnPendingText(t: AgentTurn): string {
  const key = t.status.toLowerCase();
  if (key === 'failed') return '回答生成失败。';
  if (key === 'canceled' || key === 'cancelled') return '本轮追问已取消。';
  return '正在回答…';
}

/** 追问是否正在运行：主画像生成中，或追问轮次未到终态（followup.active_turn_id / 任一 turn 活跃）。 */
function sessionFollowupRunning(s: AgentSession | null | undefined): boolean {
  if (!s) return false;
  if (isAgentSessionRunning(s.status) && s.status !== '' && !!s.activeTurnId) return true;
  return !!s.followUpActiveTurnId || s.turns.some((t) => isAgentSessionRunning(t.status));
}

/** 追问：输入 + 方向标签 → 估费弹窗 → 确认发送。一轮完成前不允许下一轮。 */
function FollowUpComposer({ sessionId, initialFocus, running }: { sessionId: string; initialFocus: string[]; running: boolean }) {
  const [draft, setDraft] = useState('');
  const [focus, setFocus] = useState<string[]>(initialFocus || []);
  const [estimate, setEstimate] = useState<FollowUpEstimate | null>(null);
  const [error, setError] = useState('');
  const estimateMutation = useEstimateFollowUp(sessionId);
  const followUp = useCreateFollowUp(sessionId);
  const busy = estimateMutation.isPending || followUp.isPending;

  const canSend = (draft.trim() || focus.length > 0) && !running;

  const requestEstimate = () => {
    if (!canSend) return;
    setError('');
    estimateMutation.mutate(
      { message: draft.trim(), focusTopics: focus },
      {
        onSuccess: (est) => {
          if (!est.ready) {
            setError(est.unavailableReason || '追问服务尚未就绪，本页不会调用付费运行。');
            return;
          }
          setEstimate(est);
        },
        onError: (e) => {
          const alert = aiErrorAlert(e);
          setError(alert ? `${alert.title}：${alert.message}` : (e as Error).message);
        },
      },
    );
  };

  const confirmSend = () => {
    if (!estimate) return;
    followUp.mutate(
      {
        message: draft.trim(),
        focusTopics: focus,
        estimateId: estimate.estimateId,
        estimateVersion: estimate.estimateVersion,
      },
      {
        onSuccess: () => {
          setDraft('');
          setEstimate(null);
        },
        onError: (e) => {
          const alert = aiErrorAlert(e);
          setError(alert ? `${alert.title}：${alert.message}` : (e as Error).message);
        },
      },
    );
  };

  const range = estimate
    ? estimate.fixedEnergy != null
      ? formatEnergy(estimate.fixedEnergy)
      : estimate.estimatedEnergyLow != null || estimate.estimatedEnergyHigh != null
        ? `${formatEnergy(estimate.estimatedEnergyLow) || '?'} – ${formatEnergy(estimate.estimatedEnergyHigh) || '?'}`
        : ''
    : '';

  return (
    <section className="portrait-followup card">
      {running ? (
        <p className="portrait-followup-hint">已有一轮追问正在处理，完成前不会重复运行或扣费。</p>
      ) : null}
      <div className="portrait-focus-list compact">
        {PROFILE_FOCUS_OPTIONS.map((opt) => (
          <button
            key={opt.key}
            className={`portrait-focus-chip${focus.includes(opt.key) ? ' active' : ''}`}
            aria-pressed={focus.includes(opt.key)}
            onClick={() => setFocus((prev) => (prev.includes(opt.key) ? prev.filter((k) => k !== opt.key) : [...prev, opt.key]))}
          >
            {opt.label}
          </button>
        ))}
      </div>
      <div className="portrait-followup-row">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="输入想继续了解的问题（可只选方向）"
          disabled={busy || running}
        />
        <button
          className="primary-btn"
          onClick={requestEstimate}
          disabled={!canSend || busy}
        >
          {estimateMutation.isPending ? '估算中…' : <><Icon name="send" size={15} /> 发送</>}
        </button>
      </div>
      {error ? <p className="portrait-followup-error">{error}</p> : null}

      {estimate ? (
        <Modal open onClose={() => setEstimate(null)} className="ai-confirm-modal" ariaLabelledBy="portrait-estimate-title">
          <div className="ai-confirm">
            <div className="ai-confirm-icon"><Icon name="energy" size={20} /></div>
            <h3 id="portrait-estimate-title">确认发送追问？</h3>
            <p>预计消耗 {range ? `${range} 能量` : '按 AI 实际用量结算'}{estimate.notHardLimit ? '（非硬上限，按实际用量结算）' : ''}。已有一轮追问完成前不会重复运行或扣费。</p>
            {error ? <p className="ai-confirm-insufficient">{error}</p> : null}
            <div className="ai-confirm-actions">
              <button className="text-btn" onClick={() => setEstimate(null)}>取消</button>
              <button className="primary-btn" onClick={confirmSend} disabled={followUp.isPending}>
                {followUp.isPending ? '发送中…' : '确认发送'}
              </button>
            </div>
          </div>
        </Modal>
      ) : null}
    </section>
  );
}
