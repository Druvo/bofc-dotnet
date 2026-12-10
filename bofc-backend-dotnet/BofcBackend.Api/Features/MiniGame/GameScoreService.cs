using System.Net;
using System.Security.Cryptography;
using BofcBackend.Api.Common.Exceptions;
using BofcBackend.Api.Common.Security;
using BofcBackend.Api.Common.Util;
using BofcBackend.Api.Data;
using BofcBackend.Api.Domain.Entities;
using BofcBackend.Api.Features.MiniGame.Models;
using Microsoft.EntityFrameworkCore;

namespace BofcBackend.Api.Features.MiniGame;

/// <summary>Scores and leaderboard for the dashboard mini game - see <see cref="GameScore"/>.
/// A score is saved only for a run played under a server session whose tap log passes
/// <see cref="GameRunVerifier"/>.</summary>
public class GameScoreService(
    BofcDbContext db, ICurrentUserService currentUser, IConfiguration config, ILogger<GameScoreService> logger)
{
    private const int LeaderboardSize = 10;
    /// <summary>A session must be used within this time. Long, because the dashboard can sit open
    /// for hours before a run; the real-time check does not depend on it.</summary>
    private static readonly TimeSpan SessionLifetime = TimeSpan.FromHours(12);
    /// <summary>Open sessions a player may hold: one per open dashboard tab or device, within reason.
    /// Starting one more closes the oldest, never the newest few, so a run in progress keeps its own.</summary>
    private const int MaxOpenSessions = 5;
    /// <summary>At most this many sessions per player in <see cref="RateWindow"/>.</summary>
    private const int MaxSessionsPerWindow = 60;
    private static readonly TimeSpan RateWindow = TimeSpan.FromMinutes(10);
    private const string RejectedMessage =
        "This run could not be verified as played by hand, so it was not saved.";

    /// <summary>Opens the one-use session the next run is played under, and closes any open one.</summary>
    public async Task<StartGameSessionResponse> StartSessionAsync()
    {
        var playerId = currentUser.GetPlayerId();
        var now = DateTime.UtcNow;

        // Old sessions are only needed for the rate limit; keep a day for an admin to look at.
        await db.GameSessions.Where(s => s.PlayerId == playerId && s.IssuedAt < now.AddDays(-1)).ExecuteDeleteAsync();

        var recent = await db.GameSessions.CountAsync(s => s.PlayerId == playerId && s.IssuedAt >= now - RateWindow);
        if (recent >= MaxSessionsPerWindow)
            throw new BadRequestException("Too many games in a short time. Take a break and try again in a few minutes.",
                HttpStatusCode.TooManyRequests);

        // Few open sessions per player, so runs cannot be prepared in bulk. Closing all of them here
        // broke games in progress: a second tab, or the next-run request racing the score submit,
        // closed the session of the run being played.
        var toClose = await db.GameSessions
            .Where(s => s.PlayerId == playerId && s.ClosedAt == null)
            .OrderByDescending(s => s.IssuedAt)
            .Skip(MaxOpenSessions - 1)
            .Select(s => s.Id)
            .ToListAsync();
        if (toClose.Count > 0)
            await db.GameSessions.Where(s => toClose.Contains(s.Id))
                .ExecuteUpdateAsync(u => u.SetProperty(s => s.ClosedAt, now).SetProperty(s => s.Outcome, "replaced"));

        var session = new GameSession
        {
            Id = Guid.NewGuid(),
            PlayerId = playerId,
            Seed = RandomNumberGenerator.GetInt32(int.MaxValue),
            IssuedAt = now,
        };
        db.GameSessions.Add(session);
        await db.SaveChangesAsync();
        return new StartGameSessionResponse { SessionId = session.Id, Seed = session.Seed };
    }

    public async Task<SubmitGameScoreResponse> SubmitAsync(SubmitGameScoreRequest request)
    {
        var playerId = currentUser.GetPlayerId();
        var now = DateTime.UtcNow;

        // Close the session in the same statement that checks it, so it can be used only once.
        var sessionId = request.SessionId!.Value;
        var claimed = await db.GameSessions
            .Where(s => s.Id == sessionId && s.PlayerId == playerId && s.ClosedAt == null && s.IssuedAt > now - SessionLifetime)
            .ExecuteUpdateAsync(u => u.SetProperty(s => s.ClosedAt, now));
        if (claimed == 0)
            throw new BadRequestException("This game session has expired or was already used. Start a new game.");
        var session = await db.GameSessions.SingleAsync(s => s.Id == sessionId);

        var verdict = GameRunVerifier.Verify(
            new GameRunClaim(
                (uint)session.Seed,
                request.Width!.Value,
                request.Height!.Value,
                request.StartY!.Value,
                request.Taps!.Select(t => new ReplayTap(t.T, t.X, t.Y)).ToList(),
                request.UntrustedTaps,
                request.Score!.Value,
                request.Touches!.Value,
                request.BestCombo ?? 0),
            (now - session.IssuedAt).TotalSeconds);

        var outcome = !verdict.Accepted ? $"rejected: {verdict.RejectReason}"
            : verdict.ReviewReason != null ? $"held for review: {verdict.ReviewReason}"
            : "accepted";
        session.Outcome = outcome.Length > 300 ? outcome[..300] : outcome;
        if (!verdict.Accepted)
        {
            await db.SaveChangesAsync();
            logger.LogWarning("Mini game run rejected for player {PlayerId}, session {SessionId}: {Reason}",
                playerId, sessionId, verdict.RejectReason);
            throw new BadRequestException(RejectedMessage);
        }

        var run = verdict.Outcome!;
        var score = run.Score;

        var approvedScores = db.GameScores.AsNoTracking().Where(s => s.Approved);
        var previousBest = await approvedScores
            .Where(s => s.PlayerId == playerId)
            .Select(s => (int?)s.Score)
            .MaxAsync();

        var needsReview = score > ReviewAboveScore || verdict.ReviewReason != null;
        db.GameScores.Add(new GameScore
        {
            PlayerId = playerId,
            Score = score,
            Touches = run.Touches,
            BestCombo = run.BestCombo,
            Approved = !needsReview,
        });
        await db.SaveChangesAsync();
        if (needsReview)
            logger.LogInformation("Mini game run of {Score} by player {PlayerId} waits for admin review ({Reason})",
                score, playerId, verdict.ReviewReason ?? "high score");

        var best = needsReview ? previousBest ?? 0 : Math.Max(previousBest ?? 0, score);
        return new SubmitGameScoreResponse
        {
            Score = score,
            PendingReview = needsReview,
            IsPersonalBest = !needsReview && score > 0 && (previousBest == null || score > previousBest),
            AllTimeRank = await RankOfAsync(approvedScores, best),
        };
    }

    /// <summary>Scores above this wait for an admin before they count (config MiniGame:ReviewAboveScore).</summary>
    private int ReviewAboveScore => config.GetValue("MiniGame:ReviewAboveScore", DefaultReviewAboveScore);
    public const int DefaultReviewAboveScore = 300;

    /// <summary>Admin: high-score runs waiting for a decision, newest first.</summary>
    public async Task<List<GamePendingReview>> GetPendingReviewsAsync() =>
        await db.GameScores.AsNoTracking()
            .Where(s => !s.Approved)
            .OrderByDescending(s => s.CreatedDate)
            .Join(db.Players, s => s.PlayerId, p => p.Id, (s, p) => new GamePendingReview
            {
                Id = s.Id,
                PlayerId = s.PlayerId,
                PlayerName = p.Name,
                ProfilePhoto = p.ProfilePhoto,
                Score = s.Score,
                Touches = s.Touches,
                BestCombo = s.BestCombo,
                PlayedAt = s.CreatedDate,
            })
            .ToListAsync();

    /// <summary>Admin: let a waiting run onto the leaderboard.</summary>
    public async Task ApproveAsync(long scoreId)
    {
        var changed = await db.GameScores.Where(s => s.Id == scoreId && !s.Approved)
            .ExecuteUpdateAsync(u => u.SetProperty(s => s.Approved, true));
        if (changed == 0) throw new ResourceNotFoundException("No run waiting for review with that id.");
        logger.LogInformation("Admin {AdminId} approved mini game run {ScoreId}", currentUser.GetPlayerId(), scoreId);
    }

    /// <summary>Admin: throw a waiting run away.</summary>
    public async Task RejectAsync(long scoreId)
    {
        var removed = await db.GameScores.Where(s => s.Id == scoreId && !s.Approved).ExecuteDeleteAsync();
        if (removed == 0) throw new ResourceNotFoundException("No run waiting for review with that id.");
        logger.LogWarning("Admin {AdminId} rejected mini game run {ScoreId}", currentUser.GetPlayerId(), scoreId);
    }

    /// <param name="period">"month" for the current club month, anything else for all time.</param>
    public async Task<GameLeaderboardResponse> GetLeaderboardAsync(string? period)
    {
        var playerId = currentUser.GetPlayerId();
        var isMonth = string.Equals(period, "month", StringComparison.OrdinalIgnoreCase);

        var scores = db.GameScores.AsNoTracking().Where(s => s.Approved);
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
                PendingReviews = await db.GameScores.CountAsync(s => s.PlayerId == playerId && !s.Approved),
            },
        };
    }

    /// <summary>Admin moderation: removes the run the leaderboard shows for a player (their best approved
    /// run). Their other runs stay, so the board then shows their next score. Returns how many were
    /// removed: 1, or 0 when the player has no approved run.</summary>
    public async Task<int> DeletePlayerScoresAsync(long playerId)
    {
        var topId = await db.GameScores
            .Where(s => s.PlayerId == playerId && s.Approved)
            .OrderByDescending(s => s.Score)
            .ThenByDescending(s => s.Touches)
            .ThenByDescending(s => s.Id)
            .Select(s => (long?)s.Id)
            .FirstOrDefaultAsync();
        if (topId is null) return 0;
        var removed = await db.GameScores.Where(s => s.Id == topId).ExecuteDeleteAsync();
        logger.LogWarning("Admin {AdminId} removed the top mini game score (run {RunId}) of player {PlayerId}",
            currentUser.GetPlayerId(), topId, playerId);
        return removed;
    }

    /// <summary>1 + the number of players whose best beats <paramref name="score"/>.</summary>
    private static async Task<int> RankOfAsync(IQueryable<GameScore> scores, int score) =>
        1 + await scores.GroupBy(s => s.PlayerId).Select(g => g.Max(s => s.Score)).CountAsync(best => best > score);
}
