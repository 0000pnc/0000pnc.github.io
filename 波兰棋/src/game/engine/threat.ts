import { positionsEqual } from '../core/coordinates';
import { getAlivePieces, getAlivePiecesOfOwnerSorted } from '../core/state';
import type { ActionOption, GameState } from '../core/types';
import {
  generateActiveSkillOptions,
  generateMoveOptions,
  type GenerationContext,
} from '../movement/generators';
import { getDefinition } from '../pieces/definitions';

/**
 * 法国“受到威胁”的判定。
 *
 * 定义：法国如果不移动，可能被对方通过一次合法操作（普通走法的吃子，或主动技能的技能吃）
 * 消灭。德意志第三帝国的被动直接死亡不计入威胁。
 *
 * 当双方同时存在法国（同阵营测试模式）时，“对方法国是否受威胁”会依赖“己方法国是否受威胁”，
 * 形成互相依赖。这里的常理化处理是求一个确定性的标志位不动点：
 *   1. 从“所有法国均未受威胁”开始同步迭代；
 *   2. 若稳定，则取该稳定状态；
 *   3. 若进入循环，则把循环中曾经受威胁的法国都视为受威胁（保守、与迭代起点无关）。
 * 正式蓝黄对局每方至多一枚法国，通常一两轮即稳定。
 */

function flagKey(flags: Record<string, boolean>, franceIds: string[]): string {
  return franceIds.map((id) => (flags[id] ? '1' : '0')).join('');
}

function mergeFlags(
  target: Record<string, boolean>,
  source: Record<string, boolean>,
  franceIds: string[],
): void {
  for (const id of franceIds) {
    target[id] = Boolean(target[id] || source[id]);
  }
}

/** 在给定“各法国是否受威胁”的假设下，找出所有能通过吃子消灭 victimId 的敌方操作。 */
export function getCaptureThreats(
  state: GameState,
  victimId: string,
  threatFlags?: Record<string, boolean>,
): ActionOption[] {
  const victim = state.pieces[victimId];
  if (!victim?.alive) return [];

  const flags = threatFlags ?? computeThreatFlags(state);
  const ctx: GenerationContext = { threatFlags: flags };
  const threats: ActionOption[] = [];

  for (const enemy of getAlivePiecesOfOwnerSorted(state, victim.owner === 'blue' ? 'yellow' : 'blue')) {
    const candidates = [
      ...generateMoveOptions(state, enemy.id, ctx),
      ...generateActiveSkillOptions(state, enemy.id, ctx),
    ];
    for (const option of candidates) {
      if (!positionsEqual(option.target, victim.position)) continue;
      if (option.captures.includes(victimId)) {
        threats.push(option);
      }
    }
  }

  return threats;
}

/** 在给定标志位假设下，victimId 是否受威胁。不会递归调用 computeThreatFlags。 */
function isThreatenedUnderFlags(
  state: GameState,
  victimId: string,
  flags: Record<string, boolean>,
): boolean {
  return getCaptureThreats(state, victimId, flags).length > 0;
}

/** 计算当前局面下所有存活法国的受威胁标志。 */
export function computeThreatFlags(state: GameState): Record<string, boolean> {
  const frances = getAlivePieces(state)
    .filter((piece) => getDefinition(piece.definitionId).country === 'france')
    .sort((a, b) => a.id.localeCompare(b.id));

  if (frances.length === 0) return {};
  const franceIds = frances.map((piece) => piece.id);

  let flags: Record<string, boolean> = Object.fromEntries(franceIds.map((id) => [id, false]));
  const seen = new Map<string, number>();
  const sequence: Record<string, boolean>[] = [];

  for (let iteration = 0; iteration < 64; iteration += 1) {
    const key = flagKey(flags, franceIds);
    const firstSeen = seen.get(key);
    if (firstSeen !== undefined) {
      const merged: Record<string, boolean> = { ...flags };
      for (const previous of sequence.slice(firstSeen)) {
        mergeFlags(merged, previous, franceIds);
      }
      return merged;
    }

    seen.set(key, sequence.length);
    sequence.push({ ...flags });

    const next: Record<string, boolean> = {};
    for (const id of franceIds) {
      next[id] = isThreatenedUnderFlags(state, id, flags);
    }

    const stable = franceIds.every((id) => next[id] === flags[id]);
    flags = next;
    if (stable) return flags;
  }

  // 理论上不会到达；保守地合并所有探索过的状态。
  const merged: Record<string, boolean> = {};
  for (const previous of [...sequence, flags]) {
    mergeFlags(merged, previous, franceIds);
  }
  return merged;
}

/** 某一枚法国当前是否受威胁。 */
export function isFranceThreatened(
  state: GameState,
  francePieceId: string,
  threatFlags?: Record<string, boolean>,
): boolean {
  const flags = threatFlags ?? computeThreatFlags(state);
  return flags[francePieceId] ?? false;
}
