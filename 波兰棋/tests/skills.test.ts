import { describe, expect, it } from 'vitest';
import { parsePosition } from '../src/game/core/coordinates';
import { applyAction } from '../src/game/engine/engine';
import {
  addPiece,
  applyOptionOrThrow,
  blankState,
  eventTypes,
  giveTurn,
  optionsAt,
  requireOption,
} from './helpers';
import { getLegalActions } from '../src/game/engine/engine';

function addStandardKings(state: ReturnType<typeof blankState>): {
  blueKing: ReturnType<typeof addPiece>;
  yellowKing: ReturnType<typeof addPiece>;
} {
  return {
    blueKing: addPiece(state, 'blue', 'usa', parsePosition('9a')),
    yellowKing: addPiece(state, 'yellow', 'usa', parsePosition('0h')),
  };
}

describe('法国主动技能：英国传送', () => {
  it('将英国传送到法国周围一圈，法国留在原地，技能占用当前回合', () => {
    const state = blankState();
    addStandardKings(state);
    const france = addPiece(state, 'blue', 'france', parsePosition('4d'));
    const uk = addPiece(state, 'blue', 'uk', parsePosition('1a'));
    addPiece(state, 'blue', 'ireland', parsePosition('8h'));

    const option = requireOption(state, france.id, '4e', (item) => item.title === '英国传送');
    expect(option.kind).toBe('active_skill');
    expect(option.tags).toContain('不可吃子');
    expect(option.captures).toEqual([]);

    const after = applyOptionOrThrow(state, option);
    expect(after.pieces[uk.id].position).toEqual(parsePosition('4e'));
    expect(after.pieces[france.id].position).toEqual(parsePosition('4d'));
    expect(after.currentPlayer).toBe('yellow');
    expect(after.turn).toBe(2);
    expect(after.history).toHaveLength(1);
    expect(after.history[0].action).toMatchObject({
      type: 'ACTIVE_SKILL',
      pieceId: france.id,
      skillId: 'teleport_uk',
    });
    expect(after.events[0]).toMatchObject({
      type: 'PieceMoved',
      pieceId: uk.id,
      actorPieceId: france.id,
      via: 'active_skill',
    });
  });

  it('英国传送不能吃子，也不能落到其他友方棋子所在格；不能原地传送', () => {
    const state = blankState();
    addStandardKings(state);
    const france = addPiece(state, 'blue', 'france', parsePosition('4d'));
    addPiece(state, 'blue', 'uk', parsePosition('4e')); // 英国已经位于 4e
    addPiece(state, 'yellow', 'hungary', parsePosition('3e'));
    addPiece(state, 'blue', 'portugal', parsePosition('3d'));

    expect(optionsAt(state, france.id, '3e')).toHaveLength(0); // 敌方占位：不能吃子
    expect(optionsAt(state, france.id, '3d')).toHaveLength(0); // 非爱尔兰友方：不能重叠
    expect(
      optionsAt(state, france.id, '4e').some((item) => item.title === '英国传送'),
    ).toBe(false); // 原地传送不作为合法操作
    // 其它空格仍可传送
    expect(
      optionsAt(state, france.id, '5e').some((item) => item.title === '英国传送'),
    ).toBe(true);
  });

  it('英国被传送到爱尔兰所在格时立即合成为大英帝国，并由新棋子继承落点', () => {
    const state = blankState();
    addStandardKings(state);
    const france = addPiece(state, 'blue', 'france', parsePosition('4d'));
    const uk = addPiece(state, 'blue', 'uk', parsePosition('1a'));
    const ireland = addPiece(state, 'blue', 'ireland', parsePosition('4e'));

    const option = requireOption(state, france.id, '4e', (item) => item.title === '英国传送');
    const after = applyOptionOrThrow(state, option);

    const empire = Object.values(after.pieces).find(
      (piece) => piece.owner === 'blue' && piece.alive && piece.definitionId === 'blue:british_empire',
    );
    expect(empire).toBeDefined();
    expect(empire?.position).toEqual(parsePosition('4e'));
    expect(after.pieces[uk.id].alive).toBe(false);
    expect(after.pieces[uk.id].deathReason).toBe('fused');
    expect(after.pieces[ireland.id].alive).toBe(false);
    expect(after.pieces[ireland.id].deathReason).toBe('fused');
    expect(eventTypes(after.events)).toEqual(['PieceMoved', 'FusionOccurred']);
    expect(after.events[1]).toMatchObject({
      type: 'FusionOccurred',
      at: parsePosition('4e'),
      owner: 'blue',
    });

    // 英国已不在棋盘上：蓝方下一回合法国的英国传送不可用，但大英帝国传送可用。
    giveTurn(after, 'blue');
    const blueFranceOptions = getLegalActions(after, france.id);
    expect(blueFranceOptions.some((item) => item.title === '英国传送')).toBe(false);
    expect(
      blueFranceOptions.some(
        (item) => item.title === '大英帝国传送' && item.targetNotation === '3d',
      ),
    ).toBe(true);
  });

  it('英国或大英帝国不存在 / 已死亡时，对应技能没有合法目标', () => {
    const state = blankState();
    addStandardKings(state);
    const france = addPiece(state, 'blue', 'france', parsePosition('4d'));
    // 没有英国、没有大英帝国
    const options = getLegalActions(state, france.id);
    expect(options.some((item) => item.kind === 'active_skill')).toBe(false);

    // 英国死亡实例（非存活）也不会被技能找到
    addPiece(state, 'blue', 'uk', parsePosition('1a'), { alive: false });
    expect(getLegalActions(state, france.id).some((item) => item.kind === 'active_skill')).toBe(false);
  });

  it('法国发动技能生成的形状不合法（目标不在周围一圈 / 目标越界）时会被引擎拒绝', () => {
    const state = blankState();
    addStandardKings(state);
    const france = addPiece(state, 'blue', 'france', parsePosition('4d'));
    addPiece(state, 'blue', 'uk', parsePosition('1a'));

    const tooFar = applyAction(state, {
      type: 'ACTIVE_SKILL',
      pieceId: france.id,
      skillId: 'teleport_uk',
      target: parsePosition('9h'),
    });
    expect(tooFar.ok).toBe(false);
    expect(tooFar.state).toBe(state);

    const outOfBounds = applyAction(state, {
      type: 'ACTIVE_SKILL',
      pieceId: france.id,
      skillId: 'teleport_uk',
      target: { x: 9, y: 9 },
    });
    expect(outOfBounds.ok).toBe(false);

    const wrongOwner = applyAction(state, {
      type: 'MOVE',
      pieceId: 'yellow-usa-1',
      moveId: 'usa_ring_push',
      target: parsePosition('8h'),
    });
    expect(wrongOwner.ok).toBe(false);
  });
});

describe('法国主动技能：大英帝国传送', () => {
  it('大英帝国传送视为技能吃，可一次吃掉落点全部敌方棋子，但不得落入友方占位格', () => {
    const state = blankState();
    addStandardKings(state);
    const france = addPiece(state, 'blue', 'france', parsePosition('4d'));
    const empire = addPiece(state, 'blue', 'british_empire', parsePosition('0a'));
    const enemyGermany = addPiece(state, 'yellow', 'germany', parsePosition('4e'));
    const enemyAustria = addPiece(state, 'yellow', 'austria', parsePosition('4e'));
    addPiece(state, 'blue', 'portugal', parsePosition('3d')); // 友方占位，阻挡 3d

    const option = requireOption(state, france.id, '4e', (item) => item.title === '大英帝国传送');
    expect(option.tags).toContain('技能吃');
    expect(new Set(option.captures)).toEqual(new Set([enemyGermany.id, enemyAustria.id]));
    expect(optionsAt(state, france.id, '3d')).toHaveLength(0);

    const after = applyOptionOrThrow(state, option);
    expect(after.pieces[empire.id].position).toEqual(parsePosition('4e'));
    expect(after.pieces[france.id].position).toEqual(parsePosition('4d'));
    expect(after.pieces[enemyGermany.id].alive).toBe(false);
    expect(after.pieces[enemyAustria.id].alive).toBe(false);
    expect(after.pieces[enemyGermany.id].deathReason).toBe('capture');

    const captured = after.events.filter((event) => event.type === 'PieceCaptured');
    expect(captured).toHaveLength(2);
    for (const event of captured) {
      expect(event).toMatchObject({
        type: 'PieceCaptured',
        byPieceId: empire.id,
        byOwner: 'blue',
        cause: 'active_skill',
        at: parsePosition('4e'),
      });
    }
    expect(after.currentPlayer).toBe('yellow');
  });

  it('大英帝国传送吃掉对方王棋时，连锁结算结束后判其所有者获胜', () => {
    const state = blankState();
    const blueKing = addPiece(state, 'blue', 'usa', parsePosition('9a'));
    const yellowKing = addPiece(state, 'yellow', 'usa', parsePosition('4e'));
    const france = addPiece(state, 'blue', 'france', parsePosition('4d'));
    const empire = addPiece(state, 'blue', 'british_empire', parsePosition('0a'));

    const option = requireOption(state, france.id, '4e', (item) => item.title === '大英帝国传送');
    expect(option.captures).toEqual([yellowKing.id]);
    const after = applyOptionOrThrow(state, option);

    expect(after.pieces[yellowKing.id].alive).toBe(false);
    expect(after.pieces[blueKing.id].alive).toBe(true);
    expect(after.pieces[empire.id].position).toEqual(parsePosition('4e'));
    expect(after.status).toEqual({ phase: 'finished', winner: 'blue', reason: 'kings_lost' });
    expect(after.events.at(-1)).toEqual({
      type: 'GameEnded',
      winner: 'blue',
      reason: 'kings_lost',
    });
    // 最后一步仍属于蓝方，回合数不增加
    expect(after.currentPlayer).toBe('blue');
    expect(after.turn).toBe(1);
    expect(after.history).toHaveLength(1);
    expect(after.history[0].summary).toContain('大英帝国传送');

    // 对局结束后不能再执行任何操作
    const rejected = applyAction(after, option.action);
    expect(rejected.ok).toBe(false);
  });
});

describe('法国技能与第三帝国被动连锁', () => {
  function trScenario() {
    const state = blankState();
    addPiece(state, 'blue', 'usa', parsePosition('9a'));
    addPiece(state, 'yellow', 'usa', parsePosition('0h'));
    const france = addPiece(state, 'blue', 'france', parsePosition('4d'));
    const uk = addPiece(state, 'blue', 'uk', parsePosition('1a'));
    addPiece(state, 'blue', 'ireland', parsePosition('8h'));
    const thirdReich = addPiece(state, 'yellow', 'third_reich', parsePosition('4h'));
    return { state, france, uk, thirdReich };
  }

  it('法国传送英国后，英国的新落点进入第三帝国同线 → 英国直接死亡（不是被吃）', () => {
    const { state, france, uk, thirdReich } = trScenario();
    const option = requireOption(state, france.id, '4e', (item) => item.title === '英国传送');
    const after = applyOptionOrThrow(state, option);

    expect(after.pieces[uk.id].alive).toBe(false);
    expect(after.pieces[uk.id].deathReason).toBe('passive_direct');
    expect(after.pieces[france.id].alive).toBe(true); // 法国没有移动，不被检查
    expect(after.status.phase).toBe('playing');
    expect(after.currentPlayer).toBe('yellow');
    expect(eventTypes(after.events)).toEqual([
      'PieceMoved',
      'PassiveTriggered',
      'PieceDied',
    ]);

    const triggered = after.events[1];
    expect(triggered).toMatchObject({
      type: 'PassiveTriggered',
      pieceId: thirdReich.id,
      owner: 'yellow',
      targetPieceId: uk.id,
    });
    const died = after.events[2];
    expect(died).toMatchObject({
      type: 'PieceDied',
      pieceId: uk.id,
      owner: 'blue',
      cause: 'passive_direct',
      sourcePieceId: thirdReich.id,
      at: parsePosition('4e'),
    });
    expect(after.events.some((event) => event.type === 'PieceCaptured')).toBe(false);

    const record = after.history[0];
    expect(record.events.some((event) => event.type === 'PieceDied' && event.cause === 'passive_direct')).toBe(true);
  });

  it('英国被传送到爱尔兰格合成为大英帝国后，大英帝国继承落点并可能被同线直接消灭', () => {
    const state = blankState();
    addPiece(state, 'blue', 'usa', parsePosition('9a'));
    addPiece(state, 'yellow', 'usa', parsePosition('8a'));
    const france = addPiece(state, 'blue', 'france', parsePosition('4d'));
    const uk = addPiece(state, 'blue', 'uk', parsePosition('1a'));
    const ireland = addPiece(state, 'blue', 'ireland', parsePosition('4e'));
    const thirdReich = addPiece(state, 'yellow', 'third_reich', parsePosition('4h'));

    const option = requireOption(state, france.id, '4e', (item) => item.title === '英国传送');
    const after = applyOptionOrThrow(state, option);
    const empire = Object.values(after.pieces).find(
      (piece) => piece.definitionId === 'blue:british_empire',
    );
    expect(empire).toBeDefined();
    expect(after.pieces[empire!.id].alive).toBe(false);
    expect(after.pieces[empire!.id].deathReason).toBe('passive_direct');
    expect(after.pieces[empire!.id].position).toEqual(parsePosition('4e'));
    expect(after.pieces[uk.id].alive).toBe(false);
    expect(after.pieces[uk.id].deathReason).toBe('fused');
    expect(after.pieces[ireland.id].alive).toBe(false);
    expect(eventTypes(after.events)).toEqual([
      'PieceMoved',
      'FusionOccurred',
      'PassiveTriggered',
      'PieceDied',
    ]);
    const died = after.events[3];
    expect(died).toMatchObject({
      type: 'PieceDied',
      pieceId: empire!.id,
      cause: 'passive_direct',
      sourcePieceId: thirdReich.id,
    });
    expect(after.events.some((event) => event.type === 'PieceCaptured')).toBe(false);
  });
});
