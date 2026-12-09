import apiSlice from "../../api/apiSlice";
import { BasicResType } from "../../responesTypes";
import type { RunReplay } from "../../../components/Dashboard/miniGame/keepyUppyEngine";

const apiWithTags = apiSlice.enhanceEndpoints({
  addTagTypes: ["miniGameLeaderboard"],
});

export type LeaderboardPeriod = "all" | "month";

export interface GameLeaderboardEntry {
  rank: number;
  playerId: number;
  playerName: string;
  profilePhoto?: string | null;
  bestScore: number;
  bestTouches: number;
  gamesPlayed: number;
}

export interface GameLeaderboard {
  period: LeaderboardPeriod;
  entries: GameLeaderboardEntry[];
  me: { bestScore: number; gamesPlayed: number; rank?: number | null };
  totalPlayers: number;
}

export interface GameSession {
  sessionId: string;
  seed: number;
}

export interface SubmitGameScoreResult {
  score: number;
  isPersonalBest: boolean;
  allTimeRank: number;
}

/** Dashboard Keepy-Uppy mini game: runs are submitted on game over, the leaderboard is the
 * best run per player (all time, or this club month). */
export const miniGameApi = apiWithTags.injectEndpoints({
  endpoints: (builder) => ({
    getGameLeaderboard: builder.query<BasicResType & { content: GameLeaderboard }, { period: LeaderboardPeriod }>({
      query: ({ period }) => ({
        url: `/mini-game/leaderboard`,
        method: "GET",
        params: { period },
      }),
      providesTags: ["miniGameLeaderboard"],
    }),

    /** A one-use server session (seed) for the next run; only runs played under one are ranked. */
    startGameSession: builder.mutation<BasicResType & { content: GameSession }, void>({
      query: () => ({
        url: `/mini-game/sessions`,
        method: "POST",
      }),
    }),

    /** The claimed result plus the tap log; the server replays it and saves its own score. */
    submitGameScore: builder.mutation<
      BasicResType & { content: SubmitGameScoreResult },
      { score: number; touches: number; bestCombo: number } & RunReplay
    >({
      query: (body) => ({
        url: `/mini-game/scores`,
        method: "POST",
        body,
      }),
      invalidatesTags: ["miniGameLeaderboard"],
    }),

    /** Admin only: remove every run of one player from the leaderboard. */
    deletePlayerGameScores: builder.mutation<BasicResType & { content: { removed: number } }, { playerId: number }>({
      query: ({ playerId }) => ({
        url: `/mini-game/scores/players/${playerId}`,
        method: "DELETE",
      }),
      invalidatesTags: ["miniGameLeaderboard"],
    }),
  }),
});

export const {
  useGetGameLeaderboardQuery,
  useStartGameSessionMutation,
  useSubmitGameScoreMutation,
  useDeletePlayerGameScoresMutation,
} = miniGameApi;

export default miniGameApi;
