import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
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
