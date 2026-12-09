namespace BofcBackend.Api.Domain.Entities;

/// <summary>
/// One finished run of the dashboard's Keepy-Uppy mini game. Every run is kept, not just a
/// player's best, so the leaderboard can be cut by period (all time, this month) and a player
/// can see how many games they have played. CreatedDate (UTC, set by the audit hook) is when
/// the run was submitted.
/// </summary>
public class GameScore : AuditableEntity
{
    public long Id { get; set; }

    public long PlayerId { get; set; }
    public Player Player { get; set; } = null!;

    /// <summary>Points for the run: touches plus combo bonuses.</summary>
    public int Score { get; set; }

    /// <summary>Times the ball was kept up before it dropped.</summary>
    public int Touches { get; set; }

    /// <summary>Longest run of "perfect" (centre-of-ball) touches.</summary>
    public int BestCombo { get; set; }

    /// <summary>False while a high score waits for an admin to check it; only approved runs count
    /// on the leaderboard. A bot that plays like a person can pass the automatic checks, so a
    /// person has the last word on the scores that would top the board.</summary>
    public bool Approved { get; set; } = true;
}
