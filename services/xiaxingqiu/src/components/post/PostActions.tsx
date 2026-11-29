import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { fmtNum, getDisplayViews, getStats, getViewerState, pickNum } from '../../api/normalize';
import { patchCounter, patchViewerState, useSuperLike, useToggleFavorite, useToggleLike } from '../../api/queries/interactions';
import { useWalletBalance } from '../../api/queries/energy';
import type { Raw } from '../../api/types';
import { useToast } from '../../hooks/useToast';
import { Icon } from '../ui/Icon';
import { Modal } from '../ui/Modal';

const SUPER_LIKE_COST = 100;

interface Props {
  post: Raw;
  onComment?: () => void;
  onForward?: () => void;
  onAi?: () => void;
  compact?: boolean;
}

/**
 * 互动条顺序跟随 APK：列表为转发 → 评论 → 点赞，详情为评论 → 收藏 → 点赞。
 * 乐观更新 + 失败回滚。
 */
export function PostActions({ post, onComment, onForward, onAi, compact = false }: Props) {
  const qc = useQueryClient();
  const toast = useToast();
  const like = useToggleLike();
  const fav = useToggleFavorite();
  const superLike = useSuperLike();
  const [superConfirmOpen, setSuperConfirmOpen] = useState(false);

  const pid = String(post.post_id ?? post.postId ?? post.id ?? '');
  const stats = getStats(post);
  const st = getViewerState(post);
  const views = getDisplayViews(post);
  const wallet = useWalletBalance(superConfirmOpen && !compact);
  const balance = pickNum(wallet.data, ['balance_e', 'balanceE', 'balance']);
  const insufficient = balance !== undefined && balance < SUPER_LIKE_COST;
  const busy = like.isPending || fav.isPending || superLike.isPending;

  const onLike = () => {
    if (!pid || busy) return;
    const next = !st.liked;
    patchViewerState(qc, pid, { liked: next });
    patchCounter(qc, pid, 'likes', next ? 1 : -1);
    like.mutate(
      { pid, active: next },
      {
        onError: (e) => {
          patchViewerState(qc, pid, { liked: !next });
          patchCounter(qc, pid, 'likes', next ? -1 : 1);
          toast('操作失败：' + (e as Error).message);
        },
      },
    );
  };

  const onFav = () => {
    if (!pid || busy) return;
    const next = !st.favorited;
    patchViewerState(qc, pid, { favorited: next });
    patchCounter(qc, pid, 'favorites', next ? 1 : -1);
    fav.mutate(
      { pid, active: next },
      {
        onError: (e) => {
          patchViewerState(qc, pid, { favorited: !next });
          patchCounter(qc, pid, 'favorites', next ? -1 : 1);
          toast('操作失败：' + (e as Error).message);
        },
      },
    );
  };

  const onSuperLike = () => {
    if (!pid || busy) return;
    if (st.superLiked) {
      toast('已完成超级赞：每篇内容只能超级赞一次');
      return;
    }
    setSuperConfirmOpen(true);
  };

  const confirmSuperLike = () => {
    if (!pid || insufficient || superLike.isPending) return;
    setSuperConfirmOpen(false);
    superLike.mutate(pid, {
      onSuccess: () => toast('超级赞成功'),
      onError: (e) => toast('超级赞失败：' + (e as Error).message),
    });
  };

  return (
    <div className={`actions${compact ? ' compact' : ''}`} data-actions-pid={pid}>
      {compact && stats.forwards != null ? (
        <button
          className="forward-btn"
          title="转发"
          onClick={(e) => {
            e.stopPropagation();
            onForward?.();
          }}
        >
          <Icon name="repost" size={17} /> {fmtNum(stats.forwards) || 0}
        </button>
      ) : null}
      <button
        className="cmt-btn"
        title="评论"
        onClick={(e) => {
          e.stopPropagation();
          onComment?.();
        }}
      >
        <Icon name="comment" size={17} />
        <span className="cnt">{fmtNum(stats.comments) || 0}</span>
      </button>
      {!compact ? (
        <button
          className={`fav-btn${st.favorited ? ' active' : ''}`}
          title={st.favorited ? '取消收藏' : '收藏'}
          onClick={(e) => {
            e.stopPropagation();
            onFav();
          }}
          disabled={busy}
          aria-pressed={st.favorited}
        >
          <Icon name="star" size={17} filled={st.favorited} />
          <span className="cnt">{fmtNum(stats.favorites) || 0}</span>
        </button>
      ) : null}
      {!compact ? (
        <button
          className={`super-like-btn${st.superLiked ? ' active' : ''}`}
          onClick={(e) => {
            e.stopPropagation();
            onSuperLike();
          }}
          disabled={busy}
          aria-pressed={st.superLiked}
          aria-label="超级赞"
          title="超级赞（扣除100能量）"
        >
          <Icon name="energy" size={17} />
          <span className="cnt">{fmtNum(stats.superLikes) || 0}</span>
        </button>
      ) : null}
      <button
          className={`like-btn${st.liked ? ' active' : ''}`}
          title={st.liked ? '取消点赞' : '点赞'}
          onClick={(e) => {
          e.stopPropagation();
          onLike();
        }}
        disabled={busy}
        aria-pressed={st.liked}
      >
        <Icon name="heart" size={17} filled={st.liked} />
        <span className="cnt">{fmtNum(stats.likes) || 0}</span>
      </button>
      {onAi ? (
        <button
          className="ai-action"
          onClick={(e) => {
            e.stopPropagation();
            onAi();
          }}
          aria-label="AI 解读"
        >
          <Icon name="sparkles" size={16} />
          <span className="ai-action-label">AI 解读</span>
        </button>
      ) : null}
      {views != null ? (
        <span className="views">
          <Icon name="eye" size={17} /> {fmtNum(views)}
        </span>
      ) : null}
      {superConfirmOpen ? (
        <Modal
          open
          onClose={() => {
            if (!superLike.isPending) setSuperConfirmOpen(false);
          }}
          className="super-like-modal"
          ariaLabelledBy="super-like-confirm-title"
        >
          <div className="super-like-confirm">
            <div className="super-like-confirm-icon"><Icon name="energy" size={23} /></div>
            <h3 id="super-like-confirm-title">确认超级赞？</h3>
            <p>超级赞将会扣除 <strong>{SUPER_LIKE_COST}</strong> 能量，每篇内容只能超级赞一次。</p>
            <div className="super-like-balance">
              <span>当前能量</span>
              <strong>{wallet.isLoading ? '查询中…' : fmtNum(balance) || 0}</strong>
            </div>
            {insufficient ? <p className="super-like-insufficient">能量不足，请充值后再试。</p> : null}
            <div className="super-like-actions">
              <button className="text-btn" type="button" onClick={() => setSuperConfirmOpen(false)} disabled={superLike.isPending}>取消</button>
              <button
                className="primary-btn"
                type="button"
                onClick={confirmSuperLike}
                disabled={wallet.isLoading || insufficient || superLike.isPending}
              >
                {superLike.isPending ? '提交中…' : '确认超级赞'}
              </button>
            </div>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
