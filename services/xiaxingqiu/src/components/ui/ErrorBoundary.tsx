import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  /** 出错时的提示标题 */
  title?: string;
}

interface State {
  error: Error | null;
}

/**
 * 渲染错误兜底。
 *
 * React 的渲染错误默认会把整棵树卸载——用户看到的是整页白屏、无从判断发生了什么
 * （踩过：画像页一个轮询回调读了 undefined 字段，整个网站白屏）。这里把错误兜在
 * 当前区域：显示错误信息 + 重新加载入口，导航栏等其余部分保持可用。
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // 留一条控制台日志便于排查；不向用户展示堆栈
    console.error('[ErrorBoundary]', error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="error-boundary">
        <strong>{this.props.title || '页面出错了'}</strong>
        <p>{error.message || '未知错误'}</p>
        <div className="error-boundary-actions">
          <button className="text-btn" onClick={() => this.setState({ error: null })}>重试</button>
          <button className="text-btn" onClick={() => window.location.reload()}>重新加载页面</button>
        </div>
      </div>
    );
  }
}
