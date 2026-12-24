export interface FollowButtonProps {
  mediaId: number;
  title: string;
  following: boolean;
  onToggle(mediaId: number): void;
  className?: string;
}

export function FollowButton({ mediaId, title, following, onToggle, className }: FollowButtonProps) {
  const classes = ['ef-btn', 'hoso-follow-btn', following ? 'is-following' : '', className ?? '']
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
      <svg className="hoso-follow-icon" aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square">
        {following ? (
          <path className="icon-check" d="M3 8.5l3.2 3.2L13 4.8" />
        ) : (
          <path className="icon-plus" d="M8 2.5v11M2.5 8h11" />
        )}
      </svg>
      <span className="hoso-follow-label" aria-hidden="true">
        {following ? '已追' : '追番'}
      </span>
    </button>
  );
}
