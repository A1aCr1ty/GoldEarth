import { useState } from 'react';
import { REPORT_REASONS, useReport } from '../../api/queries/moderation';
import { countChars } from '../../api/normalize';
import { useToast } from '../../hooks/useToast';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { Modal } from '../ui/Modal';

/** 举报评论/回复（App 评论更多菜单的「举报评论」→ target_type='comment'）。 */
export function CommentReportSheet({ open, onClose, commentId, authorName }: {
  open: boolean;
  onClose: () => void;
  commentId: string;
  authorName?: string;
}) {
  const toast = useToast();
  const report = useReport();
  const [reason, setReason] = useState<string>(REPORT_REASONS[0].value);
  const [description, setDescription] = useState('');

  const close = () => {
    setDescription('');
    onClose();
  };

  const submit = () => {
    report.mutate(
      { targetType: 'comment', targetId: commentId, reasonType: reason, description: description.trim() },
      {
        onSuccess: () => {
          toast('举报已提交，感谢你的反馈');
          close();
        },
        onError: (error) => toast(`举报失败：${(error as Error).message}`),
      },
    );
  };

  return (
    <Modal open={open} onClose={close} className="post-more-modal" ariaLabel="举报评论">
      <div className="sheet moderation-sheet">
        <header className="sheet-head">
          <span />
          <span className="title">举报{authorName ? ` ${authorName}` : ''} 的评论</span>
          <button className="icon-btn" onClick={close} aria-label="关闭"><Icon name="close" size={19} /></button>
        </header>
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
          <Button variant="primary" className="report-submit" disabled={report.isPending} onClick={submit}>
            {report.isPending ? '提交中…' : '提交举报'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
