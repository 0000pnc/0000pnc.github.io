import Countryball from '../Piece/Countryball';

interface CountryballBackdropProps {
  variant: 'home' | 'game';
}

/**
 * 白色卡通背景：云朵、彩色圆点与几只正在围观对局的波兰球。
 * 纯装饰、不接收指针事件，固定铺在页面内容下方。
 */
export default function CountryballBackdrop({ variant }: CountryballBackdropProps) {
  return (
    <div className={`cb-backdrop cb-backdrop--${variant}`} aria-hidden="true">
      <div className="cb-blob cb-blob--sky" />
      <div className="cb-blob cb-blob--sun" />
      <div className="cb-blob cb-blob--mint" />
      <div className="cb-blob cb-blob--pink" />

      <div className="cb-cloud cb-cloud--one" />
      <div className="cb-cloud cb-cloud--two" />
      <div className="cb-cloud cb-cloud--three" />

      <span className="cb-spark cb-spark--one">✦</span>
      <span className="cb-spark cb-spark--two">✦</span>
      <span className="cb-spark cb-spark--three">✦</span>
      <span className="cb-spark cb-spark--four">●</span>
      <span className="cb-spark cb-spark--five">▲</span>

      {/* 左下角：经典的 Polandball 探头围观 */}
      <div className="cb-doodle cb-doodle--poland">
        <Countryball country="poland" showLabel={false} />
        <span className="cb-bubble cb-bubble--poland">
          {variant === 'home' ? '来下棋呀！' : '好棋！'}
        </span>
      </div>

      {/* 右上角：蓝方小球 */}
      <div className="cb-doodle cb-doodle--blue">
        <Countryball country="usa" showLabel={false} />
        <span className="cb-bubble cb-bubble--blue">该你啦！</span>
      </div>

      {/* 右侧偏下：黄方小球 */}
      <div className="cb-doodle cb-doodle--gold">
        <Countryball country="spain" showLabel={false} />
        <span className="cb-bubble cb-bubble--gold">冲呀！</span>
      </div>

      {/* 下方远处的小球们 */}
      <div className="cb-doodle cb-doodle--uk">
        <Countryball country="uk" showLabel={false} />
      </div>
      <div className="cb-doodle cb-doodle--france">
        <Countryball country="france" showLabel={false} />
      </div>
      <div className="cb-doodle cb-doodle--germany">
        <Countryball country="germany" showLabel={false} />
      </div>
      <div className="cb-doodle cb-doodle--italy">
        <Countryball country="italy" showLabel={false} />
      </div>

      {/* 虚线滚动轨迹 */}
      <svg className="cb-route" viewBox="0 0 1440 900" preserveAspectRatio="none" focusable="false">
        <path
          d="M-40 760 C 180 660, 300 850, 520 770 S 900 640, 1120 730 S 1380 700, 1500 600"
          fill="none"
          stroke="#9cc9ee"
          strokeWidth="4"
          strokeDasharray="3 16"
          strokeLinecap="round"
        />
        <path
          d="M-30 250 C 160 160, 300 300, 470 210"
          fill="none"
          stroke="#ffd166"
          strokeWidth="4"
          strokeDasharray="3 16"
          strokeLinecap="round"
        />
      </svg>
    </div>
  );
}
