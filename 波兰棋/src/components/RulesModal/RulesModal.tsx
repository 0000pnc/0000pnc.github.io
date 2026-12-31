import { useState } from 'react';
import { getDefinitionsForFaction } from '../../game/pieces/definitions';
import { RULINGS } from '../../game/uiData';
import Modal from '../Modal/Modal';
import Countryball from '../Piece/Countryball';

type TabId = 'quick' | 'pieces' | 'special';

interface RulesModalProps {
  onClose: () => void;
}

const ROLE_LABEL: Record<string, string> = {
  king: '王棋',
  standard: '基础棋子',
  fused: '合成棋',
  transformed: '变身棋',
};

export default function RulesModal({ onClose }: RulesModalProps) {
  const [tab, setTab] = useState<TabId>('quick');
  const pieces = getDefinitionsForFaction('blue');

  const tabs: { id: TabId; label: string }[] = [
    { id: 'quick', label: '快速上手' },
    { id: 'pieces', label: '棋子图鉴' },
    { id: 'special', label: '特殊规则与裁定' },
  ];

  return (
    <Modal titleId="rules-modal-title" onClose={onClose} className="modal-card--wide">
      <header className="modal-head">
        <div>
          <p className="eyebrow">波兰棋 · 规则手册</p>
          <h2 id="rules-modal-title">三分钟看懂波兰棋</h2>
        </div>
        <button type="button" className="modal-close" onClick={onClose} aria-label="关闭规则手册">
          ×
        </button>
      </header>

      <div className="rules-tabs" role="tablist" aria-label="规则手册章节">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`rules-tab-${item.id}`}
            aria-selected={tab === item.id}
            aria-controls={`rules-panel-${item.id}`}
            className={`rules-tab ${tab === item.id ? 'is-active' : ''}`}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div
        className="rules-body"
        role="tabpanel"
        id={`rules-panel-${tab}`}
        aria-labelledby={`rules-tab-${tab}`}
        tabIndex={0}
      >
        {tab === 'quick' ? (
          <div className="guide">
            <div className="guide-hero">
              <span className="guide-hero__tag">一句话规则</span>
              <p>
                双方轮流行动，每次只动一枚己方棋子；
                <strong>吃掉对方的王棋就赢</strong>。
              </p>
            </div>

            <section className="guide-section">
              <h3>
                <span className="guide-step-no">1</span>
                每回合做什么？
              </h3>
              <div className="guide-steps">
                <div className="guide-card">
                  <b>① 选棋子</b>
                  <p>点击棋盘上己方的一枚棋子；同格有德国和奥地利时，再次点击格子可切换。</p>
                </div>
                <div className="guide-card">
                  <b>② 选操作</b>
                  <p>绿色圆点＝可走空格；红色边框＝可吃子；黄色数字＝同一格有多种操作方式，点击后选择。</p>
                </div>
                <div className="guide-card">
                  <b>③ 自动结算</b>
                  <p>走子、吃子、合成、变身和被动自动完成，然后轮到对方。</p>
                </div>
              </div>
            </section>

            <section className="guide-section">
              <h3>
                <span className="guide-step-no">2</span>
                三个走法关键词
              </h3>
              <div className="guide-cards-3">
                <div className="guide-card">
                  <b>推</b>
                  <p>沿方向走；路径上不能有棋子挡住，吃子只发生在落点。</p>
                </div>
                <div className="guide-card">
                  <b>跳</b>
                  <p>直接到指定格；中间的棋子可以越过，落点可以吃子。</p>
                </div>
                <div className="guide-card">
                  <b>不能吃 / 仅吃子</b>
                  <p>“不能吃子”只能走空格；“仅吃子”只能吃敌人，不能走空格。</p>
                </div>
              </div>
            </section>

            <section className="guide-section">
              <h3>
                <span className="guide-step-no">3</span>
                一回合的结算顺序
              </h3>
              <ol className="guide-flow">
                <li>移动 / 技能</li>
                <li>合成 / 变身</li>
                <li>被动检查</li>
                <li>判定胜负</li>
                <li>轮到对方</li>
              </ol>
            </section>

            <section className="guide-section">
              <h3>
                <span className="guide-step-no">4</span>
                怎么算赢？
              </h3>
              <ul className="guide-bullets">
                <li>
                  <b>对方王棋死亡：</b>被吃掉、被技能吃掉、被被动直接消灭都算。
                </li>
                <li>
                  <b>平局：</b>双方王棋同时死亡，或轮到的一方没有任何合法操作。
                </li>
                <li>
                  <b>认输：</b>点击顶栏“认输”，对方直接获胜。
                </li>
                <li>
                  <b>送将合法：</b>允许把王棋走到危险位置，只有王棋真的死亡才会结束对局。
                </li>
              </ul>
            </section>

            <section className="guide-section guide-section--note">
              <h3>
                <span className="guide-step-no">i</span>
                关于黄方与倒置棋子
              </h3>
              <p>
                当前蓝色阵营规则完整；黄色阵营是“测试镜像”，使用同一套棋子蓝图但定义为
                <code>yellow:*</code>。黄方席位的棋子位于棋盘上侧，并
                <strong>倒着摆放</strong>
                ，方便区分双方；同阵营测试模式下，棋子底座光环（蓝 / 黄）也会区分归属。
              </p>
            </section>
          </div>
        ) : null}

        {tab === 'pieces' ? (
          <div className="rule-pieces">
            <p className="rules-lead">
              蓝方 12 种棋子。每张卡片先给一句话简介，再列出最常用的要点；更细的边界情况在“特殊规则与裁定”里。
            </p>
            <div className="rule-piece-grid">
              {pieces.map((definition) => (
                <article key={definition.id} className="rule-piece-card">
                  <div className="rule-piece-card__head">
                    <span
                      className="rule-piece-glyph"
                      data-faction={definition.faction}
                      data-country={definition.country}
                      aria-hidden="true"
                    >
                      <Countryball
                        country={definition.country}
                        isKing={definition.isKing}
                        role={definition.role}
                        showLabel={false}
                      />
                    </span>
                    <div>
                      <h3>{definition.name}</h3>
                      <span className="role-tag">{ROLE_LABEL[definition.role]}</span>
                    </div>
                  </div>
                  <p>{definition.summary}</p>
                  <ul className="detail-list rule-detail-list">
                    {definition.details.map((line, index) => (
                      <li key={index}>{line}</li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
          </div>
        ) : null}

        {tab === 'special' ? (
          <div className="rule-rulings">
            <p className="rules-lead">
              每条规则都按“结论 → 要点 → 例子”排列。加粗的结论先看，感兴趣再看下面的要点和例子。
            </p>
            {RULINGS.map((ruling) => (
              <article key={ruling.id} className="ruling-card">
                <div className="ruling-card__head">
                  <span className="ruling-chapter">{ruling.chapter}</span>
                  <h3>{ruling.title}</h3>
                </div>
                <p className="ruling-question">{ruling.question}</p>
                <p className="rule-answer">
                  <span>结论</span>
                  {ruling.quickAnswer}
                </p>
                <ul className="rule-points">
                  {ruling.points.map((point, index) => (
                    <li key={index}>{point}</li>
                  ))}
                </ul>
                {ruling.example ? <p className="rule-example">{ruling.example}</p> : null}
              </article>
            ))}
          </div>
        ) : null}
      </div>

      <footer className="modal-foot modal-foot--between">
        <span className="modal-foot__note">规则书 v0.1 · 实现裁定 v0.3 · 完整文字版见 RULES.md</span>
        <button type="button" className="btn btn--primary" onClick={onClose}>
          知道了
        </button>
      </footer>
    </Modal>
  );
}
