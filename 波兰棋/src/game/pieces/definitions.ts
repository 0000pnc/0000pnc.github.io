import {
  BLUE_PIECE_DEFINITIONS,
  PASSIVE_FRANCE_THREAT,
  PASSIVE_GERMANY_IGNORE_AUSTRIA,
  PASSIVE_ITALY_LINES,
  PASSIVE_THIRD_REICH_LINE_KILL,
  SKILL_TELEPORT_BRITISH_EMPIRE,
  SKILL_TELEPORT_UK,
} from './blue';
import { YELLOW_TEST_PIECE_DEFINITIONS } from './yellow';
import type { CountryId, FactionId, PieceDefinition, PieceInstance } from '../core/types';

export {
  PASSIVE_FRANCE_THREAT,
  PASSIVE_GERMANY_IGNORE_AUSTRIA,
  PASSIVE_ITALY_LINES,
  PASSIVE_THIRD_REICH_LINE_KILL,
  SKILL_TELEPORT_BRITISH_EMPIRE,
  SKILL_TELEPORT_UK,
};

/** 当前已有棋子定义的阵营。其余七个阵营在规则录入前保持为空。 */
const DEFINITIONS_BY_FACTION: Record<FactionId, PieceDefinition[]> = {
  red: [],
  orange: [],
  yellow: YELLOW_TEST_PIECE_DEFINITIONS,
  green: [],
  cyan: [],
  blue: BLUE_PIECE_DEFINITIONS,
  purple: [],
  black: [],
  white: [],
};

export const ALL_PIECE_DEFINITIONS: PieceDefinition[] = Object.values(
  DEFINITIONS_BY_FACTION,
).flat();

const REGISTRY = new Map<string, PieceDefinition>(
  ALL_PIECE_DEFINITIONS.map((definition) => [definition.id, definition]),
);

export function getDefinition(definitionId: string): PieceDefinition {
  const definition = REGISTRY.get(definitionId);
  if (!definition) {
    throw new Error(`未知棋子定义：${definitionId}`);
  }
  return definition;
}

export function findDefinition(
  faction: FactionId,
  country: CountryId,
): PieceDefinition | undefined {
  return DEFINITIONS_BY_FACTION[faction].find((definition) => definition.country === country);
}

export function getDefinitionOrThrow(
  faction: FactionId,
  country: CountryId,
): PieceDefinition {
  const definition = findDefinition(faction, country);
  if (!definition) {
    throw new Error(`阵营 ${faction} 缺少棋子定义：${country}`);
  }
  return definition;
}

export function getDefinitionsForFaction(faction: FactionId): readonly PieceDefinition[] {
  return DEFINITIONS_BY_FACTION[faction];
}

export function getPieceDefinition(piece: PieceInstance): PieceDefinition {
  return getDefinition(piece.definitionId);
}

export function isKingPiece(piece: PieceInstance): boolean {
  return getDefinition(piece.definitionId).isKing;
}

/**
 * 允许同格重叠的棋子定义对（仅限同一阵营、同一玩家）。
 * - 英国 ↔ 爱尔兰（为了合成大英帝国）
 * - 德国 ↔ 奥地利（为了满足变身历史条件）
 * - 德意志第三帝国 ↔ 奥地利（第三帝国与德国一样忽略己方奥地利，可穿过或与之重叠）
 * 允许重叠的两个棋子不能互相吃掉。
 */
export function canOverlapDefinitions(a: PieceDefinition, b: PieceDefinition): boolean {
  if (a.faction !== b.faction) return false;
  if (a.country === b.country) return false;
  const pair = new Set([a.country, b.country]);
  const hasPair = (x: CountryId, y: CountryId): boolean => pair.has(x) && pair.has(y);
  return (
    hasPair('uk', 'ireland') ||
    hasPair('germany', 'austria') ||
    hasPair('third_reich', 'austria')
  );
}

/** 英国 + 爱尔兰 → 大英帝国（需要该阵营已定义合成结果）。 */
export function getFusionResultDefinition(
  faction: FactionId,
  a: PieceDefinition,
  b: PieceDefinition,
): PieceDefinition | undefined {
  const pair = new Set([a.country, b.country]);
  if (!(pair.has('uk') && pair.has('ireland'))) return undefined;
  if (a.faction !== b.faction || a.faction !== faction) return undefined;
  return findDefinition(faction, 'british_empire');
}

/** 德国 → 德意志第三帝国（需要该阵营已定义变身结果）。 */
export function getTransformationResultDefinition(
  faction: FactionId,
  country: CountryId,
): PieceDefinition | undefined {
  if (country !== 'germany') return undefined;
  return findDefinition(faction, 'third_reich');
}
