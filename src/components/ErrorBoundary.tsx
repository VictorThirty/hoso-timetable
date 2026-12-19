import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

/**
 * 页面级渲染崩溃兜底（设计 §5.6）：纸面错误页“页面暂时无法显示。” + 一个“重新载入”按钮；
 * 不向界面展示堆栈，细节只写控制台日志。本机服务仍可通过重新载入恢复。
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[hoso] 页面渲染异常：', error, info);
  }

  private readonly handleReload = (): void => {
    window.location.reload();
  };

  render(): ReactNode {
    if (!this.state.hasError) return this.props.children;
    return (
      <main className="hoso-crash" role="alert">
        <div className="ef-panel cut-br hoso-crash-panel">
          <p className="ef-eyebrow hoso-crash-eyebrow">
            <span aria-hidden="true">// </span>
            <span lang="en">ERROR</span>
            <span aria-hidden="true"> / </span>
            <span>页面错误</span>
          </p>
          <h1 className="hoso-crash-h1">页面暂时无法显示。</h1>
          <p className="hoso-crash-text">请重新载入页面；若仍无法显示，请确认本机更新服务正在运行。</p>
          <p className="ef-actions hoso-crash-actions">
            <button type="button" className="ef-btn go hoso-crash-reload" onClick={this.handleReload}>
              重新载入
            </button>
          </p>
        </div>
      </main>
    );
  }
}
