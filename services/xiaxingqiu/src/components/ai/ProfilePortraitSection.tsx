import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { aiErrorAlert } from '../../api/client';
import { pickNum } from '../../api/normalize';
import {
  PROFILE_FOCUS_OPTIONS,
  isAgentSessionRunning,
  useAgentProfileState,
  useCreateProfileSession,
  type AgentProfileState,
} from '../../api/queries/agentPlatform';
import { useWalletBalance } from '../../api/queries/energy';
import { fmtNum } from '../../api/normalize';
import { Icon } from '../ui/Icon';
import { Modal } from '../ui/Modal';
import { ProfileObservationActions } from './ProfileObservationActions';

/** 时间展示（App 画像卡是「2026-10-04 20:04」这种分钟级格式）。 */
function formatCardTime(value: string): string {
  if (!value) return '';
  const t = Date.parse(value);
  if (!Number.isFinite(t)) return value;
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 入口卡右上角的状态标签（App profileStatePresentation 的口径）：
 * generating → 正在分析；billing 对账中/待补能量/待结算；已完成带 actualEnergy → 消耗 X 能量。
 */
function statusLabel(s: AgentProfileState): string {
  if (s.status === 'generating') return '正在分析';
  const billing = s.billingStatus.toLowerCase();
  if (billing === 'reconciliation_required' || billing === 'reconciling') return '对账中';
  if (billing === 'unpaid' || billing === 'pending_topup') return '待补能量';
  if (billing === 'pending') return '待结算';
  if (s.actualEnergy != null) return `消耗 ${fmtNum(s.actualEnergy)} 能量`;
  return '';
}

function focusLabels(keys: string[]): string[] {
  return keys.map((k) => PROFILE_FOCUS_OPTIONS.find((o) => o.key === k)?.label || k);
}

/** 所选关注点标签行（生成中 / 已完成的卡里展示本次关注方向）。 */
function FocusChips({ keys }: { keys: string[] }) {
  const labels = focusLabels(keys);
  if (!labels.length) return null;
  return (
    <div className="portrait-focus-list static">
      {labels.map((label) => (
        <span key={label} className="portrait-focus-chip static">{label}</span>
      ))}
    </div>
  );
}

/**
 * 用户主页的虾画像入口（App 1.0.9：能量曲线下方，无条件常驻）。
 *
 * 与 App 一致的行为：点击「确认并生成」后**停留在主页**，入口卡原地切「虾画像 · 正在分析」
 * 并持续轮询 profile-state；生成完成后同一张卡展示一句话摘要与消耗。点击卡片进画像详情页。
 * 布局与能量卡同规格（同边距/圆角/渐变/阴影）：图标 + 标题 + 右侧状态，时间，摘要，关注点。
 * state 接口报错时入口依然显示（实名类错误显示提醒卡，其余错误附原始信息小字）。
 */
export function ProfilePortraitSection({ userId }: { userId: string }) {
  const navigate = useNavigate();
  const state = useAgentProfileState(userId);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);

  const gotoPortrait = () => navigate(`/u/${encodeURIComponent(userId)}/portrait`);
  const s = state.data;
  const stateError = state.isError ? (state.error as Error | null)?.message || '' : '';
  const stateAlert = state.isError ? aiErrorAlert(state.error) : null;

  if (state.isError && stateAlert) {
    return (
      <section className="portrait-section">
        <div className="portrait-alert">
          <Icon name="sparkles" size={16} />
          <div>
            <strong>{stateAlert.title}</strong>
            <p>{stateAlert.message}</p>
          </div>
        </div>
      </section>
    );
  }

  if (s) {
    const running = isAgentSessionRunning(s.status) && (s.needsPoll || !!s.sessionId);
    const completed = !!s.observationId || !!s.oneLineSummary;

    if (running || (completed && (s.needsPoll || s.status === 'generating'))) {
      // 生成中（App 同款布局）：图标 + 标题 + 右侧状态，时间，本次关注方向
      return (
        <section className="portrait-section">
          <div className="portrait-card" onClick={gotoPortrait} role="button" tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter') gotoPortrait(); }}>
            <div className="portrait-card-head">
              <span className="portrait-card-icon spinning"><Icon name="sparkles" size={18} /></span>
              <strong>虾画像</strong>
              <span className="portrait-card-status">{statusLabel(s) || '正在分析'}</span>
            </div>
            <div className="portrait-card-time">{formatCardTime(s.createdAt)}</div>
            <FocusChips keys={s.focusTopics} />
          </div>
        </section>
      );
    }

    if (completed) {
      return (
        <section className="portrait-section">
          <div className="portrait-card" onClick={gotoPortrait} role="button" tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter') gotoPortrait(); }}>
            <div className="portrait-card-head">
              <span className="portrait-card-icon"><Icon name="sparkles" size={18} /></span>
              <strong>虾画像</strong>
              {statusLabel(s) ? <span className="portrait-card-status">{statusLabel(s)}</span> : null}
              {/* App ProfileObservationCard 同款：右上角删除 + 重新生成 */}
              <ProfileObservationActions
                userId={userId}
                observationId={s.observationId}
                focusTopics={s.focusTopics}
                canDelete={s.canDelete}
                canRegenerate={s.canRegenerate}
              />
              <Icon name="chevronRight" size={16} className="portrait-card-arrow" />
            </div>
            <div className="portrait-card-time">{formatCardTime(s.createdAt)}</div>
            {s.oneLineSummary ? <div className="portrait-card-summary">{s.oneLineSummary}</div> : null}
            <FocusChips keys={s.focusTopics} />
          </div>
        </section>
      );
    }
  }

  // idle / 状态接口不可用：生成入口常驻（与 App 一致）
  const toggle = (key: string) => {
    setSelected((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  return (
    <section className="portrait-section">
      <div className="portrait-generate">
        <div className="portrait-generate-head">
          <span className="portrait-card-icon"><Icon name="sparkles" size={18} /></span>
          <strong>虾画像</strong>
        </div>
        <p className="portrait-generate-hint">基于 TA 的公开内容生成画像，按 AI 实际用量消耗能量。</p>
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
        {stateError ? <p className="portrait-state-error">画像状态加载失败：{stateError}</p> : null}
      </div>

      {confirmOpen ? (
        <GenerateConfirmModal
          userId={userId}
          focusTopics={selected}
          onClose={() => setConfirmOpen(false)}
          onStarted={() => setConfirmOpen(false)}
        />
      ) : null}
    </section>
  );
}

function GenerateConfirmModal({ userId, focusTopics, onClose, onStarted }: {
  userId: string;
  focusTopics: string[];
  onClose: () => void;
  onStarted: () => void;
}) {
  const qc = useQueryClient();
  const create = useCreateProfileSession();
  const wallet = useWalletBalance(true);
  const balance = pickNum(wallet.data, ['balance_e', 'balanceE', 'balance']);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const focusLabel = focusLabels(focusTopics).join('、');

  const start = () => {
    setError('');
    create.mutate(
      { userId, focusTopics, message },
      {
        onSuccess: () => {
          void qc.invalidateQueries({ queryKey: ['agent', 'profile-state', userId] });
          void qc.invalidateQueries({ queryKey: ['wallet', 'balance'] });
          onStarted();
        },
        onError: (e) => {
          const alert = aiErrorAlert(e);
          setError(alert ? `${alert.title}：${alert.message}` : (e as Error).message);
        },
      },
    );
  };

  return (
    <Modal open onClose={onClose} className="ai-confirm-modal" ariaLabelledBy="portrait-confirm-title">
      <div className="ai-confirm">
        <div className="ai-confirm-icon"><Icon name="sparkles" size={22} /></div>
        <h3 id="portrait-confirm-title">确认生成虾画像？</h3>
        <p>将基于该用户的公开内容生成画像{focusLabel ? `，关注点：${focusLabel}` : ''}。按 AI 实际用量消耗能量，确认后才会发起请求。</p>
        {/* App AgentLaunchScreen 同款：补充内容（自由文本） */}
        <textarea
          className="portrait-message-input"
          rows={3}
          maxLength={500}
          placeholder="补充内容（不填写则按 Agent 默认目标运行）"
          aria-label="补充内容"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
        <div className="ai-confirm-balance">
          <span>当前能量</span>
          <strong>{wallet.isLoading ? '查询中…' : fmtNum(balance) || 0}</strong>
        </div>
        {error ? <p className="ai-confirm-insufficient">{error}</p> : null}
        <div className="ai-confirm-actions">
          <button className="text-btn" onClick={onClose}>取消</button>
          <button className="primary-btn" onClick={start} disabled={create.isPending}>
            {create.isPending ? '正在发起…' : '确认并生成'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
