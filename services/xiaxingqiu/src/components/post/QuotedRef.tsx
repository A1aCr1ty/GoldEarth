import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { apiGet } from '../../api/client';
import { EP } from '../../api/endpoints';
import {
  getContent,
  getDiscussionCount,
  getPostId,
  postAuthor,
  quotedRefTargetId,
  quotedRefThumbs,
  unifyPost,
} from '../../api/normalize';
import type { Raw } from '../../api/types';
import { useLayoutSettings } from '../../hooks/useLayoutSettings';
import { useReadingPane } from '../shell/ReadingPaneContext';

interface Props {
  qr: Raw;
}

const PREVIEW_MAX = 120;

/**
 * 引用块嵌在帖子卡片内部，而卡片自身的 onClick 会打开**当前**帖子。
 * 所以这里点引用必须先拦住冒泡，否则卡片会接着把路由覆盖回当前帖子
 * （详情页的卡片没有 onClick，所以那边看起来是正常的）。
 */
function openTarget(
  e: React.MouseEvent,
  targetId: string,
  navigate: (to: string) => void,
  split: boolean,
  openInPane: (postId: string) => void,
) {
  e.stopPropagation();
  if (split) openInPane(targetId);
  else navigate(`/p/${targetId}`);
}

/**
 * 引用块。v2 的 quote_ref 常只带 post_id、没有正文，此时按需拉一次被引用帖补上作者与预览
 * （App 用 batch-get 做同样的事）。拉取走 react-query，天然有缓存与去重。
 */
export function QuotedRef({ qr }: Props) {
  const navigate = useNavigate();
  const layout = useLayoutSettings();
  const readingPane = useReadingPane();
  const targetId = quotedRefTargetId(qr);

  const hasInline = !!(
    qr.author_nickname ||
    qr.content_preview ||
    qr.contentPreview ||
    quotedRefThumbs(qr).length
  );

  const { data: fetched, isLoading } = useQuery({
    queryKey: ['quote', targetId],
    enabled: !!targetId && !hasInline,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const v = await apiGet<Raw>(EP.post(targetId as string));
      return unifyPost(v) ?? v;
    },
  });

  if (qr.is_deleted) return <div className="quoted-ref"><span className="qr-state">原内容已删除</span></div>;
  if (qr.is_visible === false) return <div className="quoted-ref"><span className="qr-state">原内容不可见</span></div>;

  if (hasInline) {
    return <InlineRef qr={qr} onOpen={(e) => targetId && openTarget(e, targetId, navigate, layout.readingMode === 'split', readingPane.open)} />;
  }

  if (isLoading) {
    return (
      <div className="quoted-ref">
        <span className="qr-loading">加载引用…</span>
      </div>
    );
  }

  if (!fetched) {
    return (
      <div
        className={`quoted-ref${targetId ? ' clickable' : ''}`}
        onClick={targetId ? (e) => openTarget(e, targetId, navigate, layout.readingMode === 'split', readingPane.open) : undefined}
      >
        <span className="qr-state">引用的帖子不可见</span>
      </div>
    );
  }

  const author = postAuthor(fetched);
  const pin = getPostId(fetched);
  const body = getContent(fetched);

  return (
    <InlineRef
      qr={{
        post_id: pin,
        author_nickname: author?.nickname || author?.name,
        content_preview: body.length > PREVIEW_MAX ? body.slice(0, PREVIEW_MAX) + '…' : body,
        related_count: getDiscussionCount(fetched) || undefined,
      }}
      onOpen={(e) => pin && openTarget(e, pin, navigate, layout.readingMode === 'split', readingPane.open)}
    />
  );
}

function InlineRef({ qr, onOpen }: { qr: Raw; onOpen: (e: React.MouseEvent) => void }) {
  const name = qr.author_nickname || qr.authorName || qr.user_nickname;
  const preview = qr.content_preview || qr.contentPreview || qr.preview_content || qr.content || '';
  const related = qr.related_count || qr.relatedCount;
  const thumbs = quotedRefThumbs(qr).slice(0, 3);
  const target = quotedRefTargetId(qr);

  return (
    <div className={`quoted-ref${target ? ' clickable' : ''}`} onClick={target ? onOpen : undefined}>
      {name ? <span className="qr-head">@{name}：</span> : null}
      {preview ? <span className="qr-body">{preview}</span> : null}
      {thumbs.length ? (
        <span className="qr-thumbs">
          {thumbs.map((u) => (
            <img
              key={u}
              src={u}
              loading="lazy"
              alt=""
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).style.display = 'none';
              }}
            />
          ))}
        </span>
      ) : null}
      {related ? <span className="qr-related">相关讨论 {related}</span> : null}
    </div>
  );
}
