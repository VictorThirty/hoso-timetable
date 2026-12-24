import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { startPresence } from './lib/presence';
import './styles/app.css';

const container = document.getElementById('root');
if (!container) {
  throw new Error('找不到根节点 #root，无法挂载应用。');
}

// 页面级渲染崩溃由 ErrorBoundary 兜底（纸面错误页 + 重新载入），不向界面渲染堆栈。
createRoot(container).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);

// 在线心跳：页面关闭后服务端约 15 秒自动停机（离线单文件模式自动跳过）。
startPresence();
