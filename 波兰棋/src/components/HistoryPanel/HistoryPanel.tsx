import { useEffect, useRef } from 'react';
import type { GameEvent, GameState } from '../../game/core/types';
import { eventToText } from '../../game/engine/events';

interface HistoryPanelProps {
  state: GameState;
}

function eventSymbol(event: GameEvent): string {
  switch (event.type) {
    case 'PieceMoved':
      return '→';
    case 'PieceCaptured':
      return '×';
    case 'PieceDied':
      return event.cause === 'capture' ? '×' : '†';
    case 'FusionOccurred':
      return '✦';
    case 'TransformationOccurred':
      return '▲';
    case 'PassiveTriggered':
      return '◎';
    case 'GameEnded':
      return '■';
  }
}

function eventTone(event: GameEvent): string {
  switch (event.type) {
    case 'PieceCaptured':
      return 'capture';
    case 'PieceDied':
      return event.cause === 'capture' ? 'capture' : 'direct';
    case 'FusionOccurred':
      return 'fusion';
    case 'TransformationOccurred':
      return 'transform';
    case 'PassiveTriggered':
      return 'passive';
    case 'GameEnded':
      return 'end';
    default:
      return 'move';
  }
}

/** 对局记录：按时间顺序显示移动、吃子、直接死亡、合成、变身与胜负。 */
export default function HistoryPanel({ state }: HistoryPanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [state.history.length]);

  return (
    <section className="rail-card history-panel" aria-labelledby="history-title">
      <header className="rail-card__head">
        <div>
          <p className="eyebrow">对局记录</p>
          <h2 id="history-title">落子与结算</h2>
        </div>
        <span className="rail-count">{state.history.length} 手</span>
      </header>

      <div className="history-scroll" ref={scrollRef} data-testid="history-list">
        {state.history.length === 0 ? (
          <div className="history-empty">
            <span className="history-empty__mark" aria-hidden="true">
              ✦
            </span>
            <p>对局刚刚开始。</p>
            <span>走出第一步后，走法、吃子、技能与被动都会记录在这里。</span>
          </div>
        ) : (
          <ol className="history-list">
            {state.history.map((record, index) => {
              const detailEvents = record.events.filter(
                (event) =>
                  event.type !== 'PieceMoved' &&
                  !(event.type === 'PieceDied' && event.cause === 'capture'),
              );
              return (
                <li
                  key={`${record.turn}-${index}`}
                  className={`history-item history-item--${record.player}`}
                  data-testid={`history-item-${index}`}
                >
                  <div className="history-item__meta">
                    <span className="history-turn">第 {record.turn} 回合</span>
                    <span className={`history-player history-player--${record.player}`}>
                      {state.setup.players[record.player].name}
                    </span>
                    {record.action.type === 'ACTIVE_SKILL' ? (
                      <span className="history-kind">主动技能</span>
                    ) : record.action.type === 'RESIGN' ? (
                      <span className="history-kind">认输</span>
                    ) : null}
                  </div>
                  <p className="history-summary">{record.summary}</p>
                  {detailEvents.length > 0 ? (
                    <ul className="history-events">
                      {detailEvents.map((event, eventIndex) => (
                        <li
                          key={eventIndex}
                          className={`history-event history-event--${eventTone(event)}`}
                        >
                          <span className="history-event__mark" aria-hidden="true">
                            {eventSymbol(event)}
                          </span>
                          <span>{eventToText(state, event)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </section>
  );
}
