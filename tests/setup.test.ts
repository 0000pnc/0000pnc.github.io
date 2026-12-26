import { describe, expect, it } from 'vitest';
import {
  SkillId,
  coordKey,
  formatCoord,
  getCurrentPicker,
  parseCoord,
  quadrantOf,
  requirePlayer,
} from '../src/engine/state';
import {
  applyAction,
  createGame,
  pickStartPosition,
  validateGameConfig,
  type GameConfig,
} from '../src/engine/turnEngine';
import { initialSkillUses } from '../src/engine/skillRules';
import { FIXED_RNG, allPrivateText, allPublicText, started } from './helpers';

function config(count: number): GameConfig {
  return {
    players: Array.from({ length: count }, (_, index) => ({
      name: `玩家${index + 1}`,
      skillId: 'flashlight' as SkillId,
    })),
  };
}

describe('开局与秘密选位', () => {
  it('校验 2~6 人、非空名字与当前版本支持的技能', () => {
    expect(validateGameConfig(config(2))).toBeNull();
    expect(validateGameConfig(config(6))).toBeNull();

    expect(validateGameConfig(config(1))).toContain('2~6');
    expect(validateGameConfig(config(7))).toContain('2~6');
    expect(
      validateGameConfig({ players: [{ name: '   ', skillId: 'flashlight' }, { name: 'B', skillId: 'bow' }] }),
    ).toContain('名字');
    expect(
      validateGameConfig({
        players: [
          { name: 'A', skillId: 'teleport' as unknown as SkillId },
          { name: 'B', skillId: 'bow' },
        ],
      }),
    ).toContain('不支持');
    // 完整版技能：领域合法；眩晕仅在双人模式合法。
    expect(
      validateGameConfig({
        players: [
          { name: 'A', skillId: 'domain' },
          { name: 'B', skillId: 'bow' },
        ],
      }),
    ).toBeNull();
    expect(
      validateGameConfig({
        players: [
          { name: 'A', skillId: 'stun' },
          { name: 'B', skillId: 'bow' },
        ],
      }),
    ).toBeNull();
    expect(
      validateGameConfig({
        players: [
          { name: 'A', skillId: 'stun' },
          { name: 'B', skillId: 'bow' },
          { name: 'C', skillId: 'spikes' },
        ],
      }),
    ).toContain('双人');
    expect(
      validateGameConfig({
        players: [
          { name: '同名', skillId: 'flashlight' },
          { name: ' 同名 ', skillId: 'bow' },
        ],
      }),
    ).toContain('名字不能重复');
    expect(
      validateGameConfig({
        players: [
          { name: '十三个字符的名字十三个字符的名字', skillId: 'flashlight' },
          { name: 'B', skillId: 'bow' },
        ],
      }),
    ).toContain('12 个字符');

    expect(() => createGame(config(1), FIXED_RNG)).toThrow();
  });

  it('随机决定选位顺序，该顺序同时是行动顺序', () => {
    const fixed = createGame(config(3), FIXED_RNG);
    expect(fixed.turnOrder).toEqual(['p1', 'p2', 'p3']);

    const reversed = createGame(config(3), () => 0);
    expect(reversed.turnOrder).toEqual(['p2', 'p3', 'p1']);
    expect(new Set(reversed.turnOrder)).toEqual(new Set(['p1', 'p2', 'p3']));

    const seen = new Set<string>();
    for (let i = 0; i < 30; i += 1) {
      seen.add(createGame(config(6)).turnOrder.join(','));
    }
    expect(seen.size).toBeGreaterThan(1);
  });

  it('必须按选位顺序选位；非法选位不推进；初始位置不进入公开日志', () => {
    const state = createGame(config(3), FIXED_RNG);
    expect(state.phase).toBe('picking');
    expect(getCurrentPicker(state)?.id).toBe('p1');

    const notYourTurn = pickStartPosition(state, 'p2', parseCoord('2b')!);
    expect(notYourTurn.ok).toBe(false);
    if (!notYourTurn.ok) expect(notYourTurn.error).toContain('还没轮到');
    const ghost = pickStartPosition(state, 'ghost', parseCoord('1a')!);
    expect(ghost.ok).toBe(false);
    if (!ghost.ok) expect(ghost.error).toContain('玩家不存在');
    expect(state.pickIndex).toBe(0);

    const outside = pickStartPosition(state, 'p1', { row: 0, col: 0 });
    expect(outside.ok).toBe(false);
    expect(state.pickIndex).toBe(0);

    expect(pickStartPosition(state, 'p1', parseCoord('3c')!).ok).toBe(true);
    expect(requirePlayer(state, 'p1').position).toEqual(parseCoord('3c'));
    expect(allPrivateText(state, 'p1')).toContain('3c');
    // 公开日志只有“已秘密选好初始位置”，没有任何坐标。
    expect(allPublicText(state)).not.toContain('3c');
    expect(state.pickIndex).toBe(1);
    expect(getCurrentPicker(state)?.id).toBe('p2');
  });

  it('初始位置可以重叠；选位完成后进入正常回合，先手为选位顺序第一位', () => {
    const state = createGame(config(3), FIXED_RNG);
    expect(pickStartPosition(state, 'p1', parseCoord('3c')!).ok).toBe(true);
    expect(pickStartPosition(state, 'p2', parseCoord('3c')!).ok).toBe(true);
    expect(pickStartPosition(state, 'p3', parseCoord('3c')!).ok).toBe(true);

    expect(state.phase).toBe('normal');
    expect(state.currentPlayerIndex).toBe(0);
    expect(state.turnNumber).toBe(1);
    expect(state.winnerIds).toEqual([]);
    expect(state.result).toBeNull();
    for (const player of state.players) {
      expect(player.position).toEqual(parseCoord('3c'));
      expect(player.hp).toBe(1);
      expect(player.alive).toBe(true);
      expect(player.invincibleTurns).toBe(0);
      expect(player.consecutiveLeCount).toBe(0);
    }
    // 公开日志不泄露具体位置。
    expect(allPublicText(state)).not.toContain('3c');
  });

  it('随机顺序下只能由第一位选位，选位完成后由第一位先行动', () => {
    const state = createGame(config(3), () => 0);
    expect(state.turnOrder).toEqual(['p2', 'p3', 'p1']);
    expect(getCurrentPicker(state)?.id).toBe('p2');
    expect(pickStartPosition(state, 'p1', parseCoord('1a')!).ok).toBe(false);
    expect(pickStartPosition(state, 'p2', parseCoord('1a')!).ok).toBe(true);
    expect(pickStartPosition(state, 'p3', parseCoord('2b')!).ok).toBe(true);
    expect(pickStartPosition(state, 'p1', parseCoord('6f')!).ok).toBe(true);
    expect(state.phase).toBe('normal');
    expect(state.turnOrder[state.currentPlayerIndex]).toBe('p2');
  });

  it('选位阶段不能执行行动，选位完成后不能再改初始位置', () => {
    const state = createGame(config(2), FIXED_RNG);
    const duringPicking = applyAction(state, { type: 'invincible' });
    expect(duringPicking.ok).toBe(false);

    pickStartPosition(state, 'p1', parseCoord('1a')!);
    pickStartPosition(state, 'p2', parseCoord('6f')!);
    const afterPicking = pickStartPosition(state, 'p1', parseCoord('2b')!);
    expect(afterPicking.ok).toBe(false);
    expect(requirePlayer(state, 'p1').position).toEqual(parseCoord('1a'));
  });

  it('全部 15 个技能的初始次数符合规则表', () => {
    const expected: Record<SkillId, number | null> = {
      flashlight: null,
      heavyStrike: 1,
      goldenBlade: 6,
      bow: 1,
      curse: 4,
      footStrength: null,
      sprint: 2,
      stun: 2,
      spikes: 1,
      crush: 2,
      finisher: 4,
      invincible: 1,
      domain: null,
      returnSpear: null,
      stealth: null,
      craftStaff: null,
      dismantleStaff: null,
    };
    for (const [skillId, uses] of Object.entries(expected)) {
      expect(initialSkillUses(skillId as SkillId)).toBe(uses);
    }

    const state = started([
      { skillId: 'flashlight', at: '1a' },
      { skillId: 'goldenBlade', at: '1b' },
      { skillId: 'heavyStrike', at: '1c' },
      { skillId: 'curse', at: '1d' },
      { skillId: 'sprint', at: '1e' },
      { skillId: 'domain', at: '1f' },
    ]);
    expect(requirePlayer(state, 'p1').skillUsesLeft).toBeNull();
    expect(requirePlayer(state, 'p2').skillUsesLeft).toBe(6);
    expect(requirePlayer(state, 'p3').skillUsesLeft).toBe(1);
    expect(requirePlayer(state, 'p4').skillUsesLeft).toBe(4);
    expect(requirePlayer(state, 'p5').skillUsesLeft).toBe(2);
    expect(requirePlayer(state, 'p6').skillUsesLeft).toBeNull();
    expect(state.duel).toBeNull();
    expect(requirePlayer(state, 'p1').extraTurns).toBe(0);
  });
});

describe('棋盘基础函数', () => {
  it('坐标写作「行列」，解析与格式化互为逆运算（支持 4~10 的可定制棋盘）', () => {
    for (let row = 1; row <= 10; row += 1) {
      for (const col of 'abcdefghij') {
        const text = `${row}${col}`;
        const coord = parseCoord(text)!;
        expect(formatCoord(coord)).toBe(text);
        expect(coordKey(coord)).toBe(text);
      }
    }
    expect(parseCoord('7a')).toEqual({ row: 7, col: 0 });
    expect(parseCoord('10j')).toEqual({ row: 10, col: 9 });
    expect(parseCoord('11a')).toBeNull();
    expect(parseCoord('3k')).toBeNull();
    expect(parseCoord('a3')).toBeNull();
  });

  it('四分区以 3×3 为界', () => {
    expect(quadrantOf(parseCoord('1a')!)).toBe('左上');
    expect(quadrantOf(parseCoord('3c')!)).toBe('左上');
    expect(quadrantOf(parseCoord('1d')!)).toBe('右上');
    expect(quadrantOf(parseCoord('3f')!)).toBe('右上');
    expect(quadrantOf(parseCoord('4a')!)).toBe('左下');
    expect(quadrantOf(parseCoord('6c')!)).toBe('左下');
    expect(quadrantOf(parseCoord('4d')!)).toBe('右下');
    expect(quadrantOf(parseCoord('6f')!)).toBe('右下');
  });
});
