import { formatDateTimeDot } from '../../shared/format.js';
import { getNextRefreshAt } from '../../shared/time.js';

export interface DataPanelProps {
  lastSuccessAt: string | null;
  nextRefreshAt: string | null;
}

/** 侧栏更新记录：只保留上次更新与下次更新两行。 */
export function DataPanel({ lastSuccessAt, nextRefreshAt }: DataPanelProps) {
  const lastText = formatDateTimeDot(lastSuccessAt);
  const standalone = document.documentElement.dataset.standalone === 'true';
  const nextText = standalone
    ? formatDateTimeDot(getNextRefreshAt(Date.now()))
    : formatDateTimeDot(nextRefreshAt);
  const rows: Array<{ label: string; value: string }> = [
    { label: '上次更新', value: lastText || '尚未更新' },
    ...(nextText ? [{ label: '下次更新', value: nextText }] : []),
  ];

  return (
    <section id="data" className="hoso-data-panel" aria-labelledby="data-title">
      <div className="hoso-side-head">
        <div className="hoso-side-titles">
          <p className="ef-eyebrow hoso-side-eyebrow">
            <span aria-hidden="true">// </span>
            <span lang="en">DATA</span>
          </p>
          <h2 id="data-title" className="hoso-side-h2">
            更新记录
          </h2>
        </div>
      </div>
      <dl className="hoso-data-list">
        {rows.map((row) => (
          <div className="hoso-data-row" key={row.label}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
