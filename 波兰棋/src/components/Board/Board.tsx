import { BOARD_HEIGHT, BOARD_WIDTH, FILES } from '../../game/core/constants';
import { cellIndex, formatPosition, positionKey } from '../../game/core/coordinates';
import { getPlayerName } from '../../game/core/state';
import type { ActionOption, GameState, Position } from '../../game/core/types';
import { getDefinition } from '../../game/pieces/definitions';
import PieceToken from '../Piece/PieceToken';

interface BoardProps {
  state: GameState;
  selectedPieceId: string | null;
  /** 当前选中棋子的合法选项，按落点分组（positionKey → 选项） */
  targetOptions: Map<string, ActionOption[]>;
  onCellClick: (position: Position) => void;
}

interface CellEffects {
  lastFrom: Set<string>;
  lastTo: Set<string>;
  classes: Map<string, Set<string>>;
}

function collectLastMoveEffects(state: GameState): CellEffects {
  const lastFrom = new Set<string>();
  const lastTo = new Set<string>();
  const classes = new Map<string, Set<string>>();
  const record = state.history[state.history.length - 1];
  if (!record) return { lastFrom, lastTo, classes };

  const addClass = (key: string, className: string) => {
    const set = classes.get(key) ?? new Set<string>();
    set.add(className);
    classes.set(key, set);
  };

  for (const event of record.events) {
    if (event.type === 'PieceMoved') {
      lastFrom.add(positionKey(event.from));
      lastTo.add(positionKey(event.to));
    } else if (event.type === 'PieceCaptured') {
      addClass(positionKey(event.at), 'cell-fx--capture');
    } else if (event.type === 'PieceDied') {
      addClass(positionKey(event.at), event.cause === 'passive_direct' ? 'cell-fx--direct' : 'cell-fx--capture');
    } else if (event.type === 'FusionOccurred') {
      addClass(positionKey(event.at), 'cell-fx--fusion');
    } else if (event.type === 'TransformationOccurred') {
      addClass(positionKey(event.at), 'cell-fx--transform');
    }
  }

  return { lastFrom, lastTo, classes };
}

export default function Board({ state, selectedPieceId, targetOptions, onCellClick }: BoardProps) {
  const selectedPiece = selectedPieceId ? state.pieces[selectedPieceId] : undefined;
  const selectedKey =
    selectedPiece?.alive ? positionKey(selectedPiece.position) : null;
  const effects = collectLastMoveEffects(state);

  const rows: number[] = [];
  for (let y = BOARD_HEIGHT - 1; y >= 0; y -= 1) rows.push(y);

  const columns: number[] = [];
  for (let x = 0; x < BOARD_WIDTH; x += 1) columns.push(x);

  return (
    <div className="board-frame" role="group" aria-label="8 列 10 行波兰棋棋盘">
      <div className="board-ranks" aria-hidden="true">
        {rows.map((y) => (
          <span key={y}>{y}</span>
        ))}
      </div>

      <div className="board-grid">
        {rows.map((y) =>
          columns.map((x) => {
            const pos = { x, y };
            const key = positionKey(pos);
            const notation = formatPosition(pos);
            const pieceIds = state.board[cellIndex(pos)] ?? [];
            const pieces = pieceIds
              .map((id) => state.pieces[id])
              .filter((piece) => Boolean(piece?.alive));
            const options = selectedPieceId ? targetOptions.get(key) : undefined;
            const isTarget = Boolean(options && options.length > 0);
            const isCapture = Boolean(options?.some((option) => option.captures.length > 0));
            const isMulti = Boolean(options && options.length > 1);
            const isSelected = selectedKey === key;
            const fxClasses = effects.classes.get(key);

            const occupantsText =
              pieces.length > 0
                ? pieces
                    .map(
                      (piece) =>
                        `${getPlayerName(state, piece.owner)}的${getDefinition(piece.definitionId).name}`,
                    )
                    .join('、')
                : '空格';

            const classes = [
              'board-cell',
              (x + y) % 2 === 0 ? 'board-cell--light' : 'board-cell--dark',
              isSelected ? 'is-selected' : '',
              isTarget ? 'is-target' : '',
              isCapture ? 'is-capture' : '',
              isMulti ? 'is-multi' : '',
              effects.lastFrom.has(key) ? 'is-last-from' : '',
              effects.lastTo.has(key) ? 'is-last-to' : '',
              fxClasses ? [...fxClasses].join(' ') : '',
            ]
              .filter(Boolean)
              .join(' ');

            const label = `${notation}，${occupantsText}${
              isTarget ? `，可执行 ${options!.length} 种操作` : ''
            }${isCapture ? '，可吃子' : ''}`;

            return (
              <button
                key={key}
                type="button"
                className={classes}
                data-notation={notation}
                data-testid={`cell-${notation}`}
                aria-label={label}
                aria-pressed={isSelected}
                onClick={() => onCellClick(pos)}
              >
                <span className="cell-corner" aria-hidden="true">
                  {notation}
                </span>

                {pieces.length > 0 ? (
                  <span className={`cell-pieces ${pieces.length > 1 ? 'cell-pieces--stack' : ''}`}>
                    {pieces.map((piece) => (
                      <PieceToken key={piece.id} piece={piece} small={pieces.length > 1} />
                    ))}
                  </span>
                ) : null}

                {isSelected ? <span className="cell-selected-frame" aria-hidden="true" /> : null}
                {isTarget && !isCapture ? <span className="cell-target-dot" aria-hidden="true" /> : null}
                {isCapture ? <span className="cell-capture-ring" aria-hidden="true" /> : null}
                {isMulti ? (
                  <span className="cell-multi-badge" aria-hidden="true">
                    {options!.length}
                  </span>
                ) : null}

                {fxClasses?.has('cell-fx--fusion') ? (
                  <span className="cell-fx-label" aria-hidden="true">
                    合成
                  </span>
                ) : null}
                {fxClasses?.has('cell-fx--transform') ? (
                  <span className="cell-fx-label" aria-hidden="true">
                    变身
                  </span>
                ) : null}
                {fxClasses?.has('cell-fx--direct') ? (
                  <span className="cell-fx-label cell-fx-label--danger" aria-hidden="true">
                    直灭
                  </span>
                ) : null}
              </button>
            );
          }),
        )}
      </div>

      <div className="board-files" aria-hidden="true">
        {columns.map((x) => (
          <span key={x}>{FILES[x]}</span>
        ))}
      </div>
    </div>
  );
}
