import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
}

/**
 * 全局弹窗容器：通过 Portal 脱离局部 stacking context，保证遮罩覆盖整个应用。
 * 后续如果接入 headless UI，只需要替换这个边界组件，业务层不用跟着改。
 */
export function Modal({
  open,
  onClose,
  children,
  className = '',
  ariaLabel,
  ariaLabelledBy,
}: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  // onClose 一般是父组件每次渲染新建的箭头函数，放进 effect 依赖会导致弹窗每次重渲染
  // 都重跑 effect 并抢走焦点（输入框打一个字光标就跑了）。用 ref 桥接，effect 只依赖 open。
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return undefined;

    const previousActive = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    const previousPaddingRight = document.body.style.paddingRight;
    // 锁滚动会隐藏视口滚动条，内容列突然变宽导致页面抖动；用等宽 padding 补偿。
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
    if (scrollbarWidth > 0) document.body.style.paddingRight = `${scrollbarWidth}px`;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onCloseRef.current();
    };

    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', handleKeyDown);
    panelRef.current?.focus();

    return () => {
      document.body.style.overflow = previousOverflow;
      document.body.style.paddingRight = previousPaddingRight;
      document.removeEventListener('keydown', handleKeyDown);
      if (previousActive?.isConnected) previousActive.focus();
    };
  }, [open]);

  if (!open) return null;

  return createPortal(
    <div className="ui-modal-root" onClick={(event) => event.stopPropagation()}>
      <div className="ui-modal-backdrop" onMouseDown={onClose} />
      <div
        ref={panelRef}
        className={`ui-modal-panel ${className}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
