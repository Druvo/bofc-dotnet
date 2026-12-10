namespace BofcBackend.Api.Features.MiniGame;

/// <summary>One logged tap: the fixed-step tick it landed before, and where, in world units.</summary>
public readonly record struct ReplayTap(long T, double X, double Y);

/// <summary>A tap that touched the ball, with what the verifier needs to judge whether a human made it.</summary>
public readonly record struct ReplayHit(long Tick, double OffsetX, double OffsetY, double BallHeight, bool Perfect);

public sealed class ReplayOutcome
{
    public int Score { get; init; }
    public int Touches { get; init; }
    public int BestCombo { get; init; }
    /// <summary>Ticks from the first touch until the ball hit the ground.</summary>
    public long Ticks { get; init; }
    public List<ReplayHit> Hits { get; init; } = new();
    /// <summary>Null when the replay is a valid run; otherwise why it is not.</summary>
    public string? Error { get; init; }
}

/// <summary>
/// Server copy of the Keepy-Uppy physics (bofc-frontend/.../miniGame/keepyUppyEngine.ts). Given
/// the session seed and the tap log it replays a run step for step and scores it itself, so a
/// posted score is never trusted. The two must stay identical, operation for operation: same
/// fixed step, same order of rng calls, same arithmetic (both sides are IEEE doubles, and only
/// + - * / and sqrt are used, which round the same way in V8 and .NET).
/// </summary>
public static class GameReplay
{
    public const int SimHz = 120;
    private const double Dt = 1.0 / SimHz;
    private const int ComboCap = 10;
    private const int StarPoints = 5;
    private const int WindFromTouch = 20;
    /// <summary>Each WindStepPoints points make new gusts WindStepGain stronger, up to WindMaxSteps steps.</summary>
    private const int WindStepPoints = 50;
    private const double WindStepGain = 0.2;
    private const int WindMaxSteps = 10;
    private const int StarsFromTouch = 5;
    private const double KickCooldown = 0.12;

    /// <summary>mulberry32, bit for bit the same as seededRng in keepyUppyEngine.ts.</summary>
    public sealed class Rng(uint seed)
    {
        private uint _a = seed;

        public double Next()
        {
            unchecked
            {
                _a += 0x6D2B79F5;
                var t = (_a ^ (_a >> 15)) * (1u | _a);
                t = (t + (t ^ (t >> 7)) * (61u | t)) ^ t;
                return (t ^ (t >> 14)) / 4294967296.0;
            }
        }
    }

    public static double BallRadius(int height) => Math.Max(16, Math.Min(28, height * 0.075));

    public static double Floor(int height) => height - 22;

    private sealed class Star
    {
        public double X, Y, R, Ttl, Age;
    }

    private sealed class Sim(int width, int height, double startY, Rng rng)
    {
        private readonly double _w = width;
        private readonly double _h = height;
        private readonly double _floor = Floor(height);
        public readonly double R = BallRadius(height);
        public double X = width / 2.0, Y = startY, Vx, Vy;
        public int Score, Touches, Combo, BestCombo;
        public bool Over;
        private double _wind, _windTimer, _starTimer = 3, _cooldown;
        private List<Star> _stars = new();

        private double Gravity => _h * (3.6 + Math.Min(Touches, 60) * 0.045);

        private bool Reaches(double x, double y)
        {
            var dx = x - X;
            var dy = y - Y;
            return Math.Sqrt(dx * dx + dy * dy) <= R * 1.6 && _cooldown <= 0;
        }

        public ReplayHit? Kick(long tick, double x, double y)
        {
            if (!Reaches(x, y)) return null;

            var offset = Math.Max(-1.5, Math.Min(1.5, (x - X) / R));
            var perfect = Math.Abs(offset) < 0.35;
            var hit = new ReplayHit(tick, (x - X) / R, (y - Y) / R, (_floor - (Y + R)) / _h, perfect);

            Vy = -Math.Sqrt(2 * Gravity * _h * (0.5 + rng.Next() * 0.12));
            Vx = Vx * 0.25 - offset * _h * 1.3 + (rng.Next() - 0.5) * _h * 0.15;
            _cooldown = KickCooldown;

            Touches += 1;
            var points = 1;
            if (perfect)
            {
                Combo += 1;
                BestCombo = Math.Max(BestCombo, Combo);
                if (Combo >= 2) points += Math.Min(Combo, ComboCap);
            }
            else
            {
                Combo = 0;
            }
            Score += points;
            return hit;
        }

        public void Step()
        {
            const double dt = Dt;
            _cooldown = Math.Max(0, _cooldown - dt);

            Vy += Gravity * dt;
            if (Touches >= WindFromTouch)
            {
                _windTimer -= dt;
                if (_windTimer <= 0)
                {
                    _windTimer = 3 + rng.Next() * 3;
                    var windScale = 1 + WindStepGain * Math.Min(WindMaxSteps, Score / WindStepPoints);
                    _wind = (rng.Next() - 0.5) * _h * 1.2 * windScale;
                }
                Vx += _wind * dt;
            }
            Vx *= 1 - 0.25 * dt;
            X += Vx * dt;
            Y += Vy * dt;

            if (X - R < 0)
            {
                X = R;
                Vx = Math.Abs(Vx) * 0.8;
            }
            else if (X + R > _w)
            {
                X = _w - R;
                Vx = -Math.Abs(Vx) * 0.8;
            }
            if (Y - R < 0)
            {
                Y = R;
                Vy = Math.Abs(Vy) * 0.5;
            }

            UpdateStars(dt);

            if (Y + R >= _floor) Over = true;
        }

        private void UpdateStars(double dt)
        {
            if (Touches >= StarsFromTouch)
            {
                _starTimer -= dt;
                if (_starTimer <= 0 && _stars.Count == 0)
                {
                    _starTimer = 5 + rng.Next() * 4;
                    var r = R * 0.7;
                    var x = r * 2 + rng.Next() * (_w - r * 4);
                    var y = _h * 0.12 + rng.Next() * _h * 0.4;
                    _stars.Add(new Star { X = x, Y = y, R = r, Ttl = 6, Age = 0 });
                }
            }
            foreach (var s in _stars)
            {
                s.Age += dt;
                var dx = s.X - X;
                var dy = s.Y - Y;
                if (Math.Sqrt(dx * dx + dy * dy) < s.R + R)
                {
                    s.Age = s.Ttl;
                    Score += StarPoints;
                }
            }
            _stars = _stars.Where(s => s.Age < s.Ttl).ToList();
        }
    }

    /// <summary>
    /// Replays a run. Taps must be in order; the first must touch the ball at tick 0 (a run starts
    /// on its first touch), and none may come after the ball hit the ground.
    /// </summary>
    public static ReplayOutcome Run(uint seed, int width, int height, double startY, IReadOnlyList<ReplayTap> taps, long maxTicks)
    {
        if (taps.Count == 0 || taps[0].T != 0) return Fail("the run does not start with a tap at tick 0");

        var sim = new Sim(width, height, startY, new Rng(seed));
        var hits = new List<ReplayHit>();
        var next = 0;
        long tick = 0;
        for (; tick <= maxTicks; tick++)
        {
            while (next < taps.Count && taps[next].T == tick)
            {
                var tap = taps[next];
                var hit = sim.Kick(tick, tap.X, tap.Y);
                if (hit is { } h) hits.Add(h);
                else if (next == 0) return Fail("the first tap does not touch the ball");
                next++;
            }
            if (next < taps.Count && taps[next].T < tick) return Fail("taps are out of order");

            sim.Step();
            if (sim.Over) break;
        }

        if (!sim.Over) return Fail("the ball never dropped");
        if (next < taps.Count) return Fail("taps after the ball dropped");

        return new ReplayOutcome
        {
            Score = sim.Score,
            Touches = sim.Touches,
            BestCombo = sim.BestCombo,
            Ticks = tick + 1,
            Hits = hits,
        };
    }

    private static ReplayOutcome Fail(string error) => new() { Error = error };
}
