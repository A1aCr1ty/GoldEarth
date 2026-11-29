import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { apiGet, apiPost, clientRequestId } from '../api/client';
import { EP } from '../api/endpoints';
import { getContextMembership, setContextMembership } from '../api/metaStore';
import { buildEditPayload, countChars, getAuthorId, getContent, getIgnoredMentionIds, getImages, getMentions, getPostEditUnavailableReason, getPostEditVersion, getQuotedRef, getTitle, isCommentEditPublishMode, normalizeImageAssetsForSubmit, postAuthor, unifyPost } from '../api/normalize';
import { useEditPostMutation, usePost } from '../api/queries/posts';
import type { AiShareAttachment } from '../api/queries/aiShare';
import type { Raw } from '../api/types';
import { localGet, localRemove, localSet } from '../api/userStore';
import { ImagePicker } from '../components/composer/ImagePicker';
import { imageFilesFromClipboard } from '../components/composer/imageTypes';
import { useComposerImages } from '../components/composer/useComposerImages';
import { EmojiPanel } from '../components/emoji/EmojiPanel';
import { useEmojiComposer } from '../components/emoji/useEmojiComposer';
import { MentionSuggest } from '../components/mention/MentionSuggest';
import { useMentionComposer } from '../components/mention/useMentionComposer';
import { useMentionUsers } from '../components/mention/useMentionUsers';
import { AiShareRef } from '../components/post/AiShareRef';
import { QuotedRef } from '../components/post/QuotedRef';
import { Empty, Spinner } from '../components/ui/Feedback';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import { COMMENT_IMAGE_MAX, COMMENT_MAX, COMMENT_MENTION_MAX } from './CommentReplyPage';

const POST_MAX = 5000;
const FORWARD_MAX = 500;
const IMG_MAX = 9;
const DRAFT_KEY = 'xq_composer_draft_v2'; // 按用户 id 分桶存，见 userStore

// App 的设定：能量档位就是 10 / 20 + 自定义；试读比例只有 0 / 25 / 50 / 75
const PAYWALL_AMOUNTS = [10, 20];
const PAYWALL_PREVIEWS = [0, 25, 50, 75];
// 付费预览比例的合法值（含历史草稿兼容值）
const VALID_RATIOS = [25, 50, 75, 10, 20, 30];

interface Draft {
  postType: 'discuss' | 'article';
  title: string;
  body: string;
  isPaywalled: boolean;
  amountE: number;
  previewPercent: number;
}

const EMPTY_DRAFT: Draft = {
  postType: 'discuss',
  title: '',
  body: '',
  isPaywalled: false,
  amountE: 20,
  previewPercent: 25,
};

/** 提及昵称的边界字符：遇到这些字符表示 @名字 结束（与 mentionParser 的边界规则保持一致）。 */
const MENTION_EDGE = /[\s.,;:!?，。、；：！？@（）()【】\[\]]/;

/** 从正文里按顺序抽出 @token，用于编辑态给还没回源到昵称的提及 id 对位。 */
function extractAtTokens(text: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === '@' && (i === 0 || MENTION_EDGE.test(text[i - 1]) || /\s/.test(text[i - 1]))) {
      let j = i + 1;
      while (j < text.length && !MENTION_EDGE.test(text[j])) j += 1;
      if (j > i + 1) tokens.push(text.slice(i + 1, j));
      i = j;
      continue;
    }
    i += 1;
  }
  return tokens;
}

/**
 * 编辑已有内容时重建 @提及 的 id → 昵称 对照表。
 *
 * 上游只在正文里存字面的 @昵称，id 单独放 mentions 数组，昵称得回源用户接口。
 * 已回源到的按昵称匹配正文（删掉的 @不再提交）；没回源到的按正文里 @token 的
 * 出现顺序对位补上——App 的 hydrateMentionEditingState 也是按位置水合的。
 */
function pairEditMentions(
  ids: readonly string[],
  text: string,
  resolved: ReadonlyArray<{ id: string; name: string }>,
): Array<{ id: string; name: string }> {
  const pairs: Array<{ id: string; name: string }> = [];
  const matched = new Set<string>();
  for (const u of resolved) {
    if (u.name && text.includes(`@${u.name}`)) {
      pairs.push(u);
      matched.add(u.id);
    }
  }
  const leftover = ids.filter((id) => !matched.has(id));
  if (leftover.length) {
    const used = new Set(resolved.map((u) => u.name));
    const tokens = extractAtTokens(text).filter((t) => !used.has(t));
    leftover.forEach((id, index) => {
      if (tokens[index]) pairs.push({ id, name: tokens[index] });
    });
  }
  return pairs;
}

function loadDraft(): Draft {
  try {
    const raw = localGet(DRAFT_KEY);
    if (!raw) return EMPTY_DRAFT;
    // 旧版草稿里的 target/topicHits 已不再使用（发帖界面不再提供话题选择），
    // 这里只保留当前 Draft 字段，其余历史字段忽略。
    const saved = JSON.parse(raw) as Partial<Draft>;
    return { ...EMPTY_DRAFT, ...saved, isPaywalled: false };
  } catch {
    return EMPTY_DRAFT;
  }
}

export function ComposePage() {
  const navigate = useNavigate();
  const toast = useToast();
  const [params] = useSearchParams();
  const location = useLocation();
  const forwardPid = params.get('forward');
  const editPid = params.get('edit');
  const isEditMode = !!editPid;
  // 话题详情「发表想法」快捷入口带上的话题（App 的 TopicQuickPublishBar → 发帖器带话题）
  const topicPid = params.get('topic');
  const topicNameParam = params.get('topicName');

  // 编辑对象：复用详情页同款 queryKey（['post', pid]），从详情进来直接命中缓存。
  const editing = usePost(editPid || undefined);
  const editTarget = editing.data;
  // App 的 isCommentMode：编辑的是评论类内容（comment_only / comment_repost），
  // 编辑器要切到评论的长度/图片/提及上限。
  const isCommentEdit = isEditMode && !!editTarget && isCommentEditPublishMode(editTarget);
  const { meId } = useAuth();
  // App 的入口门控：isAuthor && getPostEditUnavailableReason(post) === null。
  // 深链打开别人的帖子、或窗口已过期时，在这里直接拦下并说明原因。
  const editNotAuthor = isEditMode && !!editTarget && !!meId && getAuthorId(editTarget) !== meId;
  const editReason = isEditMode && editTarget && !editNotAuthor ? getPostEditUnavailableReason(editTarget) : null;

  const imgMax = isCommentEdit ? COMMENT_IMAGE_MAX : IMG_MAX;
  const imgBiz = isCommentEdit ? 'comment_image' : 'post_image';
  const bodyMax = isCommentEdit
    ? COMMENT_MAX
    : forwardPid
      ? FORWARD_MAX
      : POST_MAX;

  // AI 问答引用附件（App 发帖器的 params.aiShareAttachment：分享帖子带进来的问答卡）
  const [aiShare, setAiShare] = useState<AiShareAttachment | null>(() => {
    const state = location.state as { aiShare?: AiShareAttachment } | null;
    return state?.aiShare ?? null;
  });
  const [d, setD] = useState<Draft>(() => (forwardPid || isEditMode ? EMPTY_DRAFT : loadDraft()));
  const [sending, setSending] = useState(false);
  const dirtyRef = useRef(false);
  const seededRef = useRef<string | null>(null);
  const bodyInputRef = useRef<HTMLTextAreaElement>(null);

  const imageUploads = useComposerImages({
    max: imgMax,
    bizType: imgBiz,
    onError: (message) => toast('图片上传失败：' + message),
  });
  const { images } = imageUploads;

  // 发帖不限制提及人数（App 里 mentionLimit 只在评论下发 COMMENT_MENTION_MAX_COUNT）；
  // 「最近@的人」也只有发帖这一侧有
  const mention = useMentionComposer({
    value: d.body,
    setValue: (next) => set('body', next),
    inputRef: bodyInputRef,
    limit: isCommentEdit ? COMMENT_MENTION_MAX : 0,
    onLimit: () => toast(`一条评论最多可提及 ${COMMENT_MENTION_MAX} 位用户`),
    rememberRecent: !isCommentEdit,
  });

  const emoji = useEmojiComposer({
    value: d.body,
    setValue: (next) => set('body', next),
    inputRef: bodyInputRef,
  });

  const set = useCallback(<K extends keyof Draft>(k: K, v: Draft[K]) => {
    dirtyRef.current = true;
    setD((prev) => ({ ...prev, [k]: v }));
  }, []);

  useEffect(() => {
    if (forwardPid || isEditMode || !dirtyRef.current) return;
    // 逐键同步写 localStorage 在长文上会卡输入，防抖 400ms 再落盘。
    const t = window.setTimeout(() => {
      localSet(DRAFT_KEY, JSON.stringify(d));
    }, 400);
    return () => window.clearTimeout(t);
  }, [d, forwardPid, isEditMode]);

  // 卸载时把防抖窗口内还没落盘的草稿收尾（草稿的意义就是「关掉发帖器也还在」）。
  const latestDraftRef = useRef({ d, forwardPid, isEditMode });
  latestDraftRef.current = { d, forwardPid, isEditMode };
  useEffect(() => () => {
    const last = latestDraftRef.current;
    if (last.forwardPid || last.isEditMode || !dirtyRef.current) return;
    localSet(DRAFT_KEY, JSON.stringify(last.d));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 编辑态的初始数据：标题、正文、已有图片。App 的 buildPostEditInitialData 同款来源。
  useEffect(() => {
    if (!isEditMode || !editTarget || seededRef.current === editPid) return;
    seededRef.current = editPid;
    setD((prev) => ({ ...prev, title: getTitle(editTarget) || '', body: getContent(editTarget) }));
    imageUploads.seed(getImages(editTarget));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEditMode, editPid, editTarget]);

  // 编辑态的 @提及 对照表：昵称回源后灌进输入框的提及状态。
  const editMentionIds = isEditMode && editTarget ? getMentions(editTarget) : [];
  const editMentionUsers = useMentionUsers(editMentionIds);
  useEffect(() => {
    if (!isEditMode || !editTarget) return;
    mention.seed(pairEditMentions(editMentionIds, d.body, editMentionUsers));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEditMode, editTarget, d.body, editMentionUsers]);

  const editPost = useEditPostMutation();

  const forwarded = useQuery({
    queryKey: ['post', forwardPid],
    enabled: !!forwardPid,
    queryFn: async () => {
      const view = await apiGet<Raw>(EP.post(forwardPid as string));
      // direct_repost 必须带 target 帖的 context_membership_id（App 校验非空），这里顺手登记
      const ctxMid =
        view?.contextMembershipId ?? view?.context_membership_id ??
        (view?.membership && typeof view.membership === 'object'
          ? (view.membership as Raw).membership_id ?? (view.membership as Raw).membershipId
          : undefined);
      if (ctxMid) setContextMembership(String(forwardPid), String(ctxMid));
      return unifyPost(view);
    },
  });

  const isArticle = d.postType === 'article';
  // 编辑模式下类型不可改：长文才显示标题，评论/讨论没有标题字段。
  const showTitle = isEditMode ? !!(editTarget && getTitle(editTarget)) : (isArticle && !forwardPid);
  // 按码点计数（与 App 一致）：String.length 会把 😀 算成 2，表情多的时候会提前超限
  const bodyChars = countChars(d.body);
  const overLimit = bodyChars > bodyMax;
  // 编辑要带上当前的 expected_edit_version；帖子没加载完或拿不到版本号时先不让提交。
  const editVersion = isEditMode && editTarget ? getPostEditVersion(editTarget) : 0;
  const canSubmit =
    d.body.trim().length > 0 && !overLimit && !sending && imageUploads.allReady &&
    (!isEditMode || (editVersion > 0 && !editReason && !editNotAuthor));

  const pickImages = (files: File[]) => {
    if (images.length >= imgMax) return toast(`最多 ${imgMax} 张图片`);
    imageUploads.addFiles(files);
  };

  const submit = async () => {
    if (!canSubmit) return;

    if (isEditMode) {
      // 编辑：PUT /api/v2/posts/{id}，payload 只含可编辑字段（正文/标题/图片/提及 + 版本号），
      // 话题、付费墙、发布类型都不能改（App 的 buildCanonicalEditPayload）。
      setSending(true);
      try {
        const payload = buildEditPayload(
          {
            title: d.title,
            content: d.body,
            image_assets: imageUploads.assets,
            mentions: mention.mentionIds(d.body),
          },
          editVersion,
        );
        const saved = await editPost.mutateAsync({ postId: String(editPid), payload });
        seededRef.current = null;
        imageUploads.reset();
        mention.reset();
        // App 的 showIgnoredMentionsAlert：服务端因关系限制丢弃部分提及时弹窗告知（文案与 App 一致）。
        if (getIgnoredMentionIds(saved).length) {
          alert('部分用户无法被提及\n\n部分用户因关系限制无法被提及，其他内容已正常发布。');
        }
        toast('已保存修改');
        navigate(-1);
      } catch (e) {
        toast('保存失败：' + (e as Error).message);
      } finally {
        setSending(false);
      }
      return;
    }

    if (!forwardPid && d.isPaywalled) {
      const amountE = Number(d.amountE);
      if (!Number.isFinite(amountE) || amountE <= 0) return toast('付费内容必须提供有效的能量金额');
      const ratio = Number(d.previewPercent);
      if (ratio !== 0 && !VALID_RATIOS.includes(ratio)) return toast('付费预览比例无效');
    }

    setSending(true);
    try {
      const imgs = normalizeImageAssetsForSubmit(imageUploads.assets);
      const idem = clientRequestId();
      // 只提交仍留在正文里的提及（插入后又被手改掉的 @昵称 不该再带上 id）
      const mentions = mention.mentionIds(d.body);
      const base: Raw = {
        client_request_id: idem,
        body: d.body.trim(),
        image_assets: imgs,
        mentions,
        notification_mentions: mentions,
        scope: 'public',
      };

      let payload: Raw;
      if (forwardPid) {
        // App 的 buildCanonicalDirectRepostPayload：context_membership_id 必填非空（空则服务端拒），
        // body 也必填非空（canSubmit 已保证）。membership 来自转发目标帖的详情登记。
        const ctxMid = getContextMembership(String(forwardPid)) || '';
        if (!ctxMid) {
          toast('转发上下文尚未就绪，请稍后重试');
          return;
        }
        payload = {
          ...base,
          publish_mode: 'direct_repost',
          content_format: 'discuss',
          target_post_id: String(forwardPid),
          context_membership_id: ctxMid,
        };
      } else {
        payload = {
          ...base,
          publish_mode: 'original',
          content_format: isArticle ? 'article' : 'discuss',
          // 发帖界面已隐藏话题选择；话题详情「发表想法」快捷入口会带话题进来，
          // 其余入口留空表示不带话题（App 的原创载荷仍保留 topic_ids 字段）。
          topic_ids: topicPid ? [topicPid] : [],
        };
        if (isArticle) payload.title = d.title.trim();
        // App buildCanonicalOriginalCreatePayload：引用问答时随帖带 ai_share_attachment
        if (aiShare) payload.ai_share_attachment = aiShare;
        if (d.isPaywalled) {
          const ratio = Number(d.previewPercent);
          payload.paywall = { amount_e: Number(d.amountE), preview_enabled: ratio > 0, preview_ratio: ratio };
        }
      }

      // App 的 withContentWriteIdentity（Idempotency-Key）只给 comment/direct_repost/super-like，
      // 原创帖不带幂等头（client_request_id 仍在 body 里）
      await apiPost(EP.posts, payload, forwardPid ? idem : undefined);
      if (!forwardPid) {
        localRemove(DRAFT_KEY);
        setD(EMPTY_DRAFT);
      }
      imageUploads.reset();
      toast('已发布');
      navigate('/', { replace: true });
    } catch (e) {
      toast('发布失败：' + (e as Error).message);
    } finally {
      setSending(false);
    }
  };

  const cancel = () => {
    if (dirtyRef.current || images.length) {
      if (!confirm(isEditMode ? '修改尚未保存，确认离开？' : '内容尚未发布，确认离开？')) return;
    }
    navigate(-1);
  };

  const fw = forwarded.data;
  const customAmount = !PAYWALL_AMOUNTS.includes(Number(d.amountE));

  return (
    <div className="content-col">
      <header className="topbar">
        <button className="back" onClick={cancel}>
          ‹
        </button>
        <span className="title" style={{ flex: 1 }}>
          {isEditMode ? (isCommentEdit ? '编辑评论' : '编辑帖子') : forwardPid ? '转发' : '发布'}
        </span>
        <button className="compose-publish" disabled={!canSubmit} onClick={submit}>
          {sending ? (isEditMode ? '保存中…' : '发布中…') : isEditMode ? '保存' : '发布'}
        </button>
      </header>

      <div className="compose-page">
        {isEditMode && editNotAuthor ? (
          <div className="compose-card">
            <div className="paywall-hint">只能编辑自己发布的内容</div>
          </div>
        ) : null}

        {isEditMode && editReason ? (
          // App 的 getPostEditUnavailableReason 文案：超时或超次数时直接拦下。
          <div className="compose-card">
            <div className="paywall-hint">{editReason.title}：{editReason.message}</div>
          </div>
        ) : null}

        {isEditMode && !editTarget ? (
          <div className="compose-card">{editing.isLoading ? <Spinner text="加载内容…" /> : <Empty text="内容加载失败，无法编辑" />}</div>
        ) : null}

        {isEditMode && editTarget && !editReason && !editNotAuthor ? (
          <div className="compose-card">
            <div className="compose-label">
              {isCommentEdit ? '编辑我的评论' : '编辑我的帖子'}
              {isCommentEdit ? '（发布超过 5 分钟后不可再改）' : '（发布超过 24 小时或编辑满 5 次后不可再改）'}
            </div>
            {getQuotedRef(editTarget) ? <QuotedRef qr={getQuotedRef(editTarget) as Raw} /> : null}
          </div>
        ) : null}

        {!forwardPid && !isEditMode && aiShare ? (
          <div className="compose-card">
            <div className="compose-label">引用 AI 问答</div>
            <AiShareRef attachment={aiShare} onRemove={() => setAiShare(null)} />
          </div>
        ) : null}

        {forwardPid && fw ? (
          <div className="compose-card">
            <div className="compose-label">转发 @{postAuthor(fw)?.nickname || '用户'} 的帖子</div>
            <div style={{ fontSize: 14, lineHeight: 1.6 }}>{getContent(fw).slice(0, 200)}</div>
            {getImages(fw).length ? <div className="paywall-hint">含 {getImages(fw).length} 张图片</div> : null}
          </div>
        ) : null}

        <div className="compose-card">
          {!forwardPid && !isEditMode ? (
            <>
              <div className="compose-label">类型</div>
              <div className="seg seg-control">
                <button className={`seg-item${!isArticle ? ' active' : ''}`} onClick={() => set('postType', 'discuss')}>
                  讨论
                </button>
                <button className={`seg-item${isArticle ? ' active' : ''}`} onClick={() => set('postType', 'article')}>
                  长文
                </button>
              </div>
              {topicPid ? (
                <>
                  <div className="compose-label">话题</div>
                  <div className="chip-row wrap">
                    <span className="chip active">#{topicNameParam || topicPid}</span>
                  </div>
                </>
              ) : null}
            </>
          ) : null}

          {showTitle ? (
            <input
              className="compose-title-input"
              value={d.title}
              placeholder="标题"
              maxLength={80}
              onChange={(e) => set('title', e.target.value)}
              style={{ marginTop: 10 }}
            />
          ) : null}

          <textarea
            className="c-input"
            ref={bodyInputRef}
            value={d.body}
            placeholder={
              isEditMode
                ? '修改内容…（输入 @ 可以提及他人）'
                : forwardPid
                  ? '说点什么…（输入 @ 可以提及他人）'
                  : '分享你的想法…（输入 @ 可以提及他人）'
            }
            onChange={mention.handleChange}
            onPaste={(event) => {
              const files = imageFilesFromClipboard(event);
              if (!files.length) return;
              event.preventDefault();
              pickImages(files);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && mention.trigger) {
                e.preventDefault();
                mention.close();
              }
            }}
            style={{ marginTop: 10 }}
          />
          <MentionSuggest
            visible={!!mention.trigger}
            keyword={mention.trigger?.keyword || ''}
            withRecent
            onPick={mention.pick}
          />

          <div className="compose-toolbar">
            <ImagePicker
              images={images}
              max={imgMax}
              onPick={pickImages}
              onRemove={imageUploads.remove}
              onMove={imageUploads.move}
              onRetry={imageUploads.retry}
            />
            <button
              type="button"
              className={emoji.open ? 'emoji-toggle active' : 'emoji-toggle'}
              onClick={emoji.toggle}
              aria-label="表情"
              aria-expanded={emoji.open}
            >
              🙂
            </button>
            <span className={`char-count${overLimit ? ' over' : ''}`}>
              {bodyChars}/{bodyMax}
            </span>
          </div>
          <EmojiPanel
            visible={emoji.open && !mention.trigger}
            onPick={(e) => {
              mention.close();
              emoji.pick(e);
            }}
            onBackspace={emoji.backspace}
          />
        </div>

        {!forwardPid && !isEditMode ? (
          <div className="compose-card">
            <label className="paywall-toggle">
              <input type="checkbox" checked={d.isPaywalled} onChange={(e) => set('isPaywalled', e.target.checked)} />
              设为付费内容（充能）
            </label>

            {d.isPaywalled ? (
              <div className="paywall-panel">
                <div className="paywall-row">
                  <span className="paywall-label">设置能量</span>
                  <div className="chip-row">
                    {PAYWALL_AMOUNTS.map((v) => (
                      <button key={v} className={`chip${Number(d.amountE) === v ? ' active' : ''}`} onClick={() => set('amountE', v)}>
                        {v}e
                      </button>
                    ))}
                    <input
                      className="chip-input"
                      inputMode="numeric"
                      placeholder="自定义"
                      value={customAmount ? String(d.amountE || '') : ''}
                      onChange={(e) => set('amountE', Number(e.target.value.replace(/\D/g, '')) || 0)}
                    />
                  </div>
                </div>
                <div className="paywall-row">
                  <span className="paywall-label">试读比例</span>
                  <div className="chip-row">
                    {PAYWALL_PREVIEWS.map((v) => (
                      <button
                        key={v}
                        className={`chip${Number(d.previewPercent) === v ? ' active' : ''}`}
                        onClick={() => set('previewPercent', v)}
                      >
                        {v === 0 ? '不试读' : `${v}%`}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="paywall-hint">
                  未付费用户只能看到标题和付费墙；试读比例只影响正文可见的字符比例，标题不计入。
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
