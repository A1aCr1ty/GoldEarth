import { useState } from 'react';
import { BlockAuthorModal } from '../ui/BlockAuthorModal';
import { MoreMenuButton } from '../ui/MoreMenu';
import { CommentReportSheet } from './CommentReportSheet';

/**
 * 评论/回复右上角的「更多」菜单（对齐 App：每条评论右上角 ... → 举报评论 / 拉黑作者，
 * 拉黑为 destructive 项）。弹层交互在 MoreMenuButton（portal 到 body：评论区容器是
 * overflow:hidden，就地定位的浮层会被裁切）。
 */
export function CommentMoreMenu({ commentId, authorId, authorName }: {
  commentId: string;
  authorId?: string;
  authorName?: string;
}) {
  const [reportOpen, setReportOpen] = useState(false);
  const [blockOpen, setBlockOpen] = useState(false);

  return (
    <>
      <MoreMenuButton
        ariaLabel="评论更多操作"
        title="更多操作"
        items={[
          { icon: 'flag', label: '举报评论', onSelect: () => setReportOpen(true) },
          { icon: 'block', label: '拉黑作者', danger: true, disabled: !authorId, onSelect: () => setBlockOpen(true) },
        ]}
      />

      {reportOpen ? (
        <CommentReportSheet open onClose={() => setReportOpen(false)} commentId={commentId} authorName={authorName} />
      ) : null}

      {blockOpen ? (
        <BlockAuthorModal open onClose={() => setBlockOpen(false)} authorId={authorId} authorName={authorName} />
      ) : null}
    </>
  );
}
