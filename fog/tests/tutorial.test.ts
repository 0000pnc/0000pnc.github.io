import { describe, expect, it } from 'vitest';
import { SCHRODINGER_SKILL_POOL } from '../src/engine/schrodinger';
import { SKILL_ORDER, STAFF_SKILL_IDS } from '../src/engine/skillRules';
import type { GameMode, UiState } from '../src/ui/types';
import {
  TUTORIALS,
  applyTutorialCell,
  applyTutorialControl,
  createTutorialState,
  currentTutorialLesson,
  defaultTutorialBoardSize,
  getTutorialDef,
  renderTutorialView,
  tutorialAdvanceLesson,
  tutorialExpectedStep,
  tutorialPreviousLesson,
  tutorialRetryLesson,
  tutorialSelectLesson,
  tutorialSwitchMode,
  type TutorialLesson,
  type TutorialState,
} from '../src/ui/tutorial';
import { renderSetupView } from '../src/ui/views';

const MODES: GameMode[] = ['classic', 'schrodinger', 'staff'];
const COMMON_NORMAL_OPS = ['le', 'walkTwo', 'searchArea', 'inspectLine', 'normalAttack', 'shout'];

function lessonControlIds(lesson: TutorialLesson): Set<string> {
  return new Set(lesson.controls.map((control) => control.id));
}

function allControlIds(mode: GameMode): Set<string> {
  const ids = new Set<string>();
  for (const lesson of getTutorialDef(mode).lessons) {
    for (const control of lesson.controls) ids.add(control.id);
  }
  return ids;
}

function inBoardKey(key: string, size: number): boolean {
  const match = /^([1-9])([a-z])$/.exec(key.toLowerCase());
  if (!match) return false;
  const row = Number(match[1]);
  const col = match[2].charCodeAt(0) - 97;
  return row >= 1 && row <= size && col >= 0 && col < size;
}

function setupUi(mode: GameMode): UiState {
  return {
    screen: 'setup',
    setup: {
      mode,
      count: 2,
      boardSize: 6,
      difficulty: 'normal',
      debug: false,
      entries: [
        { name: '玩家1', skillId: 'bow', controller: 'human', schroSkillIds: ['bow', 'flashlight', 'sprint'] },
        { name: '玩家2', skillId: 'goldenBlade', controller: 'ai', schroSkillIds: ['curse', 'sprint', 'stealth'] },
        { name: '玩家3', skillId: 'domain', controller: 'human', schroSkillIds: ['bow', 'curse', 'sprint'] },
        { name: '玩家4', skillId: 'curse', controller: 'human', schroSkillIds: ['bow', 'curse', 'sprint'] },
        { name: '玩家5', skillId: 'sprint', controller: 'human', schroSkillIds: ['bow', 'curse', 'sprint'] },
        { name: '玩家6', skillId: 'stun', controller: 'human', schroSkillIds: ['bow', 'curse', 'sprint'] },
      ],
    },
    error: null,
  } as unknown as UiState;
}

describe('新手教程：三模式课程覆盖', () => {
  it('经典模式教程覆盖 6 种普通操作、全部 15 个技能、死亡结算与多人模式', () => {
    const def = getTutorialDef('classic');
    const controls = allControlIds('classic');
    for (const op of COMMON_NORMAL_OPS) expect(controls.has(op)).toBe(true);
    for (const skillId of SKILL_ORDER) expect(controls.has(skillId)).toBe(true);
    expect(def.lessons.some((lesson) => lesson.badge === '多人模式')).toBe(true);
    expect(def.lessons.some((lesson) => lesson.badge === '死亡结算')).toBe(true);
    expect(def.lessons.some((lesson) => lesson.title.includes('结算'))).toBe(true);
    expect(def.lessons.length).toBeGreaterThanOrEqual(23);
  });

  it('薛定谔模式教程覆盖 6 种普通操作、技能池全部 13 个技能、死亡结算与多人报告', () => {
    const def = getTutorialDef('schrodinger');
    const controls = allControlIds('schrodinger');
    for (const op of COMMON_NORMAL_OPS) expect(controls.has(op)).toBe(true);
    expect(SCHRODINGER_SKILL_POOL).toHaveLength(13);
    for (const skillId of SCHRODINGER_SKILL_POOL) expect(controls.has(skillId)).toBe(true);
    // 薛定谔模式没有领域与足力健
    expect(controls.has('domain')).toBe(false);
    expect(controls.has('footStrength')).toBe(false);
    expect(def.lessons.some((lesson) => lesson.badge === '多人模式')).toBe(true);
    expect(def.lessons.some((lesson) => lesson.badge === '死亡结算')).toBe(true);
    expect(def.lessons.some((lesson) => lesson.rule.includes('可能位置集合'))).toBe(true);
  });

  it('制杖模式教程覆盖全部普通操作、固定三技能、死亡结算与多人交接', () => {
    const def = getTutorialDef('staff');
    const controls = allControlIds('staff');
    for (const op of ['le', 'walkTwo', 'normalAttack']) expect(controls.has(op)).toBe(true);
    for (const skillId of STAFF_SKILL_IDS) expect(controls.has(skillId)).toBe(true);
    expect(STAFF_SKILL_IDS).toEqual(['curse', 'craftStaff', 'dismantleStaff']);
    expect(def.lessons.some((lesson) => lesson.badge === '多人模式')).toBe(true);
    expect(def.lessons.some((lesson) => lesson.badge === '死亡结算')).toBe(true);
    expect(def.lessons.every((lesson) => (lesson.boardSize ?? defaultTutorialBoardSize('staff')) === 3)).toBe(true);
  });

  it('每课步骤非空、引用的按钮与棋格都存在且棋盘坐标合法、都有演示结果', () => {
    for (const mode of MODES) {
      const def = getTutorialDef(mode);
      const ids = new Set<string>();
      for (const lesson of def.lessons) {
        expect(ids.has(lesson.id), `${mode} 重复课程 ${lesson.id}`).toBe(false);
        ids.add(lesson.id);
        const size = lesson.boardSize ?? defaultTutorialBoardSize(mode);
        expect(lesson.steps.length, `${lesson.id} 无操作步骤`).toBeGreaterThan(0);
        expect(lesson.title.length).toBeGreaterThan(2);
        expect(lesson.intro.length).toBeGreaterThan(8);
        expect(lesson.rule.length).toBeGreaterThan(8);
        expect(lesson.controls.length).toBeGreaterThan(0);
        expect(lesson.result.title.length).toBeGreaterThan(1);
        expect(lesson.result.text.length).toBeGreaterThan(8);
        const controlIds = lessonControlIds(lesson);
        for (const control of lesson.controls) {
          expect(control.label.length).toBeGreaterThan(0);
          expect(typeof control.disabled === 'boolean' || control.disabled === undefined).toBe(true);
        }
        for (const step of lesson.steps) {
          expect(Boolean(step.control) !== Boolean(step.cell), `${lesson.id} 步骤必须且只能指定按钮或棋格`).toBe(true);
          if (step.control) expect(controlIds.has(step.control), `${lesson.id} 引用了不存在的按钮 ${step.control}`).toBe(true);
          if (step.cell) expect(inBoardKey(step.cell, size), `${lesson.id} 棋格越界 ${step.cell}`).toBe(true);
        }
        for (const token of lesson.tokens) {
          expect(inBoardKey(token.coord, size), `${lesson.id} 棋子越界 ${token.coord}`).toBe(true);
        }
        const resultSize = lesson.result.boardSize ?? size;
        for (const token of lesson.result.tokens ?? []) {
          expect(inBoardKey(token.coord, resultSize), `${lesson.id} 结果棋子越界 ${token.coord}`).toBe(true);
        }
        for (const mark of lesson.marks ?? []) {
          expect(inBoardKey(mark.coord, size), `${lesson.id} 标记越界 ${mark.coord}`).toBe(true);
        }
        for (const mark of lesson.result.marks ?? []) {
          expect(inBoardKey(mark.coord, resultSize), `${lesson.id} 结果标记越界 ${mark.coord}`).toBe(true);
        }
      }
    }
  });
});

describe('新手教程：演示→亲手操作→完成流程', () => {
  it('演示阶段忽略点击；练习阶段错误点击给出提示，按正确步骤可完成每一课直到总结页', () => {
    for (const mode of MODES) {
      const def = getTutorialDef(mode);
      let state = createTutorialState(mode);
      expect(state.phase).toBe('demo');
      expect(state.lessonIndex).toBe(0);
      expect(state.completed).toEqual([]);
      let guard = 0;
      while (state.phase !== 'finished' && guard < 200) {
        guard += 1;
        const lesson = currentTutorialLesson(state);
        expect(state.phase).toBe('demo');
        const first = tutorialExpectedStep(state);
        expect(first).not.toBeNull();
        // 演示阶段点击按钮/棋盘格不会推进
        const demoControl = lesson.controls.find((control) => !control.disabled)?.id ?? '';
        expect(applyTutorialControl(state, demoControl)).toBe(state);
        expect(applyTutorialCell(state, '2b')).toBe(state);

        // 演示结束 → 轮到你操作
        state = { ...state, phase: 'practice', demoStepIndex: 0, stepIndex: 0, picks: [], feedback: null };
        // 错误棋格给出纠错提示
        const wrongCell = applyTutorialCell(state, '1a');
        expect(wrongCell).not.toBe(state);
        expect(wrongCell.feedback?.tone).toBe('error');
        expect(wrongCell.stepIndex).toBe(0);

        for (let i = 0; i < lesson.steps.length; i += 1) {
          const expected = tutorialExpectedStep(state);
          expect(expected).toEqual(lesson.steps[i]);
          const next = expected!.control
            ? applyTutorialControl(state, expected!.control)
            : applyTutorialCell(state, expected!.cell!);
          expect(next, `${lesson.id} 第 ${i + 1} 步点击后应推进`).not.toBe(state);
          state = next;
        }
        expect(state.phase).toBe('done');
        expect(state.completed).toContain(lesson.id);
        const doneHtml = renderTutorialView(state);
        expect(doneHtml).toContain('操作完成');
        expect(doneHtml).toContain(lesson.result.title);
        expect(doneHtml).toContain('重看演示并再做一遍');

        state = tutorialAdvanceLesson(state);
        if (state.phase !== 'finished') {
          expect(state.phase).toBe('demo');
          expect(state.stepIndex).toBe(0);
          expect(state.demoStepIndex).toBe(0);
        }
      }
      expect(state.phase).toBe('finished');
      expect(state.completed).toHaveLength(def.lessons.length);
      const finalHtml = renderTutorialView(state);
      expect(finalHtml).toContain('如有不理解之处，可以反复进行教程，或查看主界面的规则介绍。');
      expect(finalHtml).toContain('再学一遍');
      expect(finalHtml).toContain('查看规则介绍');
      expect(finalHtml).toContain('返回主界面');
    }
  }, 30000);

  it('重做本课、上一课、目录跳转与模式切换都会重置为演示阶段', () => {
    let state = createTutorialState('classic');
    state = tutorialSelectLesson(state, 3);
    expect(state.lessonIndex).toBe(3);
    expect(state.phase).toBe('demo');
    expect(state.completed).toEqual([]);
    // 模拟完成第 3 课
    const lesson = currentTutorialLesson(state);
    state = { ...state, phase: 'practice' };
    for (const step of lesson.steps) {
      state = step.control
        ? applyTutorialControl(state, step.control)
        : applyTutorialCell(state, step.cell!);
    }
    expect(state.phase).toBe('done');
    const retried = tutorialRetryLesson(state);
    expect(retried.phase).toBe('demo');
    expect(retried.stepIndex).toBe(0);
    expect(retried.picks).toEqual([]);
    expect(retried.completed).toContain(lesson.id);
    const prev = tutorialPreviousLesson(retried);
    expect(prev.lessonIndex).toBe(2);
    expect(prev.phase).toBe('demo');
    const switched = tutorialSwitchMode(prev, 'staff');
    expect(switched.mode).toBe('staff');
    expect(switched.lessonIndex).toBe(0);
    expect(switched.phase).toBe('demo');
    expect(switched.completed).toEqual([]);
    expect(tutorialSwitchMode(switched, 'staff')).toBe(switched);
    expect(tutorialSelectLesson(switched, 999)).toBe(switched);
    expect(tutorialPreviousLesson(createTutorialState('classic'))).toEqual(createTutorialState('classic'));
  });

  it('教程视图包含当前高亮、演示/练习提示、棋盘与操作按钮；完成页提供规则与重学入口', () => {
    const demo = createTutorialState('classic');
    const demoHtml = renderTutorialView(demo);
    expect(demoHtml).toContain('演示中');
    expect(demoHtml).toContain('is-tut-expected');
    expect(demoHtml).toContain('data-tut-control="handoff"');
    expect(demoHtml).toContain('data-tut-cell="2b"');
    expect(demoHtml).toContain('新手教程 · 经典模式');
    expect(demoHtml).toContain('教程目录');

    const practice: TutorialState = { ...demo, phase: 'practice' };
    const practiceHtml = renderTutorialView(practice);
    expect(practiceHtml).toContain('轮到你操作');
    expect(practiceHtml).toContain('点击「确认交接：我准备好了」');

    // 3 人局 / 制杖教程首课渲染
    const staffHtml = renderTutorialView(createTutorialState('staff'));
    expect(staffHtml).toContain('新手教程 · 制杖模式');
    expect(staffHtml).toContain('tut-board--3');

    // 跳到最后完成页
    const def = getTutorialDef('schrodinger');
    const finished: TutorialState = {
      ...createTutorialState('schrodinger'),
      phase: 'finished',
      lessonIndex: def.lessons.length - 1,
      completed: def.lessons.map((lesson) => lesson.id),
    };
    const finishedHtml = renderTutorialView(finished);
    expect(finishedHtml).toContain('恭喜完成「薛定谔模式」新手教程');
    expect(finishedHtml).toContain('data-tut-action="restart"');
    expect(finishedHtml).toContain('data-tut-action="rules"');
    expect(finishedHtml).toContain('data-tut-action="exit"');
    expect(finishedHtml).toContain('data-tut-mode="classic"');
  });

  it('移动、攻击、技能与信息行动在演示最后一步和操作结果中播放对应动画效果层', () => {
    const expectations: Array<[GameMode, string, string[]]> = [
      ['classic', 'classic-le', ['data-fx="le"', 'fx-trail--le']],
      ['classic', 'classic-walkTwo', ['data-fx="walkTwo"', 'fx-trail--walkTwo']],
      ['classic', 'classic-normalAttack', ['data-fx="normalAttack"', 'fx-hit-burst', 'fx-strike--normalAttack']],
      ['classic', 'classic-searchArea', ['data-fx="searchArea"', 'fx-scan', '搜区！']],
      ['classic', 'classic-inspectLine', ['data-fx="inspectLine"', 'fx-beam--target', 'fx-beam--actor', '查行列！']],
      ['classic', 'classic-shout', ['data-fx="shout"', 'fx-shout', '呐喊！']],
      ['classic', 'classic-flashlight', ['data-fx="flashlight"', 'fx-beam--row', '手电！']],
      ['classic', 'classic-heavyStrike', ['data-fx="heavyStrike"', 'fx-shockwave', 'fx-heavy-ray']],
      ['classic', 'classic-goldenBlade', ['data-fx="goldenBlade"', 'fx-gold-arc', 'fx-strike--goldenBlade']],
      ['classic', 'classic-bow', ['data-fx="bow"', 'fx-arrow', 'fx-arrow-hit']],
      ['classic', 'classic-curse', ['data-fx="curse"', 'fx-curse-cell', 'fx-strike--curse']],
      ['classic', 'classic-footStrength', ['data-fx="le"', 'fx-footprint', '足力健 · 2 格']],
      ['classic', 'classic-sprint', ['data-fx="sprint"', 'fx-trail--sprint', 'fx-ghost']],
      ['classic', 'classic-stun', ['data-fx="stun"', 'fx-stun-ring', 'fx-stun-orbit']],
      ['classic', 'classic-spikes', ['data-fx="spikes"', 'fx-spike-patch']],
      ['classic', 'classic-crush', ['data-fx="crush"', 'fx-crush-wave', 'fx-crush-impact']],
      ['classic', 'classic-finisher', ['data-fx="finisherAttack"', 'fx-double-slash', 'fx-hit-burst--finisher']],
      ['classic', 'classic-invincible', ['data-fx="invincible"', 'fx-shield', '无敌！']],
      ['classic', 'classic-domain', ['data-fx="domain"', 'fx-domain-zone', 'fx-domain-ripple', '领域展开！']],
      ['classic', 'classic-returnSpear', ['data-fx="walkTwo"', 'fx-spear', '回马枪！']],
      ['classic', 'classic-stealth', ['data-fx="flashlight"', 'fx-beam--row']],
      ['classic', 'classic-death', ['data-fx="normalAttack"', 'fx-hit-burst', 'fx-kill-flash']],
      ['classic', 'classic-multi', ['data-fx="pick"', 'fx-pick-ring']],
      ['schrodinger', 'schro-multi', ['data-fx="normalAttack"', 'fx-hit-burst']],
      ['schrodinger', 'schro-le', ['data-fx="le"', 'fx-trail--le']],
      ['schrodinger', 'schro-walkTwo', ['data-fx="walkTwo"', 'fx-trail--walkTwo']],
      ['schrodinger', 'schro-searchArea', ['data-fx="searchArea"', 'fx-scan', '搜区！']],
      ['schrodinger', 'schro-inspectLine', ['data-fx="inspectLine"', 'fx-beam--target', 'fx-beam--actor']],
      ['schrodinger', 'schro-shout', ['data-fx="shout"', 'fx-shout']],
      ['schrodinger', 'schro-flashlight', ['data-fx="flashlight"', 'fx-beam--row']],
      ['schrodinger', 'schro-heavyStrike', ['data-fx="heavyStrike"', 'fx-shockwave']],
      ['schrodinger', 'schro-crush', ['data-fx="crush"', 'fx-crush-wave']],
      ['schrodinger', 'schro-finisher', ['data-fx="finisherAttack"', 'fx-double-slash']],
      ['schrodinger', 'schro-spikes', ['data-fx="spikes"', 'fx-spike-patch']],
      ['schrodinger', 'schro-returnSpear', ['data-fx="walkTwo"', 'fx-spear']],
      ['schrodinger', 'schro-death', ['data-fx="normalAttack"', 'fx-kill-flash']],
      ['staff', 'staff-le', ['data-fx="le"', 'fx-trail--le']],
      ['staff', 'staff-walkTwo', ['data-fx="walkTwo"', 'fx-trail--walkTwo']],
      ['staff', 'staff-normalAttack', ['data-fx="normalAttack"', 'fx-hit-burst']],
      ['staff', 'staff-curse', ['data-fx="curse"', 'fx-curse-cell']],
      ['staff', 'staff-craftStaff', ['data-fx="craftStaff"', 'fx-scan', '制杖！']],
      ['staff', 'staff-dismantleStaff', ['data-fx="dismantleStaff"', 'fx-hit-burst', '拆杖！', 'fx-kill-flash']],
      ['staff', 'staff-death', ['data-fx="normalAttack"', 'fx-kill-flash']],
      ['staff', 'staff-multi', ['data-fx="pick"', 'fx-pick-ring']],
    ];
    for (const [mode, lessonId, tokens] of expectations) {
      const def = getTutorialDef(mode);
      const index = def.lessons.findIndex((lesson) => lesson.id === lessonId);
      expect(index, `${mode} 缺少课程 ${lessonId}`).toBeGreaterThanOrEqual(0);
      const lesson = def.lessons[index];
      const base = createTutorialState(mode);
      const demoLast: TutorialState = {
        ...base,
        lessonIndex: index,
        phase: 'demo',
        demoStepIndex: lesson.steps.length - 1,
      };
      const demoHtml = renderTutorialView(demoLast);
      for (const token of tokens) {
        expect(demoHtml, `${lessonId} 演示应包含 ${token}`).toContain(token);
      }
      // 演示尚未到最后一步 / 轮到你操作时不应提前播放动画
      const demoFirst: TutorialState = { ...base, lessonIndex: index, phase: 'demo', demoStepIndex: 0 };
      if (lesson.steps.length > 1) {
        expect(renderTutorialView(demoFirst)).not.toContain('class="board-fx-layer"');
      }
      const practice: TutorialState = { ...base, lessonIndex: index, phase: 'practice', stepIndex: 0 };
      expect(renderTutorialView(practice)).not.toContain('class="board-fx-layer"');
      // 操作完成后再次播放动画
      const done: TutorialState = {
        ...base,
        lessonIndex: index,
        phase: 'done',
        stepIndex: lesson.steps.length,
        completed: [lesson.id],
      };
      const doneHtml = renderTutorialView(done);
      for (const token of tokens) {
        // 领域完成后进入 2×2 死斗棋盘，播放死斗选位光环；其余课程保持同一动画
        if (lessonId === 'classic-domain' && token === 'data-fx="domain"') {
          expect(doneHtml).toContain('data-fx="duelPick"');
          continue;
        }
        if (lessonId === 'classic-domain' && (token === 'fx-domain-zone' || token === 'fx-domain-ripple' || token === '领域展开！')) {
          continue;
        }
        expect(doneHtml, `${lessonId} 操作完成后应包含 ${token}`).toContain(token);
      }
    }
  });

  it('搜区与查行列的扫描环和文字从「你」所在格发出，而不是从目标「甲」所在格发出', () => {
    const def = getTutorialDef('classic');
    // 两课中「你」都在 2b（25%, 25%），「甲」都在 4e（75%, 58.333...%）
    for (const [lessonId, label] of [
      ['classic-searchArea', '搜区！'],
      ['classic-inspectLine', '查行列！'],
    ] as const) {
      const index = def.lessons.findIndex((lesson) => lesson.id === lessonId);
      expect(index).toBeGreaterThanOrEqual(0);
      const lesson = def.lessons[index];
      const base = createTutorialState('classic');
      const states: TutorialState[] = [
        { ...base, lessonIndex: index, phase: 'demo', demoStepIndex: lesson.steps.length - 1 },
        {
          ...base,
          lessonIndex: index,
          phase: 'done',
          stepIndex: lesson.steps.length,
          completed: [lesson.id],
        },
      ];
      for (const state of states) {
        const html = renderTutorialView(state);
        expect(html).toMatch(new RegExp(`class="fx-scan" style="left:25%;top:25%;"`));
        expect(html).toMatch(
          new RegExp(
            `class="fx-floating-label fx-floating-label--info" style="left:25%;top:25%;">${label}`,
          ),
        );
        // 不应在目标「甲」（4e）的位置生成扫描环或文字
        expect(html).not.toMatch(/class="fx-scan" style="left:75%;top:58\.333/);
        expect(html).not.toMatch(
          new RegExp(
            `class="fx-floating-label fx-floating-label--info" style="left:75%;top:58\\.333[^"]*">${label}`,
          ),
        );
      }
    }
  });

  it('课程总数与三种模式数据完整（正确定义）', () => {
    expect(TUTORIALS.classic.lessons.length).toBe(23);
    expect(TUTORIALS.schrodinger.lessons.length).toBe(21);
    expect(TUTORIALS.staff.lessons.length).toBe(8);
    for (const mode of MODES) {
      const def = getTutorialDef(mode);
      expect(def.mode).toBe(mode);
      expect(def.lessons.length).toBeGreaterThan(0);
      expect(new Set(def.lessons.map((lesson) => lesson.id)).size).toBe(def.lessons.length);
    }
  });
});

describe('主界面新手教程入口', () => {
  it('原「雾中藏子」图案美术替换为可点击的新手教程入口，并随当前模式显示对应教学文案', () => {
    for (const mode of MODES) {
      const html = renderSetupView(setupUi(mode));
      expect(html).toContain('data-action="open-tutorial"');
      expect(html).toContain('hero-visual--tutorial');
      expect(html).toContain('新手教程');
      expect(html).not.toContain('雾中藏子，其他人的位置对你都是未知格');
      const label = mode === 'classic' ? '经典' : mode === 'schrodinger' ? '薛定谔' : '制杖';
      expect(html).toContain(`点击进入${label}模式互动教学`);
      expect(html).toContain('先看演示，再亲手操作一遍');
      expect(html).toContain('含普通操作 · 全部技能 · 死亡结算 · 多人模式');
    }
  });
});
