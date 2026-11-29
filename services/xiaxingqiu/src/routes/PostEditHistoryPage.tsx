import { useMemo, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { usePostVersions } from '../api/queries/posts';
import { getImages, fmtFullDateTime, pick } from '../api/normalize';
import { ApiError } from '../api/client';
import type { Raw } from '../api/types';
import { Empty, ErrorBox, Spinner } from '../components/ui/Feedback';
import { Icon } from '../components/ui/Icon';
import { PostImages } from '../components/post/PostImages';
import { findMentionSpans } from '../components/mention/mentionParser';

type DiffKind = 'same' | 'add' | 'remove';
interface DiffPart { kind: DiffKind; text: string }

function versionNumber(version: Raw): number {
  const value = Number(pick(version, ['version', 'edit_version', 'editVersion']));
  return Number.isFinite(value) ? value : 0;
}

function versionText(version: Raw, keys: string[]): string {
  return String(pick(version, keys) ?? '');
}

function mergeParts(parts: DiffPart[]): DiffPart[] {
  return parts.reduce<DiffPart[]>((result, part) => {
    if (!part.text) return result;
    const previous = result[result.length - 1];
    if (previous?.kind === part.kind) previous.text += part.text;
    else result.push({ ...part });
    return result;
  }, []);
}

/**
 * 版本正文以中文单字/英文单词为粒度作 LCS；短文本可准确找出多个修改区间。
 * 超大中段（改动范围本身巨大）才整段替换，避免一次打开历史页占用过多内存。
 */
function tokenise(value: string): string[] {
  return value.match(/[A-Za-z0-9_]+|\s+|[^\s]/gu) ?? [];
}

/**
 * 全文 diff：先剥离公共前后缀，只对真正变化的中段做 LCS。
 * 若对全文做乘积阈值判断，长文会永远退化成首尾 diff（5000 字 × 5000 字 = 2500 万，
 * 早超 1e6 阈值），中间改一个字也显示成整段删 + 整段增；剥离前后缀后，长文改一小段
 * 时只有中段参与 LCS，diff 恢复精确。中段本身仍过大时整段替换（旧 edgeDiff 同语义）。
 */
function diffText(beforeValue: string, afterValue: string): DiffPart[] {
  const before = tokenise(beforeValue);
  const after = tokenise(afterValue);
  if (!before.length && !after.length) return [];

  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start += 1;
  let beforeEnd = before.length;
  let afterEnd = after.length;
  while (beforeEnd > start && afterEnd > start && before[beforeEnd - 1] === after[afterEnd - 1]) {
    beforeEnd -= 1;
    afterEnd -= 1;
  }
  const prefix: DiffPart = { kind: 'same', text: before.slice(0, start).join('') };
  const suffix: DiffPart = { kind: 'same', text: before.slice(beforeEnd).join('') };
  const midBefore = before.slice(start, beforeEnd);
  const midAfter = after.slice(start, afterEnd);

  if (midBefore.length * midAfter.length > 1_000_000) {
    return mergeParts([
      prefix,
      { kind: 'remove', text: midBefore.join('') },
      { kind: 'add', text: midAfter.join('') },
      suffix,
    ]);
  }

  const width = midAfter.length + 1;
  const table = new Uint16Array((midBefore.length + 1) * width);
  for (let i = 1; i <= midBefore.length; i += 1) {
    for (let j = 1; j <= midAfter.length; j += 1) {
      table[i * width + j] = midBefore[i - 1] === midAfter[j - 1]
        ? table[(i - 1) * width + j - 1] + 1
        : Math.max(table[(i - 1) * width + j], table[i * width + j - 1]);
    }
  }
  const parts: DiffPart[] = [];
  let i = midBefore.length;
  let j = midAfter.length;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && midBefore[i - 1] === midAfter[j - 1]) {
      parts.push({ kind: 'same', text: midBefore[--i] });
      j -= 1;
    } else if (j > 0 && (i === 0 || table[i * width + j - 1] >= table[(i - 1) * width + j])) {
      parts.push({ kind: 'add', text: midAfter[--j] });
    } else {
      parts.push({ kind: 'remove', text: midBefore[--i] });
    }
  }
  return mergeParts([prefix, ...parts.reverse(), suffix]);
}

/**
 * 视觉高亮 @提及（不解析用户、不可点击）。在 diff 结果的渲染层做，
 * 不参与 tokenise/LCS——逐字对比的输入输出完全不变。
 */
function MentionSpans({ text }: { text: string }) {
  const spans = useMemo(() => findMentionSpans(text), [text]);
  if (!spans.length) return <>{text}</>;
  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start > cursor) nodes.push(text.slice(cursor, span.start));
    nodes.push(<span className="mention" key={span.start}>{text.slice(span.start, span.end)}</span>);
    cursor = span.end;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return <>{nodes}</>;
}

function DiffText({ before, after }: { before: string; after: string }) {
  const parts = useMemo(() => diffText(before, after), [before, after]);
  return (
    <span className="version-diff-text">
      {parts.map((part, index) => (
        <span className={`diff-${part.kind}`} key={index}>
          <MentionSpans text={part.text} />
        </span>
      ))}
    </span>
  );
}

function VersionItem({ version, previous }: { version: Raw; previous?: Raw }) {
  const title = versionText(version, ['title', 'post_title', 'postTitle']);
  const content = versionText(version, ['body_raw', 'bodyRaw', 'content', 'body']);
  const previousTitle = previous ? versionText(previous, ['title', 'post_title', 'postTitle']) : '';
  const previousContent = previous ? versionText(previous, ['body_raw', 'bodyRaw', 'content', 'body']) : '';
  const created = pick(version, ['created_at', 'createdAt', 'updated_at', 'updatedAt']);
  // 图片是每个版本自带的（version.image_assets，App 端 PostVersionContentItem 同样读取渲染）。
  // App 里每条版本还重复显示帖子作者的 IP 属地（author.ipLocation），是帖子级静态值、
  // 不代表编辑当时的属地，历史场景没有信息量，web 不显示。
  const images = getImages(version);

  return (
    <article className="version-item">
      <header className="version-head">
        <time>{fmtFullDateTime(created)}</time>
      </header>
      {title || previousTitle ? (
        <div className="version-title">
          {previous ? <DiffText before={previousTitle} after={title} /> : title || '（无标题）'}
        </div>
      ) : null}
      <div className="version-content">
        {previous ? <DiffText before={previousContent} after={content} /> : content || '（无正文）'}
      </div>
      {images.length ? <PostImages images={images} variant="card" /> : null}
    </article>
  );
}

export function PostEditHistoryPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const query = usePostVersions(id);
  const versions = query.data ?? [];
  const isUnsupportedContent = query.error instanceof ApiError && query.error.code === 40004;

  return (
    <div className="content-col edit-history-page">
      <header className="topbar">
        <button className="back" onClick={() => navigate(-1)} aria-label="返回"><Icon name="back" size={20} /></button>
        <span className="title">编辑记录</span>
      </header>
      {query.isLoading ? <Spinner text="编辑记录加载中…" /> : null}
      {isUnsupportedContent ? <Empty text="该内容暂不支持查看编辑历史" /> : null}
      {query.isError && !isUnsupportedContent ? <ErrorBox message="编辑记录加载失败" error={query.error} onRetry={() => void query.refetch()} /> : null}
      {!query.isLoading && !query.isError && !versions.length ? <Empty text="暂无编辑记录" /> : null}
      <div className="version-list">
        {versions.map((version, index) => <VersionItem key={`${versionNumber(version)}-${index}`} version={version} previous={versions[index + 1]} />)}
      </div>
    </div>
  );
}
