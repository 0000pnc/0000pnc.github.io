import { RING_STEPS } from '../core/constants';
import {
  formatPosition,
  offsetPosition,
  positionKey,
  positionsEqual,
  rotateOffset,
} from '../core/coordinates';
import { findAlivePieceByCountry, getAlivePiecesOfOwner, getSeatRotation } from '../core/state';
import type {
  ActionOption,
  GameAction,
  GameState,
  MoveCondition,
  MoveRule,
  PieceInstance,
  Position,
  RelativeOffset,
} from '../core/types';
import { getDefinition } from '../pieces/definitions';
import { ringTargets, fixedOffsetTargets } from './jump';
import { evaluateTarget } from './occupancy';
import { arePushPrerequisitesClear, prerequisitesForStep, rayPrerequisites } from './push';
import { isInsideBoard } from '../core/coordinates';

/**
 * 走法与主动技能的候选选项生成。
 *
 * 本模块不自行计算法国的“受威胁”状态：调用方通过 ctx.threatFlags 传入。
 * 高层入口 getLegalActions 与 computeThreatFlags 会先算好威胁表再调用这里，
 * 从而避免“法国威胁 → 对方法国走法 → 法国威胁”的递归。
 */
export interface GenerationContext {
  threatFlags?: Record<string, boolean>;
}

function isConditionMet(
  state: GameState,
  piece: PieceInstance,
  condition: MoveCondition | undefined,
  ctx: GenerationContext,
): boolean {
  if (!condition) return true;
  switch (condition) {
    case 'france_threatened':
      return ctx.threatFlags?.[piece.id] ?? false;
    case 'france_not_threatened':
      return !(ctx.threatFlags?.[piece.id] ?? false);
    case 'italy_row_friendly':
      return getAlivePiecesOfOwner(state, piece.owner).some(
        (other) => other.id !== piece.id && other.position.y === piece.position.y,
      );
    case 'italy_col_friendly':
      return getAlivePiecesOfOwner(state, piece.owner).some(
        (other) => other.id !== piece.id && other.position.x === piece.position.x,
      );
  }
}

function movementDescription(rule: MoveRule): string {
  if (rule.captureOnly) {
    return rule.method === 'push'
      ? '推走法 · 仅可落入有敌方棋子的格子并吃子；不能移动到空格'
      : '跳走法 · 仅可落入有敌方棋子的格子并吃子；不能移动到空格';
  }
  if (rule.allowCapture === false) {
    return rule.method === 'push'
      ? '推走法 · 前序格不能有阻挡物；不能吃子，只能移动到没有敌方棋子的格子'
      : '跳走法 · 不受路径阻挡；不能吃子，只能移动到没有敌方棋子的格子';
  }
  return rule.method === 'push'
    ? '推走法 · 前序格不能有阻挡物；可在终点吃子'
    : '跳走法 · 不受路径阻挡；可在终点吃子';
}

function makeMoveOption(
  _state: GameState,
  piece: PieceInstance,
  rule: MoveRule,
  target: Position,
  captures: string[],
): ActionOption {
  const key = `MOVE|${piece.id}|${rule.id}|${positionKey(target)}`;
  const allowCapture = rule.allowCapture ?? true;
  const tags: string[] = [];
  if (rule.captureOnly) tags.push('仅吃子');
  if (!allowCapture) tags.push('不可吃子');
  tags.push(captures.length > 0 ? '吃子' : '到位');
  if (captures.length > 1) tags.push(`连吃 ${captures.length}`);

  const action: GameAction = {
    type: 'MOVE',
    pieceId: piece.id,
    moveId: rule.id,
    target: { ...target },
  };

  return {
    key,
    action,
    kind: 'move',
    group: '普通走法',
    title: rule.label,
    description: movementDescription(rule),
    actorPieceId: piece.id,
    movedPieceId: piece.id,
    target: { ...target },
    targetNotation: formatPosition(target),
    captures,
    tags,
  };
}

/** 生成某一枚棋子的所有合法普通走法；不检查回合归属。 */
export function generateMoveOptions(
  state: GameState,
  pieceId: string,
  ctx: GenerationContext = {},
): ActionOption[] {
  const piece = state.pieces[pieceId];
  if (!piece?.alive) return [];

  const definition = getDefinition(piece.definitionId);
  const rotation = getSeatRotation(piece.owner);
  const options: ActionOption[] = [];

  for (const rule of definition.moves) {
    if (!isConditionMet(state, piece, rule.condition, ctx)) continue;

    // 先收集本规则的目标及其前序格；同规则内相同目标只保留一次。
    const targets = new Map<string, { position: Position; prerequisites: Position[] }>();
    const addTarget = (position: Position, prerequisites: Position[]): void => {
      if (!isInsideBoard(position)) return;
      const key = positionKey(position);
      if (!targets.has(key)) {
        targets.set(key, { position, prerequisites });
      }
    };

    if (rule.steps) {
      for (const relative of rule.steps) {
        const absolute = rotateOffset(relative, rotation);
        const target = offsetPosition(piece.position, absolute);
        if (!isInsideBoard(target)) continue;
        const prerequisites =
          rule.method === 'push' ? prerequisitesForStep(piece.position, absolute) : [];
        addTarget(target, prerequisites);
      }
    }

    if (rule.rays) {
      for (const vector of rule.rays) {
        const absDir = rotateOffset(vector.dir, rotation);
        const maxDistance =
          vector.max === Number.POSITIVE_INFINITY ? Number.MAX_SAFE_INTEGER : vector.max;
        for (let distance = 1; distance <= maxDistance; distance += 1) {
          const target = offsetPosition(piece.position, {
            dx: absDir.dx * distance,
            dy: absDir.dy * distance,
          });
          if (!isInsideBoard(target)) break;
          if (distance < vector.min) continue;
          const prerequisites =
            rule.method === 'push'
              ? rayPrerequisites(piece.position, absDir, distance)
              : [];
          addTarget(target, prerequisites);
        }
      }
    }

    const allowCapture = rule.allowCapture ?? true;
    for (const { position, prerequisites } of targets.values()) {
      if (rule.method === 'push') {
        if (!arePushPrerequisitesClear(state, piece.id, prerequisites)) continue;
      }
      const evaluation = evaluateTarget(state, piece.id, position, { allowCapture });
      if (!evaluation.ok) continue;
      // “仅吃子”走法：落点必须实际吃到至少一枚敌方棋子；空格和纯友方重叠都不产生选项。
      if (rule.captureOnly && evaluation.captures.length === 0) continue;
      options.push(makeMoveOption(state, piece, rule, position, evaluation.captures));
    }
  }

  return options;
}

/** 生成某一枚棋子的所有合法主动技能选项；不检查回合归属。 */
export function generateActiveSkillOptions(
  state: GameState,
  actorPieceId: string,
  _ctx: GenerationContext = {},
): ActionOption[] {
  const actor = state.pieces[actorPieceId];
  if (!actor?.alive) return [];

  const definition = getDefinition(actor.definitionId);
  const options: ActionOption[] = [];

  for (const skill of definition.activeSkills) {
    if (skill.kind !== 'teleport_ally' || skill.targetMode !== 'ring_around_actor') {
      continue;
    }

    const subject = findAlivePieceByCountry(state, actor.owner, skill.targetCountry);
    if (!subject) continue;

    const targets = ringTargets(actor.position, RING_STEPS);
    for (const target of targets) {
      // 传送到原地不是有效操作
      if (positionsEqual(subject.position, target)) continue;

      const evaluation = evaluateTarget(state, subject.id, target, {
        allowCapture: skill.capture,
      });
      if (!evaluation.ok) continue;

      const key = `ACTIVE_SKILL|${actor.id}|${skill.id}|${positionKey(target)}`;
      const action: GameAction = {
        type: 'ACTIVE_SKILL',
        pieceId: actor.id,
        skillId: skill.id,
        target: { ...target },
      };

      const tags: string[] = [];
      if (skill.capture) {
        tags.push('技能吃');
        tags.push(evaluation.captures.length > 0 ? '吃子' : '到位');
      } else {
        tags.push('不可吃子');
        tags.push('到位');
      }
      if (evaluation.captures.length > 1) {
        tags.push(`连吃 ${evaluation.captures.length}`);
      }

      options.push({
        key,
        action,
        kind: 'active_skill',
        group: '主动技能',
        title: skill.name,
        description: skill.description,
        actorPieceId: actor.id,
        movedPieceId: subject.id,
        target: { ...target },
        targetNotation: formatPosition(target),
        captures: evaluation.captures,
        tags,
      });
    }
  }

  return options;
}

/** 一枚棋子的全部合法选项（普通走法在前，主动技能在后）。 */
export function generatePieceOptions(
  state: GameState,
  pieceId: string,
  ctx: GenerationContext = {},
): ActionOption[] {
  return [
    ...generateMoveOptions(state, pieceId, ctx),
    ...generateActiveSkillOptions(state, pieceId, ctx),
  ];
}

/** 供测试 / UI 辅助：固定偏移目标（无占位判定）。 */
export function geometricStepTargets(
  state: GameState,
  pieceId: string,
  offsets: RelativeOffset[],
): Position[] {
  const piece = state.pieces[pieceId];
  if (!piece?.alive) return [];
  const rotation = getSeatRotation(piece.owner);
  return fixedOffsetTargets(
    piece.position,
    offsets.map((offset) => rotateOffset(offset, rotation)),
  );
}
