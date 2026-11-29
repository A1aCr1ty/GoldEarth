import { PostDetailPage } from '../../routes/PostDetailPage';
import { useReadingPane } from './ReadingPaneContext';

export function ReadingPane() {
  const { postId, focusCommentId, focusComments, close } = useReadingPane();

  return (
    <aside className="reading-pane" aria-label="帖子详情">
      {postId ? (
        <PostDetailPage
          embedded
          postId={postId}
          focusCommentId={focusCommentId || undefined}
          focusComments={focusComments}
          onClose={close}
        />
      ) : (
        <div className="reading-pane-empty">
          <div className="reading-pane-empty-icon">↗</div>
          <strong>选择一条帖子开始阅读</strong>
          <span>左侧点击帖子后，详情会显示在这里</span>
        </div>
      )}
    </aside>
  );
}
