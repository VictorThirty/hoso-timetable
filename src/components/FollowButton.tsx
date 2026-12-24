export interface FollowButtonProps {
  mediaId: number;
  title: string;
  following: boolean;
  onToggle(mediaId: number): void;
  className?: string;
}

/**
 * 追番切换按钮：独立 `<button>`，与 `.sched-row` 并列而非嵌套。
 * - aria-pressed 表达追番状态，aria-label 随状态切换为「追番：<标题>」/「取消追番：<标题>」；
 * - 视觉文案「追番」/「已追」；切角沿用 .ef-btn，尺寸与配色由 Task 3 样式补全。
 */
export function FollowButton({
  mediaId,
  title,
  following,
  onToggle,
  className,
}: FollowButtonProps) {
  const classes = [
    'ef-btn',
    'hoso-follow-btn',
    following ? 'is-following' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button
      type="button"
      className={classes}
      aria-pressed={following}
      aria-label={`${following ? '取消追番' : '追番'}：${title}`}
      onClick={() => onToggle(mediaId)}
    >
      {following ? '已追' : '追番'}
    </button>
  );
}
