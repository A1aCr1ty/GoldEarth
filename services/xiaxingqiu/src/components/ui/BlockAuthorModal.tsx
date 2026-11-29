import { useBlockUser, USER_BLOCK_CONFIRM } from '../../api/queries/users';
import { useToast } from '../../hooks/useToast';
import { Button } from './Button';
import { Icon } from './Icon';
import { Modal } from './Modal';

/** 拉黑作者确认弹窗（评论更多菜单、个人主页更多菜单共用；文案对齐 App）。 */
export function BlockAuthorModal({ open, onClose, authorId, authorName }: {
  open: boolean;
  onClose: () => void;
  authorId?: string;
  authorName?: string;
}) {
  const toast = useToast();
  const block = useBlockUser();

  const confirmBlock = () => {
    if (!authorId) return toast('暂时无法识别作者');
    block.mutate(authorId, {
      onSuccess: () => {
        toast(`已拉黑 ${authorName || '该作者'}`);
        onClose();
      },
      onError: (error) => toast(`拉黑失败：${(error as Error).message}`),
    });
  };

  return (
    <Modal open={open} onClose={onClose} className="post-more-modal" ariaLabel={USER_BLOCK_CONFIRM.title}>
      <div className="sheet moderation-sheet">
        <div className="moderation-confirm">
          <div className="moderation-icon"><Icon name="block" size={24} /></div>
          <h3>{USER_BLOCK_CONFIRM.title}</h3>
          <p>{USER_BLOCK_CONFIRM.message}</p>
          <div className="moderation-actions">
            <Button variant="secondary" onClick={onClose}>取消</Button>
            <Button variant="primary" disabled={block.isPending} onClick={confirmBlock}>
              {block.isPending ? '处理中…' : USER_BLOCK_CONFIRM.confirmText}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
