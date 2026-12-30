// Opening moves are only prescribed while both players remain on the selected line.
export function nextWhiteOpeningMove(line, index) {
  const expected = line[index];
  return expected?.color === 'w' ? expected : null;
}

export function advanceOpeningLine(line, index, playedMove) {
  const expected = line[index];
  if (expected && playedMove &&
      expected.color === playedMove.color &&
      expected.san === playedMove.san) {
    return index + 1;
  }
  return line.length;
}
