export interface UnknownProgressProps {
  /** progressbar 的 aria-label（如“正在更新数据”）。 */
  ariaLabel: string;
  /** 进度条上方的宽体眉标。 */
  label: string;
  /** 可见状态文案（如“正在拉取当季排期与本周放送…”）。 */
  text: string;
  /** 仅在 prefers-reduced-motion: reduce 下显示的文字（静态 24 格时说明进度未知）。 */
  reduceText: string;
}

/**
 * 不知道进度的 24 格进度条（kit `.ef-progress.is-unknown`）：
 * - 允许动效时：一段黄格从左往右循环走过（唯一允许的循环），完成即停；
 * - prefers-reduced-motion: reduce 下：动画关闭，24 格静态显示、前 6 格（25%）为黄，
 *   并额外显示纯文字说明（reduceText）。
 */
export function UnknownProgress({ ariaLabel, label, text, reduceText }: UnknownProgressProps) {
  return (
    <div className="hoso-unknown">
      <div
        className="ef-progress is-unknown hoso-progress"
        role="progressbar"
        aria-valuetext="进度未知"
        aria-label={ariaLabel}
      >
        <span className="ef-eyebrow hoso-progress-label">{label}</span>
        <i aria-hidden="true" />
      </div>
      <p className="hoso-progress-text">{text}</p>
      <p className="hoso-rm-only">{reduceText}</p>
    </div>
  );
}

const RAIL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const LIST_ROWS = [0, 1, 2, 3, 4];

/**
 * 首载骨架（仅首屏 GET 发出后 >200ms 仍未完成时挂载；200ms 内不显示以免闪现）。
 * - 命令栏保持正常（由 App 渲染）；这里只给 Hero / 看板 / 七日轨 / 列表位置的固定尺寸灰块；
 * - 块用 `--ef-chip`（`.ef-skeleton`），无扫光、无动画，减少动效下同样静态；
 * - 容器 role="status" 并以视觉隐藏文字说明“正在载入本周放送”。
 */
export function Skeleton() {
  return (
    <>
      <h1 className="hoso-sr-only">本周放送</h1>
      <div className="hoso-skeleton" role="status" aria-live="polite">
        <span className="hoso-sr-only">正在载入本周放送</span>
        <div className="ef-tri hoso-tri" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <div className="hoso-wrap hoso-sk-body" aria-hidden="true">
          <div className="hoso-sk-top">
            <div className="hoso-sk-hero">
              <span className="ef-skeleton hoso-sk-block hoso-sk-eyebrow" />
              <span className="ef-skeleton hoso-sk-block hoso-sk-title" />
              <span className="ef-skeleton hoso-sk-block hoso-sk-lede" />
              <span className="ef-skeleton hoso-sk-block hoso-sk-lede hoso-sk-lede-short" />
              <span className="ef-skeleton hoso-sk-block hoso-sk-btn" />
              <span className="ef-skeleton hoso-sk-block hoso-sk-facts" />
            </div>
            <div className="hoso-sk-board">
              <span className="ef-skeleton hoso-sk-block hoso-sk-board-tab" />
              <span className="ef-skeleton hoso-sk-block hoso-sk-board-row" />
              <span className="ef-skeleton hoso-sk-block hoso-sk-board-clock" />
              <span className="ef-skeleton hoso-sk-block hoso-sk-board-next" />
              <span className="ef-skeleton hoso-sk-block hoso-sk-board-progress" />
            </div>
          </div>
          <div className="hoso-sk-rail">
            {RAIL_DAYS.map((day) => (
              <span key={day} className="ef-skeleton hoso-sk-block hoso-sk-rail-day" />
            ))}
          </div>
          <div className="hoso-sk-list">
            <span className="ef-skeleton hoso-sk-block hoso-sk-sched-head" />
            <span className="ef-skeleton hoso-sk-block hoso-sk-search" />
            <span className="ef-skeleton hoso-sk-block hoso-sk-cols" />
            {LIST_ROWS.map((row) => (
              <span key={row} className="ef-skeleton hoso-sk-block hoso-sk-row" />
            ))}
          </div>
        </div>
      </div>
    </>
  );
}
