namespace BofcBackend.Api.Domain.Entities;

/// <summary>
/// A one-use ticket for one ranked Keepy-Uppy run. The server picks the seed that drives every
/// random choice in the game's physics, and records when it was issued, so a submitted run can
/// be replayed and timed (see Features/MiniGame/GameRunVerifier). A player holds at most a few
/// open sessions (one per open tab); starting one more closes the oldest.
/// </summary>
public class GameSession
{
    public Guid Id { get; set; }

    public long PlayerId { get; set; }
    public Player Player { get; set; } = null!;

    public int Seed { get; set; }

    /// <summary>UTC.</summary>
    public DateTime IssuedAt { get; set; }

    /// <summary>UTC. Set when a run was submitted under it (or it was replaced); then it cannot be used again.</summary>
    public DateTime? ClosedAt { get; set; }

    /// <summary>"accepted", "replaced", or "rejected: why" - kept so an admin can see what the checks caught.</summary>
    public string? Outcome { get; set; }
}
