import { useEffect, useState } from 'react';
import HomePage from './pages/HomePage';
import GamePage from './pages/GamePage';
import { FACTIONS } from './game/pieces/factions';
import type { FactionId } from './game/core/types';

export interface GameRouteConfig {
  blueFaction: FactionId;
  yellowFaction: FactionId;
  allowSameFaction: boolean;
}

type Route = { name: 'home' } | ({ name: 'game' } & GameRouteConfig);

function isPlayableFaction(value: string | null): value is FactionId {
  return value !== null && value in FACTIONS && FACTIONS[value as FactionId].playable;
}

function parseRoute(hash: string): Route {
  const clean = hash.replace(/^#\/?/, '');
  if (!clean.startsWith('game')) return { name: 'home' };

  const queryStart = clean.indexOf('?');
  const params = new URLSearchParams(queryStart >= 0 ? clean.slice(queryStart + 1) : '');
  const blueParam = params.get('blue');
  const yellowParam = params.get('yellow');
  const blueFaction: FactionId = isPlayableFaction(blueParam) ? blueParam : 'blue';
  const yellowFaction: FactionId = isPlayableFaction(yellowParam) ? yellowParam : 'yellow';
  const allowSameFaction = params.get('same') === '1';

  // 双方同阵营但未开启测试模式属于无效地址，回到设置页。
  if (blueFaction === yellowFaction && !allowSameFaction) return { name: 'home' };

  return { name: 'game', blueFaction, yellowFaction, allowSameFaction };
}

export function buildGameHash(config: GameRouteConfig): string {
  const params = new URLSearchParams();
  params.set('blue', config.blueFaction);
  params.set('yellow', config.yellowFaction);
  if (config.allowSameFaction) params.set('same', '1');
  return `#/game?${params.toString()}`;
}

export default function App() {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));

  useEffect(() => {
    const handleHashChange = () => {
      setRoute(parseRoute(window.location.hash));
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  useEffect(() => {
    document.title =
      route.name === 'game' ? '对弈中 · 波兰棋' : '波兰棋 · 九阵营规则引擎';
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [route]);

  function goHome(): void {
    if (window.location.hash !== '#/' && window.location.hash !== '') {
      window.location.hash = '#/';
    } else {
      setRoute({ name: 'home' });
    }
  }

  function startGame(config: GameRouteConfig): void {
    const nextHash = buildGameHash(config);
    if (window.location.hash === nextHash) {
      setRoute(parseRoute(nextHash));
    } else {
      window.location.hash = nextHash;
    }
  }

  if (route.name === 'home') {
    return <HomePage onStart={startGame} />;
  }

  const routeKey = `${route.blueFaction}|${route.yellowFaction}|${route.allowSameFaction ? '1' : '0'}`;
  return (
    <GamePage
      key={routeKey}
      config={{
        blueFaction: route.blueFaction,
        yellowFaction: route.yellowFaction,
        allowSameFaction: route.allowSameFaction,
      }}
      onExitSetup={goHome}
    />
  );
}
