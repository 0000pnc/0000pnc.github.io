import type { CSSProperties } from 'react';
import { getAlivePiecesOfOwner } from '../../game/core/state';
import type { GameState, PlayerId } from '../../game/core/types';
import { getDefinition } from '../../game/pieces/definitions';
import { getFaction } from '../../game/pieces/factions';

interface PlayerBarProps {
  state: GameState;
  player: PlayerId;
}

/** 玩家信息条：座位、阵营、王棋状态、存活数量与当前行动方提示。 */
export default function PlayerBar({ state, player }: PlayerBarProps) {
  const setup = state.setup.players[player];
  const faction = getFaction(setup.faction);
  const alivePieces = getAlivePiecesOfOwner(state, player);
  const kingInstances = Object.values(state.pieces).filter(
    (piece) => piece.owner === player && getDefinition(piece.definitionId).isKing,
  );
  const livingKing = kingInstances.find((piece) => piece.alive);
  const isCurrent = state.status.phase === 'playing' && state.currentPlayer === player;

  const style = {
    '--seat-faction': faction.color,
  } as CSSProperties;

  return (
    <article
      className={`player-bar player-bar--${player} ${isCurrent ? 'is-current' : ''}`}
      style={style}
      data-testid={`player-bar-${player}`}
      aria-label={`${setup.name}，${faction.name}，存活 ${alivePieces.length} 枚棋子`}
    >
      <div className="player-bar__identity">
        <span className={`seat-chip seat-chip--${player}`} aria-hidden="true">
          {player === 'blue' ? '蓝' : '黄'}
        </span>
        <span className="player-bar__text">
          <span className="player-bar__name">
            {setup.name}
            <span className="player-bar__faction">{faction.name}</span>
            {faction.ruleStatus === 'test' ? <span className="tag tag--test">测试镜像</span> : null}
          </span>
          <span className="player-bar__meta">
            存活 <strong>{alivePieces.length}</strong> 枚 · 王棋：
            {livingKing ? (
              <span className="king-status king-status--alive">
                {getDefinition(livingKing.definitionId).name} 存活
              </span>
            ) : (
              <span className="king-status king-status--dead">已阵亡</span>
            )}
          </span>
        </span>
      </div>

      <div className="player-bar__turn">
        {isCurrent ? (
          <span className="turn-pill">
            <i aria-hidden="true" />
            行动中
          </span>
        ) : state.status.phase === 'finished' ? (
          <span className="turn-pill turn-pill--muted">已结束</span>
        ) : (
          <span className="turn-pill turn-pill--muted">等待</span>
        )}
      </div>
    </article>
  );
}
