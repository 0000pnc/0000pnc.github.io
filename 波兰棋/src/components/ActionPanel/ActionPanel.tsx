import type { CSSProperties } from 'react';
import { formatPosition, positionKey } from '../../game/core/coordinates';
import { getAlivePiecesAt, getPlayerName } from '../../game/core/state';
import type { ActionOption, GameState, PieceInstance } from '../../game/core/types';
import { getDefinition } from '../../game/pieces/definitions';
import { getFaction } from '../../game/pieces/factions';
import PieceToken from '../Piece/PieceToken';

interface ActionPanelProps {
  state: GameState;
  selectedPieceId: string | null;
  selectedOptions: ActionOption[];
  onPickOptions: (options: ActionOption[]) => void;
  onSelectPiece: (pieceId: string | null) => void;
}

const ROLE_LABEL: Record<string, string> = {
  king: '王棋',
  standard: '基础棋子',
  fused: '合成棋',
  transformed: '变身棋',
};

function pieceLabel(state: GameState, pieceId: string): string {
  const piece = state.pieces[pieceId];
  if (!piece) return pieceId;
  return getDefinition(piece.definitionId).name;
}

function groupByTarget(options: ActionOption[]): ActionOption[][] {
  const groups = new Map<string, ActionOption[]>();
  for (const option of options) {
    const key = positionKey(option.target);
    const list = groups.get(key);
    if (list) list.push(option);
    else groups.set(key, [option]);
  }
  return [...groups.values()];
}

export default function ActionPanel({
  state,
  selectedPieceId,
  selectedOptions,
  onPickOptions,
  onSelectPiece,
}: ActionPanelProps) {
  const selectedPiece: PieceInstance | undefined =
    selectedPieceId && state.pieces[selectedPieceId]?.alive
      ? state.pieces[selectedPieceId]
      : undefined;

  if (state.status.phase === 'finished') {
    return (
      <section className="rail-card action-panel" aria-labelledby="action-title">
        <header className="rail-card__head">
          <div>
            <p className="eyebrow">操作台</p>
            <h2 id="action-title">对局已结束</h2>
          </div>
        </header>
        <p className="action-empty__text">本局结果已记录。可以重开一局，或返回设置更换阵营。</p>
      </section>
    );
  }

  if (!selectedPiece) {
    return (
      <section className="rail-card action-panel" aria-labelledby="action-title">
        <header className="rail-card__head">
          <div>
            <p className="eyebrow">操作台</p>
            <h2 id="action-title">选择一枚棋子</h2>
          </div>
          <span className="rail-turn">
            {getPlayerName(state, state.currentPlayer)} · 第 {state.turn} 回合
          </span>
        </header>

        <div className="action-empty">
          <span className="action-empty__sigil" aria-hidden="true">
            ◈
          </span>
          <p className="action-empty__text">
            点击棋盘上属于当前行动方的棋子，查看它的走法、主动技能与合法落点。
          </p>
          <ul className="legend">
            <li>
              <span className="legend-dot" aria-hidden="true" />
              可到达的空格
            </li>
            <li>
              <span className="legend-ring" aria-hidden="true" />
              可吃子的落点
            </li>
            <li>
              <span className="legend-badge" aria-hidden="true">
                2
              </span>
              同一格有多种操作方式，点击后可选择
            </li>
          </ul>
        </div>
      </section>
    );
  }

  const definition = getDefinition(selectedPiece.definitionId);
  const faction = getFaction(definition.faction);
  const style = { '--seat-faction': faction.color } as CSSProperties;
  const cellOccupants = getAlivePiecesAt(state, selectedPiece.position).filter(
    (piece) => piece.owner === state.currentPlayer,
  );
  const groups = groupByTarget(selectedOptions);
  const moveOptions = selectedOptions.filter((option) => option.kind === 'move');
  const moveTitles = [...new Set(moveOptions.map((option) => option.title))];

  return (
    <section className="rail-card action-panel" aria-labelledby="action-title" style={style}>
      <header className="rail-card__head">
        <div>
          <p className="eyebrow">操作台</p>
          <h2 id="action-title">指令与技能</h2>
        </div>
        <span className="rail-turn">
          {getPlayerName(state, state.currentPlayer)} · 第 {state.turn} 回合
        </span>
      </header>

      <div className="selected-piece" data-testid="selected-piece">
        <PieceToken piece={selectedPiece} />
        <div className="selected-piece__body">
          <div className="selected-piece__title">
            <strong>{definition.name}</strong>
            <span className="role-tag">{ROLE_LABEL[definition.role]}</span>
            <span className="tag tag--faction">{faction.name}</span>
          </div>
          <p className="selected-piece__meta">
            {getPlayerName(state, selectedPiece.owner)} · 第 {state.turn} 回合 · 位于{' '}
            <code>{formatPosition(selectedPiece.position)}</code>
          </p>
        </div>
        <button
          type="button"
          className="icon-text-btn"
          onClick={() => onSelectPiece(null)}
          aria-label="取消选择棋子"
        >
          取消选择
        </button>
      </div>

      {cellOccupants.length > 1 ? (
        <div className="stack-switcher" aria-label="同格棋子切换">
          <span className="stack-switcher__label">同格棋子</span>
          {cellOccupants.map((piece) => {
            const def = getDefinition(piece.definitionId);
            const active = piece.id === selectedPiece.id;
            return (
              <button
                key={piece.id}
                type="button"
                className={`stack-chip ${active ? 'is-active' : ''}`}
                onClick={() => onSelectPiece(piece.id)}
                aria-pressed={active}
              >
                {def.name}
              </button>
            );
          })}
        </div>
      ) : null}

      <p className="selected-piece__summary">{definition.summary}</p>

      <div className="info-block piece-detail-block">
        <h3 className="info-block__title">
          棋子说明
          <span className="info-block__count">{definition.details.length} 条</span>
        </h3>
        <ul className="detail-list piece-details">
          {definition.details.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
      </div>

      {definition.activeSkills.length > 0 ? (
        <div className="info-block">
          <h3 className="info-block__title">主动技能</h3>
          <div className="skill-list">
            {definition.activeSkills.map((skill) => {
              const matching = selectedOptions.filter(
                (option) =>
                  option.kind === 'active_skill' &&
                  option.action.type === 'ACTIVE_SKILL' &&
                  option.action.skillId === skill.id,
              );
              return (
                <div
                  key={skill.id}
                  className={`skill-item ${matching.length > 0 ? 'is-available' : 'is-unavailable'}`}
                >
                  <div className="skill-item__head">
                    <strong>{skill.name}</strong>
                    <span
                      className={`skill-status ${matching.length > 0 ? 'skill-status--on' : ''}`}
                    >
                      {matching.length > 0 ? `可用 · ${matching.length} 个落点` : '当前不可用'}
                    </span>
                  </div>
                  <p>{skill.description}</p>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className="info-block">
        <h3 className="info-block__title">当前可用走法</h3>
        {moveTitles.length > 0 ? (
          <div className="move-chip-row">
            {moveTitles.map((title) => (
              <span key={title} className="move-chip">
                {title}
              </span>
            ))}
          </div>
        ) : (
          <p className="muted-line">当前没有合法的普通走法，但仍可查看主动技能。</p>
        )}
      </div>

      <div className="info-block legal-block">
        <h3 className="info-block__title">
          合法操作
          <span className="info-block__count">{groups.length} 个落点</span>
        </h3>
        {groups.length === 0 ? (
          <p className="muted-line">
            {definition.name}现在没有合法操作。可以改选其他棋子；若全部棋子都无法行动，将按规则处理终局。
          </p>
        ) : (
          <div className="action-list" data-testid="action-list">
            {groups.map((group) => {
              const target = group[0].target;
              const notation = formatPosition(target);
              const captureIds = [...new Set(group.flatMap((option) => option.captures))];
              const hasSkillCapture = group.some(
                (option) => option.kind === 'active_skill' && option.captures.length > 0,
              );
              return (
                <button
                  key={`${target.x},${target.y}`}
                  type="button"
                  className={`action-group ${captureIds.length > 0 ? 'action-group--capture' : ''} ${
                    group.length > 1 ? 'action-group--multi' : ''
                  }`}
                  onClick={() => onPickOptions(group)}
                  title={group.map((option) => option.description).join('\n')}
                  data-testid={`action-${notation}`}
                >
                  <span className="action-group__target">{notation}</span>
                  <span className="action-group__main">
                    <span className="action-group__ways">
                      {group.map((option) => (
                        <span
                          key={option.key}
                          className={`action-way ${
                            option.kind === 'active_skill' ? 'action-way--skill' : ''
                          }`}
                        >
                          {option.title}
                        </span>
                      ))}
                    </span>
                    {captureIds.length > 0 ? (
                      <span className="action-group__capture">
                        {hasSkillCapture ? '技能吃' : '吃子'}：
                        {captureIds.map((id) => pieceLabel(state, id)).join('、')}
                      </span>
                    ) : (
                      <span className="action-group__quiet">
                        {group[0].kind === 'active_skill' ? '技能落点' : '到达空格'}
                      </span>
                    )}
                  </span>
                  <span className="action-group__side">
                    {group.length > 1 ? (
                      <span className="action-ways-badge">{group.length} 种方式</span>
                    ) : null}
                    <span className="action-group__go" aria-hidden="true">
                      →
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
