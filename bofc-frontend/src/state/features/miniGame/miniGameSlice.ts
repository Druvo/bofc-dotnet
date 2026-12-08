import apiSlice from "../../api/apiSlice";
import { BasicResType } from "../../responesTypes";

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

    submitGameScore: builder.mutation<
      BasicResType & { content: SubmitGameScoreResult },
      { score: number; touches: number; bestCombo: number }
    >({
      query: (body) => ({
        url: `/mini-game/scores`,
        method: "POST",
        body,
      }),
      invalidatesTags: ["miniGameLeaderboard"],
    }),
  }),
});

export const { useGetGameLeaderboardQuery, useSubmitGameScoreMutation } = miniGameApi;

export default miniGameApi;
