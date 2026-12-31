import { useState, type CSSProperties } from 'react';
import type { CountryId, FactionId, PlayerId } from '../game/core/types';
import { getDefinitionsForFaction } from '../game/pieces/definitions';
import { FACTIONS, FACTION_ORDER, getFaction } from '../game/pieces/factions';
import { MECHANIC_HIGHLIGHTS, RULINGS } from '../game/uiData';
import type { GameRouteConfig } from '../App';
import CountryballBackdrop from '../components/Background/CountryballBackdrop';
import Countryball from '../components/Piece/Countryball';

interface HomePageProps {
  onStart: (config: GameRouteConfig) => void;
}

const ROLE_LABEL: Record<string, string> = {
  king: '王棋',
  standard: '基础',
  fused: '合成',
  transformed: '变身',
};

interface HeroCell {
  country: CountryId;
  tone: 'blue' | 'gold';
}

// 6×6 装饰棋盘（从上方第 1 行到下方第 6 行）：金黄与蓝色波兰球隔空对峙，仅用于首页视觉。
const HERO_CELLS: Array<HeroCell | null> = [
  { country: 'uk', tone: 'gold' },
  { country: 'france', tone: 'gold' },
  { country: 'portugal', tone: 'gold' },
  { country: 'usa', tone: 'gold' },
  { country: 'spain', tone: 'gold' },
  { country: 'italy', tone: 'gold' },
  { country: 'austria', tone: 'gold' },
  { country: 'austria', tone: 'gold' },
  { country: 'hungary', tone: 'gold' },
  { country: 'hungary', tone: 'gold' },
  { country: 'germany', tone: 'gold' },
  { country: 'ireland', tone: 'gold' },
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  null,
  { country: 'austria', tone: 'blue' },
  { country: 'austria', tone: 'blue' },
  { country: 'hungary', tone: 'blue' },
  { country: 'hungary', tone: 'blue' },
  { country: 'germany', tone: 'blue' },
  { country: 'ireland', tone: 'blue' },
  { country: 'uk', tone: 'blue' },
  { country: 'france', tone: 'blue' },
  { country: 'portugal', tone: 'blue' },
  { country: 'usa', tone: 'blue' },
  { country: 'spain', tone: 'blue' },
  { country: 'italy', tone: 'blue' },
];

function ruleStatusLabel(factionId: FactionId): string {
  const status = getFaction(factionId).ruleStatus;
  if (status === 'complete') return '完整规则';
  if (status === 'test') return '测试可用';
  return '规则待补';
}

function scrollToId(id: string): void {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

export default function HomePage({ onStart }: HomePageProps) {
  const [blueFaction, setBlueFaction] = useState<FactionId>('blue');
  const [yellowFaction, setYellowFaction] = useState<FactionId>('yellow');
  const [activeSeat, setActiveSeat] = useState<PlayerId>('blue');
  const [allowSameFaction, setAllowSameFaction] = useState(false);

  const blue = getFaction(blueFaction);
  const yellow = getFaction(yellowFaction);
  const sameBlocked = blueFaction === yellowFaction && !allowSameFaction;
  const canStart = !sameBlocked;
  const blueRoster = getDefinitionsForFaction('blue');
  const testSeatLabels: string[] = [];
  if (blueFaction === 'yellow') testSeatLabels.push('蓝方席位');
  if (yellowFaction === 'yellow') testSeatLabels.push('黄方席位');
  const isMirrorMatch = blueFaction === yellowFaction && allowSameFaction;

  function assignFaction(factionId: FactionId): void {
    if (!getFaction(factionId).playable) return;
    if (activeSeat === 'blue') setBlueFaction(factionId);
    else setYellowFaction(factionId);
  }

  function resetDefault(): void {
    setBlueFaction('blue');
    setYellowFaction('yellow');
    setAllowSameFaction(false);
    setActiveSeat('blue');
  }

  function start(): void {
    if (!canStart) return;
    onStart({ blueFaction, yellowFaction, allowSameFaction });
  }

  return (
    <div className="home-shell">
      <CountryballBackdrop variant="home" />

      <header className="home-nav">
        <a className="home-brand" href="../index.html" aria-label="返回江南桌游制造局合集">
          <span className="home-brand__sigil" aria-hidden="true">
            <Countryball country="poland" showLabel={false} />
          </span>
          <span>
            <span className="home-brand__eyebrow">江南桌游制造局 · 作品 02</span>
            <span className="home-brand__name">波兰棋</span>
          </span>
        </a>
        <nav className="home-nav__links" aria-label="页面导航">
          <button type="button" className="nav-link" onClick={() => scrollToId('setup')}>
            对局设置
          </button>
          <button type="button" className="nav-link" onClick={() => scrollToId('roster')}>
            蓝方阵容
          </button>
          <button type="button" className="nav-link" onClick={() => scrollToId('rulings')}>
            规则裁定
          </button>
          <a className="nav-link nav-link--out" href="../index.html">
            返回合集 <span aria-hidden="true">↗</span>
          </a>
        </nav>
      </header>

      <main>
        <section className="home-hero" aria-labelledby="home-title">
          <div className="home-hero__copy">
            <p className="home-kicker">
              <span className="home-kicker__line" aria-hidden="true" />
              POLISH CHESS · 九阵营 × 波兰球
            </p>
            <h1 id="home-title" className="home-title">
              波兰棋
              <span className="home-title__sub">九色阵营，一盘棋。</span>
            </h1>
            <p className="home-lead">
              不是只为一对颜色写死的临时棋盘，而是从第一天就按
              <strong> 棋子定义 — 棋子实例 — 标准操作 — 事件结算 </strong>
              搭建的网页棋类游戏。推、跳、重叠、技能连锁、合成与变身，全部由独立规则引擎裁决。
            </p>
            <div className="home-hero__actions">
              <button type="button" className="btn btn--primary btn--large" onClick={() => scrollToId('setup')}>
                布置对局
                <span aria-hidden="true">→</span>
              </button>
              <button type="button" className="btn btn--ghost btn--large" onClick={() => scrollToId('rulings')}>
                查看第 13 章裁定
              </button>
            </div>
            <div className="home-hero__chips" aria-label="项目特性">
              <span>本地双人对弈</span>
              <span>12 种蓝方棋子</span>
              <span>主动 / 被动技能</span>
              <span>波兰球主题美术</span>
              <span>离线可玩</span>
            </div>
          </div>

          <div className="home-hero__visual" aria-hidden="true">
            <div className="hero-board-wrap">
              <div className="hero-board-caption hero-board-caption--top">
                <span className="seat-dot seat-dot--yellow" />
                黄方席位 · 上侧
              </div>
              <div className="hero-board">
                {HERO_CELLS.map((cell, index) => (
                  <span
                    key={index}
                    className={`hero-cell ${(Math.floor(index / 6) + (index % 6)) % 2 === 0 ? 'hero-cell--light' : 'hero-cell--dark'}`}
                  >
                    {cell ? (
                      <span className={`hero-token hero-token--${cell.tone}`}>
                        <Countryball country={cell.country} showLabel={false} />
                      </span>
                    ) : null}
                  </span>
                ))}
              </div>
              <div className="hero-board-caption hero-board-caption--bottom">
                <span className="seat-dot seat-dot--blue" />
                蓝方席位 · 下侧
                <span className="hero-board-caption__coord">8 × 10 · 0a — 9h</span>
              </div>
            </div>

            <div className="hero-float hero-float--a">
              <span className="hero-float__label">事件队列</span>
              <span className="hero-float__value">操作 → 结算 → 胜负</span>
            </div>
            <div className="hero-float hero-float--b">
              <span className="hero-float__label">合成 / 变身</span>
              <span className="hero-float__value">英国 + 爱尔兰 → 大英帝国</span>
            </div>

            <div className="hero-mascot">
              <Countryball country="poland" showLabel={false} />
              <span className="hero-bubble">来下一盘波兰棋！</span>
            </div>
          </div>
        </section>

        <section className="home-stats" aria-label="核心数据">
          {MECHANIC_HIGHLIGHTS.map((item) => (
            <article key={item.value} className="home-stat">
              <div className="home-stat__number">
                {item.label}
                <span>{item.value}</span>
              </div>
              <p>{item.detail}</p>
            </article>
          ))}
        </section>

        <section className="home-section" id="setup" aria-labelledby="setup-title">
          <div className="section-heading">
            <p className="eyebrow">本地双人对弈</p>
            <h2 id="setup-title">选择双方阵营</h2>
            <p className="section-heading__desc">
              先点选要修改的席位，再从九宫格中选择阵营。双方不能选择相同阵营；测试模式下可以暂时允许。
            </p>
          </div>

          <div className="setup-layout">
            <div className="setup-main">
              <div className="seat-row" role="group" aria-label="对局席位">
                {(['blue', 'yellow'] as PlayerId[]).map((seat) => {
                  const factionId = seat === 'blue' ? blueFaction : yellowFaction;
                  const faction = getFaction(factionId);
                  const isActive = activeSeat === seat;
                  const seatStyle = { '--faction-color': faction.color } as CSSProperties;
                  return (
                    <button
                      key={seat}
                      type="button"
                      className={`seat-card seat-card--${seat} ${isActive ? 'is-active' : ''}`}
                      style={seatStyle}
                      onClick={() => setActiveSeat(seat)}
                      aria-pressed={isActive}
                      data-testid={`seat-${seat}`}
                    >
                      <span className="seat-card__top">
                        <span className={`seat-chip seat-chip--${seat}`} aria-hidden="true">
                          {seat === 'blue' ? '蓝' : '黄'}
                        </span>
                        <span className="seat-card__seat">
                          {seat === 'blue' ? '蓝方席位' : '黄方席位'}
                          <small>{seat === 'blue' ? '棋盘下侧' : '棋盘上侧'}</small>
                        </span>
                        <span className={`seat-card__edit ${isActive ? 'is-on' : ''}`}>
                          {isActive ? '正在选择' : '点击修改'}
                        </span>
                      </span>
                      <span className="seat-card__faction">
                        <span className="faction-orb" aria-hidden="true" />
                        <span>
                          <strong>{faction.name}</strong>
                          <small>
                            {faction.ruleStatus === 'complete'
                              ? '规则完整 · 12 种棋子'
                              : faction.ruleStatus === 'test'
                                ? '测试镜像 · 临时占位'
                                : '规则与布局待录入'}
                          </small>
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="faction-picker">
                <div className="faction-picker__head">
                  <h3>
                    为 <span>{activeSeat === 'blue' ? '蓝方席位' : '黄方席位'}</span> 选择阵营
                  </h3>
                  <span className="faction-picker__legend">
                    <i className="legend-swatch legend-swatch--on" /> 已完整
                    <i className="legend-swatch legend-swatch--test" /> 测试可用
                    <i className="legend-swatch legend-swatch--off" /> 待补
                  </span>
                </div>
                <div className="faction-grid" role="group" aria-label="九阵营选择">
                  {FACTION_ORDER.map((factionId) => {
                    const faction = FACTIONS[factionId];
                    const locked = !faction.playable;
                    const assignedToActive =
                      (activeSeat === 'blue' ? blueFaction : yellowFaction) === factionId;
                    const assignedToOther =
                      (activeSeat === 'blue' ? yellowFaction : blueFaction) === factionId;
                    const style = { '--faction-color': faction.color } as CSSProperties;
                    return (
                      <button
                        key={factionId}
                        type="button"
                        className={`faction-card ${assignedToActive ? 'is-selected' : ''} ${
                          assignedToOther ? 'is-taken' : ''
                        } ${locked ? 'is-locked' : ''} faction-card--${faction.ruleStatus}`}
                        style={style}
                        disabled={locked}
                        onClick={() => assignFaction(factionId)}
                        aria-pressed={assignedToActive}
                        title={faction.note}
                        data-testid={`faction-${factionId}`}
                      >
                        <span className="faction-orb faction-orb--large" aria-hidden="true" />
                        <span className="faction-card__name">
                          {faction.name.replace('阵营', '')}
                          <small>{faction.englishName}</small>
                        </span>
                        <span className={`faction-status faction-status--${faction.ruleStatus}`}>
                          {locked ? '待补' : ruleStatusLabel(factionId)}
                        </span>
                        {assignedToOther && !locked ? (
                          <span className="faction-card__taken">另一方已选</span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>

                <div className="setup-options">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={allowSameFaction}
                    className={`switch ${allowSameFaction ? 'is-on' : ''}`}
                    onClick={() => setAllowSameFaction((value) => !value)}
                    data-testid="same-faction-toggle"
                  >
                    <span className="switch__track" aria-hidden="true">
                      <span className="switch__thumb" />
                    </span>
                    <span className="switch__text">
                      <strong>测试模式：允许相同阵营</strong>
                      <small>黄方席位仍在上侧、使用镜像布局与旋转朝向；棋子底色表示阵营，外圈光环表示席位。</small>
                    </span>
                  </button>
                  <button type="button" className="text-btn" onClick={resetDefault}>
                    恢复默认
                  </button>
                </div>
              </div>
            </div>

            <aside className="match-card" aria-labelledby="match-card-title">
              <p className="eyebrow">对局确认</p>
              <h3 id="match-card-title">即将开始</h3>

              <div className="match-versus">
                <div className="match-side match-side--blue" style={{ '--faction-color': blue.color } as CSSProperties}>
                  <span className={`seat-chip seat-chip--blue`} aria-hidden="true">
                    蓝
                  </span>
                  <strong>{blue.name}</strong>
                  <small>蓝方席位 · 下侧</small>
                </div>
                <span className="match-vs">VS</span>
                <div className="match-side match-side--yellow" style={{ '--faction-color': yellow.color } as CSSProperties}>
                  <span className={`seat-chip seat-chip--yellow`} aria-hidden="true">
                    黄
                  </span>
                  <strong>{yellow.name}</strong>
                  <small>黄方席位 · 上侧</small>
                </div>
              </div>

              <ul className="match-facts">
                <li>
                  <span>先手</span>
                  <strong>开局随机决定</strong>
                </li>
                <li>
                  <span>操作方式</span>
                  <strong>本地双人轮流操作</strong>
                </li>
                <li>
                  <span>相同阵营</span>
                  <strong>{allowSameFaction ? '允许（测试模式）' : '不允许'}</strong>
                </li>
                <li>
                  <span>棋盘朝向</span>
                  <strong>蓝方席位在下侧 · 黄方席位在上侧</strong>
                </li>
              </ul>

              {sameBlocked ? (
                <p className="setup-warning" role="alert">
                  双方不能选择相同阵营。请为另一方更换阵营，或开启测试模式。
                </p>
              ) : null}
              {isMirrorMatch ? (
                <p className="setup-note">
                  测试模式已开启：双方使用相同阵营定义；黄方席位仍在上侧，布局上下镜像、走法按座位旋转。棋子底色表示阵营，外圈光环区分蓝 / 黄席位。
                </p>
              ) : null}
              {testSeatLabels.length > 0 && !isMirrorMatch ? (
                <p className="setup-note">
                  {testSeatLabels.join('、')}当前使用黄色测试镜像阵营：与蓝方共用棋子蓝图，但生成独立的黄方定义；蓝方席位位于下侧、黄方席位位于上侧，必要时布局镜像、走法按座位旋转。正式规则补全后只需替换黄方数据。
                </p>
              ) : null}

              <button
                type="button"
                className="btn btn--primary btn--start"
                disabled={!canStart}
                onClick={start}
                data-testid="start-game"
              >
                开始对弈
                <span aria-hidden="true">→</span>
              </button>
              <p className="match-footnote">开始后可在对局页随时查看规则手册、重开或认输。</p>
            </aside>
          </div>
        </section>

        <section className="home-section" id="roster" aria-labelledby="roster-title">
          <div className="section-heading section-heading--row">
            <div>
              <p className="eyebrow">蓝色阵营 · 12 种定义</p>
              <h2 id="roster-title">蓝方棋子图鉴</h2>
            </div>
            <p className="section-heading__desc section-heading__desc--right">
              从最基础的美国、英国，到拥有威胁切换走法的法国，再到合成棋大英帝国与变身棋德意志第三帝国。
            </p>
          </div>

          <div className="roster-grid">
            {blueRoster.map((piece) => (
              <article key={piece.id} className="roster-card" title={piece.summary}>
                <span className="roster-ball" aria-hidden="true">
                  <Countryball
                    country={piece.country}
                    isKing={piece.isKing}
                    role={piece.role}
                    showLabel={false}
                  />
                </span>
                <div className="roster-card__body">
                  <h3>
                    {piece.name}
                    <span className="role-tag">{ROLE_LABEL[piece.role]}</span>
                  </h3>
                  <p className="roster-summary">{piece.summary}</p>
                  <ul className="detail-list roster-details">
                    {piece.details.map((line, index) => (
                      <li key={index}>{line}</li>
                    ))}
                  </ul>
                </div>
              </article>
            ))}
          </div>
        </section>

        <section className="home-section" id="rulings" aria-labelledby="rulings-title">
          <div className="section-heading section-heading--row">
            <div>
              <p className="eyebrow">规则书第十三章 · 常理化实现</p>
              <h2 id="rulings-title">把边界情况说清楚，再写进引擎</h2>
            </div>
            <p className="section-heading__desc section-heading__desc--right">
              以下裁定全部有对应自动化测试。它们明确写在规则手册中，不藏在代码的默认行为里。
            </p>
          </div>

          <div className="rulings-grid">
            {RULINGS.map((ruling) => (
              <article key={ruling.id} className="ruling-preview">
                <div className="ruling-preview__head">
                  <span className="ruling-chapter">第 {ruling.chapter} 节</span>
                  <h3>{ruling.title}</h3>
                </div>
                <p className="ruling-preview__q">{ruling.question}</p>
                <p className="ruling-preview__a">{ruling.quickAnswer}</p>
              </article>
            ))}
          </div>
        </section>
      </main>

      <footer className="home-footer">
        <div>
          <strong>波兰棋</strong> · Polish Chess
          <span>波兰球主题美术 · 独立规则引擎 · React + TypeScript + Vite</span>
        </div>
        <div className="home-footer__links">
          <a href="../index.html">← 返回桌游合集</a>
          <span>v0.2 · 蓝方完整 / 黄方测试镜像</span>
        </div>
      </footer>
    </div>
  );
}
