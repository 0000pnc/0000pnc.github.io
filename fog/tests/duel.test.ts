import { describe, expect, it } from 'vitest';
import { getCurrentPicker, getCurrentPlayer } from '../src/engine/state';
import { pickStartPosition } from '../src/engine/turnEngine';
import { buildObservation } from '../src/ai/observation';
import {
  FIXED_RNG,
  allPrivateText,
  allPublicText,
  attempt,
  c,
  current,
  flashPass,
  lastPublic,
  must,
  p,
  pos,
  started,
} from './helpers';

/** 按死斗选位顺序让每位参与者秘密选择给定站位。 */
function pickDuelPositions(state: ReturnType<typeof started>, picks: Record<string, string>): void {
  let guard = 0;
  while (state.phase === 'duel' && state.duel?.stage === 'picking' && guard < 12) {
    guard += 1;
    const picker = getCurrentPicker(state);
    if (!picker) throw new Error('没有等待死斗选位的玩家');
    const text = picks[picker.id];
    if (!text) throw new Error(`缺少 ${picker.name} 的死斗站位`);
    const result = pickStartPosition(state, picker.id, c(text));
    if (!result.ok) throw new Error(`死斗选位失败：${result.error}`);
  }
  expect(state.phase).toBe('duel');
  expect(state.duel?.stage).toBe('active');
}

// ---------------------------------------------------------------------------
// 领域：拉动范围、先手与随机顺序
// ---------------------------------------------------------------------------

describe('技能「领域」：进入死斗', () => {
  it('以发动者为中心 3×3 内所有存活玩家被拉入死斗；发动者先手，其他参与者顺序随机', () => {
    const configs = [
      { skillId: 'domain' as const, at: '3c' }, // p1 发动者
      { skillId: 'bow' as const, at: '3d' }, // p2 3×3 内（右 1）
      { skillId: 'spikes' as const, at: '2b' }, // p3 3×3 内（左上 1）
      { skillId: 'flashlight' as const, at: '2c' }, // p4 3×3 内（上 1）
      { skillId: 'flashlight' as const, at: '6f' }, // p5 3×3 外
    ];

    const state = started(configs);
    // 死斗开始时所有参与者的连续「了」计数都应重置。
    p(state, 'p3').consecutiveLeCount = 2;

    must(state, { type: 'domain' }, FIXED_RNG);

    expect(state.phase).toBe('duel');
    expect(state.duel?.stage).toBe('picking');
    expect(state.duel?.mapSize).toBe(2);
    expect(state.duel?.activatorId).toBe('p1');
    expect(state.duel?.pickIndex).toBe(0);
    expect(state.duel?.currentIndex).toBe(0);
    expect(state.duel?.participants).toEqual(['p1', 'p2', 'p3', 'p4']);
    expect(state.duel?.order).toEqual(['p1', 'p2', 'p3', 'p4']); // FIXED_RNG 不改变其余人顺序

    for (const id of ['p1', 'p2', 'p3', 'p4']) {
      const player = p(state, id);
      expect(player.inDuel).toBe(true);
      expect(player.duelPosition).toBeUndefined();
      expect(player.originalPosition).toEqual(player.position);
    }
    // 3×3 外的 p5 不受影响。
    expect(p(state, 'p5').inDuel).toBe(false);
    expect(p(state, 'p5').originalPosition).toBeUndefined();
    // 死斗参与者连续「了」计数重置。
    expect(p(state, 'p3').consecutiveLeCount).toBe(0);
    expect(p(state, 'p1').consecutiveLeCount).toBe(0);
    // 主棋盘位置不变，等待死斗结束后回到原位置。
    expect(pos(state, 'p1')).toBe('3c');
    expect(pos(state, 'p3')).toBe('2b');

    const activationLog = state.publicLog.find((log) => log.text.includes('使用「领域」'));
    expect(activationLog?.text).toBe(
      '玩家1 使用「领域」：将 玩家2、玩家3、玩家4 拉入 2×2 死斗！参与者：玩家1、玩家2、玩家3、玩家4；死斗先手：玩家1。',
    );
    expect(activationLog?.kind).toBe('skill');
    // 领域公开参与者与先手，但不公开任何人的位置。
    expect(activationLog?.text).not.toContain('3c');
    expect(activationLog?.text).not.toContain('玩家5');
    expect(allPublicText(state)).toContain('死斗开始：参与者按死斗行动顺序秘密选择 2×2 初始站位，可重叠。');
    expect(allPublicText(state)).not.toContain('玩家5 使用');

    // 其他参与者顺序随机：换一个 rng 顺序不同，但发动者始终先手。
    const other = started(configs);
    must(other, { type: 'domain' }, () => 0);
    expect(other.duel?.order[0]).toBe('p1');
    expect(other.duel?.order.slice(1)).not.toEqual(state.duel?.order.slice(1));
    expect(new Set(other.duel?.order)).toEqual(new Set(['p1', 'p2', 'p3', 'p4']));
  });

  it('3×3 范围外（含仅斜角超过 1 格）的玩家不会被拉入', () => {
    const state = started([
      { skillId: 'domain', at: '3c' }, // p1
      { skillId: 'flashlight', at: '5d' }, // p2：行差 2，不在 3×3 内
      { skillId: 'flashlight', at: '1a' }, // p3：行差 2、列差 2
      { skillId: 'flashlight', at: '4d' }, // p4：行差 1、列差 1 → 在范围内
    ]);
    must(state, { type: 'domain' }, FIXED_RNG);
    expect(state.duel?.participants).toEqual(['p1', 'p4']);
    expect(p(state, 'p2').inDuel).toBe(false);
    expect(p(state, 'p3').inDuel).toBe(false);
  });

  it('3×3 内只有发动者：不进入死斗，自己扣 0.5；第二次扣半死亡', () => {
    const state = started([
      { skillId: 'domain', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);

    must(state, { type: 'domain' });
    expect(state.duel).toBeNull();
    expect(state.phase).toBe('normal');
    expect(p(state, 'p1').hp).toBe(0.5);
    expect(p(state, 'p1').alive).toBe(true);
    expect(p(state, 'p1').skillUsesLeft).toBeNull();
    expect(current(state)).toBe('p2');
    expect(lastPublic(state)).toBe(
      '玩家1 使用「领域」：3×3 范围内没有其他存活玩家，玩家1 扣除 0.5 点血量。',
    );

    flashPass(state);
    must(state, { type: 'domain' });
    expect(p(state, 'p1').hp).toBe(0);
    expect(p(state, 'p1').alive).toBe(false);
    expect(p(state, 'p2').alive).toBe(true);
    expect(state.phase).toBe('gameOver');
    expect(state.winnerIds).toEqual(['p2']);
    expect(
      state.publicLog.some(
        (log) =>
          log.text ===
          '玩家1 使用「领域」：3×3 范围内没有其他存活玩家，玩家1 扣除 0.5 点血量后死亡。',
      ),
    ).toBe(true);
  });

  it('领域单人选扣 0.5 可被已生效的无敌挡下', () => {
    const state = started([
      { skillId: 'domain', at: '1a' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    // 当前版本每人只有一个技能，正常流程中领域使用者无法同时拥有无敌；
    // 这里直接设置已生效的无敌状态，验证引擎的免伤交互。
    p(state, 'p1').invincibleTurns = 2;

    must(state, { type: 'domain' });
    expect(p(state, 'p1').hp).toBe(1);
    expect(p(state, 'p1').alive).toBe(true);
    expect(state.duel).toBeNull();
    expect(current(state)).toBe('p2');
    expect(lastPublic(state)).toBe(
      '玩家1 使用「领域」：3×3 范围内没有其他存活玩家；无敌生效，玩家1 未扣血。',
    );
    expect(p(state, 'p1').invincibleTurns).toBe(1); // 领域回合结束消耗 1 个自己的回合
  });
});

// ---------------------------------------------------------------------------
// 死斗选位
// ---------------------------------------------------------------------------

describe('死斗选位（2×2）', () => {
  it('按死斗行动顺序秘密选择 2×2 站位，可重叠，不公开坐标；非法选位不推进', () => {
    const state = started([
      { skillId: 'domain', at: '3c' },
      { skillId: 'bow', at: '3d' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    must(state, { type: 'domain' }, FIXED_RNG);
    expect(state.duel?.order).toEqual(['p1', 'p2']);
    expect(state.duel?.stage).toBe('picking');
    expect(getCurrentPicker(state)?.id).toBe('p1');

    // 还没轮到 p2，不能由 p2 选位。
    expect(pickStartPosition(state, 'p2', c('1b')).ok).toBe(false);
    // 只有 2×2 内的 1a、1b、2a、2b 合法；主棋盘坐标 3c 非法。
    expect(pickStartPosition(state, 'p1', c('1c')).ok).toBe(false);
    expect(pickStartPosition(state, 'p1', c('3c')).ok).toBe(false);
    expect(state.duel?.pickIndex).toBe(0);
    expect(getCurrentPicker(state)?.id).toBe('p1');

    expect(pickStartPosition(state, 'p1', c('1a')).ok).toBe(true);
    expect(p(state, 'p1').duelPosition).toEqual(c('1a'));
    expect(pos(state, 'p1')).toBe('3c'); // 主棋盘原位置不变
    expect(state.duel?.stage).toBe('picking');
    expect(getCurrentPicker(state)?.id).toBe('p2');
    expect(lastPublic(state)).toBe('玩家1 已秘密选好死斗站位。');
    expect(allPublicText(state)).not.toContain('1a');
    expect(allPrivateText(state, 'p1')).toContain('死斗秘密站位：1a');

    // 后手可以选择同一格：死斗站位可以重叠。
    expect(pickStartPosition(state, 'p2', c('1a')).ok).toBe(true);
    expect(state.duel?.stage).toBe('active');
    expect(state.duel?.currentIndex).toBe(0);
    expect(getCurrentPlayer(state).id).toBe('p1');
    expect(p(state, 'p1').duelPosition).toEqual(c('1a'));
    expect(p(state, 'p2').duelPosition).toEqual(c('1a'));
    expect(lastPublic(state)).toBe('所有死斗参与者已秘密选好站位，死斗正式开始！先手：玩家1。');
    expect(state.phase).toBe('duel');
  });
});

// ---------------------------------------------------------------------------
// 死斗内行动：普通操作可用、技能与被动全部失效、2×2 信息规则、死亡永久
// ---------------------------------------------------------------------------

describe('死斗内的战斗与信息规则', () => {
  it('死斗中技能与搜区/查行列均不可用；死亡永久；存活者回到主棋盘原位置', () => {
    const state = started([
      { skillId: 'domain', at: '3c' }, // p1 发动者
      { skillId: 'bow', at: '3d' }, // p2
      { skillId: 'stealth', at: '3b' }, // p3 隐秘
      { skillId: 'flashlight', at: '6f' }, // p4 场外
    ]);
    must(state, { type: 'domain' }, FIXED_RNG); // 参与者 p1,p2,p3；场外 p4
    expect(state.duel?.order).toEqual(['p1', 'p2', 'p3']);
    pickDuelPositions(state, { p1: '1a', p2: '1b', p3: '2a' });
    expect(getCurrentPlayer(state).id).toBe('p1');

    // 死斗中领域也不能再次使用。
    const domainAgain = attempt(state, { type: 'domain' });
    expect(domainAgain.ok).toBe(false);
    if (!domainAgain.ok) expect(domainAgain.error).toContain('死斗中所有技能不可用');

    // 规则更新：死斗中不能进行搜区和查行列；非法尝试不消耗回合、不写公开日志。
    const logCountBefore = state.publicLog.length;
    const searchAttempt = attempt(state, { type: 'searchArea', targetId: 'p2' });
    expect(searchAttempt.ok).toBe(false);
    if (!searchAttempt.ok) expect(searchAttempt.error).toBe('死斗中不能进行「搜区」。');
    const inspectAttempt = attempt(state, { type: 'inspectLine', targetId: 'p2', lineType: 'row' });
    expect(inspectAttempt.ok).toBe(false);
    if (!inspectAttempt.ok) expect(inspectAttempt.error).toBe('死斗中不能进行「查行列」。');
    const shoutAttempt = attempt(state, { type: 'shout' });
    expect(shoutAttempt.ok).toBe(false);
    if (!shoutAttempt.ok) expect(shoutAttempt.error).toBe('死斗中不能进行「呐喊」。');
    expect(state.publicLog.length).toBe(logCountBefore);
    expect(current(state)).toBe('p1');

    // p1 走 2 步 1a → 对角 2b（2×2 中不能折返回出发格）；公开出发位置 1a。
    must(state, { type: 'walkTwo', to: c('2b') });
    expect(lastPublic(state)).toBe('玩家1 执行了普通操作「走 2 步」，出发位置为 1a。');
    expect(current(state)).toBe('p2');

    // p2 拥有弓箭，但死斗中主动技能不可用；非法尝试不消耗回合与次数。
    const bowAttempt = attempt(state, { type: 'bow', target: c('2b') });
    expect(bowAttempt.ok).toBe(false);
    if (!bowAttempt.ok) expect(bowAttempt.error).toContain('死斗中所有技能不可用');
    expect(p(state, 'p2').skillUsesLeft).toBe(1);

    // 即使目标不是隐秘玩家、或目标是同一场死斗的参与者，搜区/查行列在死斗中同样被拒绝。
    const searchAlive = attempt(state, { type: 'searchArea', targetId: 'p3' });
    expect(searchAlive.ok).toBe(false);
    if (!searchAlive.ok) expect(searchAlive.error).toBe('死斗中不能进行「搜区」。');
    const inspectAlive = attempt(state, { type: 'inspectLine', targetId: 'p3', lineType: 'col' });
    expect(inspectAlive.ok).toBe(false);
    if (!inspectAlive.ok) expect(inspectAlive.error).toBe('死斗中不能进行「查行列」。');
    // 场外玩家也不可以成为目标（同样直接按死斗规则拒绝）。
    const outsideTarget = attempt(state, { type: 'searchArea', targetId: 'p4' });
    expect(outsideTarget.ok).toBe(false);
    if (!outsideTarget.ok) expect(outsideTarget.error).toBe('死斗中不能进行「搜区」。');
    expect(current(state)).toBe('p2');

    // p2 走 2 步 1b → 对角 2a；公开出发位置 1b 后观察者可知唯一落点 2a。
    must(state, { type: 'walkTwo', to: c('2a') });
    expect(lastPublic(state)).toBe('玩家2 执行了普通操作「走 2 步」，出发位置为 1b。');
    expect(current(state)).toBe('p3');
    const observerAfterP2 = buildObservation(state, 'p1');
    expect(observerAfterP2.beliefs.p2).toEqual({ candidates: [c('2a')], exact: true });

    // p3 拥有隐秘但死斗中同样不能搜区/查行列；只能走 2 步 2a → 对角 1b。
    const p3Search = attempt(state, { type: 'searchArea', targetId: 'p2' });
    expect(p3Search.ok).toBe(false);
    if (!p3Search.ok) expect(p3Search.error).toBe('死斗中不能进行「搜区」。');
    const p3Inspect = attempt(state, { type: 'inspectLine', targetId: 'p2', lineType: 'row' });
    expect(p3Inspect.ok).toBe(false);
    if (!p3Inspect.ok) expect(p3Inspect.error).toBe('死斗中不能进行「查行列」。');
    must(state, { type: 'walkTwo', to: c('1b') });
    expect(lastPublic(state)).toBe('玩家3 执行了普通操作「走 2 步」，出发位置为 2a。');
    expect(current(state)).toBe('p1');

    // p1 普通攻击相邻的 2a：击杀 p2；p2 永久淘汰。击杀奖励：p1 秘密学习/放弃并额外行动一次，再轮到 p3。
    must(state, { type: 'normalAttack', target: c('2a') });
    expect(p(state, 'p2').alive).toBe(false);
    expect(p(state, 'p1').alive).toBe(true);
    expect(p(state, 'p3').alive).toBe(true);
    expect(lastPublic(state)).toBe('玩家1 攻击 2a：命中：玩家2 死亡。');
    expect(state.pendingFinisher).toBeNull();
    expect(state.pendingKillReward).toEqual({ playerId: 'p1' });
    expect(current(state)).toBe('p1');
    expect(state.phase).toBe('duel');

    // 死斗中的击杀奖励：先秘密学习/放弃，再用合法死斗行动完成额外行动。
    must(state, { type: 'skipLearnSkill' });
    must(state, { type: 'le', to: c('1b') }); // p1 从 2b 走到 1b（与 p3 重叠）
    expect(current(state)).toBe('p3');

    // p3 普通攻击自己所在的 1b：击杀同格的 p1，死斗只剩 p3，结束。
    must(state, { type: 'normalAttack', target: c('1b') });
    expect(p(state, 'p1').alive).toBe(false);
    expect(p(state, 'p3').alive).toBe(true);
    expect(state.phase).toBe('normal');
    expect(state.duel).toBeNull();
    // p3 击杀 p1 触发奖励：死斗结束后由 p3 先秘密学习/放弃并额外行动一次。
    expect(current(state)).toBe('p3');
    expect(state.pendingKillReward).toEqual({ playerId: 'p3' });
    expect(p(state, 'p3').inDuel).toBe(false);
    expect(p(state, 'p3').duelPosition).toBeUndefined();
    expect(pos(state, 'p3')).toBe('3b'); // 存活者回到进入死斗前的原位置
    // 死者不回：永久淘汰。
    expect(p(state, 'p1').alive).toBe(false);
    expect(p(state, 'p2').alive).toBe(false);
    expect(p(state, 'p1').inDuel).toBe(false);
    expect(p(state, 'p2').inDuel).toBe(false);
    // 场外玩家原封不动。
    expect(p(state, 'p4').alive).toBe(true);
    expect(pos(state, 'p4')).toBe('6f');
    expect(p(state, 'p4').inDuel).toBe(false);
    expect(allPublicText(state)).toContain('死斗结束：玩家3 是唯一存活者，回到进入死斗前的原位置。');

    // 回到主棋盘后，技能与被动恢复：p3 领取/放弃奖励后立即额外行动一次（搜区 p4），然后轮到 p4。
    must(state, { type: 'skipLearnSkill' });
    must(state, { type: 'searchArea', targetId: 'p4' });
    expect(current(state)).toBe('p4');
    const targetConcealed = attempt(state, { type: 'searchArea', targetId: 'p3' });
    expect(targetConcealed.ok).toBe(false);
    if (!targetConcealed.ok) expect(targetConcealed.error).toContain('隐秘');
  });

  it('死斗中足力健与回马枪失效：不能触发走 2 格，普通「走 2 步」也不攻击出发点', () => {
    const state = started([
      { skillId: 'domain', at: '3c' }, // p1
      { skillId: 'footStrength', at: '3d' }, // p2 足力健
      { skillId: 'returnSpear', at: '3b' }, // p3 回马枪
      { skillId: 'flashlight', at: '6f' }, // p4 场外
    ]);
    must(state, { type: 'domain' }, FIXED_RNG); // 死斗顺序 p1,p2,p3
    pickDuelPositions(state, { p1: '1a', p2: '1b', p3: '2b' });

    // p1 走 2 步 1a → 对角 2b 空过（2×2 中不能折返回出发格；死斗中不能搜区/查行列）。
    must(state, { type: 'walkTwo', to: c('2b') });
    expect(current(state)).toBe('p2');

    // p2 拥有足力健，但死斗中被动失效：不能以「了」走 2 格。
    const footTwo = attempt(state, { type: 'le', to: c('2a'), footStrengthTwo: true });
    expect(footTwo.ok).toBe(false);
    if (!footTwo.ok) expect(footTwo.error).toContain('死斗中被动技能无效');
    expect(current(state)).toBe('p2');
    expect(p(state, 'p2').consecutiveLeCount).toBe(0);
    expect(p(state, 'p2').footStrengthUsedLastTurn).toBe(false);

    // 普通 1 步「了」仍可用：p2 从 1b 走到 2b（与 p3 重叠）。
    must(state, { type: 'le', to: c('2b') });
    expect(p(state, 'p2').duelPosition).toEqual(c('2b'));
    expect(p(state, 'p2').consecutiveLeCount).toBe(1);
    expect(current(state)).toBe('p3');

    // p3 从 2b 走 2 步到 1a（对角），出发点 2b 上现在有 p2。
    const beforeLogs = state.publicLog.length;
    must(state, { type: 'walkTwo', to: c('1a') });
    expect(p(state, 'p3').duelPosition).toEqual(c('1a'));
    expect(p(state, 'p3').alive).toBe(true);
    // 回马枪在死斗中失效：p2 不会受到攻击。
    expect(p(state, 'p2').alive).toBe(true);
    expect(p(state, 'p2').hp).toBe(1);
    expect(state.publicLog.length).toBe(beforeLogs + 1); // 只有走 2 步日志，没有回击日志
    expect(lastPublic(state)).toBe('玩家3 执行了普通操作「走 2 步」，出发位置为 2b。');
    expect(allPrivateText(state, 'p3')).not.toContain('回马枪');
    expect(current(state)).toBe('p1');
  });

  it('死斗 2×2 中不能连续两次使用「了」：一次「了」后本回合只能走 2 步或普通攻击，走 2 步重置', () => {
    const state = started([
      { skillId: 'domain', at: '3c' },
      { skillId: 'flashlight', at: '3d' },
      { skillId: 'flashlight', at: '6f' },
    ]);
    must(state, { type: 'domain' }, FIXED_RNG);
    pickDuelPositions(state, { p1: '1a', p2: '2b' });
    must(state, { type: 'le', to: c('1b') });
    expect(p(state, 'p1').consecutiveLeCount).toBe(1);
    must(state, { type: 'walkTwo', to: c('1a') }); // p2
    const secondLe = attempt(state, { type: 'le', to: c('2b') });
    expect(secondLe.ok).toBe(false);
    if (!secondLe.ok) expect(secondLe.error).toContain('不能连续两次');
    must(state, { type: 'walkTwo', to: c('2a') }); // p1：非「了」重置计数
    expect(p(state, 'p1').consecutiveLeCount).toBe(0);
    must(state, { type: 'le', to: c('2a') }); // p2
    must(state, { type: 'le', to: c('2b') }); // p1 重置后可以再次「了」
    expect(p(state, 'p1').consecutiveLeCount).toBe(1);
  });

  it('死斗中补刀失效：普通攻击未命中不会进入补刀待结算，也不扣补刀次数', () => {
    const state = started([
      { skillId: 'domain', at: '3c' }, // p1
      { skillId: 'finisher', at: '3d' }, // p2
      { skillId: 'flashlight', at: '6f' }, // p3 场外
    ]);
    must(state, { type: 'domain' }, FIXED_RNG);
    pickDuelPositions(state, { p1: '1a', p2: '2b' });

    // p1 攻击相邻空格 1b：未命中，没有补刀被动。
    must(state, { type: 'normalAttack', target: c('1b') });
    expect(lastPublic(state)).toBe('玩家1 攻击 1b：未命中任何玩家。');
    expect(current(state)).toBe('p2');
    expect(state.pendingFinisher).toBeNull();

    // p2 拥有补刀，但死斗中失效：攻击相邻空格 2a 未命中，不触发补刀。
    must(state, { type: 'normalAttack', target: c('2a') });
    expect(lastPublic(state)).toBe('玩家2 攻击 2a：未命中任何玩家。');
    expect(state.pendingFinisher).toBeNull();
    expect(p(state, 'p2').skillUsesLeft).toBe(4);
    expect(current(state)).toBe('p1');
    expect(state.phase).toBe('duel');
    expect(allPublicText(state)).not.toContain('补刀');
    // 死斗中待补刀的主动操作同样被拒绝。
    const finisherAction = attempt(state, { type: 'declineFinisher' });
    expect(finisherAction.ok).toBe(false);
  });

  it('已生效的无敌在死斗中仍可挡伤害，并按死斗中的自己的回合递减', () => {
    const state = started([
      { skillId: 'flashlight', at: '6f' }, // p1 场外
      { skillId: 'invincible', at: '3c' }, // p2
      { skillId: 'domain', at: '3d' }, // p3 发动者
    ]);

    flashPass(state); // T1 p1 空过
    must(state, { type: 'invincible' }); // T2 p2 无敌生效，回合结束剩 4
    expect(p(state, 'p2').invincibleTurns).toBe(4);

    must(state, { type: 'domain' }, FIXED_RNG); // T3 p3 发动领域：拉入 p2、p3；p1 在 6f 场外
    expect(state.duel?.participants).toEqual(['p2', 'p3']);
    expect(state.duel?.order).toEqual(['p3', 'p2']); // 发动者 p3 先手
    pickDuelPositions(state, { p3: '1a', p2: '1b' });
    expect(getCurrentPlayer(state).id).toBe('p3');

    // p3 攻击 p2 所在 1b：被无敌挡下。
    must(state, { type: 'normalAttack', target: c('1b') });
    expect(p(state, 'p2').alive).toBe(true);
    expect(p(state, 'p2').invincibleTurns).toBe(4);
    expect(lastPublic(state)).toBe('玩家3 攻击 1b：命中，但 玩家2 处于无敌，未受伤。');
    expect(current(state)).toBe('p2');

    // p2 反击击杀 1a 的 p3：死斗结束，p2 是唯一存活者；其死斗回合结束使无敌 4→3。
    must(state, { type: 'normalAttack', target: c('1a') });
    expect(p(state, 'p3').alive).toBe(false);
    expect(p(state, 'p2').alive).toBe(true);
    expect(p(state, 'p2').invincibleTurns).toBe(3);
    expect(state.phase).toBe('normal');
    expect(state.duel).toBeNull();
    expect(pos(state, 'p2')).toBe('3c');
    expect(p(state, 'p2').inDuel).toBe(false);
    expect(p(state, 'p1').alive).toBe(true);
    // 击杀 p3 触发奖励：p2 回到主棋盘后先秘密学习/放弃并额外行动一次（不再重复扣死斗回合末的无敌计数）。
    expect(current(state)).toBe('p2');
    expect(state.pendingKillReward).toEqual({ playerId: 'p2' });
    must(state, { type: 'skipLearnSkill' });
    must(state, { type: 'le', to: c('3b') });
    // 额外行动结束后，主行动顺序中下一位存活者是场外的 p1。
    expect(current(state)).toBe('p1');
  });

  it('死斗开始时连续「了」计数重置：即使进入前已连续 2 次，在死斗中仍可重新使用「了」', () => {
    const state = started([
      { skillId: 'flashlight', at: '6f' }, // p1 场外
      { skillId: 'domain', at: '3c' }, // p2 发动者
      { skillId: 'bow', at: '3d' }, // p3
    ]);

    flashPass(state); // T1 p1
    must(state, { type: 'le', to: c('3b') }); // T2 p2 了 #1
    must(state, { type: 'le', to: c('3e') }); // T3 p3 了 #1
    flashPass(state); // T4 p1
    must(state, { type: 'le', to: c('3c') }); // T5 p2 了 #2
    expect(p(state, 'p2').consecutiveLeCount).toBe(2);
    must(state, { type: 'le', to: c('3d') }); // T6 p3 了 #2
    expect(p(state, 'p3').consecutiveLeCount).toBe(2);
    flashPass(state); // T7 p1
    expect(current(state)).toBe('p2');
    // 主棋盘上两人都已连续 2 次「了」，正常情况下下一回合不能再「了」。

    must(state, { type: 'domain' }, FIXED_RNG); // T8 p2 发动领域，拉入 p3（3d 距 3c 为 1）
    expect(state.duel?.participants).toEqual(['p2', 'p3']);
    expect(p(state, 'p2').consecutiveLeCount).toBe(0);
    expect(p(state, 'p3').consecutiveLeCount).toBe(0);

    pickDuelPositions(state, { p2: '1a', p3: '2b' });
    expect(getCurrentPlayer(state).id).toBe('p2');
    // 若未重置，这里会因连续 2 次「了」被拒绝；重置后可以合法「了」并重新计数为 1。
    must(state, { type: 'le', to: c('1b') });
    expect(p(state, 'p2').duelPosition).toEqual(c('1b'));
    expect(p(state, 'p2').consecutiveLeCount).toBe(1);
    expect(current(state)).toBe('p3');
  });

  it('死斗中无存活者时判平局（即使场外仍有存活玩家）', () => {
    const state = started([
      { skillId: 'domain', at: '3c' }, // p1
      { skillId: 'bow', at: '3d' }, // p2
      { skillId: 'flashlight', at: '6f' }, // p3 场外
    ]);
    must(state, { type: 'domain' }, FIXED_RNG);
    pickDuelPositions(state, { p1: '1a', p2: '2b' });

    // 构造「死斗中最后一名参与者自伤死亡」的结算场景：先让 p2 在死斗中死亡。
    p(state, 'p2').alive = false;
    p(state, 'p2').hp = 0;
    expect(current(state)).toBe('p1');

    // p1 攻击自己所在的空置格 1a：没有其他玩家 → p1 死亡；死斗中无存活者 → 平局。
    must(state, { type: 'normalAttack', target: c('1a') });
    expect(p(state, 'p1').alive).toBe(false);
    expect(p(state, 'p3').alive).toBe(true); // 场外玩家仍存活
    expect(state.phase).toBe('gameOver');
    expect(state.result).toBe('draw');
    expect(state.winnerIds).toEqual([]);
    expect(state.duel).toBeNull();
    expect(p(state, 'p1').inDuel).toBe(false);
    expect(p(state, 'p2').inDuel).toBe(false);
    expect(allPublicText(state)).toContain('死斗中无存活者');
    expect(lastPublic(state)).toBe('对局结束：死斗中无存活者，本局平局。');
  });

  it('死斗结束时若只剩一名存活者且场外无人：立即判该存活者获胜', () => {
    const state = started([
      { skillId: 'domain', at: '3c' },
      { skillId: 'bow', at: '3d' },
    ]);
    must(state, { type: 'domain' }, FIXED_RNG);
    pickDuelPositions(state, { p1: '1a', p2: '1b' });

    must(state, { type: 'normalAttack', target: c('1b') });
    expect(p(state, 'p2').alive).toBe(false);
    expect(p(state, 'p1').alive).toBe(true);
    expect(state.phase).toBe('gameOver');
    expect(state.result).toBe('winner');
    expect(state.winnerIds).toEqual(['p1']);
    expect(state.duel).toBeNull();
    expect(lastPublic(state)).toContain('对局结束：玩家1 是最后的存活者，获得胜利！');
  });
});
