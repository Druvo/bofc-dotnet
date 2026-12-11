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
    /// <summary>Ticks from the first touch until the ball hit the ground or the goalkeeper grabbed it.</summary>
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
    /// <summary>The goalkeeper joins in from this many touches, KeeperFirstDelay seconds later.</summary>
    private const int KeeperFromTouch = 30;
    private const double KeeperFirstDelay = 4;
    /// <summary>Seconds between one goalkeeper leaving and the next arriving: GapMin + rng * GapSpread.</summary>
    private const double KeeperGapMin = 10;
    private const double KeeperGapSpread = 8;
    /// <summary>Seconds he takes to drop in from the top (he cannot grab yet), then seconds he chases.</summary>
    private const double KeeperEnter = 0.8;
    private const double KeeperChase = 3.5;
    /// <summary>Chase speed, in pitch heights per second.</summary>
    private const double KeeperSpeed = 0.3;
    /// <summary>He grabs the ball when his gloves come within this many ball radii of its centre.</summary>
    private const double KeeperReach = 1.1;
    /// <summary>From this score the wind keeps blowing while the goalkeeper is in play.</summary>
    private const int BothBossesFrom = 400;
    /// <summary>The script item appears from this many touches, ScriptFirstDelay seconds later.</summary>
    private const int ScriptFromTouch = 15;
    private const double ScriptFirstDelay = 6;
    /// <summary>Seconds between one script item going and the next: GapMin + rng * GapSpread.</summary>
    private const double ScriptGapMin = 14;
    private const double ScriptGapSpread = 10;
    /// <summary>Seconds a script item stays if nobody hits it.</summary>
    private const double ScriptTtl = 7;
    /// <summary>It jumps away when the ball comes within this many (its radius + ball radius).</summary>
    private const double ScriptShy = 3;
    private const double ScriptJumpCooldown = 0.5;
    /// <summary>The autopilot kicks the ball when it falls below this share of the pitch height.</summary>
    private const double AutoKickBelow = 0.55;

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

    /// <summary>Ball radius limits, in pixels.</summary>
    private const double BallMinR = 11, BallMaxR = 28;

    /// <summary>Ball radius for a pitch size: scales with the tighter of its height or width, as
    /// ballRadius in keepyUppyEngine.ts.</summary>
    public static double BallRadius(int width, int height) =>
        Math.Max(BallMinR, Math.Min(BallMaxR, Math.Min(height * 0.075, width * 0.036)));

    public static double Floor(int height) => height - 22;

    private sealed class Star
    {
        public double X, Y, R, Ttl, Age;
    }

    private sealed class ScriptItem
    {
        public double X, Y, R, Age, JumpCooldown;
        public int JumpsLeft;
    }

    private sealed class Keeper
    {
        public double X, Y, T;
    }

    private sealed class Sim(int width, int height, double startY, Rng rng)
    {
        private readonly double _w = width;
        private readonly double _h = height;
        private readonly double _floor = Floor(height);
        public readonly double R = BallRadius(width, height);
        public double X = width / 2.0, Y = startY, Vx, Vy;
        public int Score, Touches, Combo, BestCombo;
        public bool Over;
        private double _wind, _windTimer, _starTimer = 3, _cooldown;
        private List<Star> _stars = new();
        private Keeper? _keeper;
        private double _keeperTimer = KeeperFirstDelay;
        private ScriptItem? _script;
        private double _scriptTimer = ScriptFirstDelay;
        /// <summary>Touches the autopilot still makes by itself; while above 0, taps do nothing.</summary>
        private int _autoKicks;

        private double Gravity => _h * (3.6 + Math.Min(Touches, 60) * 0.045);

        private bool Reaches(double x, double y)
        {
            var dx = x - X;
            var dy = y - Y;
            return Math.Sqrt(dx * dx + dy * dy) <= R * 1.6 && _cooldown <= 0;
        }

        public ReplayHit? Kick(long tick, double x, double y)
        {
            // While the script runs the game plays itself; the browser does not log taps then.
            if (_autoKicks > 0 || !Reaches(x, y)) return null;

            var offset = Math.Max(-1.5, Math.Min(1.5, (x - X) / R));
            var hit = new ReplayHit(tick, (x - X) / R, (y - Y) / R, (_floor - (Y + R)) / _h, Math.Abs(offset) < 0.35);
            ApplyKick(offset);
            return hit;
        }

        /// <summary>A kick with the given offset from the ball's centre, in ball radii; shared by taps and the autopilot.</summary>
        private void ApplyKick(double offset)
        {
            var perfect = Math.Abs(offset) < 0.35;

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
        }

        /// <summary>The autopilot, as autoKick in keepyUppyEngine.ts. Its kicks are not hits: the
        /// verifier's human checks judge only the player's own touches.</summary>
        private void AutoKick()
        {
            if (_autoKicks <= 0 || Vy <= 0 || Y <= _h * AutoKickBelow || _cooldown > 0) return;
            var half = _w / 2;
            ApplyKick((X - half) / half * 0.3);
            _autoKicks -= 1;
        }

        /// <summary>The script item, as updateScriptItem in keepyUppyEngine.ts.</summary>
        private void UpdateScriptItem(double dt)
        {
            if (_script == null)
            {
                if (Touches < ScriptFromTouch || _keeper != null || _autoKicks > 0) return;
                _scriptTimer -= dt;
                if (_scriptTimer > 0) return;
                _scriptTimer = ScriptGapMin + rng.Next() * ScriptGapSpread;
                var r = R;
                var x = r * 2 + rng.Next() * (_w - r * 4);
                var y = _h * 0.22 + rng.Next() * _h * 0.3;
                var jumpsLeft = 2 + (int)Math.Floor(rng.Next() * 3);
                _script = new ScriptItem { X = x, Y = y, R = r, JumpsLeft = jumpsLeft };
                return;
            }
            var it = _script;
            it.Age += dt;
            it.JumpCooldown = Math.Max(0, it.JumpCooldown - dt);
            var dx = it.X - X;
            var dy = it.Y - Y;
            var d = Math.Sqrt(dx * dx + dy * dy);
            if (d < it.R + R)
            {
                _autoKicks = 5 + (int)Math.Floor(rng.Next() * 4);
                _script = null;
                return;
            }
            if (it.JumpsLeft > 0 && it.JumpCooldown <= 0 && d < (it.R + R) * ScriptShy)
            {
                it.X = it.R * 2 + rng.Next() * (_w - it.R * 4);
                it.Y = _h * 0.22 + rng.Next() * _h * 0.3;
                it.JumpsLeft -= 1;
                it.JumpCooldown = ScriptJumpCooldown;
                return;
            }
            if (it.Age >= ScriptTtl) _script = null;
        }

        public void Step()
        {
            const double dt = Dt;
            _cooldown = Math.Max(0, _cooldown - dt);

            Vy += Gravity * dt;
            // One boss at a time: no wind while the goalkeeper is in play, until BothBossesFrom points.
            if (Touches >= WindFromTouch && (_keeper == null || Score >= BothBossesFrom))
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
            UpdateScriptItem(dt);
            AutoKick();
            var grabbed = UpdateKeeper(dt);

            if (grabbed || Y + R >= _floor) Over = true;
        }

        /// <summary>The goalkeeper, as in updateKeeper in keepyUppyEngine.ts. True on the step he grabs the ball.</summary>
        private bool UpdateKeeper(double dt)
        {
            if (_keeper == null)
            {
                if (Touches < KeeperFromTouch || _autoKicks > 0) return false;
                _keeperTimer -= dt;
                if (_keeperTimer > 0) return false;
                _keeperTimer = KeeperGapMin + rng.Next() * KeeperGapSpread;
                var margin = R * 2;
                _keeper = new Keeper { X = margin + rng.Next() * (_w - margin * 2), Y = -R * 3, T = 0 };
                if (Score < BothBossesFrom) _wind = 0;
                return false;
            }
            var k = _keeper;
            k.T += dt;
            if (k.T < KeeperEnter)
            {
                var fromY = -R * 3;
                k.Y = fromY + (_h * 0.3 - fromY) * (k.T / KeeperEnter);
                return false;
            }
            if (k.T >= KeeperEnter + KeeperChase)
            {
                _keeper = null;
                return false;
            }
            var dx = X - k.X;
            var dy = Y - k.Y;
            var d = Math.Sqrt(dx * dx + dy * dy);
            if (d > 0)
            {
                var move = Math.Min(_h * KeeperSpeed * dt, d);
                k.X += dx / d * move;
                k.Y += dy / d * move;
            }
            var ex = X - k.X;
            var ey = Y - k.Y;
            return Math.Sqrt(ex * ex + ey * ey) < R * KeeperReach;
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
