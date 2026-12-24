import type { EmptyStateActionType, EmptyStateDescriptor } from '../../shared/ui-state.js';

export interface EmptyStateProps {
  state: EmptyStateDescriptor;
  onAction(type: EmptyStateActionType): void;
}

export function EmptyState({ state, onAction }: EmptyStateProps) {
  return (
    <div className="hoso-empty ef-in-wipe" data-empty-key={state.key}>
      <div className="hoso-empty-body">
        <p className="hoso-empty-msg">{state.message}</p>
        {state.detail ? <p className="hoso-empty-detail">{state.detail}</p> : null}
        {state.actions.length > 0 ? (
          <div className="ef-actions hoso-empty-actions">
            {state.actions.map((action, index) => (
              <button
                key={action.type}
                type="button"
                className={`ef-btn hoso-empty-action${index === 0 ? ' go' : ''}`}
                onClick={() => onAction(action.type)}
              >
                {action.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
