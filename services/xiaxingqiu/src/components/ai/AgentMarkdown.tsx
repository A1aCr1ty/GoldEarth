import { Fragment, memo, type ReactNode } from 'react';

/**
 * Agent 产物的极简 Markdown 渲染（虾画像 result_markdown / 结构化卡）。
 *
 * 只支持标题 / 无序有序列表 / 引用 / 分隔线 / 段落 + 行内 **粗体** `代码`：
 * Agent 的输出以段落和小标题为主，这个子集覆盖绝大多数形态。
 * 不走 dangerouslySetInnerHTML：行内标记全部解析成 React 文本节点，内容只当纯文本。
 */

function inline(text: string, keyPrefix: string): ReactNode[] {
  // 按 **bold** 和 `code` 切分；正则捕获整段标记，回填时看首尾判断类型
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.filter((p) => p !== '').map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={`${keyPrefix}-b${i}`}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return <code key={`${keyPrefix}-c${i}`}>{part.slice(1, -1)}</code>;
    }
    return <Fragment key={`${keyPrefix}-t${i}`}>{part}</Fragment>;
  });
}

// memo：父组件因流式状态/余额等无关状态重渲染时，同 text 不重复解析 Markdown。
export const AgentMarkdown = memo(function AgentMarkdown({ text }: { text: string }) {
  if (!text) return null;
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let para: string[] = [];

  const flushPara = () => {
    if (!para.length) return;
    const content = para.join(' ');
    blocks.push(<p key={`p${blocks.length}`}>{inline(content, `p${blocks.length}`)}</p>);
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    const items = list.items.map((item, i) => <li key={`li${i}`}>{inline(item, `li${blocks.length}-${i}`)}</li>);
    blocks.push(list.ordered
      ? <ol key={`ol${blocks.length}`}>{items}</ol>
      : <ul key={`ul${blocks.length}`}>{items}</ul>);
    list = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      flushPara();
      flushList();
      const level = heading[1].length;
      const content = inline(heading[2], `h${blocks.length}`);
      blocks.push(level === 1
        ? <h3 key={`h${blocks.length}`}>{content}</h3>
        : level === 2
          ? <h4 key={`h${blocks.length}`}>{content}</h4>
          : <h5 key={`h${blocks.length}`}>{content}</h5>);
      continue;
    }
    if (/^(-{3,}|\*{3,})$/.test(line.trim())) {
      flushPara();
      flushList();
      blocks.push(<hr key={`hr${blocks.length}`} />);
      continue;
    }
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    if (bullet) {
      flushPara();
      if (!list || list.ordered) {
        flushList();
        list = { ordered: false, items: [] };
      }
      list.items.push(bullet[1]);
      continue;
    }
    const ordered = /^\s*\d+[.、)]\s+(.*)$/.exec(line);
    if (ordered) {
      flushPara();
      if (!list || !list.ordered) {
        flushList();
        list = { ordered: true, items: [] };
      }
      list.items.push(ordered[1]);
      continue;
    }
    if (line.startsWith('>')) {
      flushPara();
      flushList();
      blocks.push(<blockquote key={`bq${blocks.length}`}>{inline(line.replace(/^>\s?/, ''), `bq${blocks.length}`)}</blockquote>);
      continue;
    }
    para.push(line.trim());
  }
  flushPara();
  flushList();

  return <div className="agent-markdown">{blocks}</div>;
});
