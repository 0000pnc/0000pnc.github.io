import { formatPosition } from '../core/coordinates';
import type {
  ActionOption,
  EndReason,
  GameEvent,
  GameState,
  PlayerId,
  RecordedAction,
} from '../core/types';
import { getDefinition } from '../pieces/definitions';

export function pieceName(state: GameState, pieceId: string): string {
  const piece = state.pieces[pieceId];
  if (!piece) return pieceId;
  return getDefinition(piece.definitionId).name;
}

export function playerLabel(state: GameState, player: PlayerId | 'draw'): string {
  if (player === 'draw') return '平局';
  return state.setup.players[player].name;
}

export function endReasonText(reason: EndReason): string {
  switch (reason) {
    case 'kings_lost':
      return '王棋死亡';
    case 'no_legal_actions':
      return '无合法操作';
    case 'resignation':
      return '认输';
  }
}

/** 把单条事件渲染为适合对局记录显示的中文；不改变任何状态。 */
export function eventToText(state: GameState, event: GameEvent): string {
  switch (event.type) {
    case 'PieceMoved': {
      const name = pieceName(state, event.pieceId);
      return `${name}：${formatPosition(event.from)} → ${formatPosition(event.to)}`;
    }
    case 'PieceCaptured': {
      const byName = pieceName(state, event.byPieceId);
      const victimName = pieceName(state, event.pieceId);
      const how = event.cause === 'active_skill' ? '（技能吃）' : '';
      return `${byName} 吃掉 ${victimName}${how} · ${formatPosition(event.at)}`;
    }
    case 'PieceDied': {
      const name = pieceName(state, event.pieceId);
      if (event.cause === 'capture') {
        return `${name} 被吃掉`;
      }
      const sourceName = event.sourcePieceId ? pieceName(state, event.sourcePieceId) : '被动技能';
      return `${name} 被 ${sourceName} 直接消灭（不视为吃子）`;
    }
    case 'FusionOccurred': {
      const [a, b] = event.consumedPieceIds;
      return `${pieceName(state, a)} 与 ${pieceName(state, b)} 合成为 ${pieceName(state, event.resultPieceId)} · ${formatPosition(event.at)}`;
    }
    case 'TransformationOccurred': {
      return `${pieceName(state, event.fromPieceId)} 变身为 ${pieceName(state, event.toPieceId)} · ${formatPosition(event.at)}`;
    }
    case 'PassiveTriggered': {
      const source = state.pieces[event.pieceId];
      const passive = source
        ? getDefinition(source.definitionId).passives.find((item) => item.id === event.passiveId)
        : undefined;
      const targetText = event.targetPieceId ? ` → ${pieceName(state, event.targetPieceId)}` : '';
      return `${pieceName(state, event.pieceId)} 触发被动「${passive?.name ?? event.passiveId}」${targetText}`;
    }
    case 'GameEnded': {
      const result = event.winner === 'draw' ? '平局' : `${playerLabel(state, event.winner)}获胜`;
      return `对局结束：${result}（${endReasonText(event.reason)}）`;
    }
  }
}

/** 写入 history.summary 的一行摘要；详细事件仍完整保存在 events 中。 */
export function summarizeAction(
  state: GameState,
  action: RecordedAction,
  option?: ActionOption,
  player?: PlayerId,
): string {
  if (action.type === 'RESIGN') {
    const who = player ? playerLabel(state, player) : '玩家';
    return `${who}认输`;
  }
  const actorName = pieceName(state, action.pieceId);
  if (action.type === 'MOVE') {
    const title = option?.title ?? action.moveId;
    return `${actorName} · ${title} → ${formatPosition(action.target)}`;
  }
  const subjectName = option ? pieceName(state, option.movedPieceId) : '友方棋子';
  const title = option?.title ?? action.skillId;
  return `${actorName} 发动「${title}」：${subjectName} → ${formatPosition(action.target)}`;
}

/** 取得事件中所有被该事件直接涉及的主要棋子（测试与界面高亮辅助）。 */
export function eventPieceIds(event: GameEvent): string[] {
  switch (event.type) {
    case 'PieceMoved':
      return [event.pieceId, event.actorPieceId];
    case 'PieceCaptured':
    case 'PieceDied':
      return [event.pieceId];
    case 'FusionOccurred':
      return [...event.consumedPieceIds, event.resultPieceId];
    case 'TransformationOccurred':
      return [event.fromPieceId, event.toPieceId];
    case 'PassiveTriggered':
      return [event.pieceId, ...(event.targetPieceId ? [event.targetPieceId] : [])];
    case 'GameEnded':
      return [];
  }
}
