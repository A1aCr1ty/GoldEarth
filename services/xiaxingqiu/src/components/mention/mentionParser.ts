/**
 * @提及 的文本解析（纯函数，与 App 的 splitMentionText / findKnownMentionAt 对齐）。
 *
 * 上游把提及拆成两半：正文里存字面的 `@昵称`，id 单独放在 post.mentions 数组里。
 * 所以「这段 @xxx 到底是不是提及、到哪个字符结束、点了跳谁」只能拿 mentions 解析出的
 * 用户列表去对齐正文——光看文本无法判断，因为昵称不是标识符（可以重复、可以改）。
 *
 * App 的三条规则都在这里保留：
 *   1. `@` 前一个字符是 [A-Za-z0-9_.-] 时不算提及（isInvalidMentionPrefixChar），
 *      否则邮箱名里的 @ 会被误判。
 *   2. 昵称后面必须是边界字符（空白/标点/符号）或文本结束（isMentionBoundaryCodePoint），
 *      否则 `@张三丰` 会被 `@张三` 抢走前缀。
 *   3. 昵称在候选用户里必须唯一（findKnownMentionAt 先按昵称计数、只保留 count==1），
 *      重名时谁都不高亮，避免点错人。
 */

export interface MentionUser {
  id: string;
  name: string;
  /** 仅候选项用来显示头像；解析正文时用不到（正文里只有昵称） */
  avatar?: string | null;
}

export interface MentionSegment {
  text: string;
  /** 只有提及片段才有；普通文本片段没有 */
  userId?: string;
}

/** `@` 前一个字符若是这些，说明不是提及起始（email、@开头的变量名等）。 */
const INVALID_PREFIX = /[A-Za-z0-9_.\-]/;

/**
 * 提及的结束边界。
 *
 * App 用的是一张巨大的 Unicode 正则（空白 + 各类标点 + 符号 + CJK 标点）。这里用
 * `\p{P}`（标点）+ `\p{S}`（符号）+ 空白 覆盖同样的范围，且不依赖具体的码点表。
 * 注意 emoji 属于 \p{S}，所以 `@张三😀` 会在 emoji 前结束提及——与 App 一致。
 */
const BOUNDARY = /[\s\p{P}\p{S}]/u;

/** 昵称最长能有多长；超过就认为用户在打普通文本而不是在 @ 人。 */
const KEYWORD_MAX = 30;

function isBoundaryAt(text: string, index: number): boolean {
  if (index >= text.length) return true;
  // 必须按码点取字符：text[index] 拿到的是 UTF-16 单元，遇到 emoji 只得到半个代理对，
  // \p{S} 匹配不上，于是「@张三😀」会被误判成不是提及。
  const cp = text.codePointAt(index);
  if (cp === undefined) return true;
  return BOUNDARY.test(String.fromCodePoint(cp));
}

/** 把正文切成「普通文本 / 提及」片段。没有可解析的提及时整段返回。 */
export function splitMentionText(text: string, users: readonly MentionUser[]): MentionSegment[] {
  if (!text) return [];
  if (!users.length) return [{ text }];

  // 重名昵称直接弃用：无法确定 @这个名字 指的是谁
  const counts = new Map<string, number>();
  for (const u of users) {
    if (u.name) counts.set(u.name, (counts.get(u.name) || 0) + 1);
  }
  const byName = new Map<string, MentionUser>();
  for (const u of users) {
    if (u.name && counts.get(u.name) === 1) byName.set(u.name, u);
  }
  // 长昵称优先，否则 `@张三` 会把 `@张三丰` 截断
  const names = Array.from(byName.keys()).sort((a, b) => b.length - a.length);
  if (!names.length) return [{ text }];

  const segments: MentionSegment[] = [];
  let plain = '';
  let i = 0;
  while (i < text.length) {
    const char = text[i];
    const canStart = char === '@' && (i === 0 || !INVALID_PREFIX.test(text[i - 1]));
    if (canStart) {
      const hit = names.find((n) => text.startsWith(n, i + 1) && isBoundaryAt(text, i + 1 + n.length));
      if (hit) {
        if (plain) {
          segments.push({ text: plain });
          plain = '';
        }
        segments.push({ text: `@${hit}`, userId: byName.get(hit)!.id });
        i += 1 + hit.length;
        continue;
      }
    }
    plain += char;
    i += 1;
  }
  if (plain) segments.push({ text: plain });
  return segments;
}

export interface MentionSpan { start: number; end: number }

/**
 * 只按文本规则扫出 @提及 片段，不做用户解析——供编辑历史等拿不到候选用户列表的
 * 场景做视觉高亮。前缀/边界两条规则与 splitMentionText 一致；区别是不做唯一昵称
 * 匹配，未知昵称也会高亮。仅视觉用途，不承担点击跳转。
 */
export function findMentionSpans(text: string): MentionSpan[] {
  const spans: MentionSpan[] = [];
  if (!text) return spans;
  let i = 0;
  while (i < text.length) {
    if (text[i] === '@' && (i === 0 || !INVALID_PREFIX.test(text[i - 1]))) {
      // 昵称扫到第一个边界字符或文本结束；超过 KEYWORD_MAX 视为普通文本
      let end = i + 1;
      while (end < text.length && !isBoundaryAt(text, end)) end += 1;
      const nameLen = end - i - 1;
      if (nameLen > 0 && nameLen <= KEYWORD_MAX) {
        spans.push({ start: i, end });
        i = end;
        continue;
      }
    }
    i += 1;
  }
  return spans;
}

export interface MentionTrigger {
  /** 被替换区间的起点，即 `@` 的下标 */
  start: number;
  /** 被替换区间的终点，即当前光标位置 */
  end: number;
  /** `@` 后面已经输入的内容，空串表示刚打出 `@` */
  keyword: string;
}

/**
 * 判断光标是否正处在一个正在输入的提及里（用于决定要不要弹候选列表）。
 *
 * 从光标往回找 `@`，途中遇到空白就放弃（说明这个 @ 已经是一个完整的提及或普通文本）。
 * 返回的区间用于选中候选人后把 `@关键词` 整段替换掉。
 */
export function findMentionTrigger(value: string, caret: number): MentionTrigger | null {
  if (caret <= 0) return null;
  let i = caret - 1;
  while (i >= 0) {
    const char = value[i];
    if (char === '@') {
      // 与渲染同款前缀规则：`abc@x` 不触发
      if (i > 0 && INVALID_PREFIX.test(value[i - 1])) return null;
      const keyword = value.slice(i + 1, caret);
      if (keyword.length > KEYWORD_MAX) return null;
      return { start: i, end: caret, keyword };
    }
    if (/\s/.test(char)) return null;
    i -= 1;
  }
  return null;
}

/** 把选中的用户插进去，返回新文本与插入后的光标位置。 */
export function insertMention(
  value: string,
  trigger: MentionTrigger,
  nickname: string,
): { text: string; caret: number } {
  const inserted = `@${nickname} `;
  const text = value.slice(0, trigger.start) + inserted + value.slice(trigger.end);
  return { text, caret: trigger.start + inserted.length };
}

/**
 * 提交前挑出仍然有效的提及 id。
 *
 * 用户可能在插入 `@张三 ` 之后又把那几个字删掉或改掉，这时 id 不能再随正文提交
 * （App 的 hydrateMentionEditingState 就是干这个：把和当前文本对不上的旧提及
 * 剔出 submit 集合）。这里用「正文里还找得到 @昵称」做同样的校验。
 */
export function resolveValidMentionIds(text: string, chosen: ReadonlyMap<string, string>): string[] {
  const ids: string[] = [];
  for (const [id, name] of chosen) {
    if (name && text.includes(`@${name}`)) ids.push(id);
  }
  return ids;
}
