import { useCallback, useState } from 'react';
import { ALL_EMOJIS } from './emojis';
import { getDisplayedRecentEmojis, recordRecentEmoji, RECENT_EMOJI_DISPLAY_LIMIT } from './recentEmojis';

interface Props {
  visible: boolean;
  onPick: (emoji: string) => void;
  /** 面板自带的退格键：删光标前一个字素簇 */
  onBackspace: () => void;
}

/**
 * 表情面板（对应 App 的 CommentEmojiPanel）。
 *
 * 结构与 App 一致：一个「最近使用」区块 + 一个「全部表情」区块，网格 **8 列**
 * （App 的 numColumns = 8），另有一个退格键。标题文案也沿用 App 的
 * （「最近使用」/「全部表情」）。点选后**不关闭**面板，方便连续插几个。
 */
export function EmojiPanel({ visible, onPick, onBackspace }: Props) {
  const [recent, setRecent] = useState<string[]>(getDisplayedRecentEmojis);

  const pick = useCallback((emoji: string) => {
    // recordRecentEmoji 返回的是存储上限（30 条），面板只显示前 8 条。
    setRecent(recordRecentEmoji(emoji).slice(0, RECENT_EMOJI_DISPLAY_LIMIT));
    onPick(emoji);
  }, [onPick]);

  if (!visible) return null;

  return (
    <div className="emoji-panel">
      <div className="emoji-panel-head">
        <span className="emoji-panel-title">最近使用</span>
        <button type="button" className="emoji-del" onClick={onBackspace} aria-label="退格">
          退格
        </button>
      </div>
      <div className="emoji-grid">
        {recent.map((emoji, i) => (
          <button type="button" className="emoji-cell" key={`r-${emoji}-${i}`} onClick={() => pick(emoji)}>
            {emoji}
          </button>
        ))}
      </div>

      <div className="emoji-panel-head">
        <span className="emoji-panel-title">全部表情</span>
      </div>
      <div className="emoji-grid">
        {ALL_EMOJIS.map((emoji) => (
          <button type="button" className="emoji-cell" key={emoji} onClick={() => pick(emoji)}>
            {emoji}
          </button>
        ))}
      </div>
    </div>
  );
}
