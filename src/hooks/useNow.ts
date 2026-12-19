import { useEffect, useState } from 'react';

/**
 * 单一实时时钟：返回 Date.now() + offsetMs（offsetMs 为服务端时间偏移）。
 *
 * - 只维护一个 setTimeout，对齐到下一整秒：延迟 = 1000 - (Date.now() + offsetMs) % 1000。
 * - 页面隐藏时暂停计时；visibilitychange 回到前台立即重算并重新对齐。
 * - offsetMs 变化或组件卸载时清理旧 timer 并重新对齐。
 */
export function useNow(offsetMs: number): number {
  const safeOffset = Number.isFinite(offsetMs) ? offsetMs : 0;
  const [now, setNow] = useState<number>(() => Date.now() + safeOffset);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const compute = () => Date.now() + safeOffset;

    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const delayFor = (value: number) => {
      const remainder = ((value % 1000) + 1000) % 1000;
      return 1000 - remainder;
    };

    const scheduleFrom = (value: number) => {
      clearTimer();
      if (disposed) return;
      timer = setTimeout(() => {
        if (disposed) return;
        const next = compute();
        setNow(next);
        scheduleFrom(next);
      }, delayFor(value));
    };

    const handleVisibility = () => {
      if (disposed) return;
      if (document.visibilityState === 'visible') {
        const value = compute();
        setNow(value);
        scheduleFrom(value);
      } else {
        clearTimer();
      }
    };

    const initial = compute();
    setNow(initial);
    if (document.visibilityState !== 'hidden') scheduleFrom(initial);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      disposed = true;
      clearTimer();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [safeOffset]);

  return now;
}
