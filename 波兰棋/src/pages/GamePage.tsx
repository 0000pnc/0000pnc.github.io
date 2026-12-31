import { useEffect, useMemo, useState } from 'react';
import type { GameRouteConfig } from '../App';
import ActionChooser from '../components/ActionPanel/ActionChooser';
import ActionPanel from '../components/ActionPanel/ActionPanel';
import CountryballBackdrop from '../components/Background/CountryballBackdrop';
import Board from '../components/Board/Board';
import Countryball from '../components/Piece/Countryball';
import PlayerBar from '../components/GamePanel/PlayerBar';
import HistoryPanel from '../components/HistoryPanel/HistoryPanel';
import Modal from '../components/Modal/Modal';
import RulesModal from '../components/RulesModal/RulesModal';
import { positionKey } from '../game/core/coordinates';
import {
  createInitialState,
  getAlivePiecesAt,
  getPlayerName,
} from '../game/core/state';
import type { ActionOption, EndReason, GameState, PlayerId, Position } from '../game/core/types';
import {
  applyOption,
  getLegalActions,
  groupOptionsByTarget,
  resignGame,
} from '../game/engine/engine';
import { createSetup } from '../game/setup/initialBoard';

interface GamePageProps {
  config: GameRouteConfig;
  onExitSetup: () => void;
}

type Confirmation = 'resign' | 'restart' | null;

const END_REASON_TEXT: Record<EndReason, string> = {
  kings_lost: '王棋死亡',
  no_legal_actions: '无合法操作',
  resignation: '认输',
};

function createGameFromConfig(config: GameRouteConfig): GameState {
  return createInitialState(
    createSetup({
      blueFaction: config.blueFaction,
      yellowFaction: config.yellowFaction,
      allowSameFaction: config.allowSameFaction,
    }),
    Math.random,
  );
}

function resultTitle(state: GameState): string {
  if (state.status.phase !== 'finished') return '';
  if (state.status.winner === 'draw') return '平局';
  return `${getPlayerName(state, state.status.winner)}获胜`;
}

function resultDetail(state: GameState): string {
  if (state.status.phase !== 'finished') return '';
  const { winner, reason } = state.status;
  const loser: PlayerId | null =
    winner === 'draw' ? null : winner === 'blue' ? 'yellow' : 'blue';
  if (reason === 'resignation') {
    return `${loser ? getPlayerName(state, loser) : '一方'}认输，${winner === 'draw' ? '对局结束' : `${getPlayerName(state, winner)}获胜`}。`;
  }
  if (reason === 'no_legal_actions') {
    return `轮到${getPlayerName(state, state.currentPlayer)}时没有任何合法操作，按规则判为平局。`;
  }
  if (winner === 'draw') {
    return '连锁结算结束时双方王棋均已死亡，按规则判为平局。';
  }
  return `${loser ? getPlayerName(state, loser) : '败方'}的王棋死亡，${getPlayerName(state, winner)}获胜。`;
}

export default function GamePage({ config, onExitSetup }: GamePageProps) {
  const [game, setGame] = useState<GameState>(() => createGameFromConfig(config));
  const [selectedPieceId, setSelectedPieceId] = useState<string | null>(null);
  const [chooserOptions, setChooserOptions] = useState<ActionOption[] | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [boardRound, setBoardRound] = useState(0);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(() => setToast(null), 3600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const allOptions = useMemo(() => getLegalActions(game), [game]);

  // actorPieceId|位置 → 该棋子落到此格的合法选项。先按目标分组，再按发动棋子索引。
  const optionsByActorTarget = useMemo(() => {
    const index = new Map<string, ActionOption[]>();
    for (const option of allOptions) {
      const key = `${option.actorPieceId}|${positionKey(option.target)}`;
      const list = index.get(key);
      if (list) list.push(option);
      else index.set(key, [option]);
    }
    return index;
  }, [allOptions]);

  const selectedOptions = useMemo(
    () =>
      selectedPieceId
        ? allOptions.filter((option) => option.actorPieceId === selectedPieceId)
        : [],
    [allOptions, selectedPieceId],
  );

  const targetOptions = useMemo(
    () => groupOptionsByTarget(selectedOptions),
    [selectedOptions],
  );

  function executeOption(option: ActionOption): void {
    const result = applyOption(game, option);
    setChooserOptions(null);
    if (!result.ok) {
      setToast(result.error);
      return;
    }
    setGame(result.state);
    setSelectedPieceId(null);
  }

  function pickOptions(options: ActionOption[]): void {
    if (options.length === 0) return;
    if (options.length === 1) {
      executeOption(options[0]);
      return;
    }
    // 第 5 步：同一落点存在多种操作方式时，必须由玩家选择，不能擅自决定。
    setChooserOptions(options);
  }

  function handleCellClick(position: Position): void {
    if (game.status.phase !== 'playing') return;

    const key = positionKey(position);
    if (selectedPieceId) {
      const options = optionsByActorTarget.get(`${selectedPieceId}|${key}`);
      if (options && options.length > 0) {
        pickOptions(options);
        return;
      }
    }

    const ownPieces = getAlivePiecesAt(game, position).filter(
      (piece) => piece.owner === game.currentPlayer,
    );
    if (ownPieces.length === 0) {
      setSelectedPieceId(null);
      return;
    }

    // 同格有多枚己方棋子（德国 + 奥地利）时，重复点击可在它们之间切换。
    if (selectedPieceId && ownPieces.some((piece) => piece.id === selectedPieceId)) {
      const currentIndex = ownPieces.findIndex((piece) => piece.id === selectedPieceId);
      setSelectedPieceId(ownPieces[(currentIndex + 1) % ownPieces.length].id);
    } else {
      setSelectedPieceId(ownPieces[0].id);
    }
  }

  function handleSelectPiece(pieceId: string | null): void {
    if (!pieceId) {
      setSelectedPieceId(null);
      return;
    }
    const piece = game.pieces[pieceId];
    if (!piece?.alive || piece.owner !== game.currentPlayer) return;
    setSelectedPieceId(pieceId);
  }

  function restartGame(showToast = true): void {
    const next = createGameFromConfig(config);
    setGame(next);
    setSelectedPieceId(null);
    setChooserOptions(null);
    setConfirmation(null);
    setBoardRound((value) => value + 1);
    if (showToast) {
      setToast(
        `新对局已开始 · 先手：${getPlayerName(next, next.currentPlayer)}（随机决定）`,
      );
    }
  }

  function requestRestart(): void {
    if (game.history.length === 0 || game.status.phase === 'finished') {
      restartGame();
      return;
    }
    setConfirmation('restart');
  }

  function confirmAction(): void {
    if (confirmation === 'restart') {
      restartGame();
      return;
    }
    if (confirmation === 'resign') {
      setGame(resignGame(game, game.currentPlayer));
      setSelectedPieceId(null);
      setChooserOptions(null);
      setConfirmation(null);
    }
  }

  const selectedPiece =
    selectedPieceId && game.pieces[selectedPieceId]?.alive
      ? game.pieces[selectedPieceId]
      : null;
  const finished = game.status.phase === 'finished';
  const currentName = getPlayerName(game, game.currentPlayer);
  const lastRecord = game.history[game.history.length - 1];

  let hintText = `轮到 ${currentName} 行动：点击己方棋子查看合法操作。`;
  if (finished) {
    hintText = '对局已结束。可以再来一局，或返回设置更换阵营。';
  } else if (selectedPiece) {
    hintText = `已选择棋子：点击高亮格执行操作；带数字角标的格子有多个操作方式，点击后会让你选择。`;
  }

  return (
    <div className="game-shell">
      <CountryballBackdrop variant="game" />

      <header className="game-topbar">
        <div className="game-topbar__left">
          <a className="topbar-back" href="../index.html" aria-label="返回桌游合集">
            <span aria-hidden="true">←</span>
            <span className="topbar-back__full">桌游合集</span>
          </a>
          <span className="topbar-divider" aria-hidden="true" />
          <div className="game-brand">
            <span className="game-brand__sigil" aria-hidden="true">
              <Countryball country="poland" showLabel={false} />
            </span>
            <div>
              <strong>波兰棋</strong>
              <small>POLISH CHESS</small>
            </div>
          </div>
        </div>

        <div className="game-topbar__center" aria-live="polite">
          {finished ? (
            <span className="turn-summary turn-summary--finished">
              <i aria-hidden="true" />
              对局结束 · {resultTitle(game)}
            </span>
          ) : (
            <span className="turn-summary">
              <i aria-hidden="true" />
              第 {game.turn} 回合
              <span className="turn-summary__sep">/</span>
              {currentName}行动中
            </span>
          )}
        </div>

        <div className="game-topbar__actions">
          <button type="button" className="top-btn" onClick={() => setRulesOpen(true)} data-testid="open-rules">
            规则手册
          </button>
          <button type="button" className="top-btn" onClick={requestRestart} data-testid="restart-game">
            重开
          </button>
          <button
            type="button"
            className="top-btn top-btn--danger"
            disabled={finished}
            onClick={() => setConfirmation('resign')}
            data-testid="resign-game"
          >
            认输
          </button>
          <button type="button" className="top-btn top-btn--ghost" onClick={onExitSetup}>
            设置
          </button>
        </div>
      </header>

      <main className="game-layout">
        <section className="board-column" aria-label="棋盘与玩家信息">
          {finished && game.status.phase === 'finished' ? (
            <div
              className={`result-banner ${
                game.status.winner === 'draw'
                  ? 'result-banner--draw'
                  : `result-banner--${game.status.winner}`
              }`}
              role="status"
              data-testid="result-banner"
            >
              <div className="result-banner__text">
                <span className="eyebrow">对局结束 · {END_REASON_TEXT[game.status.reason]}</span>
                <strong>{resultTitle(game)}</strong>
                <small>
                  {resultDetail(game)} 共 {game.history.length} 手。
                </small>
              </div>
              <div className="result-banner__actions">
                <button type="button" className="btn btn--primary btn--small" onClick={() => restartGame()} data-testid="play-again">
                  再来一局
                </button>
                <button type="button" className="btn btn--ghost btn--small" onClick={onExitSetup}>
                  返回设置
                </button>
              </div>
            </div>
          ) : null}

          <PlayerBar state={game} player="yellow" />

          <div className="board-stage" key={boardRound}>
            <Board
              state={game}
              selectedPieceId={selectedPieceId}
              targetOptions={targetOptions}
              onCellClick={handleCellClick}
            />
          </div>

          <PlayerBar state={game} player="blue" />

          <div className="board-hint" role="status" aria-live="polite">
            <span className="board-hint__mark" aria-hidden="true">
              ◈
            </span>
            <span>{hintText}</span>
            {lastRecord ? (
              <span className="board-hint__last">
                上一手：{lastRecord.summary}
              </span>
            ) : null}
          </div>
        </section>

        <aside className="game-rail" aria-label="操作与对局记录">
          <ActionPanel
            state={game}
            selectedPieceId={selectedPieceId}
            selectedOptions={selectedOptions}
            onPickOptions={pickOptions}
            onSelectPiece={handleSelectPiece}
          />
          <HistoryPanel state={game} />
        </aside>
      </main>

      {chooserOptions ? (
        <ActionChooser
          state={game}
          options={chooserOptions}
          onSelect={executeOption}
          onCancel={() => setChooserOptions(null)}
        />
      ) : null}

      {rulesOpen ? <RulesModal onClose={() => setRulesOpen(false)} /> : null}

      {confirmation ? (
        <Modal
          titleId="confirm-modal-title"
          onClose={() => setConfirmation(null)}
          className="modal-card--confirm"
        >
          <header className="modal-head">
            <div>
              <p className="eyebrow">{confirmation === 'resign' ? '确认认输' : '确认重开'}</p>
              <h2 id="confirm-modal-title">
                {confirmation === 'resign' ? '要把这一局判负吗？' : '清空当前对局？'}
              </h2>
            </div>
            <button
              type="button"
              className="modal-close"
              onClick={() => setConfirmation(null)}
              aria-label="关闭确认框"
            >
              ×
            </button>
          </header>
          <p className="confirm-text">
            {confirmation === 'resign'
              ? `${currentName}认输后，对手将立即获胜。本局所有走子记录会保留在最终记录中。`
              : '当前对局的全部走子与结算记录将被清空，并重新随机决定先手。'}
          </p>
          <footer className="modal-foot">
            <button type="button" className="btn btn--ghost" onClick={() => setConfirmation(null)}>
              取消
            </button>
            <button
              type="button"
              className={`btn ${confirmation === 'resign' ? 'btn--danger' : 'btn--primary'}`}
              onClick={confirmAction}
              data-testid="confirm-action"
            >
              {confirmation === 'resign' ? '确认认输' : '确认重开'}
            </button>
          </footer>
        </Modal>
      ) : null}

      {toast ? (
        <div className="toast" role="alert" data-testid="toast">
          <span aria-hidden="true">!</span>
          {toast}
        </div>
      ) : null}
    </div>
  );
}
