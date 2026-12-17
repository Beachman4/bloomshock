import { EngineError, isFlora, validateBoard, type Board, type BoardPiece, type OfflineState } from '@bloomshock/engine';

// Match the server's numbering and preserve the inner 2x2 when columns open.
const expanded = [0, 1, 4, 5, 2, 3, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];

export function bedCell(bedNumber: number, columns: number): number {
  const index = bedNumber - 1;
  const cell = columns === 2 ? (index >= 0 && index < 4 && Number.isInteger(index) ? index : undefined) : expanded[index];
  if (cell === undefined) throw new EngineError('INVALID_BED', 'That bed is locked. Pick another.');
  return cell;
}

export function unlockedCells(unlockedBeds: number, columns: number): readonly number[] {
  return Array.from({ length: unlockedBeds }, (_, index) => bedCell(index + 1, columns));
}

export function occupiedCells(piece: BoardPiece): readonly number[] {
  return isFlora(piece) ? piece.cells : [piece.cell];
}

export function relocate(pieces: readonly BoardPiece[], oldCell: number, destination: number, columns: number): BoardPiece[] {
  return pieces.map(piece => {
    if (!occupiedCells(piece).includes(oldCell)) return piece;
    return isFlora(piece) ? { ...piece, cells: footprint(piece.kind, destination, columns) } : { ...piece, cell: destination };
  });
}

export function footprint(kind: 'flora' | 'titan', cell: number, columns: number): readonly number[] {
  if (kind === 'flora') return [cell];
  if (cell % columns === columns - 1) throw new EngineError('INVALID_BED', 'The Titan needs a 2×2 space.');
  return [cell, cell + 1, cell + columns, cell + columns + 1];
}

export function validateBeds(board: Board, count: number): void {
  validateBoard(board);
  const available = new Set(unlockedCells(count, board.columns));
  if (board.pieces.some(piece => occupiedCells(piece).some(cell => !available.has(cell)))) {
    throw new EngineError('BED_LOCKED', 'That won’t fit. Unlock more beds.');
  }
}

export function resizeBoard(offline: OfflineState, count: number): OfflineState {
  const rows = count > 12 ? 4 : count > 4 ? 3 : 2;
  const columns = rows === 2 ? 2 : 4;
  const map = (cell: number) => columns === offline.board.columns ? cell : bedCell(cell + 1, columns);
  const pieces = offline.board.pieces.map(piece => isFlora(piece)
    ? { ...piece, cells: piece.cells.map(map) } : { ...piece, cell: map(piece.cell) });
  return {
    ...offline, board: { rows, columns, pieces },
    queue: offline.queue.map(strike => ({ ...strike, cell: map(strike.cell),
      ...(strike.from === undefined ? {} : { from: map(strike.from) }) })),
    ...(offline.loginProgress ? { loginProgress: { ...offline.loginProgress, cells: offline.loginProgress.cells.map(map) } } : {}),
  };
}
