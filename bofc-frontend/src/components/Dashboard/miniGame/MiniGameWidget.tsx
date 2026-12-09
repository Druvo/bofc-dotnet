import React, { useCallback, useEffect, useRef, useState } from "react";
import { useSelector } from "react-redux";
import { Popconfirm } from "antd";
import { TrophyOutlined, DownOutlined, UpOutlined, FireOutlined, DeleteOutlined } from "@ant-design/icons";
import { selectUserId, selectUserRoles } from "../../../state/slices/loginInfoSlice";
import {
  GameSession,
  LeaderboardPeriod,
  SubmitGameScoreResult,
  useDeletePlayerGameScoresMutation,
  useGetGameLeaderboardQuery,
  useStartGameSessionMutation,
  useSubmitGameScoreMutation,
} from "../../../state/features/miniGame/miniGameSlice";
import { toAbsolutePlayerPhotoUrl } from "../../../utils/playerPhotoUtils";
import Avatar from "../../CommonAtoms/Avatar";
import { KeepyUppyGame, RunResult } from "./keepyUppyEngine";

const COLLAPSED_KEY = "bofc.miniGame.collapsed";
const MEDALS = ["#facc15", "#cbd5e1", "#d97706"];

/** Canvas + animation loop for one KeepyUppyGame. Reports each finished run. */
const GameCanvas: React.FC<{ best: number; session: GameSession | null; onRunEnd: (r: RunResult) => void }> = ({
  best,
  session,
  onRunEnd,
}) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const bestRef = useRef(best);
  const onRunEndRef = useRef(onRunEnd);
  const gameRef = useRef<KeepyUppyGame | null>(null);

  bestRef.current = best;
  onRunEndRef.current = onRunEnd;

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const game = new KeepyUppyGame((r) => onRunEndRef.current(r));
    gameRef.current = game;

    const fit = () => {
      const width = wrap.clientWidth;
      const height = Math.round(Math.max(240, Math.min(320, width * 0.55)));
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      game.resize(width, height);
    };
    fit();
    game.reset();
    const ro = new ResizeObserver(fit);
    ro.observe(wrap);

    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      game.update((now - last) / 1000);
      last = now;
      game.draw(ctx, bestRef.current);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  // The next run is played under this session; the game takes it when the run starts.
  useEffect(() => {
    gameRef.current?.setSession(session ? { id: session.sessionId, seed: session.seed } : null);
  }, [session]);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    // isTrusted is false for events a script dispatched; the server refuses runs that have any.
    gameRef.current?.tap(e.clientX - rect.left, e.clientY - rect.top, e.nativeEvent.isTrusted);
    e.preventDefault();
  };

  return (
    <div ref={wrapRef} className="w-full overflow-hidden rounded-xl">
      <canvas
        ref={canvasRef}
        onPointerDown={onPointerDown}
        className="block w-full cursor-pointer select-none"
        style={{ touchAction: "manipulation" }}
        aria-label="Keepy-Uppy mini game: tap the ball to keep it in the air"
      />
    </div>
  );
};

const Leaderboard: React.FC<{ lastResult: SubmitGameScoreResult | null }> = ({ lastResult }) => {
  const [period, setPeriod] = useState<LeaderboardPeriod>("all");
  const myId = Number(useSelector(selectUserId));
  const roles: string[] = useSelector(selectUserRoles) ?? [];
  const isAdmin = roles.includes("ADMIN") || roles.includes("SUPERADMIN");
  const [deleteScores] = useDeletePlayerGameScoresMutation();
  const { data, isLoading, isError } = useGetGameLeaderboardQuery({ period });
  const board = data?.content;

  return (
    <div className="flex h-full flex-col">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h4 className="flex items-center gap-2 text-sm font-semibold text-gray-800 dark:text-white/90">
          <TrophyOutlined className="text-warning-500" /> Leaderboard
        </h4>
        <div className="flex rounded-lg bg-gray-100 p-0.5 text-theme-xs dark:bg-white/5">
          {(["all", "month"] as LeaderboardPeriod[]).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setPeriod(p)}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                period === p
                  ? "bg-white text-gray-800 shadow-theme-xs dark:bg-white/10 dark:text-white"
                  : "text-gray-500 hover:text-gray-700 dark:text-gray-400"
              }`}
            >
              {p === "all" ? "All time" : "This month"}
            </button>
          ))}
        </div>
      </div>

      <div className="mb-3 grid grid-cols-3 gap-2 text-center">
        {[
          { label: "Your best", value: board?.me.bestScore ?? 0 },
          { label: "Your rank", value: board?.me.rank ? `#${board.me.rank}` : "–" },
          { label: "Games", value: board?.me.gamesPlayed ?? 0 },
        ].map((s) => (
          <div key={s.label} className="rounded-lg bg-gray-50 px-2 py-1.5 dark:bg-white/5">
            <div className="text-base font-bold text-gray-800 dark:text-white/90">{s.value}</div>
            <div className="text-[11px] text-gray-500 dark:text-gray-400">{s.label}</div>
          </div>
        ))}
      </div>

      {lastResult && (
        <div
          className={`mb-3 rounded-lg px-3 py-2 text-theme-xs ${
            lastResult.isPersonalBest
              ? "bg-warning-50 text-warning-700 dark:bg-warning-500/15 dark:text-warning-400"
              : "bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300"
          }`}
        >
          {lastResult.isPersonalBest ? (
            <>
              <FireOutlined /> New personal best: <b>{lastResult.score}</b>. You're #{lastResult.allTimeRank} all time.
            </>
          ) : (
            <>
              Last run: <b>{lastResult.score}</b> pts. Keep going!
            </>
          )}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {isLoading ? (
          <p className="py-6 text-center text-theme-xs text-gray-400">Loading…</p>
        ) : isError ? (
          <p className="py-6 text-center text-theme-xs text-gray-400">Couldn't load the leaderboard.</p>
        ) : !board || board.entries.length === 0 ? (
          <p className="py-6 text-center text-theme-xs text-gray-400">
            No scores {period === "month" ? "this month" : "yet"}. Be the first!
          </p>
        ) : (
          <ol className="space-y-1">
            {board.entries.map((e) => {
              const isMe = e.playerId === myId;
              return (
                <li
                  key={e.playerId}
                  className={`flex items-center gap-2.5 rounded-lg px-2 py-1.5 ${
                    isMe ? "bg-brand-50 ring-1 ring-brand-200 dark:bg-brand-500/15 dark:ring-brand-500/30" : ""
                  }`}
                >
                  <span
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold"
                    style={
                      e.rank <= 3
                        ? { background: MEDALS[e.rank - 1], color: "#1f2937" }
                        : { color: "var(--color-gray-500, #6b7280)" }
                    }
                  >
                    {e.rank}
                  </span>
                  <Avatar src={toAbsolutePlayerPhotoUrl(e.profilePhoto)} name={e.playerName} seed={e.playerId} size={26} />
                  <span className="min-w-0 flex-1 truncate text-sm text-gray-700 dark:text-gray-300">
                    {e.playerName}
                    {isMe && <span className="ml-1 text-theme-xs text-brand-500">(you)</span>}
                  </span>
                  <span className="text-right">
                    <span className="block text-sm font-bold text-gray-800 dark:text-white/90">{e.bestScore}</span>
                    <span className="block text-[10px] leading-none text-gray-400">{e.bestTouches} touches</span>
                  </span>
                  {isAdmin && (
                    <Popconfirm
                      title={`Remove all of ${e.playerName}'s scores?`}
                      description="Every run they played is deleted. This cannot be undone."
                      okText="Remove"
                      okButtonProps={{ danger: true }}
                      onConfirm={() => deleteScores({ playerId: e.playerId })}
                    >
                      <button
                        type="button"
                        className="shrink-0 rounded p-1 text-gray-400 hover:bg-error-50 hover:text-error-500 dark:hover:bg-error-500/15"
                        aria-label={`Remove ${e.playerName}'s scores`}
                        title="Remove this player's scores (admin)"
                      >
                        <DeleteOutlined />
                      </button>
                    </Popconfirm>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </div>
      {board && board.totalPlayers > board.entries.length && (
        <p className="mt-2 text-center text-[11px] text-gray-400">{board.totalPlayers} players have played</p>
      )}
    </div>
  );
};

/** Dashboard header strip: the Keepy-Uppy mini game with a club leaderboard beside it.
 * Collapsible, and the choice is remembered on this device. */
const MiniGameWidget: React.FC = () => {
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSED_KEY) === "1");
  const [lastResult, setLastResult] = useState<SubmitGameScoreResult | null>(null);
  const [submitScore] = useSubmitGameScoreMutation();
  const { data } = useGetGameLeaderboardQuery({ period: "all" });
  const best = data?.content?.me.bestScore ?? 0;

  const toggle = () => {
    setCollapsed((c) => {
      localStorage.setItem(COLLAPSED_KEY, c ? "0" : "1");
      return !c;
    });
  };

  const [startSession] = useStartGameSessionMutation();
  const [session, setSession] = useState<GameSession | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const requestSession = useCallback(() => {
    setSession(null);
    startSession()
      .unwrap()
      .then((res) => setSession(res.content))
      .catch((err) => {
        setSession(null);
        setNotice(err?.data?.message ?? "Couldn't reach the server: your next run won't be ranked.");
      });
  }, [startSession]);

  // Each ranked run needs a fresh one-use session from the server.
  useEffect(() => {
    if (!collapsed) requestSession();
  }, [collapsed, requestSession]);

  const onRunEnd = useCallback(
    (r: RunResult) => {
      // The next run's session is asked for at once, so it is ready when the player taps again.
      // The server keeps a few sessions open per player, so this never closes the session of the
      // run being submitted.
      requestSession();
      if (r.touches === 0) return;
      if (!r.replay) {
        setLastResult(null);
        setNotice("That run wasn't ranked: it started before the server was ready.");
        return;
      }
      setNotice(null);
      submitScore({ score: r.score, touches: r.touches, bestCombo: r.bestCombo, ...r.replay })
        .unwrap()
        .then((res) => setLastResult(res.content))
        .catch((err) => {
          setLastResult(null);
          setNotice(err?.data?.message ?? "Couldn't save that run.");
        });
    },
    [submitScore, requestSession]
  );

  return (
    <div className="mb-6 overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-theme-xs dark:border-[var(--color-rule)] dark:bg-[var(--color-paper-3)]">
      <button
        type="button"
        onClick={toggle}
        className="flex w-full items-center justify-between px-4 py-3 text-left"
        aria-expanded={!collapsed}
      >
        <span className="flex items-center gap-2">
          <span className="text-lg" aria-hidden>
            ⚽
          </span>
          <span className="text-sm font-semibold text-gray-800 dark:text-white/90">Keepy-Uppy</span>
          <span className="hidden text-theme-xs text-gray-400 sm:inline">
            Half-time challenge · your best: <b className="text-gray-600 dark:text-gray-300">{best}</b>
          </span>
        </span>
        <span className="flex items-center gap-1 text-theme-xs text-gray-500 dark:text-gray-400">
          {collapsed ? "Play" : "Hide"} {collapsed ? <DownOutlined /> : <UpOutlined />}
        </span>
      </button>

      {!collapsed && (
        <div className="grid grid-cols-1 gap-4 px-4 pb-4 lg:grid-cols-12">
          <div className="min-w-0 lg:col-span-8">
            <GameCanvas best={best} session={session} onRunEnd={onRunEnd} />
            {notice && (
              <p className="mt-2 rounded-lg bg-error-50 px-3 py-2 text-theme-xs text-error-700 dark:bg-error-500/15 dark:text-error-400">
                {notice}
              </p>
            )}
            <p className="mt-2 text-theme-xs text-gray-400">
              Tap the ball to kick it. Where you hit it decides where it goes: dead centre is a PERFECT touch and
              builds a combo. Grab stars for +5. It gets faster, and windy after 20 touches.
            </p>
          </div>
          <div className="min-w-0 lg:col-span-4 lg:max-h-[360px]">
            <Leaderboard lastResult={lastResult} />
          </div>
        </div>
      )}
    </div>
  );
};

export default MiniGameWidget;
