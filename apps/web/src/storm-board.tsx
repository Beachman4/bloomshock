import { useMemo } from 'react';
import {
  dailyStormThreats, isFlora, pieceCell, resolveStorm, type Board, type DailyStormAttempt, type Storm, type Wind,
} from '@bloomshock/engine';
import { art, label, pieceArt, pieceLabel } from './art';
import { bedName } from './storm-results';

export const windName: Record<Wind, string> = { N: 'North', E: 'East', S: 'South', W: 'West' };
const windArrow: Record<Wind, string> = { N: '↑', E: '→', S: '↓', W: '←' };
export const weatherMark: Record<Storm['weather'], string> = {
  clear: '☉', rain: '☂', lightning: 'ϟ', frost: '❄', blood_moon: '◒', aurora: '≋',
};
const shortWeather: Record<Storm['weather'], string> = {
  clear: 'Clr', rain: 'Rain', lightning: 'Ltg', frost: 'Frost', blood_moon: 'Moon', aurora: 'Aur',
};

export function BoardView({ board, selected, choose }: {
  board: Board;
  selected: number | undefined;
  choose: ((cell: number) => void) | undefined;
}) {
  function occupant(cell: number) {
    return board.pieces.find(piece => isFlora(piece) ? piece.cells.includes(cell) : piece.cell === cell);
  }

  return <div className="storm-board" role="group" aria-label="Conservatory board"
    style={{ gridTemplateColumns: 'repeat(' + board.columns + ', minmax(0, 1fr))',
      gridTemplateRows: 'repeat(' + board.rows + ', var(--bed-height))' }}>
    {Array.from({ length: board.rows * board.columns }, (_, cell) => {
      const piece = occupant(cell);
      const name = bedName(cell) + (piece ? ', ' + pieceLabel[piece.kind] : ', empty');
      const style = { gridColumn: cell % board.columns + 1, gridRow: Math.floor(cell / board.columns) + 1 };
      const content = <span className="bed-coordinate" aria-hidden="true">{cell + 1}</span>;
      const active = piece && pieceCell(piece) === selected;
      const classes = 'board-cell' + (piece ? ' filled' : '') + (active ? ' selected' : '');
      return choose
        ? <button key={cell} className={classes} style={style} aria-label={name} data-bed={cell} onClick={() => choose(cell)}>{content}</button>
        : <div key={cell} className={classes} style={style} aria-label={name}>{content}</div>;
    })}
    {board.pieces.map(piece => {
      const cell = pieceCell(piece);
      const col = cell % board.columns + 1;
      const row = Math.floor(cell / board.columns) + 1;
      const corner = isFlora(piece) ? Math.max(...piece.cells) : cell;
      const endColumn = corner % board.columns + 2;
      const endRow = Math.floor(corner / board.columns) + 2;
      return <div className={'board-piece ' + piece.kind} key={cell}
        style={{ gridColumn: col + ' / ' + endColumn, gridRow: row + ' / ' + endRow }}
        aria-hidden="true">
        <img src={art(pieceArt[piece.kind])} alt="" />
        {piece.kind === 'copper_reed' && <b>{windArrow[piece.redirect]}</b>}
      </div>;
    })}
  </div>;
}

export function Forecast({ forecast, attempt, current }: {
  forecast: readonly Storm[];
  attempt?: DailyStormAttempt;
  current?: number;
}) {
  const placement = attempt?.placement;
  const storms = attempt?.storms;
  const board = attempt?.board;
  const cells = useMemo(() => placement?.pieces.filter(isFlora).map(pieceCell) ?? [], [placement]);
  const projections = useMemo(() => {
    if (!board) return [];
    let projected = board;
    return forecast.map((storm, index) => {
      const prior = index === 0 ? placement : storms?.[index - 1]?.board;
      const base = index < (storms?.length ?? 0) ? prior ?? projected : projected;
      const odds = new Map(dailyStormThreats(base, storm).map(threat => [threat.cell, threat.shatterPercent]));
      const active = new Set(base.pieces.filter(isFlora).map(pieceCell));
      if (index >= (storms?.length ?? 0)) {
        projected = resolveStorm(base, storm, { nowMs: 0, fixedWeight: true, decideShatter: () => false }).board;
      }
      return { odds, active };
    });
  }, [board, forecast, placement, storms]);

  return <section className="forecast" aria-labelledby="forecast-title">
    <div className="compact-heading"><h3 id="forecast-title">Storm forecast</h3><span>Wind comes from the named direction</span></div>
    <table>
      <caption className="sr-only">Projected shatter odds for each held bed across five storms, assuming survival</caption>
      <thead><tr><th scope="col"><span className="sr-only">Bed</span></th>
        {forecast.map((storm, index) => <th scope="col" key={storm.weather}
          aria-current={index === current ? 'step' : undefined}>
          <span className={'weather-mark weather-' + storm.weather} aria-hidden="true">{weatherMark[storm.weather]}</span>
          <span className="weather-name">{label(storm.weather)}</span>
          <abbr className="weather-short" title={label(storm.weather)} aria-hidden="true">{shortWeather[storm.weather]}</abbr>
          <small><span aria-hidden="true">{storm.wind}</span><span className="sr-only">From {windName[storm.wind]}</span></small>
        </th>)}
      </tr></thead>
      {cells.length > 0 && <tbody>{cells.map(cell => <tr key={cell}>
        <th scope="row">{cell + 1}</th>
        {projections.map(({ odds, active }, index) => {
          const percent = active.has(cell) ? odds.get(cell) ?? 0 : undefined;
          return <td key={index} className={(index === current ? 'current ' : '') + (percent ? 'risk' : '')}>
            {percent === undefined ? <span aria-label="No live bed">—</span> : percent + '%'}
          </td>;
        })}
      </tr>)}</tbody>}
    </table>
    <p className="forecast-note">{cells.length ? 'Shatter odds if held and still alive' : 'Place a plant to see its exact shatter odds'}</p>
  </section>;
}
