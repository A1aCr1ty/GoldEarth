import { avatarChar, avatarColor, avatarUrl } from '../../api/normalize';

interface Props {
  name?: string;
  url?: string | null;
  userId?: string | null;
  size?: number;
  onClick?: (e: React.MouseEvent) => void;
  /** 有图但加载失败（如 HEIC 不可解码）时通知外部：调用方若提供「查看大图」入口需要据此禁用。 */
  onImageError?: () => void;
}

/**
 * 头像：有图用图，无图/加载失败退回首字色块（与 App 一致）。
 * 首字色块常驻垫底、img 盖在上面；img 加载失败（如 HEIC 不可解码）时把 img
 * 隐藏就露出同容器里的色块，不留空白槽位（用 style 标记，避免重渲染）。
 */
export function Avatar({ name, url, userId, size = 36, onClick, onImageError }: Props) {
  // 按显示尺寸向 CDN 要小图：原图常见 200 KB～1 MB，塞进 36px 圆圈纯属浪费
  const src = avatarUrl(url, size);

  return (
    <div
      className="avatar text-avatar"
      style={{
        width: size,
        height: size,
        position: 'relative',
        overflow: 'hidden',
        background: avatarColor(name),
        cursor: onClick ? 'pointer' : undefined,
      }}
      onClick={onClick}
      role={onClick ? 'button' : undefined}
      aria-label={userId ? `用户 ${userId}` : undefined}
    >
      {avatarChar(name)}
      {src ? (
        <img
          src={src}
          alt=""
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }}
          onError={(e) => {
            (e.currentTarget as HTMLImageElement).style.visibility = 'hidden';
            onImageError?.();
          }}
        />
      ) : null}
    </div>
  );
}
