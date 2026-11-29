import { useState } from 'react';
import { REPORT_REASONS, useReport } from '../../api/queries/moderation';
import { countChars } from '../../api/normalize';
import { useSetPostPinnedMutation } from '../../api/queries/posts';
import { useBlockUser, USER_BLOCK_CONFIRM } from '../../api/queries/users';
import { useToast } from '../../hooks/useToast';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { Modal } from '../ui/Modal';

interface Props {
  open: boolean;
  onClose: () => void;
  postId: string;
  authorId: string;
  authorName: string;
  canViewEditHistory?: boolean;
  onViewEditHistory?: () => void;
  /** 自己的帖子且仍在编辑窗口内时才显示「编辑」入口（App 的 canEdit 门控）。 */
  canEdit?: boolean;
  /** 编辑入口文案：评论类内容是「编辑」，其余是「编辑帖子」（App 的 getPostMoreActionItems）。 */
  editLabel?: string;
  onEdit?: () => void;
  /** 自己的帖子：App 的 getPostMoreActionItems 作者分支不显示拉黑/举报，只显示编辑/置顶/编辑历史。 */
  isAuthor?: boolean;
  /** App 的 getPostMoreActionItems：置顶行只在作者分支、且 canPin 为真时出现。 */
  canPin?: boolean;
  /** 已置顶到主页（决定行文案是「取消置顶」还是「主页置顶」）。 */
  isPinned?: boolean;
}

export function PostModerationSheet({
  open,
  onClose,
  postId,
  authorId,
  authorName,
  canViewEditHistory,
  onViewEditHistory,
  canEdit,
  editLabel = '编辑帖子',
  onEdit,
  isAuthor,
  canPin,
  isPinned,
}: Props) {
  const toast = useToast();
  const block = useBlockUser();
  const report = useReport();
  const setPinned = useSetPostPinnedMutation();
  const [view, setView] = useState<'menu' | 'block' | 'report'>('menu');
  const [reason, setReason] = useState<string>(REPORT_REASONS[0].value);
  const [description, setDescription] = useState('');

  const close = () => {
    setView('menu');
    setDescription('');
    onClose();
  };

  // App 的 handleSetPinned：mutateAsync({postId}) → 成功 toast「已置顶到主页/已取消置顶」并收起；
  // 失败 Alert(title=「置顶失败/取消置顶失败」, error.message || 兜底)——web 用 toast 呈现同样文案。
  const togglePin = () => {
    if (!postId || setPinned.isPending) return;
    const next = !isPinned;
    setPinned.mutate(
      { postId, pinned: next },
      {
        onSuccess: () => {
          toast(next ? '已置顶到主页' : '已取消置顶');
          close();
        },
        onError: (error) =>
          toast(`${next ? '置顶失败' : '取消置顶失败'}：${(error as Error).message || '请稍后重试'}`),
      },
    );
  };

  const submitReport = () => {
    report.mutate(
      { targetType: 'post', targetId: postId, reasonType: reason, description: description.trim() },
      {
        onSuccess: () => {
          toast('举报已提交，感谢你的反馈');
          close();
        },
        onError: (error) => toast(`举报失败：${(error as Error).message}`),
      },
    );
  };

  const confirmBlock = () => {
    if (!authorId) return toast('暂时无法识别作者');
    block.mutate(authorId, {
      onSuccess: () => {
        toast(`已拉黑 ${authorName || '该作者'}`);
        close();
      },
      onError: (error) => toast(`拉黑失败：${(error as Error).message}`),
    });
  };

  return (
    <Modal open={open} onClose={close} className="post-more-modal" ariaLabel="帖子更多操作">
      <div className="sheet moderation-sheet">
        <header className="sheet-head">
          {view === 'menu' ? <span /> : <button className="link" onClick={() => setView('menu')}>返回</button>}
          <span className="title">{view === 'report' ? '举报帖子' : view === 'block' ? '拉黑作者' : '更多操作'}</span>
          <button className="icon-btn" onClick={close} aria-label="关闭"><Icon name="close" size={19} /></button>
        </header>

        {view === 'menu' ? (
          <div className="moderation-menu">
            {/* 行序对齐 App 的 getPostMoreActionItems：作者分支 编辑→置顶→编辑历史；
                非作者分支 举报→拉黑→编辑历史。 */}
            {canEdit ? (
              <button
                className="moderation-action"
                onClick={() => {
                  close();
                  onEdit?.();
                }}
              >
                <Icon name="edit" size={20} /><span>{editLabel}</span>
              </button>
            ) : null}
            {canPin ? (
              <button className="moderation-action" disabled={setPinned.isPending} onClick={togglePin}>
                <Icon name="pin" size={20} /><span>{isPinned ? '取消置顶' : '主页置顶'}</span>
              </button>
            ) : null}
            {!isAuthor ? (
              <button className="moderation-action" onClick={() => setView('report')}>
                <Icon name="flag" size={20} /><span>举报帖子</span>
              </button>
            ) : null}
            {!isAuthor ? (
              <button className="moderation-action" disabled={!authorId} onClick={() => setView('block')}>
                <Icon name="block" size={20} /><span>拉黑作者</span>
              </button>
            ) : null}
            {canViewEditHistory ? (
              <button
                className="moderation-action"
                onClick={() => {
                  close();
                  onViewEditHistory?.();
                }}
              >
                <Icon name="history" size={20} /><span>查看编辑历史</span>
              </button>
            ) : null}
          </div>
        ) : null}

        {view === 'block' ? (
          <div className="moderation-confirm">
            <div className="moderation-icon"><Icon name="block" size={24} /></div>
            <h3>{USER_BLOCK_CONFIRM.title}</h3>
            <p>{USER_BLOCK_CONFIRM.message}</p>
            <div className="moderation-actions">
              <Button variant="secondary" onClick={() => setView('menu')}>取消</Button>
              <Button variant="primary" disabled={block.isPending} onClick={confirmBlock}>{block.isPending ? '处理中…' : USER_BLOCK_CONFIRM.confirmText}</Button>
            </div>
          </div>
        ) : null}

        {view === 'report' ? (
          <div className="report-form">
            <label className="form-field"><span>举报原因</span>
              <select className="c-input" value={reason} onChange={(event) => setReason(event.target.value)}>
                {REPORT_REASONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
              </select>
            </label>
            <label className="form-field"><span>补充说明（选填）</span>
              <textarea className="c-input" rows={4} maxLength={200} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="请描述具体问题" />
              <small>{countChars(description)}/200</small>
            </label>
            <Button variant="primary" className="report-submit" disabled={report.isPending} onClick={submitReport}>
              {report.isPending ? '提交中…' : '提交举报'}
            </Button>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
