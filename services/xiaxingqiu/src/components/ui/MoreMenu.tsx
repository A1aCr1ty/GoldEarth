import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from './Icon';

export interface MoreMenuItem {
  icon: IconName;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

/**
 * 「...」更多菜单按钮 + portal 弹层（评论行、个人主页顶栏等处共用）。
 * 弹层挂 body：宿主常在 overflow:hidden 容器或带 backdrop-filter 的 sticky 顶栏里，
 * 就地定位会被裁切或被 backdrop-filter 改写 fixed 基准。
 */
export function MoreMenuButton({ items, ariaLabel, title }: { items: MoreMenuItem[]; ariaLabel: string; title?: string }) {
  const btnRef = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; flip: boolean } | null>(null);

  const closeMenu = () => setMenuOpen(false);

  // 菜单按打开那一刻的按钮位置定位；滚动/缩放后位置失真，直接收起。
  useEffect(() => {
    if (!menuOpen) return undefined;
    const close = () => setMenuOpen(false);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    document.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const openMenu = () => {
    const rect = btnRef.current?.getBoundingClientRect();
    if (!rect) return;
    const flip = window.innerHeight - rect.bottom < 110;
    setPos({ top: flip ? rect.top - 4 : rect.bottom + 4, left: rect.right, flip });
    setMenuOpen(true);
  };

  return (
    <>
      <button
        ref={btnRef}
        className="more-btn"
        aria-label={ariaLabel}
        title={title}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={(event) => {
          event.stopPropagation();
          if (menuOpen) closeMenu();
          else openMenu();
        }}
      >
        <Icon name="more" size={16} />
      </button>

      {menuOpen && pos
        ? createPortal(
            <>
              <div className="more-overlay" onMouseDown={closeMenu} />
              <div
                className={`more-menu${pos.flip ? ' flip-up' : ''}`}
                style={{ top: pos.top, left: pos.left }}
                role="menu"
                aria-label={ariaLabel}
              >
                {items.map((item) => (
                  <button
                    key={item.label}
                    role="menuitem"
                    className={item.danger ? 'danger' : undefined}
                    disabled={item.disabled}
                    onClick={() => {
                      closeMenu();
                      item.onSelect();
                    }}
                  >
                    <Icon name={item.icon} size={16} /><span>{item.label}</span>
                  </button>
                ))}
              </div>
            </>,
            document.body,
          )
        : null}
    </>
  );
}
