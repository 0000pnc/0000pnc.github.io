import { describe, expect, it } from 'vitest';
import { SKILL_ORDER } from '../src/engine/skillRules';
import { renderSkillGuideModal } from '../src/ui/skillGuide';
import { renderRulesModal } from '../src/ui/views';

describe('规则手札 · 技能详细展示页', () => {
  it('规则主页的 15 个技能卡片都可点击进入详情与动态演示', () => {
    const html = renderRulesModal(null);
    const buttons = html.match(/data-action="open-skill-detail"/g) ?? [];
    expect(buttons).toHaveLength(15);
    for (const id of SKILL_ORDER) {
      expect(html).toContain(`data-skill="${id}"`);
      expect(html).toContain(`data-focus-key="rules-skill-${id}"`);
    }
    expect(html).toContain('点击任意技能卡片');
    expect(html).toContain('动态演示');
  });

  it('每个技能详情页都有案例、要点、动态演示三步以上与返回/切换入口', () => {
    for (const id of SKILL_ORDER) {
      const html = renderSkillGuideModal(id);
      expect(html).toContain('rules-modal--skill');
      expect(html).toContain('skill-demo-runner demo-run');
      expect(html).toContain('data-action="rules-demo-replay"');
      expect(html).toContain('data-action="rules-skill-back"');
      expect(html).toContain('data-action="rules-skill-prev"');
      expect(html).toContain('data-action="rules-skill-next"');
      expect(html).toContain('skill-case-text');
      expect(html).toContain('使用要点');
      expect(html).toContain('demo-step');
      expect(html).toContain('data-action="close-rules"');
      const stepCount = (html.match(/class="demo-step"/g) ?? []).length;
      expect(stepCount).toBeGreaterThanOrEqual(3);
    }
  });

  it('领域详情页包含主棋盘 3×3 与 2×2 死斗双棋盘演示', () => {
    const html = renderSkillGuideModal('domain');
    expect(html).toContain('demo-domain-stage');
    expect(html).toContain('demo-duel-board');
    expect(html).toContain('demo-board');
    expect(html).toContain('2×2 死斗');
  });
});
