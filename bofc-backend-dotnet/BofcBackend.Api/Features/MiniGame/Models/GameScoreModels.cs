using System.ComponentModel.DataAnnotations;

namespace BofcBackend.Api.Features.MiniGame.Models;

public class SubmitGameScoreRequest
{
    [Required, Range(0, 100_000)]
    public int? Score { get; set; }

    [Required, Range(0, 20_000)]
    public int? Touches { get; set; }

    [Range(0, 20_000)]
    public int? BestCombo { get; set; }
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
    public int AllTimeRank { get; set; }
}
