import { Avatar } from '../ui/Avatar';
import { useMentionSuggestions } from './useMentionSuggestions';
import type { MentionUser } from './mentionParser';

interface Props {
  /** 候选列表是否可见（即光标正处在一个正在输入的 @ 里） */
  visible: boolean;
  keyword: string;
  /** 是否显示「最近@的人」：发帖输入框 true，评论/回复 false（与 App 一致）。 */
  withRecent?: boolean;
  onPick: (user: MentionUser) => void;
}

/**
 * @提及 的候选列表。
 *
 * 用「输入框下方的一块静态区域」而不是浮层：发帖页的话题候选（.topic-suggest）就是这么做的，
 * 同一个页面里两种候选行为一致，也不用处理定位和溢出。
 */
export function MentionSuggest({ visible, keyword, withRecent = false, onPick }: Props) {
  const { sections, isLoading } = useMentionSuggestions(keyword, visible, withRecent);
  if (!visible) return null;

  const empty = !isLoading && !sections.length;
  return (
    <div className="mention-suggest">
      {isLoading && !sections.length ? <div className="mention-suggest-item muted">搜索中…</div> : null}
      {empty ? (
        <div className="mention-suggest-item muted">
          {keyword.trim() ? '没有找到匹配的用户' : '还没有可推荐的人，输入昵称搜索'}
        </div>
      ) : null}
      {sections.map((section) => (
        <div key={section.title}>
          <div className="mention-suggest-title">{section.title}</div>
          {section.users.map((u) => (
            <button type="button" className="mention-suggest-item" key={u.id} onClick={() => onPick(u)}>
              <Avatar name={u.name} url={u.avatar} userId={u.id} size={24} />
              <span className="mention-suggest-name">{u.name}</span>
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}
