using System.Text.Json;
using BofcBackend.Api.Features.MiniGame;

// Keepy-Uppy anti-cheat. Fixtures/keepy-uppy-replays.json holds runs played by the real browser
// engine (keepyUppyEngine.ts, driven headless by simulated players): "human" players aim
// loosely and react at varied heights, "skilled" and "bot" players hit dead centre every time.
// The server replay must score every one of them exactly as the browser did, accept the human
// runs outright, and hold the scripted ones for admin review (never refuse them: a skilled
// person on a long combo can look the same).
public static class GameRunVerifierTests
{
    private sealed record FixtureTap(long T, double X, double Y);

    private sealed record FixtureRun(
        uint Seed, string Style, int Width, int Height, double StartY,
        List<FixtureTap> Taps, int UntrustedTaps, int Score, int Touches, int BestCombo);

    private static readonly Lazy<List<FixtureRun>> Runs = new(() =>
        JsonSerializer.Deserialize<List<FixtureRun>>(
            File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Fixtures", "keepy-uppy-replays.json")),
            new JsonSerializerOptions { PropertyNameCaseInsensitive = true })!);

    private static GameRunClaim Claim(FixtureRun r) => new(
        r.Seed, r.Width, r.Height, r.StartY,
        r.Taps.Select(t => new ReplayTap(t.T, t.X, t.Y)).ToList(),
        r.UntrustedTaps, r.Score, r.Touches, r.BestCombo);

    /// <summary>Plenty of real time: the run was not submitted early.</summary>
    private const double LongAfter = 3600;

    private static FixtureRun LongHumanRun() =>
        Runs.Value.First(r => r.Style == "human" && r.Touches >= GameRunVerifier.HumanCheckFromTouches);

    public static (string Name, Func<Task> Run)[] All =>
    [
        ("the server replay scores every browser run exactly as the browser did", async () =>
        {
            if (Runs.Value.Count < 30) throw new Exception($"expected the fixture runs, got {Runs.Value.Count}");
            foreach (var r in Runs.Value)
            {
                var o = GameReplay.Run(r.Seed, r.Width, r.Height, r.StartY,
                    r.Taps.Select(t => new ReplayTap(t.T, t.X, t.Y)).ToList(), GameRunVerifier.MaxTicks);
                if (o.Error != null || o.Score != r.Score || o.Touches != r.Touches || o.BestCombo != r.BestCombo)
                    throw new Exception(
                        $"{r.Style} {r.Width}x{r.Height} seed {r.Seed}: browser {r.Score}/{r.Touches}/{r.BestCombo}, "
                        + $"server {o.Score}/{o.Touches}/{o.BestCombo} {o.Error}");
            }
        }),
        ("human-looking runs are accepted", async () =>
        {
            foreach (var r in Runs.Value.Where(r => r.Style == "human"))
            {
                var v = GameRunVerifier.Verify(Claim(r), LongAfter);
                if (!v.Accepted) throw new Exception($"human run {r.Width}x{r.Height} seed {r.Seed} rejected: {v.RejectReason}");
                if (v.ReviewReason != null) throw new Exception($"human run {r.Width}x{r.Height} seed {r.Seed} held for review: {v.ReviewReason}");
            }
        }),
        ("runs that hit dead centre every time are held for review, not refused", async () =>
        {
            var bots = Runs.Value.Where(r => r.Style != "human" && r.Touches >= GameRunVerifier.HumanCheckFromTouches).ToList();
            if (bots.Count < 10) throw new Exception($"expected long bot runs, got {bots.Count}");
            foreach (var r in bots)
            {
                var v = GameRunVerifier.Verify(Claim(r), LongAfter);
                if (!v.Accepted) throw new Exception($"{r.Style} run {r.Width}x{r.Height} seed {r.Seed} was refused: {v.RejectReason}");
                if (v.ReviewReason == null) throw new Exception($"{r.Style} run {r.Width}x{r.Height} seed {r.Seed} ({r.Score} pts) was not held for review");
            }
        }),
        ("a posted score that the taps do not earn is refused", async () =>
        {
            var r = LongHumanRun();
            ExpectRejected(GameRunVerifier.Verify(Claim(r with { Score = r.Score + 1 }), LongAfter), "replay gives");
            ExpectRejected(GameRunVerifier.Verify(Claim(r with { Score = 99_999, Touches = 5_000 }), LongAfter), "replay gives");
        }),
        ("the same taps under another seed do not replay to the same run", async () =>
        {
            var r = LongHumanRun();
            var v = GameRunVerifier.Verify(Claim(r with { Seed = r.Seed + 1 }), LongAfter);
            if (v.Accepted) throw new Exception("a replay was accepted under the wrong seed");
        }),
        ("a run submitted faster than it could be played is refused", async () =>
        {
            var r = LongHumanRun();
            var played = (r.Taps[^1].T + 1.0) / GameReplay.SimHz;
            ExpectRejected(GameRunVerifier.Verify(Claim(r), played / 2), "submitted");
            if (!GameRunVerifier.Verify(Claim(r), played + 5).Accepted)
                throw new Exception("a run submitted after its real play time was refused");
        }),
        ("a run with script-dispatched taps is refused", async () =>
        {
            var r = LongHumanRun();
            ExpectRejected(GameRunVerifier.Verify(Claim(r with { UntrustedTaps = 1 }), LongAfter), "synthetic");
        }),
        ("an empty or made-up tap log is refused", async () =>
        {
            var r = LongHumanRun();
            ExpectRejected(GameRunVerifier.Verify(Claim(r with { Taps = [] }), LongAfter), "taps is out of range");
            var late = r.Taps.Append(new FixtureTap(r.Taps[^1].T + 100_000, 10, 10)).ToList();
            ExpectRejected(GameRunVerifier.Verify(Claim(r with { Taps = late }), LongAfter), "replay failed");
            var shuffled = r.Taps.AsEnumerable().Reverse().ToList();
            ExpectRejected(GameRunVerifier.Verify(Claim(r with { Taps = shuffled }), LongAfter), "out of order");
        }),
        ("a ball that does not start on the ground is refused", async () =>
        {
            var r = LongHumanRun();
            ExpectRejected(GameRunVerifier.Verify(Claim(r with { StartY = r.Height * 0.2 }), LongAfter), "start height");
        }),
    ];

    private static void ExpectRejected(GameRunVerdict v, string reasonContains)
    {
        if (v.Accepted) throw new Exception($"expected a rejection containing \"{reasonContains}\", but the run was accepted");
        if (!v.RejectReason!.Contains(reasonContains))
            throw new Exception($"expected a rejection containing \"{reasonContains}\", got \"{v.RejectReason}\"");
    }
}
