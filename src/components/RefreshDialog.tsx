import { useCallback, useEffect, useRef, useState } from 'react';
import type { AnimationEvent, FormEvent, KeyboardEvent, MouseEvent, ReactNode, SyntheticEvent } from 'react';

import { formatDateTimeDot } from '../../shared/format.js';
import type { ScheduleResponse, UiError } from '../types';
import { Notice } from './Notice';
import { UnknownProgress } from './Skeleton';

export type RefreshState = 'idle' | 'working' | 'success' | 'error';

export interface RefreshDialogProps {
  open: boolean;
  authRequired: boolean;
  cooldownSec: number;
  state: RefreshState;
  result: ScheduleResponse | null;
  error: UiError | null;
  lastSuccessAt: string | null;
  nextRefreshAt: string | null;
  /** 提交口令并开始更新；token 只存在本组件 state 中，不写 storage/URL/日志。 */
  onStart(token?: string): void;
  /** 无口令重试（仍受冷却限制由父级判断；按钮冷却中禁用）。 */
  onRetry(): void;
  onClose(): void;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function sourceModeText(result: ScheduleResponse): string {
  const mode = result.meta.sources?.bangumiData?.mode;
  if (mode === 'cache') return 'bangumi-data 使用本地缓存';
  if (mode === 'bundled') return 'bangumi-data 使用内置快照';
  if (mode === 'none') return 'bangumi-data 未启用';
  return 'bangumi-data 来源未知';
}

/**
 * 更新弹窗（原生 `<dialog>` + showModal，设计 §5.4/§5.6）：
 * - 宽度 min(34rem, 100vw-2rem)，面板 `.ef-panel.cut-br`；头部 `// DATA REFRESH / 数据更新`；
 * - 工作态也允许关闭（关闭后请求继续，由控制器在后台完成并 toast / 更新主界面）；
 * - 口令只存在于本组件 `useState`，关闭/卸载即丢；不写 localStorage、不进 URL、不打印；
 * - 状态面板：工作态不确定进度 / 冷却倒计时 / 口令表单 / 错误黄旗 + 冷却重试 / 成功摘要。
 */
export function RefreshDialog({
  open,
  authRequired,
  cooldownSec,
  state,
  result,
  error,
  lastSuccessAt,
  nextRefreshAt,
  onStart,
  onRetry,
  onClose,
}: RefreshDialogProps) {
  const [token, setToken] = useState('');
  const [closing, setClosing] = useState(false);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const tokenRef = useRef<HTMLInputElement | null>(null);
  const doneBtnRef = useRef<HTMLButtonElement | null>(null);
  const closingRef = useRef(false);
  const finishedRef = useRef(false);
  const fallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const finishClose = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    if (fallbackTimerRef.current !== null) {
      clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = null;
    }
    const dialog = dialogRef.current;
    if (dialog && dialog.open) dialog.close();
    onClose();
  }, [onClose]);

  const requestClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    if (prefersReducedMotion()) {
      finishClose();
      return;
    }
    setClosing(true);
    fallbackTimerRef.current = setTimeout(finishClose, 240);
  }, [finishClose]);

  // 打开：showModal + 锁 body 滚动 + 初始焦点（口令表单优先，否则关闭按钮）。
  useEffect(() => {
    if (!open) return undefined;
    const dialog = dialogRef.current;
    if (!dialog) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (!dialog.open) dialog.showModal();
    const initial = authRequired && state !== 'working' && state !== 'success' ? tokenRef.current : closeBtnRef.current;
    initial?.focus();
    return () => {
      if (fallbackTimerRef.current !== null) {
        clearTimeout(fallbackTimerRef.current);
        fallbackTimerRef.current = null;
      }
      document.body.style.overflow = previousOverflow;
      if (dialog.open) dialog.close();
    };
    // 仅挂载/卸载时运行：初始焦点由打开时的状态决定，后续状态切换不重新抢焦点。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // 成功后把焦点交给“完成”按钮（原生 dialog 的初始焦点已在打开时落在口令输入或关闭按钮上）。
  useEffect(() => {
    if (!open || closingRef.current) return;
    if (state === 'success') doneBtnRef.current?.focus();
  }, [open, state, result]);

  if (!open) return null;

  const handleCancel = (event: SyntheticEvent<HTMLDialogElement>) => {
    event.preventDefault();
    requestClose();
  };

  const handleBackdropClick = (event: MouseEvent<HTMLDialogElement>) => {
    if (event.target === dialogRef.current) requestClose();
  };

  // 显式把 Tab 循环锁在模态内（关闭按钮 / 输入 / 动作按钮之间循环）。
  const handleKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== 'Tab') return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusables = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((el) => el.getClientRects().length > 0);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (event.shiftKey) {
      if (active === first || !active || !dialog.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !active || !dialog.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  };

  const handlePanelAnimationEnd = (event: AnimationEvent<HTMLDivElement>) => {
    if (!closingRef.current) return;
    if (event.target !== panelRef.current) return;
    if (event.animationName !== 'hoso-dialog-shut') return;
    finishClose();
  };

  const handleAuthSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (state === 'working') return;
    onStart(token);
  };

  const lastText = formatDateTimeDot(lastSuccessAt) || '尚未成功';
  const nextText = formatDateTimeDot(nextRefreshAt) || '尚未安排';
  const showAuthForm = authRequired && state !== 'working' && state !== 'success';
  const authErrorText =
    error && state === 'error'
      ? error.code === 'auth_failed'
        ? error.message || '管理口令不正确。'
        : error.message || '更新失败，请稍后重试。'
      : null;

  let body: ReactNode = null;

  if (state === 'working') {
    body = (
      <div className="refresh-working">
        <UnknownProgress
          ariaLabel="正在更新数据"
          label="UPDATING / 正在更新"
          text="正在拉取当季排期与本周放送…"
          reduceText="正在更新（进度未知）"
        />
        <p className="ef-actions refresh-actions">
          <button type="button" className="ef-btn go refresh-working-btn" aria-busy="true" disabled>
            更新中
          </button>
        </p>
      </div>
    );
  } else if (state === 'success' && result) {
    body = (
      <div className="refresh-success">
        <p className="refresh-success-summary">
          当季开播 {result.meta.seasonTotal} 部 / 本周 {result.meta.weekTotal} 条更新
        </p>
        <p className="refresh-source">
          数据来源：AniList 排期与封面 / {sourceModeText(result)}
        </p>
        <p className="ef-actions refresh-actions">
          <button
            ref={doneBtnRef}
            type="button"
            className="ef-btn go refresh-done-btn"
            onClick={requestClose}
          >
            完成
          </button>
        </p>
      </div>
    );
  } else if (showAuthForm) {
    body = (
      <form className="ef-form refresh-auth" onSubmit={handleAuthSubmit}>
        {authErrorText ? (
          <Notice flag="失败" className="refresh-auth-error">
            {authErrorText}
          </Notice>
        ) : null}
        <label className="field refresh-token-field">
          <span>管理口令</span>
          <input
            ref={tokenRef}
            className="refresh-token"
            type="password"
            name="hoso-admin-token"
            autoComplete="current-password"
            spellCheck={false}
            value={token}
            onChange={(event) => setToken(event.target.value)}
          />
        </label>
        <p className="refresh-token-hint">口令只用于这一次更新请求，不会保存到浏览器。</p>
        {cooldownSec > 0 ? (
          <p className="refresh-retry-cooldown refresh-auth-cooldown">冷却中，还需 {cooldownSec} 秒</p>
        ) : null}
        <p className="ef-actions refresh-actions">
          <button
            type="submit"
            className="ef-btn go refresh-start-btn"
            aria-busy="false"
            disabled={cooldownSec > 0}
          >
            开始更新
          </button>
          <button type="button" className="ef-btn refresh-close-btn" onClick={requestClose}>
            关闭
          </button>
        </p>
      </form>
    );
  } else if (state === 'error' && error) {
    body = (
      <div className="refresh-error">
        <Notice flag="失败" className="refresh-error-notice">
          {error.message || '更新失败，请稍后重试。'}
        </Notice>
        <p className="refresh-error-meta">上次成功更新：{lastText}</p>
        <p className="ef-actions refresh-actions">
          <button
            type="button"
            className="ef-btn go refresh-retry-btn"
            aria-busy="false"
            disabled={cooldownSec > 0}
            onClick={onRetry}
          >
            重试
          </button>
          <button type="button" className="ef-btn refresh-close-btn" onClick={requestClose}>
            关闭
          </button>
        </p>
        {cooldownSec > 0 ? (
          <p className="refresh-retry-cooldown">冷却中，还需 {cooldownSec} 秒</p>
        ) : null}
      </div>
    );
  } else if (cooldownSec > 0) {
    body = (
      <div className="refresh-idle">
        <Notice flag="注意" className="refresh-cooldown">
          操作太频繁，请 {cooldownSec} 秒后再试。
        </Notice>
        <p className="ef-actions refresh-actions">
          <button type="button" className="ef-btn go refresh-start-btn" aria-busy="false" disabled>
            更新数据
          </button>
        </p>
      </div>
    );
  } else {
    body = (
      <div className="refresh-idle">
        <p className="ef-actions refresh-actions">
          <button
            type="button"
            className="ef-btn go refresh-start-btn"
            aria-busy="false"
            onClick={onRetry}
          >
            开始更新
          </button>
        </p>
      </div>
    );
  }

  const dialogClass = `ef-dialog hoso-dialog refresh-dialog${closing ? ' is-closing' : ''}`;

  return (
    <dialog
      ref={dialogRef}
      className={dialogClass}
      aria-labelledby="refresh-title"
      onCancel={handleCancel}
      onClick={handleBackdropClick}
      onKeyDown={handleKeyDown}
    >
      <div ref={panelRef} className="ef-panel cut-br refresh-panel" onAnimationEnd={handlePanelAnimationEnd}>
        <div className="refresh-head">
          <p className="ef-eyebrow refresh-eyebrow" id="refresh-title">
            <span aria-hidden="true">// </span>
            <span lang="en">DATA REFRESH</span>
            <span aria-hidden="true"> / </span>
            <span>数据更新</span>
          </p>
          <button
            ref={closeBtnRef}
            type="button"
            className="ef-btn small refresh-close"
            aria-label="关闭更新"
            onClick={requestClose}
          >
            关闭
          </button>
        </div>

        <div className="refresh-scroll">
          <dl className="refresh-facts">
            <div className="refresh-fact">
              <dt>数据来源</dt>
              <dd>AniList 排期与封面 / bangumi-data 中文标题与链接</dd>
            </div>
            <div className="refresh-fact">
              <dt>上次成功更新</dt>
              <dd>{lastText}</dd>
            </div>
            <div className="refresh-fact">
              <dt>下次自动更新</dt>
              <dd>{nextText} / 每日 04:00</dd>
            </div>
          </dl>

          {body}
        </div>
      </div>
    </dialog>
  );
}
