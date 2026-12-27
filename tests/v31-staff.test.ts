import { describe, expect, it } from 'vitest';
import {
  applyStaffAction,
  confirmStaffTurn,
  createStaffGame,
  endStaffDebugTurn,
  formatStaffCurseDamage,
  formatStaffHp,
  getStaffCurseDamage,
  getStaffCurrentPlayer,
  getStaffCurrentPicker,
  getStaffForcedLeDestinations,
  getStaffLeDestinations,
  getStaffWalkTwoDestinations,
  pickStaffStartPosition,
  resolveStaffForcedLe,
  staffCellHeight,
  staffCellOwners,
  validateStaffConfig,
  type StaffAction,
  type StaffConfig,
  type StaffState,
} from '../src/engine/staff';
import {
  _staffAiHelpers,
  chooseStaffAction,
  chooseStaffForcedLe,
  chooseStaffStartPosition,
} from '../src/ai/staffAi';
import {
  buildStaffReplayViewFromState,
  renderStaffReplayModal,
  renderStaffRulesModal,
  renderStaffSpectateView,
  renderStaffTurnView,
} from '../src/ui/staffViews';
import { renderStaffFxLayer } from '../src/ui/staffFx';
import { buildStaffReplayBattleFx } from '../src/ui/modeFx';
import { renderRulesModal } from '../src/ui/views';
import type { UiState } from '../src/ui/types';
import {
  buildStaffSharePayload,
  decodeSharedReplay,
  encodeSharedReplay,
} from '../src/share/replayLink';
import { c } from './helpers';

const FIXED_RNG = () => 0.999999999;

type Spec = { at: string; controller?: 'human' | 'ai'; name?: string };

function staffStarted(specs: Spec[], options: { debug?: boolean; confirmEndTurn?: boolean } = {}): StaffState {
  const config: StaffConfig = {
    debugMode: options.debug === true,
    confirmEndTurn: options.confirmEndTurn === true,
    players: specs.map((spec, index) => ({
      name: spec.name ?? `玩家${index + 1}`,
      controller: spec.controller,
    })),
  };
  const state = createStaffGame(config, FIXED_RNG);
  expect(state.turnOrder).toEqual(specs.map((_, index) => `p${index + 1}`));
  for (const id of state.turnOrder) {
    const index = Number(id.slice(1)) - 1;
    const res = pickStaffStartPosition(state, id, c(specs[index].at));
    if (!res.ok) throw new Error(res.error);
  }
  return state;
}

function must(state: StaffState, action: StaffAction): StaffState {
  const res = applyStaffAction(state, action);
  if (!res.ok) throw new Error(`预期行动合法，但被拒绝：${res.error}`);
  return state;
}

function mustFail(state: StaffState, action: StaffAction): string {
  const res = applyStaffAction(state, action);
  if (res.ok) throw new Error('预期行动非法，但成功了');
  return res.error;
}

function keyOf(coord: { row: number; col: number }): string {
  return `${coord.row}${String.fromCharCode(97 + coord.col)}`;
}

function sortedKeys(coords: Array<{ row: number; col: number }>): string[] {
  return coords.map(keyOf).sort();
}

function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function publicText(state: StaffState): string {
  return state.publicLog.map((entry) => entry.text).join('\n');
}

describe('v3.1 制杖模式：配置、选位与基础规则', () => {
  it('配置校验：人数 2~4、名字非空且不重复、控制器合法', () => {
    expect(validateStaffConfig({ players: [{ name: '甲' }, { name: '乙' }] })).toBeNull();
    expect(
      validateStaffConfig({ players: [{ name: '甲' }, { name: '乙' }, { name: '丙' }, { name: '丁' }] }),
    ).toBeNull();
    expect(validateStaffConfig({ players: [{ name: '甲' }] })).toContain('2~4');
    expect(
      validateStaffConfig({
        players: [{ name: '甲' }, { name: '乙' }, { name: '丙' }, { name: '丁' }, { name: '戊' }],
      }),
    ).toContain('2~4');
    expect(validateStaffConfig({ players: [{ name: '甲' }, { name: '甲' }] })).toContain('重复');
    expect(validateStaffConfig({ players: [{ name: ' ' }, { name: '乙' }] })).not.toBeNull();
  });

  it('秘密选位：3×3 棋盘、按随机顺序秘密选位，完成后进入第 1 回合', () => {
    const raw = createStaffGame(
      { players: [{ name: '甲' }, { name: '乙' }], confirmEndTurn: true },
      FIXED_RNG,
    );
    expect(raw.boardSize).toBe(3);
    expect(raw.phase).toBe('picking');
    expect(getStaffCurrentPicker(raw)?.id).toBe('p1');
    // 选位未完成时不能行动
    expect(applyStaffAction(raw, { type: 'curse', target: c('1a') }).ok).toBe(false);
    // 3×3 之外的坐标不能选
    expect(pickStaffStartPosition(raw, 'p1', c('4a') as never).ok).toBe(false);
    expect(pickStaffStartPosition(raw, 'p2', c('1a')).ok).toBe(false);
    expect(pickStaffStartPosition(raw, 'p1', c('2b')).ok).toBe(true);
    expect(raw.phase).toBe('picking');
    expect(pickStaffStartPosition(raw, 'p2', c('2b')).ok).toBe(true); // 可重叠
    expect(raw.phase).toBe('normal');
    expect(raw.turnNumber).toBe(1);
    expect(getStaffCurrentPlayer(raw).id).toBe('p1');
    // 选位日志不公开坐标
    expect(publicText(raw)).not.toContain('2b');
    expect(raw.replay.filter((step) => step.kind === 'pick')).toHaveLength(2);
    // 回放快照包含全部玩家位置
    expect(raw.replay[1].snapshot.players.map((p) => p.position && keyOf(p.position))).toEqual(['2b', '2b']);
  });

  it('高度与停留：只能停在空地或自己杖格；每步至多 +1；拆杖只能选高度≥2', () => {
    const state = staffStarted([{ at: '2a' }, { at: '2c' }]);
    // p1 在 2a 给中间的 2b 制杖（高度 1，归 p1）
    must(state, { type: 'craftStaff', target: c('2b') });
    expect(staffCellHeight(state, c('2b'))).toBe(1);
    expect(staffCellOwners(state, c('2b'))).toEqual(['p1']);
    // p2 在 2c 脚下制杖（高度 1，归 p2）
    must(state, { type: 'craftStaff', target: c('2c') });
    expect(staffCellOwners(state, c('2c'))).toEqual(['p2']);
    // p2 在 2c（自己的杖，高度 1）不能「了」到 2b（只有 p1 的杖，不能停留）
    expect(sortedKeys(getStaffLeDestinations(state, 'p2'))).toEqual(['1c', '3c']);
    const err = (() => {
      state.currentPlayerIndex = 1;
      const message = mustFail(state, { type: 'le', to: c('2b') });
      state.currentPlayerIndex = 0;
      return message;
    })();
    expect(err).toContain('只能停留在空地或拥有自己杖的格子');
    // p1 再次给 2b 制杖 → 高度 2（归 p1 两根）
    must(state, { type: 'craftStaff', target: c('2b') });
    expect(staffCellHeight(state, c('2b'))).toBe(2);
    // p1 在 2a（高度 0）：2b 虽是自己的杖格，但从 0 → 2 一步提升 2 格，非法；只能走到空地 1a、3a
    expect(sortedKeys(getStaffLeDestinations(state, 'p1'))).toEqual(['1a', '3a']);
    state.currentPlayerIndex = 0;
    expect(mustFail(state, { type: 'le', to: c('2b') })).toContain('每步至多只能将高度提升 1 格');
    state.currentPlayerIndex = 1;
    // p2 在 2c 可以用「拆杖」选择 2b（高度 2，任意格）
    must(state, { type: 'dismantleStaff', target: c('2b') });
    expect(staffCellHeight(state, c('2b'))).toBe(0);
    expect(staffCellOwners(state, c('2b'))).toEqual([]);
    // 2b 重新变为空地后 p1 可以走上去
    expect(sortedKeys(getStaffLeDestinations(state, 'p1'))).toEqual(['1a', '2b', '3a']);
    // 拆杖不能选择高度不足 2 的格子
    const dismantleErr = mustFail(state, { type: 'dismantleStaff', target: c('2c') });
    expect(dismantleErr).toContain('高度至少为 2');
    expect(mustFail(state, { type: 'dismantleStaff', target: c('3a') })).toContain('高度至少为 2');
  });

  it('每步至多把高度提升 1 格；下降不限；「了」连续 2 次后不能再用', () => {
    const state = staffStarted([{ at: '1a' }, { at: '3c' }]);
    // p1 在 1a，p2 连续制杖让 1b 达到高度 2（先把 p2 挪近：p2 在 2b 时 1b 相邻）
    // 简化：直接按规则构造——p2 先在 3c 制杖，再移动到 2b 后制杖 1b 两次需要多回合；
    // 这里直接用引擎状态构造同一局面，再验证移动规则。
    state.staff['1b'] = ['p2', 'p2'];
    state.players[0].position = c('1a');
    state.players[1].position = c('3c');
    state.currentPlayerIndex = 0;
    // 1a(0) → 1b(2)：提升 2 格，非法
    expect(mustFail(state, { type: 'le', to: c('1b') })).toContain('每步至多只能将高度提升 1 格');
    // 把 p1 放到高度 2 的格子上（脚下换成 p1 的杖），下降到 1b? 仍为高度 2 同高；
    state.staff['1a'] = ['p1', 'p1'];
    state.players[0].position = c('1a');
    expect(sortedKeys(getStaffLeDestinations(state, 'p1'))).toEqual(['2a']); // 1b 只有 p2 杖，不可停留
    state.staff['1b'] = ['p1', 'p2']; // 混有 p1 的杖（高度 2）→ 可停留
    expect(sortedKeys(getStaffLeDestinations(state, 'p1'))).toEqual(['1b', '2a']);
    // 下降到空地始终合法
    state.staff['2a'] = ['p2'];
    state.players[0].position = c('1a');
    state.staff['1a'] = ['p1', 'p1'];
    // 2a 只有 p2 杖 → 不可停留
    expect(getStaffLeDestinations(state, 'p1').map(keyOf)).not.toContain('2a');
  });

  it('「走 2 步」= 走两次方向不相反的一步，中间格与落点都须满足停留与高度限制', () => {
    const state = staffStarted([{ at: '1a' }, { at: '2b' }]);
    // 1a 出发：经 1b 可到 1c（直走）、2b（转弯）；经 2a 可到 3a、2b
    expect(sortedKeys(getStaffWalkTwoDestinations(state, 'p1'))).toEqual(['1c', '2b', '3a']);
    expect(mustFail(state, { type: 'walkTwo', to: c('1a') })).not.toBe('');
    // p2 在 2b 连续制杖 1b 两次 → 1b 高度 2（归 p2）→ p1 不能经过 1b
    state.currentPlayerIndex = 1;
    must(state, { type: 'craftStaff', target: c('1b') });
    must(state, { type: 'craftStaff', target: c('1b') });
    state.currentPlayerIndex = 0;
    // 经 1b 的落点 1c 不可达；仍可经 2a 到 3a，或经 2a 转到 2b（但 2b 高度 0 空地可停留）
    expect(sortedKeys(getStaffWalkTwoDestinations(state, 'p1'))).toEqual(['2b', '3a']);
    expect(mustFail(state, { type: 'walkTwo', to: c('1c') })).toContain('走 2 步');
    // 走到 3a 合法，且公开日志只公开出发位置 1a、不公开落点 3a
    must(state, { type: 'walkTwo', to: c('3a') });
    expect(keyOf(state.players[0].position!)).toBe('3a');
    const text = publicText(state);
    expect(text).toContain('出发位置为 1a');
    expect(text).not.toContain('3a');
  });

  it('普通攻击只能打自己或上下左右相邻格，且目标高度 ≤ 自己高度；自己格无人会自伤', () => {
    const state = staffStarted([{ at: '2b' }, { at: '2c' }]);
    // p1 在 2b(0)，p2 在 2c(0)；p1 不能攻击斜角的 1c/3c
    expect(mustFail(state, { type: 'normalAttack', target: c('1c') })).toContain('上下左右相邻');
    // p1 在 2b 制杖（高度 1）
    must(state, { type: 'craftStaff', target: c('2b') });
    // p2 在 2c 制杖（高度 1）
    must(state, { type: 'craftStaff', target: c('2c') });
    // 此时双方高度 1；如果 p2 在 2c 高度 2：
    state.currentPlayerIndex = 1;
    must(state, { type: 'craftStaff', target: c('2c') }); // 2c 高度 2（p2 自己站在 2c，脚下次回合可拆，但先验证规则）
    state.currentPlayerIndex = 0;
    // p1 在 2b 高度 1 攻击 2c 高度 2 → 非法
    expect(mustFail(state, { type: 'normalAttack', target: c('2c') })).toContain('高度不高于自己所在格');
    // 让 p1 站上高度 2 的 2c？不行：2c 只有 p2 的杖。让 p1 在 2b 再制杖到高度 2（自己站在高度 2，危险但规则允许）
    must(state, { type: 'craftStaff', target: c('2b') });
    state.currentPlayerIndex = 1;
    // p2 在 2c 高度 2 不能打 2b 高度 2？可以（≤）
    state.currentPlayerIndex = 0;
    // 现在 p1 高度 2，可以打 2c 高度 2 → 命中杀死 p2
    must(state, { type: 'normalAttack', target: c('2c') });
    expect(state.players[1].alive).toBe(false);
    expect(state.phase).toBe('gameOver');
    expect(state.winnerIds).toEqual(['p1']);
  });

  it('普通攻击自己所在格且无其他玩家会自伤致死；格内有其他玩家时只杀别人', () => {
    // 自伤
    const solo = staffStarted([{ at: '2b' }, { at: '3c' }]);
    must(solo, { type: 'normalAttack', target: c('2b') });
    expect(solo.players[0].alive).toBe(false);
    expect(solo.phase).toBe('gameOver');
    expect(solo.winnerIds).toEqual(['p2']);

    // 同格：只杀别人，自己存活并获胜
    const shared = staffStarted([{ at: '2b' }, { at: '2b' }]);
    must(shared, { type: 'normalAttack', target: c('2b') });
    expect(shared.players[0].alive).toBe(true);
    expect(shared.players[1].alive).toBe(false);
    expect(shared.winnerIds).toEqual(['p1']);
  });

  it('诅咒无限制、不受高度限制；目标格其他玩家各扣 0.5；自己格无人时自己扣 0.5', () => {
    const state = staffStarted([{ at: '2b' }, { at: '1c' }]);
    state.staff['1c'] = ['p2', 'p2']; // 高度 2 也照样能被诅咒
    // p1 诅咒 1c：p2 1.0 → 0.5；被诅咒格以紫色诅咒标记记录（不是攻击标记）
    must(state, { type: 'curse', target: c('1c') });
    expect(state.players[1].hp).toBe(0.5);
    expect(state.players[1].alive).toBe(true);
    expect(
      state.boardMarks.some(
        (mark) => mark.kind === 'curse' && mark.coord.row === 1 && mark.coord.col === 2,
      ),
    ).toBe(true);
    expect(
      state.boardMarks.some(
        (mark) => mark.kind === 'attack' && mark.coord.row === 1 && mark.coord.col === 2,
      ),
    ).toBe(false);
    const liveHtml = renderStaffTurnView(state, {
      error: null,
      staffSelection: null,
      staffTarget: null,
    } as unknown as UiState);
    expect(liveHtml).toContain('staff-cell--cursed');
    expect(liveHtml).not.toContain('staff-cell-curse');
    // p2 诅咒 2b（p1 所在格）：p1 1.0 → 0.5
    must(state, { type: 'curse', target: c('2b') });
    expect(state.players[0].hp).toBe(0.5);
    // p1 再诅咒 1c：p2 0.5 → 0 死亡；p1 获胜
    must(state, { type: 'curse', target: c('1c') });
    expect(state.players[1].alive).toBe(false);
    expect(state.phase).toBe('gameOver');
    expect(state.winnerIds).toEqual(['p1']);

    // 自己格无其他玩家时诅咒自己：自己扣 0.5
    const selfCurse = staffStarted([{ at: '1a' }, { at: '3c' }]);
    must(selfCurse, { type: 'curse', target: c('1a') });
    expect(selfCurse.players[0].hp).toBe(0.5);
    expect(selfCurse.players[0].alive).toBe(true);
    // 没有次数限制：继续施放也不会用完
    must(selfCurse, { type: 'curse', target: c('3a') });
    must(selfCurse, { type: 'curse', target: c('3a') });
    expect(selfCurse.players[0].alive).toBe(true);
  });

  it('诅咒伤害 = 1 / 初始人数：3 人局每次扣 1/3（中 3 次淘汰），4 人局每次扣 0.25（中 4 次淘汰）', () => {
    // ---- 3 人局：1/3 ----
    const three = staffStarted([{ at: '1a' }, { at: '2b' }, { at: '3c' }]);
    expect(getStaffCurseDamage(three)).toBeCloseTo(1 / 3, 10);
    expect(formatStaffCurseDamage(3)).toBe('1/3');
    must(three, { type: 'curse', target: c('2b') }); // p1 诅咒 p2：1 → 2/3
    expect(three.players[1].hp).toBeCloseTo(2 / 3, 3);
    expect(three.players[1].alive).toBe(true);
    expect(publicText(three)).toContain('扣除 1/3 点血量');
    must(three, { type: 'curse', target: c('3a') }); // p2 空过
    must(three, { type: 'curse', target: c('2b') }); // p3 诅咒 p2：2/3 → 1/3
    expect(three.players[1].hp).toBeCloseTo(1 / 3, 3);
    must(three, { type: 'curse', target: c('3a') });
    must(three, { type: 'curse', target: c('3a') });
    must(three, { type: 'curse', target: c('2b') }); // p3 第 3 次诅咒 p2 → 0 死亡
    expect(three.players[1].alive).toBe(false);
    expect(three.players[1].hp).toBe(0);
    expect(three.phase).toBe('normal'); // 还有 p1、p3 存活
    expect(getStaffCurrentPlayer(three).id).toBe('p1');
    // 初始人数固定：p2 淘汰后只剩 2 人，诅咒伤害仍是 1/3（不是 0.5）
    expect(getStaffCurseDamage(three)).toBeCloseTo(1 / 3, 10);
    must(three, { type: 'curse', target: c('3c') }); // p1 诅咒 p3：1 → 2/3
    expect(three.players[2].hp).toBeCloseTo(2 / 3, 3);
    must(three, { type: 'curse', target: c('3a') }); // p3 空过
    must(three, { type: 'curse', target: c('3c') }); // p1：p3 2/3 → 1/3
    expect(three.players[2].hp).toBeCloseTo(1 / 3, 3);
    must(three, { type: 'curse', target: c('3a') });
    must(three, { type: 'curse', target: c('3c') }); // p1 第 3 次诅咒 p3 → 淘汰，p1 获胜
    expect(three.players[2].alive).toBe(false);
    expect(three.phase).toBe('gameOver');
    expect(three.winnerIds).toEqual(['p1']);

    // 3 人局同格多人：各扣 1/3
    const shared = staffStarted([{ at: '1a' }, { at: '2b' }, { at: '2b' }]);
    must(shared, { type: 'curse', target: c('2b') });
    expect(shared.players[1].hp).toBeCloseTo(2 / 3, 3);
    expect(shared.players[2].hp).toBeCloseTo(2 / 3, 3);
    expect(publicText(shared)).toContain('各扣 1/3 点血量');
    // 3 人局诅咒自己所在格（格内无他人）：自己扣 1/3
    const selfCurse = staffStarted([{ at: '1a' }, { at: '2b' }, { at: '3c' }]);
    must(selfCurse, { type: 'curse', target: c('1a') });
    expect(selfCurse.players[0].hp).toBeCloseTo(2 / 3, 3);
    must(selfCurse, { type: 'curse', target: c('3a') });
    must(selfCurse, { type: 'curse', target: c('3a') });
    must(selfCurse, { type: 'curse', target: c('1a') });
    expect(selfCurse.players[0].hp).toBeCloseTo(1 / 3, 3);
    expect(publicText(selfCurse)).toContain('扣除 1/3 点血量');

    // ---- 4 人局：0.25 ----
    const four = staffStarted([{ at: '1a' }, { at: '2a' }, { at: '3a' }, { at: '1c' }]);
    expect(getStaffCurseDamage(four)).toBeCloseTo(0.25, 10);
    expect(formatStaffCurseDamage(4)).toBe('0.25');
    const passWith = ['3c', '3c', '3c'] as const;
    const ids = ['p2', 'p3', 'p4'];
    const hpSeq: number[] = [];
    for (let hit = 0; hit < 4; hit += 1) {
      if (four.phase === 'gameOver') break;
      // p1（当前玩家）诅咒 2a 的 p2
      expect(getStaffCurrentPlayer(four).id).toBe('p1');
      must(four, { type: 'curse', target: c('2a') });
      hpSeq.push(four.players[1].hp);
      if (hit === 0) expect(publicText(four)).toContain('扣除 0.25 点血量');
      if (hit < 3) {
        // p2、p3、p4 各在空格空过
        for (let i = 0; i < 3; i += 1) {
          expect(getStaffCurrentPlayer(four).id).toBe(ids[i]);
          must(four, { type: 'curse', target: c(passWith[i]) });
        }
      }
    }
    expect(hpSeq).toEqual([0.75, 0.5, 0.25, 0]);
    expect(four.players[1].alive).toBe(false);
    expect(four.phase).toBe('normal'); // 还剩 3 人
    expect(getStaffCurseDamage(four)).toBeCloseTo(0.25, 10);
    // 血量显示：3 人局用分数（2/3、1/3），2/4 人局用小数（0.5、0.75、0.25）
    expect(formatStaffHp(1, 3)).toBe('1');
    expect(formatStaffHp(0.6667, 3)).toBe('2/3');
    expect(formatStaffHp(0.3333, 3)).toBe('1/3');
    expect(formatStaffHp(0, 3)).toBe('0');
    expect(formatStaffHp(0.5, 2)).toBe('0.5');
    expect(formatStaffHp(0.75, 4)).toBe('0.75');
    expect(formatStaffHp(0.25, 4)).toBe('0.25');
    // 兼容旧回放快照：旧规则 3 人局里的 0.5 血按原值显示
    expect(formatStaffHp(0.5, 3)).toBe('0.5');
    expect(formatStaffHp(0.5, 4)).toBe('0.5');
  });

  it('制杖界面的诅咒说明、血量与规则手札随 1/初始人数 更新', () => {
    const ui = {
      error: null,
      staffSelection: null,
      staffTarget: null,
    } as unknown as UiState;
    // 3 人局：p1 诅咒 p2 后轮到 p2（人类），行动面板的诅咒说明为 1/3，血量为 2/3
    const three = staffStarted([{ at: '1a' }, { at: '2b' }, { at: '3c' }]);
    must(three, { type: 'curse', target: c('2b') });
    const threeHtml = renderStaffTurnView(three, ui);
    expect(threeHtml).toContain('2/3');
    expect(threeHtml).toContain('各扣 1/3 点血');
    // 2 人局：1/2（即 0.5）
    const two = staffStarted([{ at: '1a' }, { at: '2b' }]);
    const twoHtml = renderStaffTurnView(two, ui);
    expect(twoHtml).toContain('各扣 1/2（即 0.5）点血');
    // 4 人局：1/4（即 0.25）
    const four = staffStarted([{ at: '1a' }, { at: '2a' }, { at: '3a' }, { at: '1c' }]);
    const fourHtml = renderStaffTurnView(four, ui);
    expect(fourHtml).toContain('各扣 1/4（即 0.25）点血');
    // 规则手札与技能说明
    const rules = renderStaffRulesModal();
    expect(rules).toContain('1/初始人数');
    expect(rules).toContain('3 人局 1/3');
    expect(rules).toContain('4 人局 0.25');
  });

  it('制杖与拆杖均可重复使用（无次数限制）', () => {
    const state = staffStarted([{ at: '1a' }, { at: '3c' }]);
    must(state, { type: 'craftStaff', target: c('1a') });
    must(state, { type: 'craftStaff', target: c('3c') });
    must(state, { type: 'craftStaff', target: c('1a') }); // 同一回合格？不，是 p1 的下一个回合：两次制杖都成功
    expect(staffCellHeight(state, c('1a'))).toBe(2);
    must(state, { type: 'dismantleStaff', target: c('1a') }); // p2 拆掉 1a（杀死 p1）
    expect(staffCellHeight(state, c('1a'))).toBe(0);
    expect(state.phase).toBe('gameOver');
    expect(state.winnerIds).toEqual(['p2']);
  });
});

describe('v3.1 制杖模式：强制「了」与拆杖', () => {
  it('空地上制杖：制杖者自己不触发；其他站立者公开坐标并强制「了」，不计连续「了」也不占回合', () => {
    const state = staffStarted([{ at: '2b' }, { at: '2b' }, { at: '3c' }]);
    // 设 p2 连续「了」已满 2 次，验证强制「了」不受此限制
    state.players[1].consecutiveLeCount = 2;
    must(state, { type: 'craftStaff', target: c('2b') });

    // p2 被公开坐标并进入强制「了」队列；p1、p3 不受影响
    expect(state.pendingForcedLe.map((item) => item.playerId)).toEqual(['p2']);
    expect(getStaffCurrentPlayer(state).id).toBe('p1');
    expect(state.turnNumber).toBe(1);
    expect(publicText(state)).toContain('玩家2 站在 2b 的空地，坐标公开');
    expect(sortedKeys(getStaffForcedLeDestinations(state, 'p2'))).toEqual(['1b', '2a', '2c', '3b']);

    // 强制「了」选择 1b（不公开，不计连续「了」）
    const res = resolveStaffForcedLe(state, 'p2', c('1b'));
    expect(res.ok).toBe(true);
    expect(keyOf(state.players[1].position!)).toBe('1b');
    expect(state.players[1].consecutiveLeCount).toBe(2); // 不变
    expect(state.pendingForcedLe).toHaveLength(0);
    // 公开日志不泄露强制「了」的落点
    expect(publicText(state)).not.toContain('1b');
    // 制杖者的回合在强制「了」结算完成后才结束
    expect(getStaffCurrentPlayer(state).id).toBe('p2');
    expect(state.turnNumber).toBe(2);
    // 回放包含制杖与强制「了」两步
    expect(state.replay.some((step) => step.kind === 'forcedLe' && step.label.includes('1b'))).toBe(true);
    expect(state.replay[state.replay.length - 1].snapshot.players[1].position).toEqual(c('1b'));
  });

  it('空地上制杖时若受影响玩家没有合法落点，当场死亡（公开坐标），其他人继续', () => {
    const state = staffStarted([{ at: '2b' }, { at: '1a' }, { at: '3c' }]);
    // p1 在 2b 依次制杖 1b 与 2a（把 p2 的两个出口都变成只有 p1 杖的高度 1 格）
    must(state, { type: 'craftStaff', target: c('1b') });
    must(state, { type: 'curse', target: c('3a') }); // p2 空过
    must(state, { type: 'curse', target: c('3a') }); // p3 空过
    must(state, { type: 'craftStaff', target: c('2a') });
    must(state, { type: 'curse', target: c('3a') }); // p2 空过
    must(state, { type: 'curse', target: c('3a') }); // p3 空过
    // p1 在 1a 制杖 → p2 没有合法落点（1b、2a 均非自己的杖格）→ 当场死亡
    must(state, { type: 'craftStaff', target: c('1a') });
    expect(state.players[1].alive).toBe(false);
    expect(state.players[1].position).toEqual(c('1a'));
    expect(state.pendingForcedLe).toHaveLength(0);
    expect(publicText(state)).toContain('没有任何合法落点');
    expect(state.phase).toBe('normal');
    expect(getStaffCurrentPlayer(state).id).toBe('p3'); // 跳过已死亡的 p2
    // 死亡公开位置标记记在 1a
    expect(state.boardMarks.some((mark) => mark.kind === 'death' && keyOf(mark.coord) === '1a')).toBe(true);
  });

  it('多名受影响玩家按行动顺序公开并轮流交接；全部结算完才结束制杖者回合', () => {
    const state = staffStarted([{ at: '2b' }, { at: '2b' }, { at: '2b' }, { at: '3c' }]);
    must(state, { type: 'craftStaff', target: c('2b') });
    expect(state.pendingForcedLe.map((item) => item.playerId)).toEqual(['p2', 'p3']);
    expect(getStaffCurrentPlayer(state).id).toBe('p1');
    expect(publicText(state)).toContain('玩家2 站在 2b 的空地');
    expect(publicText(state)).toContain('玩家3 站在 2b 的空地');
    // 不按队列顺序不能结算
    expect(resolveStaffForcedLe(state, 'p3', c('1b')).ok).toBe(false);
    // 落点不能是已经被 p1 占有的 2b（非自己的杖格）
    expect(resolveStaffForcedLe(state, 'p2', c('2b')).ok).toBe(false);
    expect(resolveStaffForcedLe(state, 'p2', c('1b')).ok).toBe(true);
    expect(state.pendingForcedLe.map((item) => item.playerId)).toEqual(['p3']);
    expect(getStaffCurrentPlayer(state).id).toBe('p1');
    expect(resolveStaffForcedLe(state, 'p3', c('3b')).ok).toBe(true);
    expect(state.pendingForcedLe).toHaveLength(0);
    expect(getStaffCurrentPlayer(state).id).toBe('p2');
    expect(state.players[1].consecutiveLeCount).toBe(0);
    expect(state.players[2].consecutiveLeCount).toBe(0);
    // 公开日志不泄露两人的新落点
    const text = publicText(state);
    expect(text).not.toContain('1b');
    expect(text).not.toContain('3b');
  });

  it('非空地上制杖不会触发强制「了」', () => {
    const state = staffStarted([{ at: '1a' }, { at: '1b' }]);
    // p1 在 1a 制杖 1b（相邻、空地）—— p2 在 1b → 会触发；改为先让 p2 把 1b 变成自己的杖格
    state.currentPlayerIndex = 1;
    must(state, { type: 'craftStaff', target: c('1b') }); // 1b 高度 1（p2 自己的杖），无人触发
    state.currentPlayerIndex = 0;
    // p1 在 1b 制杖：高度 1 → 2（非空地），p2 不会触发强制「了」
    must(state, { type: 'craftStaff', target: c('1b') });
    expect(state.players[1].alive).toBe(true);
    expect(state.pendingForcedLe).toHaveLength(0);
    expect(staffCellHeight(state, c('1b'))).toBe(2);
    expect(staffCellOwners(state, c('1b'))).toEqual(['p2', 'p1']);
  });

  it('拆杖：清除高度 ≥ 2 格的全部杖并杀死站在其上的所有玩家（含自己）', () => {
    // 对手拆杖杀死站在高度 2 格上的 p1
    const state = staffStarted([{ at: '1a' }, { at: '3c' }]);
    must(state, { type: 'craftStaff', target: c('1a') });
    must(state, { type: 'curse', target: c('3a') });
    must(state, { type: 'craftStaff', target: c('1a') });
    expect(staffCellHeight(state, c('1a'))).toBe(2);
    must(state, { type: 'dismantleStaff', target: c('1a') });
    expect(staffCellHeight(state, c('1a'))).toBe(0);
    expect(state.players[0].alive).toBe(false);
    expect(state.phase).toBe('gameOver');
    expect(state.winnerIds).toEqual(['p2']);
    expect(publicText(state)).toContain('清除 2 根杖');

    // 自己拆自己脚下的高度 2 格 → 自己死亡
    const self = staffStarted([{ at: '1a' }, { at: '3c' }]);
    must(self, { type: 'craftStaff', target: c('1a') });
    must(self, { type: 'curse', target: c('3a') });
    must(self, { type: 'craftStaff', target: c('1a') });
    self.currentPlayerIndex = 1;
    must(self, { type: 'curse', target: c('3b') });
    expect(getStaffCurrentPlayer(self).id).toBe('p1');
    must(self, { type: 'dismantleStaff', target: c('1a') });
    expect(self.players[0].alive).toBe(false);
    expect(self.winnerIds).toEqual(['p2']);
  });
});

describe('v3.1 制杖模式：回合确认、调试模式与 AI', () => {
  it('非调试模式 confirmEndTurn：行动后等待确认，确认后才换人', () => {
    const state = staffStarted([{ at: '2b' }, { at: '3c' }], { confirmEndTurn: true });
    must(state, { type: 'le', to: c('2a') });
    expect(state.pendingTurnEnd).toBe(true);
    expect(getStaffCurrentPlayer(state).id).toBe('p1');
    expect(mustFail(state, { type: 'craftStaff', target: c('2a') })).toContain('确认结束回合');
    expect(confirmStaffTurn(state).ok).toBe(true);
    expect(state.pendingTurnEnd).toBe(false);
    expect(getStaffCurrentPlayer(state).id).toBe('p2');
  });

  it('非调试模式：制杖触发强制「了」时，强制「了」全部结算后才进入确认结束回合', () => {
    const state = staffStarted([{ at: '2b' }, { at: '2b' }], { confirmEndTurn: true });
    must(state, { type: 'craftStaff', target: c('2b') });
    expect(state.pendingForcedLe.map((item) => item.playerId)).toEqual(['p2']);
    expect(state.pendingTurnEnd).toBe(false);
    expect(confirmStaffTurn(state).ok).toBe(false);
    expect(resolveStaffForcedLe(state, 'p2', c('1b')).ok).toBe(true);
    expect(state.pendingTurnEnd).toBe(true);
    expect(getStaffCurrentPlayer(state).id).toBe('p1');
    expect(confirmStaffTurn(state).ok).toBe(true);
    expect(getStaffCurrentPlayer(state).id).toBe('p2');
  });

  it('调试模式：人类玩家可连续行动，手动确认后才换人；AI 行动自动推进', () => {
    const state = staffStarted([{ at: '2b' }, { at: '3c', controller: 'ai' }], { debug: true });
    must(state, { type: 'le', to: c('2a') });
    expect(state.pendingTurnEnd).toBe(false);
    expect(getStaffCurrentPlayer(state).id).toBe('p1');
    must(state, { type: 'craftStaff', target: c('2a') }); // 连续第二次行动
    expect(getStaffCurrentPlayer(state).id).toBe('p1');
    expect(endStaffDebugTurn(state).ok).toBe(true);
    expect(getStaffCurrentPlayer(state).id).toBe('p2');
    const action = chooseStaffAction(state, FIXED_RNG);
    expect(action).not.toBeNull();
    must(state, action!);
    // AI 行动后自动推进回 p1（不进入 pendingTurnEnd）
    expect(state.pendingTurnEnd).toBe(false);
    expect(getStaffCurrentPlayer(state).id).toBe('p1');
  });

  it('全 AI 对局能合法结束，并产出包含杖与全部玩家位置的完整回放', () => {
    const rng = seededRng(20261226);
    const state = createStaffGame(
      {
        players: [
          { name: 'AI-甲', controller: 'ai' },
          { name: 'AI-乙', controller: 'ai' },
          { name: 'AI-丙', controller: 'ai' },
          { name: 'AI-丁', controller: 'ai' },
        ],
      },
      rng,
    );
    let guard = 0;
    while (state.phase !== 'gameOver' && guard < 3000) {
      guard += 1;
      if (state.phase === 'picking') {
        const picker = getStaffCurrentPicker(state)!;
        const coord = chooseStaffStartPosition(state, picker.id, rng);
        const res = pickStaffStartPosition(state, picker.id, coord);
        if (!res.ok) throw new Error(res.error);
        continue;
      }
      if (state.pendingForcedLe.length > 0) {
        const pending = state.pendingForcedLe[0];
        const to = chooseStaffForcedLe(state, pending.playerId, rng);
        if (!to) throw new Error('强制「了」没有合法落点却仍在队列中');
        const res = resolveStaffForcedLe(state, pending.playerId, to);
        if (!res.ok) throw new Error(res.error);
        continue;
      }
      const action = chooseStaffAction(state, rng);
      if (!action) throw new Error('AI 没有合法行动');
      const res = applyStaffAction(state, action);
      if (!res.ok) throw new Error(`AI 行动 ${action.type} 被拒绝：${res.error}`);
    }
    expect(guard).toBeLessThan(3000);
    expect(state.phase).toBe('gameOver');
    expect(state.result === 'winner' || state.result === 'draw').toBe(true);
    expect(state.replay.length).toBeGreaterThan(0);
    const last = state.replay[state.replay.length - 1].snapshot;
    expect(Object.keys(last.staff).length).toBeGreaterThanOrEqual(0);
    expect(last.players).toHaveLength(4);
    // 每一步回放快照都可序列化（用于加密分享链接）
    expect(() => JSON.stringify(state.replay)).not.toThrow();
  }, 30000);
});

describe('v3.1 制杖模式：强化后的困难 AI', () => {
  function revealOpponent(state: StaffState, playerId: string, coord: { row: number; col: number }): void {
    state.publicLog.push({
      id: state.nextLogId,
      turn: state.turnNumber,
      kind: 'info',
      text: `${playerId} 的坐标已公开`,
      events: [{ type: 'staff_reveal', playerId, coord: { ...coord } }],
    });
    state.nextLogId += 1;
  }

  it('对手可能位置为单格且在相邻格时，用普通攻击确定击杀', () => {
    const state = staffStarted([{ at: '2b' }, { at: '1a', controller: 'ai' }]);
    state.players[1].position = c('3c'); // 真实位置对 AI 不可见
    revealOpponent(state, 'p2', c('2c'));
    const action = chooseStaffAction(state, seededRng(7));
    expect(action).toEqual({ type: 'normalAttack', target: c('2c') });
  });

  it('AI 同步 3 人局诅咒伤害（1/3）：对手只剩 1/3 血（再中一次诅咒即死）且坐标确定时，用诅咒直接淘汰', () => {
    const state = staffStarted([
      { at: '2b', controller: 'ai' },
      { at: '1a', controller: 'human' },
      { at: '3c', controller: 'human' },
    ]);
    expect(getStaffCurseDamage(state)).toBeCloseTo(1 / 3, 10);
    state.players[1].hp = 0.3333; // 已中两次 1/3 诅咒，再中一次即淘汰
    revealOpponent(state, 'p2', c('1a'));
    for (let seed = 1; seed <= 8; seed += 1) {
      const probe = structuredClone(state);
      const action = chooseStaffAction(probe, seededRng(seed * 19 + 1));
      expect(action).toEqual({ type: 'curse', target: c('1a') });
      const applied = structuredClone(state);
      expect(applyStaffAction(applied, action!).ok).toBe(true);
      expect(applied.players[1].alive).toBe(false);
    }
    // 评估按「还需几次诅咒」计价：1/3 血（再中一次即死）比 2/3 血的扣分明显更多
    const twoThirds = structuredClone(state);
    twoThirds.players[1].hp = 0.6667;
    expect(_staffAiHelpers.evaluateStaffState(state, 'p1')).toBeGreaterThan(
      _staffAiHelpers.evaluateStaffState(twoThirds, 'p1') + 2_000,
    );
  }, 30000);

  it('AI 同步 4 人局诅咒伤害（0.25）：对手只剩 0.25 血且坐标确定时，用诅咒直接淘汰', () => {
    const state = staffStarted([
      { at: '2b', controller: 'ai' },
      { at: '1a', controller: 'human' },
      { at: '3c', controller: 'human' },
      { at: '1c', controller: 'human' },
    ]);
    expect(getStaffCurseDamage(state)).toBeCloseTo(0.25, 10);
    state.players[1].hp = 0.25; // 已中三次 1/4 诅咒
    revealOpponent(state, 'p2', c('1a'));
    for (let seed = 1; seed <= 8; seed += 1) {
      const probe = structuredClone(state);
      const action = chooseStaffAction(probe, seededRng(seed * 23 + 5));
      expect(action).toEqual({ type: 'curse', target: c('1a') });
      const applied = structuredClone(state);
      expect(applyStaffAction(applied, action!).ok).toBe(true);
      expect(applied.players[1].alive).toBe(false);
    }
  }, 30000);

  it('3 人全 AI 对局在 1/3 诅咒伤害下仍能合法结束', () => {
    const rng = seededRng(31415926);
    const state = createStaffGame(
      {
        players: [
          { name: 'AI-甲', controller: 'ai' },
          { name: 'AI-乙', controller: 'ai' },
          { name: 'AI-丙', controller: 'ai' },
        ],
      },
      rng,
    );
    let guard = 0;
    while (state.phase !== 'gameOver' && guard < 3000) {
      guard += 1;
      if (state.phase === 'picking') {
        const picker = getStaffCurrentPicker(state)!;
        const res = pickStaffStartPosition(state, picker.id, chooseStaffStartPosition(state, picker.id, rng));
        if (!res.ok) throw new Error(res.error);
        continue;
      }
      if (state.pendingForcedLe.length > 0) {
        const pending = state.pendingForcedLe[0];
        const to = chooseStaffForcedLe(state, pending.playerId, rng);
        if (!to) throw new Error('强制「了」没有合法落点');
        const res = resolveStaffForcedLe(state, pending.playerId, to);
        if (!res.ok) throw new Error(res.error);
        continue;
      }
      const action = chooseStaffAction(state, rng);
      if (!action) throw new Error('AI 没有合法行动');
      const res = applyStaffAction(state, action);
      if (!res.ok) throw new Error(`AI 行动 ${action.type} 被拒绝：${res.error}`);
    }
    expect(guard).toBeLessThan(3000);
    expect(state.phase).toBe('gameOver');
    // 3 人局里任何玩家的血量都应是 1、2/3、1/3、0 之一（按 1/3 结算，无浮点漂移）
    for (const player of state.players) {
      expect(player.hp).toBeCloseTo(player.hp, 4);
      expect([0, 1 / 3, 2 / 3, 1].some((v) => Math.abs(player.hp - v) < 1e-3)).toBe(true);
    }
  }, 60000);

  it('高度 ≥ 2 的格子上有被我方锁定的对手时，用拆杖直接击杀', () => {
    const state = staffStarted([{ at: '2b' }, { at: '3c' }]);
    state.staff['1a'] = ['p1', 'p1']; // 高度 2，但真实对手不在 1a
    revealOpponent(state, 'p2', c('1a'));
    const action = chooseStaffAction(state, seededRng(9));
    expect(action).toEqual({ type: 'dismantleStaff', target: c('1a') });
  });

  it('不会把杖叠到自己脚下到高度 2，也不会拆掉自己所在的高度 2 格自杀', () => {
    const state = staffStarted([{ at: '2b' }, { at: '1a' }]);
    state.staff['2b'] = ['p1']; // 站在自己的杖格高度 1
    const first = chooseStaffAction(state, seededRng(11));
    expect(first).not.toEqual({ type: 'craftStaff', target: c('2b') });
    state.staff['2b'] = ['p1', 'p1']; // 高度 2
    const second = chooseStaffAction(state, seededRng(11));
    const selfDismantle =
      second?.type === 'dismantleStaff' &&
      second.target.row === 2 &&
      second.target.col === 1;
    expect(selfDismantle).toBe(false);
  });

  it('二层搜索：下回合会被对手普通攻击必杀时，优先走位逃离而不是继续诅咒/制杖', () => {
    const state = staffStarted([{ at: '2b' }, { at: '2c' }]);
    state.staff['2c'] = ['p2']; // 对手站在自己的杖格（高度 1）
    state.players[1].position = c('2c');
    revealOpponent(state, 'p2', c('2c'));
    revealOpponent(state, 'p1', c('2b')); // p1 的坐标也已公开：p2 确定知道 p1 在 2b
    for (const seed of [1, 2, 3, 4, 5]) {
      const action = chooseStaffAction(state, seededRng(seed));
      // p1 在 2b 高度 0，若不离开，p2 下回合可从 2c 普通攻击 2b 必杀；
      // 搜索应选择「了」/「走 2 步」到安全格，而不是留在原地诅咒或制杖。
      expect(action === null ? null : action.type).toMatch(/^(le|walkTwo)$/);
    }
  }, 30000);

  it('对手并不知道 p1 的位置时，不会因为「对手神猜」而被迫逃离：留在原地诅咒是合理的', () => {
    const state = staffStarted([{ at: '2b' }, { at: '2c' }]);
    state.staff['2c'] = ['p2']; // 对手站在自己的杖格（高度 1）
    state.players[1].position = c('2c');
    revealOpponent(state, 'p2', c('2c')); // 只公开对手 p2；p1 的位置仍是 9 格未知
    expect(_staffAiHelpers.opponentBeliefs(state, 'p2')[0].possible).toHaveLength(9);
    // p1 在 2b 无法普攻高度 1 的 2c，但可以诅咒 2c 扣血；p2 不知道 p1 在 2b，
    // 低于 25% 命中率的盲猜不会进入对手回应模型，因此 AI 不会被迫做无谓的逃跑。
    let curse = 0;
    for (const seed of [1, 2, 3, 4, 5]) {
      const probe = structuredClone(state);
      const action = chooseStaffAction(probe, seededRng(seed));
      if (action?.type === 'curse' && keyOf(action.target) === '2c') curse += 1;
    }
    expect(curse).toBeGreaterThanOrEqual(3);
  }, 30000);

  it('信息对称：只改变对手隐藏真实位置时，相同随机种子下 AI 的决定完全一致', () => {
    const a = staffStarted([{ at: '2b' }, { at: '1a' }]);
    const b = staffStarted([{ at: '2b' }, { at: '1a' }]);
    a.players[1].position = c('1a');
    b.players[1].position = c('3c');
    expect(chooseStaffAction(a, seededRng(123))).toEqual(chooseStaffAction(b, seededRng(123)));
  });

  it('强制「了」落点选择保持信息对称（不读取其他玩家真实位置）', () => {
    // 两局公开信息完全相同（p1 在 2b 制杖，站在 2b 的 p2 被公开并等待强制「了」），
    // 但 p1 的真实隐藏位置不同：a 中与 p2 同格 2b，b 中在 2a。
    const a = staffStarted([{ at: '2b' }, { at: '2b' }]);
    const b = staffStarted([{ at: '2a' }, { at: '2b' }]);
    must(a, { type: 'craftStaff', target: c('2b') });
    must(b, { type: 'craftStaff', target: c('2b') });
    expect(a.pendingForcedLe).toEqual([{ playerId: 'p2', coord: c('2b') }]);
    expect(b.pendingForcedLe).toEqual([{ playerId: 'p2', coord: c('2b') }]);
    expect(chooseStaffForcedLe(a, 'p2', seededRng(55))).toEqual(
      chooseStaffForcedLe(b, 'p2', seededRng(55)),
    );
  });

  it('会在对手领地叠杖以打通路线：周围被对手高度 1 杖格堵住时，在对手杖格叠杖获得新的通行落点', () => {
    const state = staffStarted([
      { at: '1b', controller: 'ai' },
      { at: '3a', controller: 'human' },
    ]);
    state.staff['1b'] = ['p1']; // 玩家1 站在自己的高度 1 杖格上
    for (const key of ['1a', '1c', '2a', '2b', '2c']) state.staff[key] = ['p2']; // 玩家2 的杖格把周围全部堵住
    expect(getStaffLeDestinations(state, 'p1')).toHaveLength(0);
    expect(getStaffWalkTwoDestinations(state, 'p1')).toHaveLength(0);
    const candidates = _staffAiHelpers.enumerateStaffActions(
      state,
      state.players[0],
      _staffAiHelpers.buildConstraints(state, 'p1', _staffAiHelpers.opponentBeliefs(state, 'p1')),
    );
    const stackCandidates = candidates.filter((action) => action.type === 'craftStaff');
    expect(stackCandidates.length).toBeGreaterThan(0);
    for (const action of stackCandidates) {
      expect(staffCellHeight(state, action.target)).toBe(1);
      expect(staffCellOwners(state, action.target)).toEqual(['p2']);
    }
    for (let seed = 1; seed <= 8; seed += 1) {
      const probe = structuredClone(state);
      const action = chooseStaffAction(probe, seededRng(seed * 17 + 3));
      expect(action).toMatchObject({ type: 'craftStaff' });
      if (!action || action.type !== 'craftStaff') continue;
      // 叠在对手的杖格上：形成混合所有权（p2 + p1），高度 1 → 2
      expect(staffCellOwners(state, action.target)).toEqual(['p2']);
      const after = structuredClone(state);
      expect(applyStaffAction(after, action).ok).toBe(true);
      expect(staffCellHeight(after, action.target)).toBe(2);
      expect(staffCellOwners(after, action.target)).toEqual(['p2', 'p1']);
      // 该格现在可被玩家1停留/经过：出现新的「了」或「走 2 步」落点
      expect(
        getStaffLeDestinations(after, 'p1').length + getStaffWalkTwoDestinations(after, 'p1').length,
      ).toBeGreaterThan(0);
    }
  }, 30000);

  it('不会攻击/诅咒对手不可能所在的格子，也不会拆空塔或在己方杖格/脚下叠高', () => {
    const state = staffStarted([{ at: '2b' }, { at: '3c', controller: 'ai' }]);
    state.players[1].position = c('3c');
    revealOpponent(state, 'p2', c('1a'));
    state.staff['3a'] = ['p1', 'p1']; // 高度 2 的自有塔，但对手不可能在上面
    const beliefs = _staffAiHelpers.opponentBeliefs(state, 'p1');
    const constraints = _staffAiHelpers.buildConstraints(state, 'p1', beliefs);
    const candidates = _staffAiHelpers.enumerateStaffActions(state, state.players[0], constraints);
    for (const action of candidates) {
      if (action.type === 'normalAttack') expect(keyOf(action.target)).toBe('1a');
      if (action.type === 'curse') expect(keyOf(action.target)).toBe('1a');
      if (action.type === 'dismantleStaff') expect.fail('不应拆对手不可能所在的塔');
      if (action.type === 'craftStaff') {
        // 3a 是己方高度 2 塔（不在脚下）：不允许在己方杖格上叠高；其余为空地。
        expect(staffCellHeight(state, action.target)).toBe(0);
      }
    }
    // 对手在 1a（与 2b 不相邻）：不存在任何有意义的普通攻击候选；诅咒只针对 1a。
    expect(candidates.some((action) => action.type === 'normalAttack')).toBe(false);
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const action = chooseStaffAction(state, seededRng(seed));
      expect(action).not.toBeNull();
      if (!action) continue;
      expect(action.type).not.toBe('normalAttack');
      expect(action.type).not.toBe('dismantleStaff');
      if (action.type === 'curse') expect(keyOf(action.target)).toBe('1a');
      if (action.type === 'craftStaff') {
        // 只会落在空地或对手独占的杖格（不能在自己的杖格/脚下叠高）
        const owners = staffCellOwners(state, action.target);
        if (staffCellHeight(state, action.target) > 0) expect(owners).toEqual(['p2']);
      }
    }
  }, 30000);

  it('只有确定对手与自己同格时才考虑攻击/诅咒自己所在格，否则排除自杀与自伤选项', () => {
    const certain = staffStarted([{ at: '2b' }, { at: '3c', controller: 'ai' }]);
    certain.players[1].position = c('3c');
    revealOpponent(certain, 'p2', c('2b')); // 公开坐标 = p1 所在格：确定同格，攻击自己格是安全必杀
    const certainConstraints = _staffAiHelpers.buildConstraints(
      certain,
      'p1',
      _staffAiHelpers.opponentBeliefs(certain, 'p1'),
    );
    const certainCandidates = _staffAiHelpers.enumerateStaffActions(
      certain,
      certain.players[0],
      certainConstraints,
    );
    expect(certainCandidates).toContainEqual({ type: 'normalAttack', target: c('2b') });

    const unknown = staffStarted([{ at: '2b' }, { at: '3c', controller: 'ai' }]);
    const unknownConstraints = _staffAiHelpers.buildConstraints(
      unknown,
      'p1',
      _staffAiHelpers.opponentBeliefs(unknown, 'p1'),
    );
    const unknownCandidates = _staffAiHelpers.enumerateStaffActions(
      unknown,
      unknown.players[0],
      unknownConstraints,
    );
    expect(
      unknownCandidates.some((action) => action.type === 'normalAttack' && keyOf(action.target) === '2b'),
    ).toBe(false);
    expect(
      unknownCandidates.some((action) => action.type === 'curse' && keyOf(action.target) === '2b'),
    ).toBe(false);
  });

  /**
   * 复现玩家反馈的一局（回放 #0~#3）：玩家1 在 1b，AI 在 2b 被玩家1 在 2b 制杖暴露 → 强制「了」到 2a。
   * 此时轮到 AI：AI 在 2a，玩家1 的公开可能位置为全盘 9 格。
   */
  function userReplayOpening(): StaffState {
    const state = staffStarted([
      { name: '玩家1', at: '1b', controller: 'human' },
      { name: '玩家2', at: '2b', controller: 'ai' },
    ]);
    must(state, { type: 'craftStaff', target: c('2b') });
    expect(state.pendingForcedLe.map((item) => item.playerId)).toEqual(['p2']);
    const forced = resolveStaffForcedLe(state, 'p2', c('2a'));
    expect(forced.ok).toBe(true);
    expect(getStaffCurrentPlayer(state).id).toBe('p2');
    expect(state.players[1].position).toEqual(c('2a'));
    return state;
  }

  it('对手位置完全未知（9 格可能）时不做盲猜攻击/诅咒/拆杖：优先制杖经营与藏身走位', () => {
    const state = userReplayOpening();
    const beliefs = _staffAiHelpers.opponentBeliefs(state, 'p2');
    expect(beliefs[0].possible).toHaveLength(9);
    const types = new Set<string>();
    for (let seed = 1; seed <= 12; seed += 1) {
      const probe = structuredClone(state);
      const action = chooseStaffAction(probe, seededRng(seed * 31 + 7));
      expect(action).not.toBeNull();
      if (!action) continue;
      types.add(action.type);
      // 低命中率盲猜被过滤：不选择普通攻击 / 诅咒 / 拆杖
      expect(['normalAttack', 'curse', 'dismantleStaff']).not.toContain(action.type);
      const check = structuredClone(state);
      expect(applyStaffAction(check, action).ok).toBe(true);
    }
    // 候选集中于制杖（既是搜索也是建立高度 1 安全屋）与移动
    expect([...types].every((type) => ['craftStaff', 'le', 'walkTwo'].includes(type))).toBe(true);
    expect(types.has('craftStaff') || types.has('le')).toBe(true);
  }, 30000);

  it('对手可能位置 5 格（命中率 20%）时仍不做盲猜；公开可能位置只含对手可能所在格', () => {
    const state = userReplayOpening();
    must(state, { type: 'normalAttack', target: c('1a') }); // AI（2a）攻击 1a 未命中（回放 #4）
    must(state, { type: 'craftStaff', target: c('1b') }); // 玩家1 在 1b 制杖（回放 #5）
    const beliefs = _staffAiHelpers.opponentBeliefs(state, 'p2');
    expect(beliefs[0].possible.map(keyOf).sort()).toEqual(['1b', '1c', '2a', '2b', '2c']);
    expect(_staffAiHelpers.hitProbabilityAt(beliefs, c('1b'))).toBeCloseTo(0.2, 5);
    expect(_staffAiHelpers.minGuessProbability(state.turnNumber)).toBe(0.25);
    for (let seed = 1; seed <= 10; seed += 1) {
      const probe = structuredClone(state);
      const action = chooseStaffAction(probe, seededRng(seed * 17 + 3));
      expect(action).not.toBeNull();
      if (!action) continue;
      expect(['normalAttack', 'curse', 'dismantleStaff']).not.toContain(action.type);
      expect(applyStaffAction(structuredClone(state), action).ok).toBe(true);
    }
  }, 30000);

  it('公开被诅咒命中后半血且位置暴露：优先用隐藏移动（了 / 走 2 步）立刻脱离，而不是留在原地盲猜', () => {
    const state = userReplayOpening();
    must(state, { type: 'normalAttack', target: c('1a') });
    must(state, { type: 'craftStaff', target: c('1b') });
    must(state, { type: 'le', to: c('3a') }); // 回放 #6：AI 了到 3a
    must(state, { type: 'curse', target: c('3a') }); // 回放 #7：玩家1 诅咒 3a 命中 → AI 半血且坐标公开
    const me = getStaffCurrentPlayer(state);
    expect(me.id).toBe('p2');
    expect(me.position).toEqual(c('3a'));
    expect(me.hp).toBe(0.5);
    // 公开日志中的 staff_hit 事件让所有人都知道 AI 当时位于 3a
    expect([..._staffAiHelpers.publicBeliefKeysFor(state, 'p2', state.publicLog)]).toEqual(['3a']);
    for (let seed = 1; seed <= 12; seed += 1) {
      const probe = structuredClone(state);
      const action = chooseStaffAction(probe, seededRng(seed * 13 + 5));
      expect(action).not.toBeNull();
      if (!action) continue;
      // 必须移动离开 3a（le / walkTwo），不能留在原地攻击/诅咒/制杖
      expect(['le', 'walkTwo']).toContain(action.type);
      if (action.type === 'le' || action.type === 'walkTwo') {
        expect(keyOf(action.to)).not.toBe('3a');
      }
      expect(applyStaffAction(structuredClone(state), action).ok).toBe(true);
    }
    // 隐藏移动后公开可能位置集合扩大（对手无法再稳定猜中）
    const afterMove = structuredClone(state);
    expect(applyStaffAction(afterMove, { type: 'le', to: c('2a') }).ok).toBe(true);
    const expanded = _staffAiHelpers.publicBeliefKeysFor(afterMove, 'p2', afterMove.publicLog);
    expect(expanded.size).toBeGreaterThan(1);
  }, 30000);

  /**
   * 复现玩家反馈的第二局（回放 #0~#3）：玩家1 在 1a、AI 在 2b；玩家1 在 2b 制杖把 AI 暴露 → AI 强制「了」到 2c。
   * 此时轮到 AI：AI 在 2c，玩家1 占住了中心 2b。
   */
  function userReplay2Opening(): StaffState {
    const state = staffStarted([
      { name: '玩家1', at: '1a', controller: 'human' },
      { name: '玩家2', at: '2b', controller: 'ai' },
    ]);
    must(state, { type: 'craftStaff', target: c('2b') });
    expect(state.pendingForcedLe.map((item) => item.playerId)).toEqual(['p2']);
    const forced = resolveStaffForcedLe(state, 'p2', c('2c'));
    expect(forced.ok).toBe(true);
    expect(getStaffCurrentPlayer(state).id).toBe('p2');
    expect(state.players[1].position).toEqual(c('2c'));
    return state;
  }

  it('回放二 #4：对手占住中心 2b 后，AI 在十字格 2c 制杖争夺底盘，而不是盲猜或一味退让', () => {
    const state = userReplay2Opening();
    let craftCore = 0;
    let craftOther = 0;
    for (let seed = 1; seed <= 20; seed += 1) {
      const probe = structuredClone(state);
      const action = chooseStaffAction(probe, seededRng(seed * 37 + 11));
      expect(action).not.toBeNull();
      if (!action) continue;
      expect(['normalAttack', 'curse', 'dismantleStaff']).not.toContain(action.type);
      if (action.type === 'craftStaff') {
        const key = keyOf(action.target);
        if (key === '2c') craftCore += 1;
        else craftOther += 1;
      }
      expect(applyStaffAction(structuredClone(state), action).ok).toBe(true);
    }
    // 中心 2b 已被对手占据：AI 主要在十字格 2c 制杖（既占底盘又建立自己的高度 1 安全屋）
    expect(craftCore).toBeGreaterThanOrEqual(14);
    expect(craftOther).toBe(0);
  }, 30000);

  it('回放二 #6：已用过一次「了」时不连用第二个「了」锁死退路，优先在 2c 制杖占十字格并重置连续「了」', () => {
    const state = userReplay2Opening();
    must(state, { type: 'le', to: c('1c') }); // 回放 #4：AI 了到 1c
    must(state, { type: 'craftStaff', target: c('1b') }); // 回放 #5：玩家1 占住 1b
    expect(getStaffCurrentPlayer(state).id).toBe('p2');
    expect(getStaffCurrentPlayer(state).consecutiveLeCount).toBe(1);
    let craft2c = 0;
    for (let seed = 1; seed <= 20; seed += 1) {
      const probe = structuredClone(state);
      const action = chooseStaffAction(probe, seededRng(seed * 37 + 11));
      expect(action).not.toBeNull();
      if (!action) continue;
      // 「走 2 步」到 3c 会把落点集合暴露成单格 {3c} 且退入死角，不应再出现
      expect(action).not.toEqual({ type: 'walkTwo', to: c('3c') });
      expect(['normalAttack', 'curse', 'dismantleStaff']).not.toContain(action.type);
      if (action.type === 'craftStaff' && keyOf(action.target) === '2c') craft2c += 1;
      // 若仍选择了「了」，只允许走到 2c；其余情况必须是制杖 2c
      if (action.type === 'le') expect(keyOf(action.to)).toBe('2c');
      else expect(action).toEqual({ type: 'craftStaff', target: c('2c') });
      expect(applyStaffAction(structuredClone(state), action).ok).toBe(true);
    }
    expect(craft2c).toBeGreaterThanOrEqual(16);
  }, 30000);

  it('回放二 #10：被诅咒命中后半血且坐标被公开锁定在 2c：立刻用「了」隐藏脱离，不留在原地', () => {
    const state = userReplay2Opening();
    must(state, { type: 'le', to: c('1c') });
    must(state, { type: 'craftStaff', target: c('1b') });
    must(state, { type: 'le', to: c('2c') });
    must(state, { type: 'le', to: c('1b') });
    must(state, { type: 'craftStaff', target: c('2c') }); // 回放 #8：AI 在 2c 制杖
    must(state, { type: 'curse', target: c('2c') }); // 回放 #9：玩家1 诅咒 2c 命中 → AI 半血、坐标公开
    const me = getStaffCurrentPlayer(state);
    expect(me.id).toBe('p2');
    expect(me.hp).toBe(0.5);
    expect([..._staffAiHelpers.publicBeliefKeysFor(state, 'p2', state.publicLog)]).toEqual(['2c']);
    const targets = new Set<string>();
    for (let seed = 1; seed <= 20; seed += 1) {
      const probe = structuredClone(state);
      const action = chooseStaffAction(probe, seededRng(seed * 37 + 11));
      expect(action).not.toBeNull();
      if (!action) continue;
      expect(action.type).toBe('le');
      if (action.type === 'le') {
        expect(keyOf(action.to)).not.toBe('2c');
        targets.add(keyOf(action.to));
      }
      expect(applyStaffAction(structuredClone(state), action).ok).toBe(true);
    }
    // 2c 的合法「了」落点只有 1c / 3c（2b 是对手的高度 1 杖格，不能停留）
    expect([...targets].sort()).toEqual(['1c', '3c']);
  }, 30000);

  it('开局多样性：中心 2b 为空且轮到 AI（在 2b）时仍会争夺中心，但不会每局都先在脚下（2b）制杖', () => {
    const state = staffStarted([
      { name: '玩家1', at: '1a', controller: 'human' },
      { name: '玩家2', at: '2b', controller: 'ai' },
    ]);
    must(state, { type: 'le', to: c('2a') }); // 玩家1 隐藏移动到 2a → 轮到 AI；2b 仍为空地
    expect(getStaffCurrentPlayer(state).id).toBe('p2');
    expect(_staffAiHelpers.isStaffOpeningTurn(state, 'p2')).toBe(true);
    expect(_staffAiHelpers.opponentBeliefs(state, 'p2')[0].possible).toHaveLength(9);
    let craft2b = 0;
    let craftOther = 0;
    for (let seed = 1; seed <= 20; seed += 1) {
      const probe = structuredClone(state);
      const action = chooseStaffAction(probe, seededRng(seed * 37 + 11));
      expect(action).not.toBeNull();
      if (!action) continue;
      expect(['normalAttack', 'curse', 'dismantleStaff']).not.toContain(action.type);
      if (action.type === 'craftStaff') {
        if (keyOf(action.target) === '2b') craft2b += 1;
        else {
          craftOther += 1;
          // 相邻制杖只落在非角落格（边缘/十字/中心），避免把自身位置收窄到角落 4 格
          expect(action.target.row === 2 || action.target.col === 1).toBe(true);
        }
      }
      expect(applyStaffAction(structuredClone(state), action).ok).toBe(true);
    }
    // 仍会占中（2b 是单个出现最多的落点之一），但不再每局都在脚下制杖：相邻制杖也会稳定出现
    expect(craft2b).toBeGreaterThan(0);
    expect(craft2b).toBeLessThanOrEqual(12);
    expect(craftOther).toBeGreaterThan(0);
  }, 30000);

  it('开局多样性：全新对局中固定在同一格（2b）的 AI 不会总是先在脚下制杖，脚下与相邻非角落制杖都会出现', () => {
    // 每局都让玩家1 先「了」一步，把先手交给位于 2b 的 AI，检查 20 个随机种子的开局分布。
    let selfCraft = 0;
    let adjacentCraft = 0;
    for (let seed = 1; seed <= 20; seed += 1) {
      const fresh = staffStarted([
        { name: '玩家1', at: '1a', controller: 'human' },
        { name: '玩家2', at: '2b', controller: 'ai' },
      ]);
      must(fresh, { type: 'le', to: c('2a') }); // 玩家1 行动后轮到 AI，此时为 AI 的第一个自主行动
      expect(_staffAiHelpers.isStaffOpeningTurn(fresh, 'p2')).toBe(true);
      const action = chooseStaffAction(fresh, seededRng(seed * 41 + 7));
      expect(action).not.toBeNull();
      if (!action) continue;
      if (action.type === 'craftStaff') {
        if (keyOf(action.target) === '2b') selfCraft += 1;
        else {
          adjacentCraft += 1;
          expect(action.target.row === 2 || action.target.col === 1).toBe(true);
        }
      } else {
        expect.fail(`2 人局开局不应选择 ${action.type}`);
      }
    }
    // 脚下制杖不再是多数（≤ 一半），相邻非角落制杖也要稳定出现
    expect(selfCraft).toBeGreaterThan(0);
    expect(selfCraft).toBeLessThanOrEqual(10);
    expect(adjacentCraft).toBeGreaterThan(0);
  }, 30000);

  it('开局多样性（3 人局）：对手先占中心后，后手在脚下制杖与先「了」一步之间变化', () => {
    const state = staffStarted([
      { name: '玩家1', at: '2b', controller: 'human' },
      { name: '玩家2', at: '1b', controller: 'ai' },
      { name: '玩家3', at: '2c', controller: 'human' },
    ]);
    must(state, { type: 'craftStaff', target: c('2b') }); // 玩家1 在脚下制杖（无人站在 2b），轮到玩家2
    expect(getStaffCurrentPlayer(state).id).toBe('p2');
    expect(_staffAiHelpers.isStaffOpeningTurn(state, 'p2')).toBe(true);
    let selfCraft = 0;
    let leCount = 0;
    for (let seed = 1; seed <= 20; seed += 1) {
      const probe = structuredClone(state);
      const action = chooseStaffAction(probe, seededRng(seed * 53 + 9));
      expect(action).not.toBeNull();
      if (!action) continue;
      if (action.type === 'le') {
        leCount += 1;
      } else if (action.type === 'craftStaff' && keyOf(action.target) === '1b') {
        selfCraft += 1;
      } else {
        expect.fail(`3 人局后手开局不应选择 ${action.type}`);
      }
    }
    // 角落相邻制杖等会让自身位置大幅暴露的方案被分差门槛剔除，但脚下制杖与先「了」一步都会稳定出现
    expect(selfCraft).toBeGreaterThanOrEqual(4);
    expect(leCount).toBeGreaterThanOrEqual(4);
  }, 30000);

  /**
   * 复现玩家反馈的第三局（回放 #0~#11 / #0~#17）：玩家1 与玩家2 均为 AI。
   * 选位顺序 p2 → p1：p2 在 1a，p1 在 3b；#11 玩家2 在 2a 普通攻击 3a 未命中。
   */
  function userReplay3At(decision: 12 | 18): StaffState {
    const state = createStaffGame(
      {
        players: [
          { name: '玩家1', controller: 'ai' },
          { name: '玩家2', controller: 'ai' },
        ],
      },
      () => 0.25, // Fisher-Yates 交换 p1/p2 → 选位顺序 p2 → p1（与回放一致）
    );
    expect(state.turnOrder).toEqual(['p2', 'p1']);
    expect(pickStaffStartPosition(state, 'p2', c('1a')).ok).toBe(true);
    expect(pickStaffStartPosition(state, 'p1', c('3b')).ok).toBe(true);
    const opening: Array<[string, StaffAction]> = [
      ['p2', { type: 'craftStaff', target: c('1a') }], // #2
      ['p1', { type: 'normalAttack', target: c('2b') }], // #3
      ['p2', { type: 'le', to: c('2a') }], // #4
      ['p1', { type: 'craftStaff', target: c('3b') }], // #5
      ['p2', { type: 'craftStaff', target: c('2a') }], // #6
      ['p1', { type: 'le', to: c('2b') }], // #7
      ['p2', { type: 'craftStaff', target: c('2b') }], // #8 暴露站在 2b 的玩家1
    ];
    for (const [actorId, action] of opening) {
      expect(getStaffCurrentPlayer(state).id).toBe(actorId);
      must(state, action);
    }
    expect(state.pendingForcedLe.map((item) => item.playerId)).toEqual(['p1']);
    expect(resolveStaffForcedLe(state, 'p1', c('3b')).ok).toBe(true); // #9 强制「了」→ 3b
    must(state, { type: 'le', to: c('3c') }); // #10 玩家1 了 → 3c
    must(state, { type: 'normalAttack', target: c('3a') }); // #11 玩家2 普通攻击 3a 未命中
    if (decision === 12) {
      expect(getStaffCurrentPlayer(state).id).toBe('p1');
      return state;
    }
    // 旧 AI 在回放中的后续操作（#12~#17）：玩家1 连续浪费诅咒后，玩家2 走 2 步到 3c 贴身
    must(state, { type: 'curse', target: c('1a') }); // #12
    must(state, { type: 'curse', target: c('1c') }); // #13
    must(state, { type: 'curse', target: c('2a') }); // #14 命中玩家2 → 0.5 血
    must(state, { type: 'le', to: c('2b') }); // #15
    must(state, { type: 'curse', target: c('1a') }); // #16
    must(state, { type: 'walkTwo', to: c('3c') }); // #17 公开落点集合 {1a,1c,3a,3c}
    expect(getStaffCurrentPlayer(state).id).toBe('p1');
    return state;
  }

  it('回放三：普通攻击未命中可反推行动者位置——玩家2 攻击 3a 未命中 ⇒ 只可能在 2a（不再是 4 格猜测）', () => {
    const state = userReplay3At(12);
    // 3a 的相邻格只有 2a（玩家2 自己的杖格，可站且高度 1 ≥ 0）与 3b（玩家1 的杖格，玩家2 不能站）；
    // 3a 自身因「攻击自己所在格且格内无人会自伤死亡」被 actorAtTarget=false 排除。
    const beliefs = _staffAiHelpers.opponentBeliefs(state, 'p1');
    expect(beliefs[0].possible.map(keyOf)).toEqual(['2a']);
    expect(_staffAiHelpers.hitProbabilityAt(beliefs, c('2a'))).toBe(1);
    expect(_staffAiHelpers.hitProbabilityAt(beliefs, c('1a'))).toBe(0);
    expect(_staffAiHelpers.hitProbabilityAt(beliefs, c('2b'))).toBe(0);
    // 公开日志的普通攻击事件带 via 标记（旧回放缺省时不做该反推）
    const events = state.publicLog.flatMap((entry) => entry.events ?? []);
    const lastEmpty = [...events].reverse().find((event) => event.type === 'staff_cell_empty');
    expect(lastEmpty && 'via' in lastEmpty ? lastEmpty.via : undefined).toBe('normalAttack');
  }, 30000);

  it('回放三 #12：不再诅咒对手不可能所在的格子——对确定的 2a 直接诅咒命中，而不是诅咒 1a', () => {
    const state = userReplay3At(12);
    for (let seed = 1; seed <= 8; seed += 1) {
      const probe = structuredClone(state);
      const action = chooseStaffAction(probe, seededRng(seed * 29 + 1));
      expect(action).toEqual({ type: 'curse', target: c('2a') });
      const applied = structuredClone(state);
      expect(applyStaffAction(applied, action!).ok).toBe(true);
      expect(applied.players[1].hp).toBe(0.5);
      expect(applied.players[1].alive).toBe(true);
    }
  }, 30000);

  it('回放三 #18：坐标早已公开且对手走 2 步后可能贴身——优先逃离 3c，而不是留在原地赌诅咒', () => {
    const state = userReplay3At(18);
    // 玩家1 的位置自 #13 玩家2 诅咒 1c 未命中起就已被公开锁定在 3c
    expect([..._staffAiHelpers.publicBeliefKeysFor(state, 'p1', state.publicLog)]).toEqual(['3c']);
    // 玩家2 走 2 步的公开落点集合包含 3c（与玩家1 同格）：下回合可直接普通攻击 3c 一步击杀
    const beliefs = _staffAiHelpers.opponentBeliefs(state, 'p1');
    expect(beliefs[0].possible.map(keyOf).sort()).toEqual(['1a', '1c', '3a', '3c']);
    for (let seed = 1; seed <= 8; seed += 1) {
      const probe = structuredClone(state);
      const action = chooseStaffAction(probe, seededRng(seed * 31 + 5));
      expect(action).not.toBeNull();
      if (!action) continue;
      expect(['le', 'walkTwo']).toContain(action.type);
      if (action.type === 'le' || action.type === 'walkTwo') {
        expect(keyOf(action.to)).not.toBe('3c');
      }
      expect(applyStaffAction(structuredClone(state), action).ok).toBe(true);
    }
  }, 30000);

  it('僵局破除：同一格在近期日志里被自己猜空 3 次后不再当作对手可能落点（打破走 2 步循环）', () => {
    const state = staffStarted([{ at: '2b', controller: 'ai' }, { at: '1a' }]);
    const pushEvent = (events: StaffState['publicLog'][number]['events']): void => {
      state.publicLog.push({
        id: state.nextLogId,
        turn: state.turnNumber,
        kind: 'info',
        text: '',
        events,
      });
      state.nextLogId += 1;
    };
    // 模拟循环：对手每次走 2 步的公开落点集合都是 {1a, 1b}，我们连续 3 次猜 1a 都落空。
    for (let i = 0; i < 3; i += 1) {
      pushEvent([{ type: 'staff_walkTwo', actorId: 'p2', origin: c('3a'), destinations: [c('1a'), c('1b')] }]);
      pushEvent([
        { type: 'staff_cell_empty', actorId: 'p1', target: c('1a'), actorAtTarget: false, via: 'normalAttack' },
      ]);
    }
    pushEvent([{ type: 'staff_walkTwo', actorId: 'p2', origin: c('3a'), destinations: [c('1a'), c('1b')] }]);
    // 公开信念仍是 {1a, 1b}；但 AI 决策用的信念会剔除被反复猜空的 1a，避免无限循环猜同一格。
    expect([...(_staffAiHelpers.buildBeliefs(state).get('p2') ?? [])].sort()).toEqual(['1a', '1b']);
    const filteredBelief = _staffAiHelpers.opponentBeliefs(state, 'p1')[0];
    expect(filteredBelief.possible.map(keyOf)).toEqual(['1b']);
    // 猜空剔除只是启发式：公开信息仍是两格可能，不能当成「确定在 1b」用于允许攻击自己所在格等动作。
    expect(filteredBelief.certain).toBe(false);
    const constraints = _staffAiHelpers.buildConstraints(state, 'p1', [filteredBelief]);
    expect(constraints.certainKeys.size).toBe(0);
    expect(constraints.possibleKeys.has('1b')).toBe(true);
    // 公开事件真正锁定单格时（staff_reveal）才算确定。
    state.publicLog.push({
      id: state.nextLogId,
      turn: state.turnNumber,
      kind: 'info',
      text: '',
      events: [{ type: 'staff_reveal', playerId: 'p2', coord: c('1c') }],
    });
    state.nextLogId += 1;
    const revealed = _staffAiHelpers.opponentBeliefs(state, 'p1')[0];
    expect(revealed.possible.map(keyOf)).toEqual(['1c']);
    expect(revealed.certain).toBe(true);
    expect(_staffAiHelpers.buildConstraints(state, 'p1', [revealed]).certainKeys.has('1c')).toBe(true);
  }, 30000);

  it('长局猜测阈值逐步放开（保证对局收束），且全 AI 对局在强化后仍能合法结束', () => {
    expect(_staffAiHelpers.minGuessProbability(1)).toBe(0.25);
    expect(_staffAiHelpers.minGuessProbability(17)).toBe(0.25);
    expect(_staffAiHelpers.minGuessProbability(18)).toBe(0.12);
    expect(_staffAiHelpers.minGuessProbability(27)).toBe(0.12);
    expect(_staffAiHelpers.minGuessProbability(28)).toBe(0);

    const rng = seededRng(20261227);
    const state = createStaffGame(
      {
        players: [
          { name: 'AI-甲', controller: 'ai' },
          { name: 'AI-乙', controller: 'ai' },
        ],
      },
      rng,
    );
    let guard = 0;
    while (state.phase !== 'gameOver' && guard < 3000) {
      guard += 1;
      if (state.phase === 'picking') {
        const picker = getStaffCurrentPicker(state)!;
        const res = pickStaffStartPosition(state, picker.id, chooseStaffStartPosition(state, picker.id, rng));
        if (!res.ok) throw new Error(res.error);
        continue;
      }
      if (state.pendingForcedLe.length > 0) {
        const pending = state.pendingForcedLe[0];
        const to = chooseStaffForcedLe(state, pending.playerId, rng);
        if (!to) throw new Error('强制「了」没有合法落点');
        const res = resolveStaffForcedLe(state, pending.playerId, to);
        if (!res.ok) throw new Error(res.error);
        continue;
      }
      const action = chooseStaffAction(state, rng);
      if (!action) throw new Error('AI 没有合法行动');
      const res = applyStaffAction(state, action);
      if (!res.ok) throw new Error(`AI 行动 ${action.type} 被拒绝：${res.error}`);
    }
    expect(guard).toBeLessThan(3000);
    expect(state.phase).toBe('gameOver');
    // 不能陷入「双方一直走 2 步互不进攻」的僵局：诅咒残血对手的先手收割价值会推动对局在合理回合内结束
    expect(state.turnNumber).toBeLessThan(120);
  }, 60000);
});

describe('v3.1 制杖模式：规则手札、回放显示与分享链接', () => {
  const baseUi = (): UiState =>
    ({
      screen: 'turn',
      replayOpen: false,
      replayStep: 0,
      replayPlaying: false,
      sharedReplay: null,
      error: null,
      refereeOpen: false,
      staffSelection: null,
      staffTarget: null,
    }) as unknown as UiState;

  it('选择制杖模式时规则手札完全替换为该模式规则（含高度、强制「了」、拆杖与回放说明）', () => {
    const staffRules = renderRulesModal(null, 'staff');
    expect(staffRules).toContain('制杖模式');
    expect(staffRules).toContain('3×3');
    expect(staffRules).toContain('固定三个技能');
    expect(staffRules).toContain('没有使用次数限制');
    expect(staffRules).toContain('强制「了」');
    expect(staffRules).toContain('高度至少为 2');
    expect(staffRules).toContain('只能停留在');
    expect(staffRules).toContain('每移动一步');
    expect(staffRules).toContain('回放');
    expect(staffRules).not.toContain('data-action="open-skill-detail"');
    expect(staffRules).not.toContain('建议先游玩普通模式后游玩该模式');
    expect(staffRules).not.toContain('领域');
    // 规则描述不强调没有呐喊/手电等，也不重复强调没有其他技能；诅咒技能描述不出现「无敌可挡」
    expect(staffRules).not.toContain('没有呐喊');
    expect(staffRules).not.toContain('没有无敌');
    expect(staffRules).not.toContain('不存在无敌');
    expect(staffRules).not.toContain('无敌可挡');
    expect(staffRules).not.toContain('足力健');
    expect(staffRules).not.toContain('其他技能');
    // 薛定谔与经典规则保持各自内容
    expect(renderRulesModal(null, 'schrodinger')).toContain('建议先游玩普通模式后游玩该模式');
    const classic = renderRulesModal(null, 'classic');
    expect(classic).toContain('领域');
    expect(classic).not.toContain('固定三个技能');
  });

  it('回放显示棋盘上的杖与所有存活玩家位置；局内不显示其他玩家位置；分享链接可编解码', async () => {
    const state = staffStarted([{ at: '1b' }, { at: '2c' }]);
    must(state, { type: 'craftStaff', target: c('1a') });

    // 局内回合视图（p1 的视角）：只显示自己的位置，不显示对手真实位置
    state.currentPlayerIndex = 0;
    const turnUi = baseUi();
    const turnHtml = renderStaffTurnView(state, turnUi);
    expect(turnHtml).toContain('玩家1：1b');
    expect(turnHtml).not.toContain('玩家2：2c');
    expect(turnHtml).toContain('staff-pip');
    state.currentPlayerIndex = 1;

    must(state, { type: 'curse', target: c('3a') });
    must(state, { type: 'craftStaff', target: c('1b') }); // 高度 1，p1 自己的杖

    // 回放：最后一步同时显示双方位置与棋盘上的杖
    const view = buildStaffReplayViewFromState(state);
    const replayHtml = renderStaffReplayModal(view, {
      ...baseUi(),
      replayOpen: true,
      replayStep: state.replay.length - 1,
    } as UiState);
    expect(replayHtml).toContain('玩家1：1b');
    expect(replayHtml).toContain('玩家2：2c');
    expect(replayHtml).toContain('staff-pip');
    expect(replayHtml).toContain('staff-height');
    expect(replayHtml).toContain('replay-step-result');
    expect(replayHtml).toContain('玩家1 在 1a 制杖');
    // 回放右侧完整信息：玩家类型、固定技能、血量等；时间线支持单独弹窗详情
    expect(replayHtml).toContain('replay-player-type');
    expect(replayHtml).toContain('人类');
    expect(replayHtml).toContain('制杖∞');
    expect(replayHtml).toContain('data-action="replay-step-detail"');
    const detailHtml = renderStaffReplayModal(view, {
      ...baseUi(),
      replayOpen: true,
      replayStep: state.replay.length - 1,
      replayDetailStep: state.replay.length - 1,
    } as UiState);
    expect(detailHtml).toContain('replay-detail-modal');
    expect(detailHtml).toContain('完整操作结果');
    expect(detailHtml).toContain('玩家1 在 1a 制杖');
    // 回放里的杖与快照一致（每一步的 staff 与局内渲染共用同一套样式/结构）
    const lastStep = state.replay[state.replay.length - 1].snapshot;
    expect(lastStep.staff['1a']).toEqual(['p1']);
    expect(lastStep.staff['1b']).toEqual(['p1']);

    // 分享载荷：3×3 制杖回放可加密编码、解码并保持完整
    const payload = buildStaffSharePayload(state);
    expect(payload.mode).toBe('staff');
    expect(payload.boardSize).toBe(3);
    const encoded = await encodeSharedReplay(payload);
    const decoded = await decodeSharedReplay(encoded);
    expect(decoded.mode).toBe('staff');
    expect(decoded.boardSize).toBe(3);
    expect(decoded.staff?.replay).toHaveLength(state.replay.length);
    expect(decoded.staff?.replay[0].snapshot.staff).toEqual(payload.staff?.replay[0].snapshot.staff);
  });

  it('仅剩 AI 玩家时显示不遮挡的观战棋盘、全部 AI 位置与行动动画', () => {
    const state = staffStarted([
      { name: 'AI-甲', at: '1b', controller: 'ai' },
      { name: 'AI-乙', at: '2c', controller: 'ai' },
    ]);
    must(state, { type: 'craftStaff', target: c('1a') });
    const html = renderStaffTurnView(state, baseUi());
    expect(html).toContain('ai-spectate');
    expect(html).toContain('AI 观战');
    expect(html).not.toContain('handoff');
    expect(html).toContain('AI-甲：1b');
    expect(html).toContain('AI-乙：2c');
    // 观战右侧显示与回放一致的完整信息：类型、技能、血量等
    expect(html).toContain('AI · 困难');
    expect(html).toContain('制杖∞');
    expect(html).toContain('replay-player-type');
    // 观战使用与回放一致、与 3×3 格位对齐的专属动画层（制杖：目标格光柱与徽标）
    expect(html).toContain('board-fx-layer staff-fx-layer');
    expect(html).toContain('data-fx="craftStaff"');
    expect(html).toContain('staff-fx-grid');
    expect(html).toContain('sf-craft-pillar');
    expect(html).toContain('制杖！');
    expect(html).toContain('AI-甲 · 制杖 → 1a');

    // 仍有人类存活时不进入 AI 观战（保持原有局内隐私视图）
    const mixed = staffStarted([
      { name: '人类', at: '1b', controller: 'human' },
      { name: 'AI-乙', at: '2c', controller: 'ai' },
    ]);
    const mixedHtml = renderStaffTurnView(mixed, baseUi());
    expect(mixedHtml).not.toContain('ai-spectate');
    expect(mixedHtml).not.toContain('AI-乙：2c');
  });
});

describe('v3.2 制杖模式：与 3×3 格位对齐的专属动态效果（局内 / 回放 / 观战共用）', () => {
  const baseUi = (): UiState =>
    ({
      screen: 'turn',
      replayOpen: false,
      replayStep: 0,
      replayPlaying: false,
      sharedReplay: null,
      error: null,
      refereeOpen: false,
      staffSelection: null,
      staffTarget: null,
    }) as unknown as UiState;

  it('制杖：目标格光柱 + 扩散光环 + 顶部「制杖！」徽标；共 9 个格位槽且只激活目标格', () => {
    const state = staffStarted([{ at: '2b' }, { at: '3c' }]);
    must(state, { type: 'craftStaff', target: c('1a') });
    const steps = state.replay;
    const last = steps[steps.length - 1];
    const prev = steps[steps.length - 2].snapshot;
    const fx = buildStaffReplayBattleFx(last, prev, { publicAll: true });
    expect(fx?.actionType).toBe('craftStaff');
    expect(fx?.target).toEqual(c('1a'));
    expect(fx?.from).toEqual(c('2b'));
    expect(fx?.infoLabel).toBe('制杖！');
    const html = renderStaffFxLayer(fx);
    expect(html).toContain('board-fx-layer staff-fx-layer');
    expect(html).toContain('data-fx="craftStaff"');
    expect((html.match(/class="[^"]*staff-fx-slot/g) ?? []).length).toBe(9);
    expect((html.match(/staff-fx-slot--active/g) ?? []).length).toBe(1);
    expect(html).toContain('data-fx-coord="1a"');
    expect(html).toContain('staff-fx-slot--craft');
    expect(html).toContain('sf-craft-pillar');
    expect(html).toContain('sf-ring--craft');
    expect(html).toContain('sf-badge');
    expect(html).toContain('制杖！');
    // 局内（不公开全部位置）版本不携带行动者起点，效果层仍只出现在目标格（不暴露 2b）
    const hidden = buildStaffReplayBattleFx(last, prev, { publicAll: false });
    expect(hidden?.actionType).toBe('craftStaff');
    expect(hidden?.from).toBeNull();
    const hiddenHtml = renderStaffFxLayer(hidden);
    expect(hiddenHtml).toContain('data-fx-coord="1a"');
    expect(hiddenHtml).not.toContain('data-fx-coord="2b"');
    // 回放弹窗中渲染出同一套专属动画层
    const replayHtml = renderStaffReplayModal(buildStaffReplayViewFromState(state), {
      ...baseUi(),
      replayOpen: true,
      replayStep: state.replay.length - 1,
    } as UiState);
    expect(replayHtml).toContain('board-fx-layer staff-fx-layer');
    expect(replayHtml).toContain('data-fx="craftStaff"');
    expect(replayHtml).toContain('sf-craft-pillar');
    expect(replayHtml).toContain('制杖！');
  });

  it('拆杖 / 诅咒：橙色碎裂与紫色侵蚀动画；局内带 battleFx 时渲染到棋盘上', () => {
    const state = staffStarted([{ at: '2b' }, { at: '3c' }]);
    // p1 在 1a 连续制杖两次堆到高度 2（每次行动后自动轮到下一位玩家），随后 p2 随意行动，p1 再拆杖。
    must(state, { type: 'craftStaff', target: c('1a') });
    must(state, { type: 'le', to: c('3b') });
    must(state, { type: 'craftStaff', target: c('1a') });
    expect(staffCellHeight(state, c('1a'))).toBe(2);
    must(state, { type: 'le', to: c('3c') });
    must(state, { type: 'dismantleStaff', target: c('1a') });
    const steps = state.replay;
    const dismantle = buildStaffReplayBattleFx(
      steps[steps.length - 1],
      steps[steps.length - 2].snapshot,
      { publicAll: true },
    );
    expect(dismantle?.actionType).toBe('dismantleStaff');
    expect(dismantle?.infoLabel).toBe('拆杖！');
    const dismantleHtml = renderStaffFxLayer(dismantle);
    expect(dismantleHtml).toContain('board-fx-layer staff-fx-layer');
    expect(dismantleHtml).toContain('data-fx="dismantleStaff"');
    expect(dismantleHtml).toContain('data-fx-coord="1a"');
    expect(dismantleHtml).toContain('sf-burst--dismantle');
    expect(dismantleHtml).toContain('sf-shard');
    expect(dismantleHtml).toContain('拆杖！');

    must(state, { type: 'curse', target: c('3a') });
    const curseStep = state.replay[state.replay.length - 1];
    const curse = buildStaffReplayBattleFx(
      curseStep,
      state.replay[state.replay.length - 2].snapshot,
      { publicAll: false },
    );
    expect(curse?.actionType).toBe('curse');
    expect(curse?.from).toBeNull();
    expect(curse?.target).toEqual(c('3a'));
    const curseHtml = renderStaffFxLayer(curse);
    expect(curseHtml).toContain('data-fx="curse"');
    expect(curseHtml).toContain('data-fx-coord="3a"');
    expect(curseHtml).toContain('sf-curse-wave');
    expect(curseHtml).toContain('sf-curse-swirl');
    expect(curseHtml).toContain('诅咒！');
    // 局内版本不包含行动者的隐藏位置槽位
    expect(curseHtml).not.toContain('data-fx-coord="2b"');

    state.currentPlayerIndex = 1;
    const liveHtml = renderStaffTurnView(state, { ...baseUi(), battleFx: curse } as UiState);
    expect(liveHtml).toContain('board-fx-layer staff-fx-layer');
    expect(liveHtml).toContain('data-fx="curse"');
    expect(liveHtml).toContain('sf-badge');
  });

  it('攻击 / 击杀 / 移动 / 选位：斩击星爆、击杀二连斩与整盘闪红；了与走 2 步按行动区分', () => {
    const state = staffStarted([{ at: '2b' }, { at: '3c' }]);
    // 攻击落空：单斩 + 落空徽标，无击杀闪光（p1 在 2b，攻击相邻的 1b）
    must(state, { type: 'normalAttack', target: c('1b') });
    const missStep = state.replay[state.replay.length - 1];
    const miss = buildStaffReplayBattleFx(missStep, state.replay[state.replay.length - 2].snapshot, {
      publicAll: false,
    });
    expect(miss?.actionType).toBe('normalAttack');
    expect(miss?.killedIds).toEqual([]);
    const missHtml = renderStaffFxLayer(miss);
    expect(missHtml).toContain('data-fx="normalAttack"');
    expect(missHtml).toContain('data-fx-coord="1b"');
    expect(missHtml).toContain('sf-slash');
    expect(missHtml).toContain('sf-burst--attack');
    expect(missHtml).toContain('落空');
    expect(missHtml).not.toContain('sf-slash--2');
    expect(missHtml).not.toContain('sf-kill-flash');

    // 轮到 p2（3c）：了 → 3b（回放中区分「了」与「走 2 步」）
    must(state, { type: 'le', to: c('3b') });
    const leStep = state.replay[state.replay.length - 1];
    const leFx = buildStaffReplayBattleFx(leStep, state.replay[state.replay.length - 2].snapshot, {
      publicAll: true,
    });
    expect(leFx?.actionType).toBe('le');
    const leHtml = renderStaffFxLayer(leFx);
    expect(leHtml).toContain('data-fx="le"');
    expect(leHtml).toContain('data-fx-coord="3c"'); // 出发格
    expect(leHtml).toContain('data-fx-coord="3b"'); // 落点格
    expect(leHtml).toContain('sf-move-from');
    expect(leHtml).toContain('>了</b>');

    // p1 从 2b 走 2 步到 3c（2b→2c→3c 或 2b→3b→3c）：核对动画与徽标
    must(state, { type: 'walkTwo', to: c('3c') });
    const walkStep = state.replay[state.replay.length - 1];
    const walkFx = buildStaffReplayBattleFx(walkStep, state.replay[state.replay.length - 2].snapshot, {
      publicAll: true,
    });
    expect(walkFx?.actionType).toBe('walkTwo');
    const walkHtml = renderStaffFxLayer(walkFx);
    expect(walkHtml).toContain('data-fx="walkTwo"');
    expect(walkHtml).toContain('走 2 步');
    expect(walkHtml).toContain('data-fx-coord="2b"');
    expect(walkHtml).toContain('data-fx-coord="3c"');

    // p2 走 2 步 3b→2a；p1 了到 2c；p2 了到相邻的 2b；p1 普通攻击 2b 击杀 p2
    must(state, { type: 'walkTwo', to: c('2a') });
    must(state, { type: 'le', to: c('2c') });
    must(state, { type: 'le', to: c('2b') });
    expect(state.players.find((p) => p.id === 'p1')?.position).toEqual(c('2c'));
    expect(state.players.find((p) => p.id === 'p2')?.position).toEqual(c('2b'));
    must(state, { type: 'normalAttack', target: c('2b') });
    expect(state.phase).toBe('gameOver');
    const killStep = state.replay[state.replay.length - 1];
    const killFx = buildStaffReplayBattleFx(killStep, state.replay[state.replay.length - 2].snapshot, {
      publicAll: true,
    });
    expect(killFx?.actionType).toBe('normalAttack');
    expect(killFx?.killedIds.length).toBe(1);
    const killHtml = renderStaffFxLayer(killFx);
    expect(killHtml).toContain('data-fx-coord="2b"');
    expect(killHtml).toContain('击杀！');
    expect((killHtml.match(/sf-slash\b/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(killHtml).toContain('sf-kill-flash');

    // 选位步骤：回放中播放选位光环与「选位」徽标
    const pickFx = buildStaffReplayBattleFx(state.replay[0], null, { publicAll: true });
    expect(pickFx?.actionType).toBe('pick');
    const pickHtml = renderStaffFxLayer(pickFx);
    expect(pickHtml).toContain('data-fx="pick"');
    expect(pickHtml).toContain('选位');
    expect(pickHtml).toContain('sf-ring--pick');

    // 非 3×3 或空效果不渲染
    expect(renderStaffFxLayer(null)).toBe('');
    expect(renderStaffFxLayer({ ...pickFx!, boardSize: 6 })).toBe('');
  });

  it('诅咒（回放 / 观战）：从施咒者所在格到被诅咒格绘制魔力光束与飞行弹；局内隐藏位置不绘制', () => {
    const state = staffStarted([{ at: '2b' }, { at: '3c' }]);
    must(state, { type: 'le', to: c('2a') }); // p1 了到 2a（行动结束，轮到 p2）
    must(state, { type: 'curse', target: c('3a') }); // p2 在 3c 诅咒 3a
    const steps = state.replay;
    const curseStep = steps[steps.length - 1];
    const prev = steps[steps.length - 2].snapshot;
    expect(curseStep.label).toBe('诅咒 → 3a');
    const publicFx = buildStaffReplayBattleFx(curseStep, prev, { publicAll: true });
    expect(publicFx?.actionType).toBe('curse');
    expect(publicFx?.from).toEqual(c('3c'));
    expect(publicFx?.target).toEqual(c('3a'));
    const publicHtml = renderStaffFxLayer(publicFx);
    expect(publicHtml).toContain('staff-fx-layer--curse-arc');
    expect(publicHtml).toContain('sf-curse-arc');
    expect(publicHtml).toContain('sf-curse-beam');
    expect(publicHtml).toContain('sf-curse-bolt');
    expect(publicHtml).toContain('data-fx-coord="3c"'); // 施咒者所在格
    expect(publicHtml).toContain('data-fx-coord="3a"'); // 被诅咒格
    expect(publicHtml).toContain('sf-curse-cast');
    // 从 3c（第 3 列）指向 3a（第 1 列）：水平向左，长度 2 格（与棋盘尺寸无关的精确换算）
    expect(publicHtml).toContain('rotate(180.00deg)');
    expect(publicHtml).toContain('* 2.00000)');

    // 局内（不公开全部位置）：不携带 from，不绘制光束，也不暴露施咒者所在格
    const hiddenFx = buildStaffReplayBattleFx(curseStep, prev, { publicAll: false });
    expect(hiddenFx?.from).toBeNull();
    const hiddenHtml = renderStaffFxLayer(hiddenFx);
    expect(hiddenHtml).not.toContain('sf-curse-arc');
    expect(hiddenHtml).not.toContain('sf-curse-beam');
    expect(hiddenHtml).not.toContain('sf-curse-bolt');
    expect(hiddenHtml).not.toContain('staff-fx-layer--curse-arc');
    expect(hiddenHtml).not.toContain('data-fx-coord="3c"');
    expect(hiddenHtml).toContain('data-fx-coord="3a"');

    // 回放弹窗与观战（不遮挡的自动对局视图）使用同一套带光束的动画
    const replayHtml = renderStaffReplayModal(buildStaffReplayViewFromState(state), {
      ...baseUi(),
      replayOpen: true,
      replayStep: state.replay.length - 1,
    } as UiState);
    expect(replayHtml).toContain('sf-curse-arc');
    expect(replayHtml).toContain('sf-curse-bolt');
    expect(replayHtml).toContain('data-fx-coord="3c"');
    const spectateHtml = renderStaffSpectateView(state, baseUi());
    expect(spectateHtml).toContain('sf-curse-arc');
    expect(spectateHtml).toContain('sf-curse-bolt');
    expect(spectateHtml).toContain('data-fx-coord="3c"');
    expect(spectateHtml).toContain('data-fx-coord="3a"');
  });

  it('回放布局：控制区位于棋盘下方，右侧玩家表包含血量与位置列', () => {
    const state = staffStarted([{ at: '2b' }, { at: '3c' }]);
    must(state, { type: 'craftStaff', target: c('1a') });
    const html = renderStaffReplayModal(buildStaffReplayViewFromState(state), {
      ...baseUi(),
      replayOpen: true,
      replayStep: state.replay.length - 1,
    } as UiState);
    const boardIdx = html.indexOf('replay-board-panel');
    const controlsIdx = html.indexOf('panel replay-controls');
    const sideIdx = html.indexOf('class="replay-side"');
    expect(boardIdx).toBeGreaterThan(-1);
    expect(controlsIdx).toBeGreaterThan(boardIdx);
    expect(sideIdx).toBeGreaterThan(controlsIdx);
    expect(html.slice(sideIdx)).toContain('<th>血量</th>');
    expect(html.slice(sideIdx)).toContain('hp-badge');
    expect(html).toContain('staff-replay-table');
  });
});
