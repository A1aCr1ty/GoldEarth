import { useNavigate } from 'react-router-dom';
import type { Raw } from '../../api/types';
import { normalizeAiShareAttachment } from '../../api/queries/aiShare';
import { Icon } from '../ui/Icon';

/**
 * AI 问答分享附件卡（App 的 AIShareAttachmentCard）。
 *
 * 发帖器里带 onRemove（「移除 AI 分享卡片」）；帖子列表/详情里点击进分享快照
 * （App 跳 AI_CONVERSATION shareId 模式，web 走 /share/:id）。
 */
export function AiShareRef({ attachment, onRemove }: { attachment: Raw; onRemove?: () => void }) {
  const navigate = useNavigate();
  const a = normalizeAiShareAttachment(attachment);
  if (!a) return null;
  return (
    <div className="ai-share-ref">
      <button
        type="button"
        className="ai-share-ref-main"
        onClick={(e) => {
          // 卡片可点击的 PostCard 根节点会 openPost 进详情，必须挡住冒泡。
          e.stopPropagation();
          navigate(`/share/${encodeURIComponent(a.share_id)}`);
        }}
      >
        <span className="ai-share-ref-cover">AI</span>
        <span className="ai-share-ref-text">
          <strong>{a.title || 'AI 对话分享'}</strong>
          {a.summary ? <span>{a.summary}</span> : null}
          <small><Icon name="sparkles" size={11} /> 虾星球AI · AI 对话分享</small>
        </span>
      </button>
      {onRemove ? (
        <button
          type="button"
          className="icon-btn ai-share-ref-remove"
          aria-label="移除 AI 分享卡片"
          title="移除 AI 分享卡片"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
        >
          <Icon name="close" size={15} />
        </button>
      ) : null}
    </div>
  );
}
