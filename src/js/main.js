const board = document.querySelector('#hero-board');
if (board) {
  const pieces = ['♜','♞','♝','♛','♚','♝','♞','♜','♟','♟','♟','♟','♟','♟','♟','♟'];
  for (let i=0;i<16;i++) { const square=document.createElement('div'); square.className='board-square'; square.textContent=pieces[i]; board.append(square); }
}