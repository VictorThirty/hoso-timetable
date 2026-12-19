import type { EmptyStateActionType, EmptyStateDescriptor } from '../../shared/ui-state.js';

export interface EmptyStateProps {
  /** getEmptyState() 的返回值（非空）。 */
  state: EmptyStateDescriptor;
  onAction(type: EmptyStateActionType): void;
}

/**
 * 列表区空态：细线框 + 斜线纹底 + 纸色文字块 + 最多一个主按钮（合法空周无按钮）。
 * 出现时整块 `.ef-in-wipe`（减少动效下直接显示）；文案为完整句，逐字来自 §5.6。
 */
export function EmptyState({ state, onAction }: EmptyStateProps) {
  const action = state.actions[0] ?? null;
  return (
    <div className="hoso-empty ef-in-wipe" data-empty-key={state.key}>
      <div className="hoso-empty-body">
        <p className="hoso-empty-msg">{state.message}</p>
        {state.detail ? <p className="hoso-empty-detail">{state.detail}</p> : null}
        {action ? (
          <p className="ef-actions hoso-empty-actions">
            <button
              type="button"
              className="ef-btn go hoso-empty-action"
              onClick={() => onAction(action.type)}
            >
              {action.label}
            </button>
          </p>
        ) : null}
      </div>
    </div>
  );
}
