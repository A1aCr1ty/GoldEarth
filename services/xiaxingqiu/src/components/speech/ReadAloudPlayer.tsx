import { useEffect, useState } from 'react';
import { useReadAloud } from './ReadAloudContext';
import { Icon } from '../ui/Icon';

export function ReadAloudPlayer() {
  const reader = useReadAloud();
  const [rightOffset, setRightOffset] = useState(12);
  const { state } = reader;

  useEffect(() => {
    const updatePosition = () => {
      const launcher = document.querySelector<HTMLElement>('.ai-launcher');
      const anchor = launcher
        || document.querySelector<HTMLElement>('.ai-panel')
        || document.querySelector<HTMLElement>('.app-shell');
      const anchorRight = anchor?.getBoundingClientRect().right ?? window.innerWidth;
      // 布局边界不包含浏览器滚动条，AI 浮动入口会覆盖到滚动条区域；补上滚动条宽度后再对齐。
      const scrollbarWidth = Math.max(0, window.innerWidth - document.documentElement.clientWidth);
      setRightOffset(Math.max(0, window.innerWidth - anchorRight - scrollbarWidth));
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    const anchor = document.querySelector<HTMLElement>('.ai-launcher')
      || document.querySelector<HTMLElement>('.ai-panel')
      || document.querySelector<HTMLElement>('.app-shell');
    const observer = anchor && 'ResizeObserver' in window ? new ResizeObserver(updatePosition) : null;
    if (observer && anchor) observer.observe(anchor);
    return () => {
      window.removeEventListener('resize', updatePosition);
      observer?.disconnect();
    };
  }, []);

  if (state.status === 'idle') return null;

  const progress = Math.round(state.progress * 100);
  const statusLabel = state.status === 'playing' ? '正在朗读' : state.status === 'paused' ? '已暂停' : '朗读完成';

  return (
    <aside className="read-aloud-player" style={{ right: `${rightOffset}px` }} aria-label="帖子朗读播放器">
      <div className="read-aloud-player-icon"><Icon name="headphones" size={20} /></div>
      <div className="read-aloud-player-body">
        <div className="read-aloud-player-title" title={state.title || '帖子朗读'}>{state.title || '帖子朗读'}</div>
        <div className="read-aloud-player-meta">
          <div className="read-aloud-player-status">{statusLabel}</div>
          <div className="read-aloud-progress" role="progressbar" aria-label="朗读进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
            <span style={{ width: `${progress}%` }} />
          </div>
        </div>
      </div>
      <button
        type="button"
        className="read-aloud-player-control"
        onClick={state.status === 'playing' ? reader.pause : state.status === 'paused' ? reader.resume : () => reader.start(state.postId || '', state.title, state.text)}
        aria-label={state.status === 'playing' ? '暂停朗读' : state.status === 'paused' ? '继续朗读' : '重新朗读'}
        title={state.status === 'playing' ? '暂停朗读' : state.status === 'paused' ? '继续朗读' : '重新朗读'}
      >
        <Icon name={state.status === 'playing' ? 'pause' : 'play'} size={18} />
      </button>
      <button type="button" className="read-aloud-player-control close" onClick={reader.stop} aria-label="关闭朗读播放器" title="关闭">
        <Icon name="close" size={17} />
      </button>
    </aside>
  );
}
