import { formatDateTimeDot } from '../../shared/format.js';
import { getNextRefreshAt } from '../../shared/time.js';

export interface DataPanelProps {
  lastSuccessAt: string | null;
  nextRefreshAt: string | null;
}

/**
 * 侧栏“更新记录”（#data）：上次成功更新 / 下次自动更新 / 自动更新时间 / 时区 / 数据来源。
 * 只陈述事实：不重复统计 KPI，不放“更新数据”按钮（唯一入口在命令栏）。
 */
export function DataPanel({ lastSuccessAt, nextRefreshAt }: DataPanelProps) {
  const lastText = formatDateTimeDot(lastSuccessAt) || '尚未成功';
  const standalone = document.documentElement.dataset.standalone === 'true';
  // 快照是生成时的静态数据，不能沿用当时的 nextRefreshAt；按当前时刻显示下一次 04:00。
  const nextText = standalone
    ? formatDateTimeDot(new Date(getNextRefreshAt(Date.now())).toISOString()) || '每日 04:00'
    : formatDateTimeDot(nextRefreshAt) || '尚未安排';
  const rows: Array<{ label: string; value: string }> = [
    { label: '上次成功更新', value: lastText },
    { label: '下次自动更新', value: nextText },
    { label: '自动更新时间', value: '每日 04:00' },
    { label: '时区', value: '北京时间 UTC+8' },
    { label: '数据来源', value: 'AniList / bangumi-data' },
    ...(standalone ? [{ label: '查看方式', value: '离线快照，双击本文件即可查看' }] : []),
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
