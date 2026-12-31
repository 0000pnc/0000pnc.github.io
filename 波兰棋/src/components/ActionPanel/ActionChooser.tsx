import type { ActionOption, GameState } from '../../game/core/types';
import { getDefinition } from '../../game/pieces/definitions';
import Modal from '../Modal/Modal';

interface ActionChooserProps {
  state: GameState;
  options: ActionOption[];
  onSelect: (option: ActionOption) => void;
  onCancel: () => void;
}

/**
 * 同一落点存在多种操作方式时的选择器。
 * 法国斜向格可能同时是普通移动、英国传送、大英帝国传送的落点；这里逐项列出，绝不替玩家擅自决定。
 */
export default function ActionChooser({ state, options, onSelect, onCancel }: ActionChooserProps) {
  const first = options[0];
  if (!first) return null;

  const targetNotation = first.targetNotation;
  const actorPiece = state.pieces[first.actorPieceId];
  const actorName = actorPiece
    ? getDefinition(actorPiece.definitionId).name
    : first.actorPieceId;

  return (
    <Modal titleId="action-chooser-title" onClose={onCancel} className="modal-card--chooser">
      <header className="modal-head">
        <div>
          <p className="eyebrow">选择操作方式</p>
          <h2 id="action-chooser-title">
            {actorName} → <code>{targetNotation}</code>
          </h2>
        </div>
        <button type="button" className="modal-close" onClick={onCancel} aria-label="关闭选择器">
          ×
        </button>
      </header>

      <p className="chooser-hint">
        这个落点有 {options.length} 种合法操作方式，它们的执行结果可能不同。请选择一种：
      </p>

      <div className="chooser-list">
        {options.map((option, index) => {
          const captureNames = option.captures.map((id) => {
            const piece = state.pieces[id];
            return piece ? getDefinition(piece.definitionId).name : id;
          });
          return (
            <button
              key={option.key}
              type="button"
              className={`chooser-option ${
                option.kind === 'active_skill' ? 'chooser-option--skill' : ''
              }`}
              onClick={() => onSelect(option)}
              data-testid={`chooser-option-${index}`}
            >
              <span className="chooser-option__head">
                <span className="chooser-option__kind">{option.group}</span>
                <strong>{option.title}</strong>
                {option.tags.map((tag) => (
                  <span key={tag} className="tag tag--soft">
                    {tag}
                  </span>
                ))}
              </span>
              <span className="chooser-option__desc">{option.description}</span>
              <span className="chooser-option__foot">
                <span>
                  落点 <code>{option.targetNotation}</code>
                  {captureNames.length > 0
                    ? ` · 吃掉：${captureNames.join('、')}`
                    : ' · 不吃子'}
                </span>
                <span className="chooser-option__go">
                  执行
                  <span aria-hidden="true"> →</span>
                </span>
              </span>
            </button>
          );
        })}
      </div>

      <footer className="modal-foot">
        <button type="button" className="btn btn--ghost" onClick={onCancel}>
          取消
        </button>
      </footer>
    </Modal>
  );
}
