import { useCallback, useEffect, useRef } from 'react';
import type { ChangeEvent, CompositionEvent, KeyboardEvent } from 'react';

export interface SearchBoxProps {
  value: string;
  onInput(raw: string): void;
  onSubmit(raw: string): void;
  onClear(): void;
}

const DEBOUNCE_MS = 150;

/**
 * 全周搜索框：原生 input[type=search] + 可选“清除”44px 文字按钮。
 * - IME 组合期间只 onInput、不提交、不筛选；compositionstart 取消挂起定时器。
 * - compositionend 与普通输入清 150ms 去抖后 onSubmit；Enter 立即提交（组合中忽略）。
 * - trim 后为空：立即 onSubmit('') 并取消定时器（退出搜索不做等待）。
 * - value 被外部改写（清除/切日/空态动作）时取消挂起定时器，避免延迟提交把页面拉回搜索。
 */
export function SearchBox({ value, onInput, onSubmit, onClear }: SearchBoxProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const composingRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastRawRef = useRef(value);
  const callbacksRef = useRef({ onInput, onSubmit, onClear });
  callbacksRef.current = { onInput, onSubmit, onClear };

  const cancelTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (value !== lastRawRef.current) {
      lastRawRef.current = value;
      composingRef.current = false;
      cancelTimer();
    }
  }, [value, cancelTimer]);

  useEffect(() => cancelTimer, [cancelTimer]);

  const scheduleSubmit = useCallback(
    (raw: string) => {
      cancelTimer();
      if (raw.trim() === '') {
        callbacksRef.current.onSubmit('');
        return;
      }
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        callbacksRef.current.onSubmit(raw);
      }, DEBOUNCE_MS);
    },
    [cancelTimer],
  );

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const raw = event.target.value;
    lastRawRef.current = raw;
    callbacksRef.current.onInput(raw);
    if (composingRef.current) return;
    scheduleSubmit(raw);
  };

  const handleCompositionStart = () => {
    composingRef.current = true;
    cancelTimer();
  };

  const handleCompositionEnd = (event: CompositionEvent<HTMLInputElement>) => {
    composingRef.current = false;
    const raw = event.currentTarget.value;
    lastRawRef.current = raw;
    scheduleSubmit(raw);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    if (composingRef.current || event.nativeEvent.isComposing) return;
    event.preventDefault();
    cancelTimer();
    callbacksRef.current.onSubmit(event.currentTarget.value);
  };

  const handleClear = () => {
    cancelTimer();
    composingRef.current = false;
    lastRawRef.current = '';
    callbacksRef.current.onClear();
    inputRef.current?.focus();
  };

  return (
    <div className="ef-search hoso-search" role="search">
      <input
        ref={inputRef}
        type="search"
        inputMode="search"
        autoComplete="off"
        spellCheck={false}
        placeholder="搜索番名、原名或别名"
        aria-label="搜索番名、原名或别名"
        value={value}
        onChange={handleChange}
        onCompositionStart={handleCompositionStart}
        onCompositionEnd={handleCompositionEnd}
        onKeyDown={handleKeyDown}
      />
      {value !== '' ? (
        <button type="button" className="ef-btn hoso-clear" onClick={handleClear}>
          清除
        </button>
      ) : null}
    </div>
  );
}
