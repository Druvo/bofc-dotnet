namespace BofcBackend.Api.Features.MiniGame;

/// <summary>What the client sent for one run, minus the session lookup.</summary>
public sealed record GameRunClaim(
    uint Seed,
    int Width,
    int Height,
    double StartY,
    IReadOnlyList<ReplayTap> Taps,
    int UntrustedTaps,
    int Score,
    int Touches,
    int BestCombo);

/// <param name="ReviewReason">Set when the run is real but its touches look machine-like: it is
/// saved for an admin to judge, never refused, because skilled players with long combos can look
/// like this too.</param>
public sealed record GameRunVerdict(ReplayOutcome? Outcome, string? RejectReason, string? ReviewReason = null)
{
    public bool Accepted => RejectReason == null;
}

/// <summary>
/// Decides whether a submitted Keepy-Uppy run was really played by a person. A run is accepted
/// only if:
/// <list type="number">
/// <item>its tap log replays (see <see cref="GameReplay"/>) to exactly the claimed result, so a
/// made-up score cannot be posted;</item>
/// <item>it took at least as long in real time as the replay says, so it cannot be computed
/// offline and posted at once;</item>
/// <item>every tap came from a real pointer, not a script's dispatchEvent;</item>
/// </list>
/// A run that passes these but whose touches look machine-like (near-perfect aim every time, the
/// same timing or height every time) is accepted but held for admin review, not refused: a good
/// player on a long combo also aims well, and must not lose a real score.
/// Pure: no clock or database, so it can be tested on its own.
/// </summary>
public static class GameRunVerifier
{
    public const int MinWidth = 150, MaxWidth = 2400, MinHeight = 200, MaxHeight = 400;
    public const int MaxTaps = 20_000;
    /// <summary>A run longer than this is not a person playing.</summary>
    public const long MaxTicks = 60L * 60 * GameReplay.SimHz;

    /// <summary>Human checks only judge runs with at least this many touches.</summary>
    public const int HumanCheckFromTouches = 20;
    /// <summary>The share of PERFECT touches no person keeps up over a long run.</summary>
    public const double MaxPerfectShare = 0.95;
    /// <summary>Spread of where on the ball the taps land, in ball radii. People scatter.</summary>
    public const double MinAimSpread = 0.06;
    /// <summary>Spread of the ball's height at each touch, as a share of the pitch height.</summary>
    public const double MinHeightSpread = 0.015;
    /// <summary>Spread of the time between touches, in ticks (1 tick = 1/120 s).</summary>
    public const double MinRhythmSpread = 1.0;
    /// <summary>Allowed clock slack between the replay length and real elapsed time.</summary>
    public const double ClockSlackSeconds = 1.0;

    public static GameRunVerdict Verify(GameRunClaim claim, double secondsSinceSessionStart)
    {
        if (claim.Width is < MinWidth or > MaxWidth || claim.Height is < MinHeight or > MaxHeight)
            return Reject($"pitch size {claim.Width}x{claim.Height} is out of range");
        if (claim.Taps.Count == 0 || claim.Taps.Count > MaxTaps)
            return Reject($"{claim.Taps.Count} taps is out of range");
        if (claim.UntrustedTaps > 0)
            return Reject($"{claim.UntrustedTaps} taps were synthetic events");

        // At the first touch the ball is resting or doing its idle bob above the ground line.
        var restY = GameReplay.Floor(claim.Height) - GameReplay.BallRadius(claim.Width, claim.Height);
        if (!double.IsFinite(claim.StartY) || claim.StartY < restY - claim.Height * 0.08 - 0.5 || claim.StartY > restY + 0.5)
            return Reject($"start height {claim.StartY} is not where the ball rests");

        long previous = 0;
        foreach (var tap in claim.Taps)
        {
            if (tap.T < previous || tap.T > MaxTicks) return Reject("tap ticks are out of order or out of range");
            if (!double.IsFinite(tap.X) || !double.IsFinite(tap.Y)
                || tap.X < -claim.Width || tap.X > 2 * claim.Width || tap.Y < -claim.Height || tap.Y > 2 * claim.Height)
                return Reject("a tap is off the pitch");
            previous = tap.T;
        }

        var outcome = GameReplay.Run(claim.Seed, claim.Width, claim.Height, claim.StartY, claim.Taps, MaxTicks);
        if (outcome.Error != null) return Reject($"replay failed: {outcome.Error}");
        if (outcome.Score != claim.Score || outcome.Touches != claim.Touches || outcome.BestCombo != claim.BestCombo)
            return Reject(
                $"replay gives {outcome.Score} pts / {outcome.Touches} touches / combo {outcome.BestCombo}, "
                + $"client claimed {claim.Score} / {claim.Touches} / {claim.BestCombo}");

        var playedSeconds = (double)outcome.Ticks / GameReplay.SimHz;
        if (secondsSinceSessionStart + ClockSlackSeconds < playedSeconds)
            return Reject($"a {playedSeconds:0.0}s run was submitted {secondsSinceSessionStart:0.0}s after the session started");

        return new GameRunVerdict(outcome, null, LooksScripted(outcome.Hits));
    }

    /// <summary>Null when the touches look like a person's; otherwise what gave the bot away.</summary>
    public static string? LooksScripted(IReadOnlyList<ReplayHit> hits)
    {
        if (hits.Count < HumanCheckFromTouches) return null;

        var perfectShare = hits.Count(h => h.Perfect) / (double)hits.Count;
        if (perfectShare > MaxPerfectShare) return $"{perfectShare:P0} of touches were PERFECT";

        var aimX = StdDev(hits.Select(h => h.OffsetX));
        var aimY = StdDev(hits.Select(h => h.OffsetY));
        if (aimX < MinAimSpread || aimY < MinAimSpread)
            return $"aim spread is {aimX:0.000} x {aimY:0.000} ball radii";

        var height = StdDev(hits.Select(h => h.BallHeight));
        if (height < MinHeightSpread) return $"the ball was touched at the same height every time (spread {height:0.0000})";

        var gaps = hits.Zip(hits.Skip(1), (a, b) => (double)(b.Tick - a.Tick));
        var rhythm = StdDev(gaps);
        if (rhythm < MinRhythmSpread) return $"touches came at a machine-regular rhythm (spread {rhythm:0.00} ticks)";

        return null;
    }

    private static double StdDev(IEnumerable<double> values)
    {
        var list = values.ToList();
        if (list.Count < 2) return double.PositiveInfinity;
        var mean = list.Average();
        return Math.Sqrt(list.Sum(v => (v - mean) * (v - mean)) / list.Count);
    }

    private static GameRunVerdict Reject(string reason) => new(null, reason);
}
