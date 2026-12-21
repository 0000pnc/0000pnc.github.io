/**
 * infoRules.ts — 搜区、查行列、手电与隐秘的信息公开规则。
 *
 * - 搜区、查行列只能指定「当前棋盘上的其他存活玩家」：
 *   主棋盘阶段只能指定主棋盘上的玩家；
 * - 规则更新：死斗中不能进行搜区和查行列（引擎在死斗行动入口直接拒绝），
 *   因此这两个操作与手电、隐秘只会在主棋盘阶段生效；
 *   下面的目标校验仍保留「同一场死斗」限制作为防御；
 * - 隐秘只免疫搜区与查行列，不免疫手电；
 * - 死斗中被动技能全部失效，因此隐秘在死斗中不生效；
 * - 手电公开所选行/列上全部存活玩家（主棋盘阶段）的真实位置，包括使用者自己；
 * - 查行列（规则更新）：询问目标所在行时，询问者必须同时公开自己所在列；
 *   询问目标所在列时，询问者必须同时公开自己所在行（主棋盘适用）；
 * - 主棋盘 6×6 四分区为 3×3；死斗 2×2 的四格仍对应左上（1a）、右上（1b）、左下（2a）、右下（2b）。
 */

import {
  BOARD_SIZE,
  COL_LETTERS,
  GameState,
  LineType,
  PlayerState,
  PublicEvent,
  activePosition,
  boardSizeFor,
  formatCoord,
  getPlayer,
  quadrantOf,
} from './state';
import { playerHasSkill } from './skillRules';

export type SupportTargetResult =
  | { ok: true; target: PlayerState }
  | { ok: false; error: string };

/** 隐秘是常驻被动；只有存活且未处于死斗（死斗中被动无效）时生效。 */
export function isConcealed(player: PlayerState): boolean {
  return player.alive && playerHasSkill(player, 'stealth') && !player.inDuel;
}

/**
 * 校验搜区/查行列指定的目标。
 * 死亡玩家、自己、不存在的玩家、不在同一棋盘的玩家、隐秘玩家都不可被指定。
 */
export function resolveSupportTarget(
  state: GameState,
  actor: PlayerState,
  targetId: string,
): SupportTargetResult {
  if (targetId === actor.id) {
    return { ok: false, error: '必须选择一名其他存活玩家作为目标。' };
  }
  const target = getPlayer(state, targetId);
  if (!target) {
    return { ok: false, error: '目标玩家不存在。' };
  }
  if (!target.alive) {
    return { ok: false, error: '死亡玩家不能成为搜区或查行列的目标。' };
  }
  if (target.inDuel !== actor.inDuel) {
    return {
      ok: false,
      error: actor.inDuel
        ? '死斗中只能指定同一场死斗的其他参与者。'
        : '目标不在当前棋盘上，不能被指定。',
    };
  }
  if (isConcealed(target)) {
    return { ok: false, error: `「隐秘」生效：${target.name} 不能被搜区或查行列指定为目标。` };
  }
  return { ok: true, target };
}

export function describeQuadrantReveal(target: PlayerState): string {
  const pos = activePosition(target);
  if (!pos) return `${target.name} 尚未选择位置。`;
  const quadrant = quadrantOf(pos, boardSizeFor(target));
  return `${target.name} 位于「${quadrant}」分区。`;
}

/** lineType 为 row 时公开第 row 行；为 col 时公开第 col 列。死斗中行号为 1~2、列号为 a~b。 */
export function describeLineAnswer(target: PlayerState, lineType: LineType): string {
  const pos = activePosition(target);
  if (!pos) return `${target.name} 尚未选择位置。`;
  if (lineType === 'row') {
    return `${target.name} 位于第 ${pos.row} 行。`;
  }
  return `${target.name} 位于 ${COL_LETTERS[pos.col]} 列。`;
}

export type InspectLinePublicInfo = {
  text: string;
  event?: Extract<PublicEvent, { type: 'reveal_line' }>;
};

/**
 * 生成一次「查行列」的公开日志与结构化公开事件。
 * - 询问目标所在行：公开目标行 + 询问者自己所在列；
 * - 询问目标所在列：公开目标列 + 询问者自己所在行。
 * 事件同时更新目标与询问者的公开位置认知（AI 也会据此更新）。
 */
export function describeInspectLine(
  actor: PlayerState,
  target: PlayerState,
  lineType: LineType,
): InspectLinePublicInfo {
  const asked = lineType === 'row' ? '所在行' : '所在列';
  const targetAnswer = describeLineAnswer(target, lineType).replace(/。$/, '');
  const targetPos = activePosition(target);
  const actorPos = activePosition(actor);

  let selfText = '';
  let actorReveal: { playerId: string; lineType: LineType; index: number } | undefined;

  if (actorPos) {
    if (lineType === 'row') {
      selfText = `${actor.name} 公开自己所在列为 ${COL_LETTERS[actorPos.col]} 列`;
      actorReveal = { playerId: actor.id, lineType: 'col', index: actorPos.col };
    } else {
      selfText = `${actor.name} 公开自己所在行为第 ${actorPos.row} 行`;
      actorReveal = { playerId: actor.id, lineType: 'row', index: actorPos.row - 1 };
    }
  }

  const text = `${actor.name} 对 ${target.name} 执行「查行列」，询问${asked}：${targetAnswer}${
    selfText ? `；${selfText}` : ''
  }。`;

  const event: Extract<PublicEvent, { type: 'reveal_line' }> | undefined = targetPos
    ? {
        type: 'reveal_line',
        targetId: target.id,
        lineType,
        index: lineType === 'row' ? targetPos.row - 1 : targetPos.col,
        ...(actorReveal ? { actorReveal } : {}),
      }
    : undefined;

  return { text, event };
}

/** 行、列统一用 0 起的序号；主棋盘范围由当前棋盘尺寸决定（默认 0~5）。 */
export function validateLineIndex(index: number, size: number = BOARD_SIZE): string | null {
  if (!Number.isInteger(index) || index < 0 || index >= size) {
    return '必须选择棋盘上的一行或一列。';
  }
  return null;
}

export function lineLabel(lineType: LineType, index: number): string {
  return lineType === 'row' ? `第 ${index + 1} 行` : `${COL_LETTERS[index]} 列`;
}

/** 所选行/列上的全部存活主棋盘玩家，按主行动顺序排列（手电只在主棋盘阶段可用）。 */
export function getPlayersInLine(state: GameState, lineType: LineType, index: number): PlayerState[] {
  return state.turnOrder
    .map((id) => getPlayer(state, id))
    .filter((player): player is PlayerState => !!player && player.alive && !player.inDuel)
    .filter((player) => {
      const pos = activePosition(player);
      if (!pos) return false;
      return lineType === 'row' ? pos.row === index + 1 : pos.col === index;
    });
}

/** 把一组玩家及其真实位置格式化为公开文案。 */
export function describeRevealedPositions(players: PlayerState[], lineType?: LineType): string {
  if (players.length === 0) {
    if (lineType === 'row') return '该行没有存活玩家。';
    if (lineType === 'col') return '该列没有存活玩家。';
    return '该行/列没有存活玩家。';
  }
  return players
    .map((player) => {
      const pos = activePosition(player);
      return `${player.name}：${pos ? formatCoord(pos) : '位置未知'}`;
    })
    .join('；');
}
