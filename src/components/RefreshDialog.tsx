import { useCallback, useEffect, useRef, useState } from 'react';
import type { AnimationEvent, FormEvent, KeyboardEvent, MouseEvent, ReactNode, SyntheticEvent } from 'react';

import { cleanErrorMessage } from '../../shared/ui-state.js';
import type { UiError } from '../types';
import { Notice } from './Notice';
import { UnknownProgress } from './Skeleton';

export type RefreshState = 'idle' | 'working' | 'error';

export interface RefreshDialogProps {
  open: boolean;
  authRequired: boolean;
  cooldownSec: number;
  state: RefreshState;
  error: UiError | null;
  onStart(token?: string): void;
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

/** 精简更新弹窗：仅用于管理口令或失败详情；正常更新在顶栏后台完成。 */
export function RefreshDialog({
  open,
  authRequired,
  cooldownSec,
  state,
  error,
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

  useEffect(() => {
    if (!open) return undefined;
    const dialog = dialogRef.current;
    if (!dialog) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (!dialog.open) dialog.showModal();
    const initial = authRequired ? tokenRef.current ?? closeBtnRef.current : closeBtnRef.current;
    initial?.focus();
    return () => {
      if (fallbackTimerRef.current !== null) {
        clearTimeout(fallbackTimerRef.current);
        fallbackTimerRef.current = null;
      }
      document.body.style.overflow = previousOverflow;
      if (dialog.open) dialog.close();
    };
  }, [open, authRequired]);

  if (!open) return null;

  const handleCancel = (event: SyntheticEvent<HTMLDialogElement>) => {
    event.preventDefault();
    requestClose();
  };

  const handleBackdropClick = (event: MouseEvent<HTMLDialogElement>) => {
    if (event.target === dialogRef.current) requestClose();
  };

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
    if (state === 'working' || cooldownSec > 0) return;
    onStart(token);
  };

  const showAuthForm = authRequired && state !== 'working';
  const errorText = error ? cleanErrorMessage(error.message) || '更新失败，请稍后重试' : '';

  let body: ReactNode = null;
  if (state === 'working') {
    body = (
      <div className="refresh-working">
        <UnknownProgress
          ariaLabel="正在更新数据"
          label="UPDATING"
          text="正在拉取最新排期，可关闭窗口后台继续"
          reduceText="正在更新"
        />
      </div>
    );
  } else if (showAuthForm) {
    body = (
      <form className="ef-form refresh-auth" onSubmit={handleAuthSubmit}>
        {errorText ? (
          <Notice flag="注意" className="refresh-auth-error">
            {errorText}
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
        {cooldownSec > 0 ? (
          <p className="refresh-retry-cooldown">冷却中，还需 {cooldownSec} 秒</p>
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
        </p>
      </form>
    );
  } else if (state === 'error') {
    body = (
      <div className="refresh-error">
        <Notice flag="失败" className="refresh-error-notice">
          {errorText || '更新失败，请稍后重试'}
        </Notice>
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
        </p>
        {cooldownSec > 0 ? (
          <p className="refresh-retry-cooldown">冷却中，还需 {cooldownSec} 秒</p>
        ) : null}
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

        <div className="refresh-scroll">{body}</div>
      </div>
    </dialog>
  );
}
