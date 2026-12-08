using BofcBackend.Api.Common.Security;
using BofcBackend.Api.Common.Util;
using BofcBackend.Api.Data;
using BofcBackend.Api.Domain.Entities;
using BofcBackend.Api.Features.MiniGame.Models;
using Microsoft.EntityFrameworkCore;

namespace BofcBackend.Api.Features.MiniGame;

/// <summary>Scores and leaderboard for the dashboard mini game - see <see cref="GameScore"/>.</summary>
public class GameScoreService(BofcDbContext db, ICurrentUserService currentUser)
{
    private const int LeaderboardSize = 10;

    public async Task<SubmitGameScoreResponse> SubmitAsync(SubmitGameScoreRequest request)
    {
        var playerId = currentUser.GetPlayerId();
        var score = request.Score!.Value;

        var previousBest = await db.GameScores.AsNoTracking()
            .Where(s => s.PlayerId == playerId)
            .Select(s => (int?)s.Score)
            .MaxAsync();

        db.GameScores.Add(new GameScore
        {
            PlayerId = playerId,
            Score = score,
            Touches = request.Touches!.Value,
            BestCombo = request.BestCombo ?? 0,
        });
        await db.SaveChangesAsync();

        var best = Math.Max(previousBest ?? 0, score);
        return new SubmitGameScoreResponse
        {
            Score = score,
            IsPersonalBest = score > 0 && (previousBest == null || score > previousBest),
            AllTimeRank = await RankOfAsync(db.GameScores.AsNoTracking(), best),
        };
    }

    /// <param name="period">"month" for the current club month, anything else for all time.</param>
    public async Task<GameLeaderboardResponse> GetLeaderboardAsync(string? period)
    {
        var playerId = currentUser.GetPlayerId();
        var isMonth = string.Equals(period, "month", StringComparison.OrdinalIgnoreCase);

        var scores = db.GameScores.AsNoTracking();
        if (isMonth)
        {
            // CreatedDate is UTC; the month boundary is the club's (Dhaka) month.
            var now = ClubTime.Now;
            var monthStartLocal = new DateTime(now.Year, now.Month, 1, 0, 0, 0, DateTimeKind.Unspecified);
            var monthStartUtc = TimeZoneInfo.ConvertTimeToUtc(monthStartLocal, ClubTime.Zone);
            scores = scores.Where(s => s.CreatedDate >= monthStartUtc);
        }

        var perPlayer = scores
            .GroupBy(s => s.PlayerId)
            .Select(g => new
            {
                PlayerId = g.Key,
                BestScore = g.Max(s => s.Score),
                BestTouches = g.Max(s => s.Touches),
                GamesPlayed = g.Count(),
            });

        var top = await perPlayer
            .OrderByDescending(p => p.BestScore).ThenByDescending(p => p.BestTouches).ThenBy(p => p.PlayerId)
            .Take(LeaderboardSize)
            .Join(db.Players, p => p.PlayerId, pl => pl.Id, (p, pl) => new
            {
                p.PlayerId, pl.Name, pl.ProfilePhoto, p.BestScore, p.BestTouches, p.GamesPlayed,
            })
            .ToListAsync();

        var entries = top
            .OrderByDescending(p => p.BestScore).ThenByDescending(p => p.BestTouches).ThenBy(p => p.PlayerId)
            .Select((p, i) => new GameLeaderboardEntry
            {
                Rank = i + 1,
                PlayerId = p.PlayerId,
                PlayerName = p.Name,
                ProfilePhoto = p.ProfilePhoto,
                BestScore = p.BestScore,
                BestTouches = p.BestTouches,
                GamesPlayed = p.GamesPlayed,
            })
            .ToList();

        var mine = await scores.Where(s => s.PlayerId == playerId)
            .GroupBy(s => s.PlayerId)
            .Select(g => new { Best = g.Max(s => s.Score), Count = g.Count() })
            .FirstOrDefaultAsync();

        return new GameLeaderboardResponse
        {
            Period = isMonth ? "month" : "all",
            Entries = entries,
            TotalPlayers = await perPlayer.CountAsync(),
            Me = new GameMyStats
            {
                BestScore = mine?.Best ?? 0,
                GamesPlayed = mine?.Count ?? 0,
                Rank = mine == null ? null : await RankOfAsync(scores, mine.Best),
            },
        };
    }

    /// <summary>1 + the number of players whose best beats <paramref name="score"/>.</summary>
    private static async Task<int> RankOfAsync(IQueryable<GameScore> scores, int score) =>
        1 + await scores.GroupBy(s => s.PlayerId).Select(g => g.Max(s => s.Score)).CountAsync(best => best > score);
}
