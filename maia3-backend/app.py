import os, sys, asyncio
from contextlib import asynccontextmanager
import chess
import chess.engine
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

MODEL = os.getenv("MAIA_MODEL", "maia3-5m")
DEFAULT_ELO = int(os.getenv("BOT_ELO", "600"))
ENGINE = None
LOCK = asyncio.Lock()

class MoveRequest(BaseModel):
    moves: list[str] = Field(default_factory=list)
    elo: int = Field(default=DEFAULT_ELO, ge=400, le=2500)

@asynccontextmanager
async def lifespan(app):
    global ENGINE
    command = [sys.executable, "-m", "maia3.uci", "--model", MODEL,
               "--device", "cpu", "--no-use-amp", "--use-uci-history"]
    ENGINE = await asyncio.to_thread(chess.engine.SimpleEngine.popen_uci, command)
    yield
    if ENGINE is not None:
        await asyncio.to_thread(ENGINE.quit)

app = FastAPI(title="Maia-3 Chessbot", lifespan=lifespan)
app.mount("/static", StaticFiles(directory="static"), name="static")

@app.get("/")
def index():
    return FileResponse("static/index.html")

@app.get("/api/status")
async def status():
    return {"ok": ENGINE is not None, "model": MODEL, "default_elo": DEFAULT_ELO}

@app.post("/api/move")
async def move(req: MoveRequest):
    if ENGINE is None:
        raise HTTPException(503, "Maia-3 is starting.")
    board = chess.Board()
    try:
        for uci in req.moves:
            board.push_uci(uci)
    except ValueError:
        raise HTTPException(400, "Invalid move history.")
    if board.is_game_over():
        raise HTTPException(409, "Game is already over.")
    async with LOCK:
        try:
            await asyncio.to_thread(ENGINE.configure, {"Elo": req.elo})
            result = await asyncio.to_thread(ENGINE.play, board, chess.engine.Limit(nodes=1))
        except Exception as exc:
            raise HTTPException(500, "Maia-3 engine error: " + str(exc))
    if result.move is None:
        raise HTTPException(500, "Maia-3 returned no move.")
    return {"uci": result.move.uci(), "san": board.san(result.move),
            "elo": req.elo, "model": MODEL}
