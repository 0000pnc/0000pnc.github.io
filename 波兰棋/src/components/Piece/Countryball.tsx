import { useId, type ReactNode } from 'react';
import type { CountryId, PieceRole } from '../../game/core/types';

export type CountryballCountry = CountryId | 'poland';

interface CountryballProps {
  country: CountryballCountry;
  isKing?: boolean;
  role?: PieceRole;
  /** 是否显示底部拉丁缩写小标签（默认显示；背景 / 图鉴可关闭） */
  showLabel?: boolean;
  className?: string;
}

const INK = '#1f2430';

const LATIN_LABELS: Record<CountryballCountry, string> = {
  usa: 'USA',
  uk: 'UK',
  france: 'FR',
  portugal: 'PT',
  spain: 'ES',
  italy: 'IT',
  ireland: 'IE',
  germany: 'DE',
  austria: 'AT',
  hungary: 'HU',
  british_empire: 'BE',
  third_reich: 'TR',
  poland: '',
};

function UnionJack() {
  return (
    <>
      <rect x="12" y="16" width="72" height="72" fill="#1d4ed8" />
      <path d="M12 16 L84 88 M84 16 L12 88" stroke="#ffffff" strokeWidth="14" />
      <path d="M12 16 L84 88 M84 16 L12 88" stroke="#dc2626" strokeWidth="6" />
      <path d="M48 16 V88 M12 52 H84" stroke="#ffffff" strokeWidth="16" />
      <path d="M48 16 V88 M12 52 H84" stroke="#dc2626" strokeWidth="8" />
    </>
  );
}

/** 每个国家 / 阵营的国旗球体。只画国旗配色，配饰由 Accessory 统一控制。 */
function FlagArt({ country }: { country: CountryballCountry }) {
  switch (country) {
    case 'poland':
      // 经典 Polandball：波兰国旗上下颠倒（红上白下）
      return (
        <>
          <rect x="12" y="16" width="72" height="36" fill="#dc2626" />
          <rect x="12" y="52" width="72" height="36" fill="#ffffff" />
        </>
      );

    case 'usa': {
      const stars: Array<[number, number]> = [
        [20, 23],
        [29, 23],
        [38, 23],
        [20, 31],
        [29, 31],
        [38, 31],
        [24.5, 39],
        [33.5, 39],
      ];
      return (
        <>
          <rect x="12" y="16" width="72" height="72" fill="#ffffff" />
          {Array.from({ length: 7 }, (_, index) => (
            <rect
              key={index}
              x="12"
              y={16 + index * 10.6}
              width="72"
              height="5.3"
              fill="#dc2626"
            />
          ))}
          <rect x="12" y="16" width="37" height="38" fill="#1e40af" />
          {stars.map(([cx, cy], index) => (
            <circle key={index} cx={cx} cy={cy} r="1.9" fill="#ffffff" />
          ))}
        </>
      );
    }

    case 'uk':
    case 'british_empire':
      return <UnionJack />;

    case 'france':
      return (
        <>
          <rect x="12" y="16" width="24" height="72" fill="#1d4ed8" />
          <rect x="36" y="16" width="24" height="72" fill="#ffffff" />
          <rect x="60" y="16" width="24" height="72" fill="#ef4444" />
        </>
      );

    case 'italy':
      return (
        <>
          <rect x="12" y="16" width="24" height="72" fill="#16a34a" />
          <rect x="36" y="16" width="24" height="72" fill="#ffffff" />
          <rect x="60" y="16" width="24" height="72" fill="#ef4444" />
        </>
      );

    case 'ireland':
      return (
        <>
          <rect x="12" y="16" width="24" height="72" fill="#16a34a" />
          <rect x="36" y="16" width="24" height="72" fill="#ffffff" />
          <rect x="60" y="16" width="24" height="72" fill="#fb923c" />
        </>
      );

    case 'portugal':
      return (
        <>
          <rect x="12" y="16" width="31" height="72" fill="#15803d" />
          <rect x="43" y="16" width="41" height="72" fill="#dc2626" />
          <circle cx="44" cy="52" r="9.5" fill="#facc15" stroke={INK} strokeWidth="2" />
          <circle cx="44" cy="52" r="5" fill="#ffffff" stroke={INK} strokeWidth="1.3" />
          <circle cx="44" cy="52" r="2.1" fill="#1d4ed8" />
        </>
      );

    case 'spain':
      return (
        <>
          <rect x="12" y="16" width="72" height="20" fill="#dc2626" />
          <rect x="12" y="36" width="72" height="32" fill="#facc15" />
          <rect x="12" y="68" width="72" height="20" fill="#dc2626" />
        </>
      );

    case 'germany':
      return (
        <>
          <rect x="12" y="16" width="72" height="24" fill="#171717" />
          <rect x="12" y="40" width="72" height="24" fill="#dc2626" />
          <rect x="12" y="64" width="72" height="24" fill="#facc15" />
        </>
      );

    case 'austria':
      return (
        <>
          <rect x="12" y="16" width="72" height="24" fill="#dc2626" />
          <rect x="12" y="40" width="72" height="24" fill="#ffffff" />
          <rect x="12" y="64" width="72" height="24" fill="#dc2626" />
        </>
      );

    case 'hungary':
      return (
        <>
          <rect x="12" y="16" width="72" height="24" fill="#dc2626" />
          <rect x="12" y="40" width="72" height="24" fill="#ffffff" />
          <rect x="12" y="64" width="72" height="24" fill="#15803d" />
        </>
      );

    case 'third_reich':
      // 不使用任何纳粹符号：钢铁灰球体 + 黑、白、红三色饰带 + 无徽记钢盔（钢盔在配饰层绘制）。
      return (
        <>
          <rect x="12" y="16" width="72" height="72" fill="#5b6775" />
          <rect x="12" y="16" width="72" height="12" fill="#1f2937" />
          <rect x="12" y="66" width="72" height="7" fill="#171717" />
          <rect x="12" y="73" width="72" height="5" fill="#ffffff" />
          <rect x="12" y="78" width="72" height="10" fill="#dc2626" />
        </>
      );
  }
}

/**
 * 更接近常见波兰球的“正常”眼睛：
 * 白色椭圆眼眶 + 黑色瞳孔，瞳孔基本居中，不做夸张的斜视和高光反光。
 * 德意志第三帝国额外加上严肃的眉毛，以区分于普通德国球。
 */
function Eyes() {
  return (
    <g>
      <ellipse cx="38" cy="50" rx="8.2" ry="9.8" fill="#ffffff" stroke={INK} strokeWidth="2.8" />
      <ellipse cx="58.5" cy="50" rx="8.2" ry="9.8" fill="#ffffff" stroke={INK} strokeWidth="2.8" />
      <circle cx="38.4" cy="51.3" r="3.9" fill={INK} />
      <circle cx="58.9" cy="51.3" r="3.9" fill={INK} />
    </g>
  );
}

function Mouth({ country }: { country: CountryballCountry }) {
  if (country === 'third_reich') {
    return (
      <path d="M43 67 Q48 64 53 67" stroke={INK} strokeWidth="2.4" fill="none" strokeLinecap="round" />
    );
  }
  if (country === 'hungary') {
    // 匈牙利的小胡子：国家特征之一，不属于眼睛改动范围。
    return (
      <path
        d="M40.5 66 Q45 62.5 48 66 Q51 62.5 55.5 66"
        stroke={INK}
        strokeWidth="2.5"
        fill="none"
        strokeLinecap="round"
      />
    );
  }
  return (
    <path d="M43.5 65.5 Q48 69 52.5 65.5" stroke={INK} strokeWidth="2.3" fill="none" strokeLinecap="round" />
  );
}

function Crown() {
  return (
    <g>
      <path
        d="M30 28 L28 10 L38 17 L48 4 L58 17 L68 10 L66 28 Z"
        fill="#ffd447"
        stroke={INK}
        strokeWidth="2.9"
        strokeLinejoin="round"
      />
      <rect x="29.5" y="24" width="37" height="7.5" rx="3.2" fill="#ffd447" stroke={INK} strokeWidth="2.7" />
      <circle cx="36.5" cy="27.8" r="1.8" fill="#3b82f6" />
      <circle cx="48" cy="27.8" r="1.8" fill="#ef4444" />
      <circle cx="59.5" cy="27.8" r="1.8" fill="#3b82f6" />
      <circle cx="48" cy="11.5" r="2" fill="#ffffff" fillOpacity="0.72" />
    </g>
  );
}

/**
 * 各国专属的国家元素与配饰：
 * - 美国（王棋）与大英帝国：王冠（大英帝国另配单片眼镜）；
 * - 英国：礼帽；法国：贝雷帽；西班牙：小红花；意大利：罗勒叶；爱尔兰：三叶草；
 * - 奥地利：阿尔卑斯帽与羽毛；德国：带金球的德式军帽；匈牙利：小胡子；
 * - 德意志第三帝国：钢铁灰球体 + 无徽记钢盔，不含任何纳粹符号。
 * 这些国家元素与配饰都保留，眼睛的改动只在 Eyes 中完成。
 */
function Accessory({ country, isKing }: { country: CountryballCountry; isKing: boolean }) {
  if (isKing || country === 'british_empire') {
    return (
      <>
        <Crown />
        {country === 'british_empire' ? (
          <>
            <circle cx="58.5" cy="50" r="12.4" fill="none" stroke="#ffd447" strokeWidth="3" />
            <path
              d="M66.5 60 Q74 67 80 65"
              stroke="#ffd447"
              strokeWidth="2.2"
              fill="none"
              strokeLinecap="round"
            />
          </>
        ) : null}
      </>
    );
  }

  switch (country) {
    case 'uk':
      return (
        <g transform="rotate(-7 48 15)">
          <rect x="36" y="1" width="24" height="24" rx="3" fill="#273244" stroke={INK} strokeWidth="2.9" />
          <rect x="37.5" y="17.5" width="21" height="5" fill="#ef4444" />
          <rect x="36" y="1" width="24" height="24" rx="3" fill="none" stroke={INK} strokeWidth="2.9" />
          <rect x="25" y="22.5" width="46" height="5.5" rx="2.75" fill="#273244" stroke={INK} strokeWidth="2.9" />
        </g>
      );

    case 'france':
      return (
        <g transform="rotate(-9 48 15)">
          <ellipse cx="48" cy="15" rx="21" ry="8.6" fill="#273244" stroke={INK} strokeWidth="2.9" />
          <rect x="43.5" y="5" width="5" height="7" rx="2.5" fill="#273244" stroke={INK} strokeWidth="2.4" />
          <path d="M29 18 Q48 24 67 17" stroke={INK} strokeWidth="5.5" fill="none" strokeLinecap="round" />
        </g>
      );

    case 'spain':
      return (
        <g>
          <ellipse cx="27" cy="23" rx="5.4" ry="3.6" transform="rotate(-35 27 23)" fill="#16a34a" stroke={INK} strokeWidth="1.7" />
          <circle cx="31" cy="24" r="5.6" fill="#ef4444" stroke={INK} strokeWidth="2.2" />
          <circle cx="31" cy="24" r="2.3" fill="#facc15" />
        </g>
      );

    case 'italy':
      return (
        <g>
          <path d="M48 23 Q42 12 36 12 Q40 20 48 23 Z" fill="#16a34a" stroke={INK} strokeWidth="2.2" strokeLinejoin="round" />
          <path d="M48 23 Q54 11 61 11 Q57 20 48 23 Z" fill="#22c55e" stroke={INK} strokeWidth="2.2" strokeLinejoin="round" />
        </g>
      );

    case 'ireland':
      return (
        <g>
          <circle cx="28" cy="23" r="4.6" fill="#16a34a" stroke={INK} strokeWidth="2" />
          <circle cx="36" cy="21" r="4.6" fill="#16a34a" stroke={INK} strokeWidth="2" />
          <circle cx="32" cy="28" r="4.6" fill="#16a34a" stroke={INK} strokeWidth="2" />
          <path d="M32 32 Q33 38 37 40" stroke={INK} strokeWidth="2.4" fill="none" strokeLinecap="round" />
        </g>
      );

    case 'austria':
      return (
        <g transform="rotate(-8 48 16)">
          <path d="M32 24 Q36 8 48 7 Q60 8 64 24 Z" fill="#8a5a35" stroke={INK} strokeWidth="2.9" />
          <rect x="28.5" y="21.5" width="39" height="5.5" rx="2.75" fill="#6b4427" stroke={INK} strokeWidth="2.7" />
          <path d="M54 21 Q59 10 66 8" stroke="#16a34a" strokeWidth="4.4" fill="none" strokeLinecap="round" />
          <path d="M54 21 Q59 10 66 8" stroke={INK} strokeWidth="1.4" fill="none" strokeLinecap="round" opacity="0.45" />
        </g>
      );

    case 'germany':
      return (
        <g>
          <path d="M32 25 Q33 10 48 9 Q63 10 64 25 Z" fill="#2b3340" stroke={INK} strokeWidth="2.9" />
          <rect x="28" y="22" width="40" height="6" rx="3" fill="#2b3340" stroke={INK} strokeWidth="2.8" />
          <circle cx="48" cy="9" r="3.2" fill="#facc15" stroke={INK} strokeWidth="2.2" />
        </g>
      );

    case 'third_reich':
      return (
        <g>
          <path d="M25 29 Q26 8 48 7 Q70 8 71 29 Z" fill="#8894a2" stroke={INK} strokeWidth="3" />
          <path d="M35 18 Q48 13 61 18" stroke="#c3ccd6" strokeWidth="2.4" fill="none" strokeLinecap="round" opacity="0.85" />
          <rect x="22.5" y="26" width="51" height="7" rx="3.5" fill="#677483" stroke={INK} strokeWidth="2.9" />
        </g>
      );

    default:
      return null;
  }
}

/**
 * 波兰球 / Countryballs 风格的棋子插画。
 * 每枚棋子由国旗球体、大眼睛、国家元素 / 配饰与底部缩写标签组成。
 * 眼睛使用普通的白色眼眶 + 居中黑色瞳孔；德意志第三帝国不包含任何徽记或纳粹符号。
 */
export default function Countryball({
  country,
  isKing = false,
  role,
  showLabel = true,
  className = '',
}: CountryballProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const clipId = `cb-clip-${uid}`;
  const shadeId = `cb-shade-${uid}`;
  const label = LATIN_LABELS[country] ?? '';
  const badgeWidth = Math.max(30, label.length * 7.8 + 14);
  const classes = [
    'countryball-svg',
    `countryball-svg--${country}`,
    role === 'transformed' ? 'countryball-svg--transformed' : '',
    role === 'fused' ? 'countryball-svg--fused' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  let face: ReactNode;
  if (country === 'third_reich') {
    face = (
      <>
        <Eyes />
        <path d="M27 39 L43 45" stroke={INK} strokeWidth="3.4" strokeLinecap="round" />
        <path d="M69 39 L53 45" stroke={INK} strokeWidth="3.4" strokeLinecap="round" />
      </>
    );
  } else {
    face = <Eyes />;
  }

  return (
    <svg
      viewBox="0 0 96 96"
      className={classes}
      aria-hidden="true"
      focusable="false"
      data-country={country}
    >
      <defs>
        <clipPath id={clipId}>
          <circle cx="48" cy="52" r="31" />
        </clipPath>
        <radialGradient id={shadeId} cx="34%" cy="24%" r="80%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.46" />
          <stop offset="40%" stopColor="#ffffff" stopOpacity="0.08" />
          <stop offset="78%" stopColor="#000000" stopOpacity="0.04" />
          <stop offset="100%" stopColor="#000000" stopOpacity="0.2" />
        </radialGradient>
      </defs>

      {/* 地面小投影 */}
      <ellipse cx="48" cy="87.5" rx="25" ry="4.4" fill="#1f2430" fillOpacity="0.15" />

      {/* 国旗球体 */}
      <g clipPath={`url(#${clipId})`}>
        <FlagArt country={country} />
        <circle cx="48" cy="52" r="31" fill={`url(#${shadeId})`} />
        {/* 高光 */}
        <ellipse cx="35" cy="33" rx="8" ry="4.6" transform="rotate(-28 35 33)" fill="#ffffff" fillOpacity="0.28" />
      </g>

      {/* 黑色外轮廓 */}
      <circle cx="48" cy="52" r="31" fill="none" stroke={INK} strokeWidth="3.6" />

      {/* 眼睛、眉毛与嘴 */}
      {face}
      <Mouth country={country} />

      {/* 只有王棋与大英帝国佩戴王冠 */}
      <Accessory country={country} isKing={isKing} />

      {/* 底部缩写标签 */}
      {showLabel && label ? (
        <g>
          <rect
            x={48 - badgeWidth / 2}
            y="73.5"
            width={badgeWidth}
            height="18"
            rx="9"
            fill="#ffffff"
            stroke={INK}
            strokeWidth="2.6"
          />
          <text
            x="48"
            y="86.7"
            textAnchor="middle"
            fontFamily="Arial, Helvetica, sans-serif"
            fontSize="12.2"
            fontWeight="800"
            fill={INK}
          >
            {label}
          </text>
        </g>
      ) : null}
    </svg>
  );
}
