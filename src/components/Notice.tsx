import type { ReactNode } from 'react';

export interface NoticeProps {
  /** 黄旗短字：只用“注意”“失败”（不出现红色）。 */
  flag?: '注意' | '失败';
  /**
   * 仅全局提示级别 3/5（失败）或首载失败出现时传 true：元素插入时播报一次；
   * 文案稳定不变时不重复播报。注意级提示不打断读屏。
   */
  alert?: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * 统一黄旗提示（kit `.ef-notice` + 从左擦入 `.ef-in-wipe`，不抖动、不变红）。
 * `data-flag` 是旗面文字；正文为墨色；减少动效下 kit 关闭擦入动画，直接显示。
 */
export function Notice({ flag = '注意', alert = false, className, children }: NoticeProps) {
  const classes = ['ef-notice', 'ef-in-wipe', 'hoso-notice', className].filter(Boolean).join(' ');
  return (
    <p className={classes} data-flag={flag} role={alert ? 'alert' : undefined}>
      {children}
    </p>
  );
}
