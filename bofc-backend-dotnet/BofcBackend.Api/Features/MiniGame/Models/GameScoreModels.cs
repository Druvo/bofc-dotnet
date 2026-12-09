using System.ComponentModel.DataAnnotations;

namespace BofcBackend.Api.Features.MiniGame.Models;

public class StartGameSessionResponse
{
    public Guid SessionId { get; set; }
    /// <summary>Seeds the game's random choices; the server replays the run with it.</summary>
    public int Seed { get; set; }
}

public class GameTapDto
{
    /// <summary>Fixed-step tick (1/120 s) since the first touch.</summary>
    public long T { get; set; }
    public double X { get; set; }
    public double Y { get; set; }
}

/// <summary>A finished run: the claimed result plus the tap log the server replays to check it.</summary>
public class SubmitGameScoreRequest
{
    [Required]
    public Guid? SessionId { get; set; }

    [Required, Range(0, 100_000)]
    public int? Score { get; set; }

    [Required, Range(0, 20_000)]
    public int? Touches { get; set; }

    [Range(0, 20_000)]
    public int? BestCombo { get; set; }

    [Required, Range(1, 10_000)]
    public int? Width { get; set; }

    [Required, Range(1, 10_000)]
    public int? Height { get; set; }

    [Required]
    public double? StartY { get; set; }

    [Required, MaxLength(GameRunVerifier.MaxTaps)]
    public List<GameTapDto>? Taps { get; set; }

    [Range(0, int.MaxValue)]
    public int UntrustedTaps { get; set; }
}

public class GameLeaderboardEntry
{
    public int Rank { get; set; }
    public long PlayerId { get; set; }
    public string PlayerName { get; set; } = string.Empty;
    public string? ProfilePhoto { get; set; }
    public int BestScore { get; set; }
    public int BestTouches { get; set; }
    public int GamesPlayed { get; set; }
}

public class GameMyStats
{
    public int BestScore { get; set; }
    public int GamesPlayed { get; set; }
    /// <summary>Null until the player has a run in the period.</summary>
    public int? Rank { get; set; }
    /// <summary>The player's high scores still waiting for an admin (all time).</summary>
    public int PendingReviews { get; set; }
}

/// <summary>A high-score run waiting for an admin to approve or reject it.</summary>
public class GamePendingReview
{
    public long Id { get; set; }
    public long PlayerId { get; set; }
    public string PlayerName { get; set; } = string.Empty;
    public string? ProfilePhoto { get; set; }
    public int Score { get; set; }
    public int Touches { get; set; }
    public int BestCombo { get; set; }
    /// <summary>UTC.</summary>
    public DateTime PlayedAt { get; set; }
}

public class GameLeaderboardResponse
{
    /// <summary>"all" or "month".</summary>
    public string Period { get; set; } = "all";
    public List<GameLeaderboardEntry> Entries { get; set; } = new();
    public GameMyStats Me { get; set; } = new();
    public int TotalPlayers { get; set; }
}

public class SubmitGameScoreResponse
{
    public int Score { get; set; }
    /// <summary>True when this run beat the player's previous all-time best.</summary>
    public bool IsPersonalBest { get; set; }
    /// <summary>True when the score is high enough to wait for an admin before it counts.</summary>
    public bool PendingReview { get; set; }
    public int AllTimeRank { get; set; }
}
