import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { aiErrorAlert } from '../../api/client';
import { fmtNum, pickNum } from '../../api/normalize';
import {
  PROFILE_FOCUS_OPTIONS,
  useCreateProfileSession,
  useDeleteProfileObservation,
} from '../../api/queries/agentPlatform';
import { useWalletBalance } from '../../api/queries/energy';
import { Icon } from '../ui/Icon';
import { Modal } from '../ui/Modal';

/**
 * 画像卡右上角操作条（App ProfileObservationCard 的 actions）：
 * 删除（trash-outline，testID xia-profile-delete）+ 重新生成（刷新图标，xia-profile-regenerate），
 * 分别由 canDelete / canRegenerate 门控。删除与重新生成都走确认弹窗（App 同款文案）。
 */
export function ProfileObservationActions({ userId, observationId, focusTopics, canDelete, canRegenerate, onDeleted }: {
  userId: string;
  observationId: string;
  focusTopics: string[];
  canDelete: boolean;
  canRegenerate: boolean;
  onDeleted?: () => void;
}) {
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [regenOpen, setRegenOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>(focusTopics);
  const [message, setMessage] = useState('');
  const [regenError, setRegenError] = useState('');
  const del = useDeleteProfileObservation();
  const create = useCreateProfileSession();
  const wallet = useWalletBalance(regenOpen);
  const balance = pickNum(wallet.data, ['balance_e', 'balanceE', 'balance']);
  const qc = useQueryClient();

  if (!canDelete && !canRegenerate) return null;

  const toggle = (key: string) => {
    setSelected((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };
  const focusLabel = selected
    .map((k) => PROFILE_FOCUS_OPTIONS.find((o) => o.key === k)?.label || k)
    .join('、');

  return (
    <div className="portrait-actions">
      {canDelete ? (
        <button
          className="portrait-action-btn danger"
          aria-label="删除本次画像及追问"
          title="删除本次画像及追问"
          onClick={(e) => { e.stopPropagation(); setDeleteOpen(true); }}
        >
          <Icon name="trash" size={24} />
        </button>
      ) : null}
      {canRegenerate ? (
        <button
          className="portrait-action-btn"
          aria-label="重新生成虾画像"
          title="重新生成虾画像"
          onClick={(e) => { e.stopPropagation(); setRegenOpen(true); }}
        >
          <Icon name="refresh" size={24} />
        </button>
      ) : null}

      {deleteOpen ? (
        <Modal open onClose={() => setDeleteOpen(false)} className="ai-confirm-modal" ariaLabelledBy="portrait-delete-title">
          <div className="ai-confirm">
            <div className="ai-confirm-icon"><Icon name="trash" size={22} /></div>
            <h3 id="portrait-delete-title">删除本次虾画像？</h3>
            <p>本次画像和后续追问将被删除，能量账单保持不变。删除后会显示上一份成功画像，没有历史则恢复生成入口。</p>
            <div className="ai-confirm-actions">
              <button className="text-btn" onClick={() => setDeleteOpen(false)}>取消</button>
              <button
                className="primary-btn ai-delete-confirm"
                disabled={del.isPending}
                onClick={() => del.mutate(observationId, {
                  onSuccess: () => {
                    setDeleteOpen(false);
                    void qc.invalidateQueries({ queryKey: ['agent'] });
                    onDeleted?.();
                  },
                })}
              >
                {del.isPending ? '删除中…' : '删除'}
              </button>
            </div>
          </div>
        </Modal>
      ) : null}

      {regenOpen ? (
        <Modal open onClose={() => setRegenOpen(false)} className="ai-confirm-modal" ariaLabelledBy="portrait-regen-title">
          <div className="ai-confirm">
            <div className="ai-confirm-icon"><Icon name="refresh" size={22} /></div>
            <h3 id="portrait-regen-title">重新生成本次画像</h3>
            <p>重新生成本次画像（可调整关注点）{focusLabel ? `，当前关注：${focusLabel}` : ''}，按 AI 实际用量消耗能量。</p>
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
            <div className="ai-confirm-balance">
              <span>当前能量</span>
              <strong>{wallet.isLoading ? '查询中…' : fmtNum(balance) || 0}</strong>
            </div>
            {regenError ? <p className="ai-confirm-insufficient">{regenError}</p> : null}
            <div className="ai-confirm-actions">
              <button className="text-btn" onClick={() => setRegenOpen(false)}>取消</button>
              <button
                className="primary-btn"
                disabled={create.isPending}
                onClick={() => {
                  setRegenError('');
                  create.mutate({ userId, focusTopics: selected, message }, {
                    onSuccess: () => {
                      void qc.invalidateQueries({ queryKey: ['agent', 'profile-state', userId] });
                      void qc.invalidateQueries({ queryKey: ['wallet', 'balance'] });
                      setRegenOpen(false);
                    },
                    onError: (e) => {
                      const alert = aiErrorAlert(e);
                      setRegenError(alert ? `${alert.title}：${alert.message}` : (e as Error).message);
                    },
                  });
                }}
              >
                {create.isPending ? '正在提交…' : '确认并生成画像'}
              </button>
            </div>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
