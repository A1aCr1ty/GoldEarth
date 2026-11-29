import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { splitMentionText } from './mentionParser';
import { useMentionUsers } from './useMentionUsers';

interface Props {
  content: string;
  /** post.mentions：用户 id 列表 */
  mentions: readonly string[];
}

/**
 * 渲染带 @提及 的正文，**不额外包一层元素**——调用方保留自己原有的容器
 * （.content / .d-content / .c-content），这样没有提及的帖子渲染结果与改造前逐字节一致。
 *
 * 必须 stopPropagation：这个组件嵌在帖子卡片里，而卡片自身 onClick 会打开帖子详情，
 * 不拦住冒泡的话点提及会先把路由推到 /p/{id} 再被 /u/{id} 覆盖（引用块踩过同一个坑）。
 */
export function MentionText({ content, mentions }: Props) {
  const navigate = useNavigate();
  const users = useMentionUsers(mentions);
  // users 每次渲染都是新数组，用它的内容当依赖，避免每个 render 都重新切分正文
  const signature = users.map((u) => `${u.id}:${u.name}`).join(',');
  const segments = useMemo(
    () => splitMentionText(content, users),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [content, signature],
  );

  // 没有解析出任何昵称（没有提及，或用户信息还没回来）时退化成纯文本
  if (!users.length) return <>{content}</>;

  return (
    <>
      {segments.map((seg, i) => (
        seg.userId ? (
          <span
            key={`${seg.userId}-${i}`}
            className="mention"
            onClick={(e) => {
              e.stopPropagation();
              navigate(`/u/${seg.userId}`);
            }}
          >
            {seg.text}
          </span>
        ) : (
          <span key={`t-${i}`}>{seg.text}</span>
        )
      ))}
    </>
  );
}
