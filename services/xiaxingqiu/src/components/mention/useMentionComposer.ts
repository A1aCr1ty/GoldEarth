import { useCallback, useRef, useState } from 'react';
import { restoreCaret } from '../composer/textEditing';
import { findMentionTrigger, insertMention, resolveValidMentionIds, type MentionTrigger, type MentionUser } from './mentionParser';
import { rememberMentionId } from './recentMentions';

type Input = HTMLTextAreaElement | HTMLInputElement;

interface Options {
  value: string;
  setValue: (next: string) => void;
  inputRef: React.RefObject<Input | null>;
  /**
   * 最多能 @ 多少人。评论是 20（App 的 COMMENT_MENTION_MAX_COUNT），发帖不限（传 0 或省略）。
   * 超限时 App 的做法是**拦住不插入**并弹提示，而不是静默丢弃掉后面的人。
   */
  limit?: number;
  onLimit?: () => void;
  /**
   * 是否记入「最近@的人」。只有发帖输入框要（与 useMentionSuggestions 的 withRecent 一致）；
   * 评论/回复不记——App 的评论候选里没有这一栏，存储 key 也叫 `@publisher_recent_mentions`。
   */
  rememberRecent?: boolean;
}

/**
 * 把「输入 @ → 出候选 → 选中插入」接进任意受控输入框。
 *
 * 插入的是字面的 `@昵称 `——上游就是这么存的（正文里只有昵称，id 另放 mentions 数组）。
 * 同时把 id→昵称 记在 ref 里，提交时用 resolveValidMentionIds 校验这些提及是否还留在
 * 正文中：用户插入后可能又手工把 `@张三` 删掉或改字，那就不该再把 id 发上去
 * （App 的 hydrateMentionEditingState 的同款失效规则）。
 */
export function useMentionComposer({
  value,
  setValue,
  inputRef,
  limit = 0,
  onLimit,
  rememberRecent = false,
}: Options) {
  const [trigger, setTrigger] = useState<MentionTrigger | null>(null);
  const chosen = useRef(new Map<string, string>());

  const syncFrom = useCallback((el: Input | null) => {
    if (!el) return;
    setTrigger(findMentionTrigger(el.value, el.selectionStart ?? 0));
  }, []);

  /** 输入框 onChange 里调：先落值，再按新光标位置判断要不要弹候选。 */
  const handleChange = useCallback((e: React.ChangeEvent<Input>) => {
    setValue(e.target.value);
    syncFrom(e.target);
  }, [setValue, syncFrom]);

  const pick = useCallback((user: MentionUser) => {
    if (!trigger) return;
    const current = resolveValidMentionIds(value, chosen.current);
    if (limit > 0 && current.length >= limit && !chosen.current.has(user.id)) {
      onLimit?.();
      return;
    }
    const { text, caret } = insertMention(value, trigger, user.name);
    chosen.current.set(user.id, user.name);
    if (rememberRecent) rememberMentionId(user.id);
    setValue(text);
    setTrigger(null);
    restoreCaret(inputRef.current, caret);
  }, [trigger, value, limit, onLimit, rememberRecent, setValue, inputRef]);

  const close = useCallback(() => setTrigger(null), []);

  /**
   * 编辑已有内容时灌入已有的 @提及（id → 昵称）。上游只在正文里存字面的 @昵称、
   * id 单独存 mentions 数组，所以编辑态要靠这张表才能在提交时认出哪些 @还在正文里
   * （App 的 hydrateMentionEditingState 的同款水合）。
   */
  const seed = useCallback((entries: ReadonlyArray<{ id: string; name: string }>) => {
    for (const e of entries) {
      if (e.id && e.name) chosen.current.set(e.id, e.name);
    }
  }, []);

  /** 提交前调用，拿到仍然有效的提及 id。 */
  const mentionIds = useCallback((text: string) => resolveValidMentionIds(text, chosen.current), []);

  /** 发送成功后清空记录。 */
  const reset = useCallback(() => {
    chosen.current.clear();
    setTrigger(null);
  }, []);

  return { trigger, pick, handleChange, close, seed, mentionIds, reset };
}
