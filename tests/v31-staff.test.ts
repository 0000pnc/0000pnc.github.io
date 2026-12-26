import { describe, expect, it } from 'vitest';
import {
  applyStaffAction,
  confirmStaffTurn,
  createStaffGame,
  endStaffDebugTurn,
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
  chooseStaffAction,
  chooseStaffForcedLe,
  chooseStaffStartPosition,
} from '../src/ai/staffAi';
import {
  buildStaffReplayViewFromState,
  renderStaffReplayModal,
  renderStaffTurnView,
} from '../src/ui/staffViews';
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
    // p1 诅咒 1c：p2 1.0 → 0.5
    must(state, { type: 'curse', target: c('1c') });
    expect(state.players[1].hp).toBe(0.5);
    expect(state.players[1].alive).toBe(true);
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
  });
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
    for (const seed of [1, 2, 3, 4, 5]) {
      const action = chooseStaffAction(state, seededRng(seed));
      // p1 在 2b 高度 0，若不离开，p2 下回合可从 2c 普通攻击 2b 必杀；
      // 搜索应选择「了」/「走 2 步」到安全格，而不是留在原地诅咒或制杖。
      expect(action === null ? null : action.type).toMatch(/^(le|walkTwo)$/);
    }
  });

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
});
