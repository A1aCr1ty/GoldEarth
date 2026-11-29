import type { CSSProperties } from 'react';

export type IconName =
  | 'home'
  | 'topic'
  | 'plus'
  | 'bell'
  | 'user'
  | 'search'
  | 'back'
  | 'heart'
  | 'comment'
  | 'repost'
  | 'eye'
  | 'star'
  | 'key'
  | 'image'
  | 'lock'
  | 'energy'
  | 'refresh'
  | 'logout'
  | 'close'
  | 'sparkles'
  | 'send'
  | 'chevronRight'
  | 'settings'
  | 'edit'
  | 'more'
  | 'block'
  | 'flag'
  | 'sun'
  | 'moon'
  | 'history'
  | 'headphones'
  | 'play'
  | 'pause'
  | 'pin'
  | 'trash'
  | 'copy'
  | 'thumbUp'
  | 'thumbDown'
  | 'branch'
  | 'share';

// 线条图标：统一用 currentColor，跟随文字颜色，不用彩色 emoji
const PATHS: Record<IconName, string> = {
  home: 'M3 10.5 12 3l9 7.5M5.5 9.5V20h13V9.5',
  topic: 'M4 5h9l7 7-9 9-7-7V5Zm5 3.5h.01',
  plus: 'M12 5v14M5 12h14',
  bell: 'M6 9a6 6 0 1 1 12 0c0 5 2 6 2 6H4s2-1 2-6M10 20a2 2 0 0 0 4 0',
  user: 'M4 20c0-4 3.6-6 8-6s8 2 8 6M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM21 21l-4.3-4.3',
  back: 'M15 5l-7 7 7 7',
  heart: 'M12 20s-7-4.6-7-9.3A4 4 0 0 1 12 8a4 4 0 0 1 7 2.7C19 15.4 12 20 12 20Z',
  comment: 'M4 5h16v11H9l-5 4V5Z',
  repost: 'M7 7h8a3 3 0 0 1 3 3v4M7 7l3-3M7 7l3 3M17 17H9a3 3 0 0 1-3-3v-4M17 17l-3 3M17 17l-3-3',
  eye: 'M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6Zm10 2.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z',
  star: 'M12 4l2.5 5.2 5.5.8-4 3.9 1 5.6-5-2.7-5 2.7 1-5.6-4-3.9 5.5-.8L12 4Z',
  // 钥匙：环在右上、杆斜向左下、杆尾两齿，骨架线条风格
  key: 'M20 7.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0M14 10 4 20M9 15l2 2M7 17l2 2',
  // 主流客户端的「加图片」图标：相框 + 山 + 太阳（描边，不填充）
  image:
    'M4.5 5.5h15v13h-15v-13Zm0 9.2 3.8-3.8 3.2 3.2 3.4-3.4 3.6 3.6M15.2 9.6h.01',
  lock: 'M6 11h12v9H6v-9Zm3 0V8a3 3 0 0 1 6 0v3',
  energy: 'M13 3 5 14h5l-1 7 8-11h-5l1-7Z',
  refresh: 'M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6',
  logout: 'M15 4h4.5v16H15M11 12H3m0 0 4-4m-4 4 4 4',
  close: 'M6 6l12 12M18 6L6 18',
  sparkles: 'M12 3l1.6 5.4L19 10l-5.4 1.6L12 17l-1.6-5.4L5 10l5.4-1.6L12 3ZM19 16l.7 2.3L22 19l-2.3.7L19 22l-.7-2.3L16 19l2.3-.7L19 16Z',
  send: 'M21 3 10 14M21 3l-7 18-4-7-7-4 18-7Z',
  chevronRight: 'm9 5 7 7-7 7',
  // 8 齿齿轮 + 同心圆：本组件只渲染一个 <path>，所以圆按 block/sun 的写法用两段半圆弧接进来
  settings: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z',
  edit: 'M4 20h4L19 9l-4-4L4 16v4ZM13.5 6.5l4 4',
  more: 'M6 12h.01M12 12h.01M18 12h.01',
  block: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM5.6 18.4 18.4 5.6',
  flag: 'M5 21V4m0 0c4-3 6 3 10 0v8c-4 3-6-3-10 0',
  sun: 'M12 4V2M12 22v-2M4 12H2M22 12h-2M5 5 3.6 3.6M20.4 20.4 19 19M5 19l-1.4 1.4M20.4 3.6 19 5M16.5 12a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0Z',
  moon: 'M20 15.2A8 8 0 0 1 8.8 4 8 8 0 1 0 20 15.2Z',
  history: 'M12 7v5l3 2M12 21a9 9 0 1 0-9-9c0 2.1.73 4.03 1.95 5.56M3 4v5h5',
  headphones: 'M4 14v-2a8 8 0 0 1 16 0v2M4 14h3v5H5a1 1 0 0 1-1-1v-4ZM20 14h-3v5h2a1 1 0 0 0 1-1v-4Z',
  play: 'M8 5v14l11-7L8 5Z',
  pause: 'M8 5v14M16 5v14',
  // 图钉：针 + 梯形钉帽 + 钉身
  pin: 'M12 3v6M7.5 9h9L19 15H5L7.5 9ZM12 15v6',
  // 垃圾桶（trash-outline 骨架）：桶盖 + 提手 + 桶身 + 两道竖纹
  trash: 'M4 7h16M9 7V4.5h6V7M6 7l1 13h10l1-13M10 11v5M14 11v5',
  // 复制（copy-outline）：后层方框 + 前层折角框
  copy: 'M8 8h11v13H8V8ZM5 16H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h11a1 1 0 0 1 1 1v1',
  // 点赞（thumbs-up）：手掌 + 竖起的拇指
  thumbUp: 'M7 10v10H4a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1h3Zm0 0 4-6a2 2 0 0 1 2 2v3h5a2 2 0 0 1 2 2.3l-1 6A2 2 0 0 1 17 19H7',
  // 点踩（thumbs-down）：点赞的竖直镜像
  thumbDown: 'M7 14V4H4a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h3Zm0 0 4 6a2 2 0 0 0 2-2v-3h5a2 2 0 0 0 2-2.3l-1-6A2 2 0 0 0 17 5H7',
  // 分支（git-branch-outline）：两个节点 + 汇入主线
  branch: 'M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM6 15V5M18 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM18 9v1a4 4 0 0 1-4 4H6',
  // 分享（share-social-outline）：三点两连线
  share: 'M6 9.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM18 9.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM6 19.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM8.2 8.3 15.8 5.9M8.2 15.7l7.6 2.4',
};

interface Props {
  name: IconName;
  size?: number;
  filled?: boolean;
  className?: string;
  style?: CSSProperties;
}

/** 极简线条图标（1.6px stroke，currentColor）。 */
export function Icon({ name, size = 20, filled, className, style }: Props) {
  return (
    <svg
      className={className}
      style={style}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
