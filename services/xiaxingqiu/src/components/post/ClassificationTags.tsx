import { useNavigate } from 'react-router-dom';
import { getPostId, pick } from '../../api/normalize';
import { getContextMembership } from '../../api/metaStore';
import type { Raw } from '../../api/types';
import { recordLabelTagClick, usePostLabels, type LabelTopicRef } from '../../api/queries/labels';
import { useToast } from '../../hooks/useToast';

/**
 * 帖子分类标签（App 1.0.11 的 ClassificationTags）。
 * 数据来自 /api/v1/label-collections/posts/{id}/labels，独立于帖子详情查询；
 * 标签由后端 AI 异步打标，识别完成前不显示任何占位（用户定案 2026-11-02：
 * 对齐 app——「主题待识别」等状态文字不展示、不做轮询，跟随列表刷新即可）。
 */
export function ClassificationTags({ post }: { post: Raw }) {
  // App 的 showClassificationForPost 门控：非 reply 且非评论类 publish_mode 才展示。
  // （App 还要求 canonicalPostId 存在，但实测线上帖子不带该字段，故只按 publish_mode/
  // post_type 门控；查询 id 缺 canonical_post_id 时回退帖子 id，实测可取到标签。）
  const publishMode = String(pick<string>(post, ['publish_mode', 'publishMode']) || '');
  const postType = String(pick<string>(post, ['post_type', 'postType']) || '');
  const canonicalId = String(pick<string>(post, ['canonical_post_id', 'canonicalPostId']) || '');
  const pid = getPostId(post) || '';
  const labelPostId = canonicalId || pid;
  const ctxMid = getContextMembership(pid);
  const { data } = usePostLabels(labelPostId || undefined, ctxMid);
  const navigate = useNavigate();
  const toast = useToast();

  if (postType === 'reply' || publishMode === 'comment_only' || publishMode === 'comment_repost') {
    return null;
  }
  if (!labelPostId || !data) return null;

  // 状态口径（用户定案）：识别中/失败/不可用都不显示；'retained_after_edit'
  // （编辑后保留的旧标签）按 App 的 display_only 语义只展示不可点。
  const state = data.state || '';
  if (state && state !== 'current' && state !== 'retained_after_edit') return null;
  const displayOnly = data.displayOnly || state === 'retained_after_edit';

  // App 的 classificationChips = topics + 最多 2 个 raw_objects（对象标签）。
  const objectTags: LabelTopicRef[] = data.rawObjects
    .filter((obj) => pick<string>(obj, ['identity_status']) === 'raw_tag')
    .map((obj) => ({
      kind: 'object',
      id: String(pick<string>(obj, ['id', 'query_id']) || ''),
      name: String(pick<string>(obj, ['name']) || ''),
      path: [],
    }))
    .filter((obj) => !!obj.id && !!obj.name)
    .slice(0, 2);
  const seen = new Set<string>();
  const tags = [...data.topics, ...objectTags].filter((tag) => {
    const key = `${tag.kind}:${tag.id}`;
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!tags.length) return null;

  return (
    <div className="classification-tags" onClick={(event) => event.stopPropagation()}>
      {tags.map((topic) => {
        const key = `${topic.kind}:${topic.id}`;
        if (displayOnly) {
          return (
            <span className="classification-tag" key={key} title={topic.path.join(' · ')}>
              {topic.name}
            </span>
          );
        }
        return (
          <button
            type="button"
            className="classification-tag"
            key={key}
            title={topic.path.join(' · ')}
            onClick={() => {
              // 点击上报失败不影响浏览，App 的做法也是提示后允许再次点击重试
              recordLabelTagClick({ kind: topic.kind, id: topic.id, sourcePostId: labelPostId }).catch(() =>
                toast('点击记录同步失败，可再次点击标签重试'),
              );
              navigate(`/labels/${encodeURIComponent(topic.kind)}/${encodeURIComponent(topic.id)}`);
            }}
          >
            {topic.name}
          </button>
        );
      })}
    </div>
  );
}
