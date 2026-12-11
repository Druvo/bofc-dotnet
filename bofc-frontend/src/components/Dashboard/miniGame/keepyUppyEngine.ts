// Keepy-Uppy: tap the ball to keep it off the ground. Pure game state + canvas drawing, no
// React - the widget owns the animation loop and feeds pointer taps in.
//
// Anti-cheat: a ranked run is played under a one-use server session whose seed drives every
// random choice in the physics. On game over the widget sends the tap log, and the server
// replays it to compute the score itself - see the backend's GameReplay.cs / GameRunVerifier.cs.
//
// Scoring: +1 per touch. A touch near the middle of the ball is "perfect" and builds a combo;
// each perfect touch adds the combo (capped) on top. Stars that drift in add +5 when the ball
// passes through them. Gravity rises with every touch, and wind starts blowing after 20. Each
// 50 points makes new gusts 20% stronger, up to 3x. From 30 touches a goalkeeper sometimes dives
// in from the top and chases the ball: if he grabs it the run is over, and if he runs out of
// time he swears and leaves. The wind drops while he is in play, until 400 points.
// From 15 touches a round "script" face sometimes pops up and jumps away when the ball comes
// near. Hit it and "SCRIPTS RUN ENABLED": the game kicks the ball by itself for 5 to 8 touches,
// then hands control back. Taps do nothing while the script runs.

export type Phase = "idle" | "playing" | "over";

interface Ball {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  rot: number;
}

interface Star {
  x: number;
  y: number;
  r: number;
  ttl: number;
  age: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  color: string;
  size: number;
}

/** A streak of air that blows across the pitch, so the player can see the wind. Visual only. */
interface Gust {
  x: number;
  y: number;
  len: number;
  speed: number;
  alpha: number;
}

/** The round face that turns on the autopilot. Part of the replayed physics, except the visual fields. */
interface ScriptItem {
  x: number;
  y: number;
  r: number;
  age: number;
  jumpsLeft: number;
  jumpCooldown: number;
  /** Visual only: which face to show, and where it jumped from, for the jump animation. */
  face: number;
  fromX: number;
  fromY: number;
  jumpAnim: number;
}

/** The goalkeeper while he is in play. Part of the replayed physics. */
interface Keeper {
  x: number;
  y: number;
  /** Seconds since he appeared. */
  t: number;
}

/** The goalkeeper after his turn: swearing on the way out, or running off with the ball. Visual only. */
interface KeeperExit {
  x: number;
  y: number;
  t: number;
  carrying: boolean;
  dir: number;
  curse: string;
}

interface FloatText {
  x: number;
  y: number;
  text: string;
  color: string;
  life: number;
}

/** One tap during a run: the fixed-step tick it landed before, and where, in world units. */
export interface TapRecord {
  t: number;
  x: number;
  y: number;
}

/** Everything the server needs to replay a run and work out the score itself. */
export interface RunReplay {
  sessionId: string;
  width: number;
  height: number;
  startY: number;
  taps: TapRecord[];
  /** Taps that came from script (event.isTrusted false), not from a real pointer. */
  untrustedTaps: number;
}

export interface RunResult {
  score: number;
  touches: number;
  bestCombo: number;
  /** Null when the run had no server session, so it cannot be ranked. */
  replay: RunReplay | null;
}

// The physics below is replayed tap for tap on the server (GameReplay.cs) to check a submitted
// score, so it must stay deterministic: a fixed time step, the seeded rng for anything random,
// and plain + - * / sqrt only. Math.random is fine for visuals (particles, shake) only.
// Change a rule here and change GameReplay.cs the same way, or every run will be rejected.
export const SIM_HZ = 120;
const DT = 1 / SIM_HZ;
const COMBO_CAP = 10;
const STAR_POINTS = 5;
const WIND_FROM_TOUCH = 20;
/** Each WIND_STEP_POINTS points make new gusts WIND_STEP_GAIN stronger, up to WIND_MAX_STEPS steps. */
const WIND_STEP_POINTS = 50;
const WIND_STEP_GAIN = 0.2;
const WIND_MAX_STEPS = 10;
const STARS_FROM_TOUCH = 5;
const KICK_COOLDOWN = 0.12;
/** Ball radius limits, in pixels. */
const BALL_MIN_R = 11;
const BALL_MAX_R = 28;
/** The goalkeeper joins in from this many touches, KEEPER_FIRST_DELAY seconds later. */
const KEEPER_FROM_TOUCH = 30;
const KEEPER_FIRST_DELAY = 4;
/** Seconds between one goalkeeper leaving and the next arriving: GAP_MIN + rng * GAP_SPREAD. */
const KEEPER_GAP_MIN = 10;
const KEEPER_GAP_SPREAD = 8;
/** Seconds he takes to drop in from the top (he cannot grab yet), then seconds he chases. */
const KEEPER_ENTER = 0.8;
const KEEPER_CHASE = 3.5;
/** Chase speed, in pitch heights per second. */
const KEEPER_SPEED = 0.3;
/** He grabs the ball when his gloves come within this many ball radii of its centre. */
const KEEPER_REACH = 1.1;
/** From this score the wind keeps blowing while the goalkeeper is in play. */
const BOTH_BOSSES_FROM = 400;
/** The script item appears from this many touches, SCRIPT_FIRST_DELAY seconds later. */
const SCRIPT_FROM_TOUCH = 15;
const SCRIPT_FIRST_DELAY = 6;
/** Seconds between one script item going and the next: GAP_MIN + rng * GAP_SPREAD. */
const SCRIPT_GAP_MIN = 14;
const SCRIPT_GAP_SPREAD = 10;
/** Seconds a script item stays if nobody hits it. */
const SCRIPT_TTL = 7;
/** It jumps away when the ball comes within this many (its radius + ball radius). */
const SCRIPT_SHY = 3;
const SCRIPT_JUMP_COOLDOWN = 0.5;
/** The autopilot kicks the ball when it falls below this share of the pitch height. */
const AUTO_KICK_BELOW = 0.55;
const CURSES = ["#@$%!", "&%#@!!", "@#!*%?!", "$#@&!"];

/**
 * Ball radius for a pitch size: it scales with the pitch, by whichever of its height or width is
 * tighter, so a narrow phone pitch gets a smaller ball. Same as BallRadius in GameReplay.cs.
 */
export function ballRadius(w: number, h: number): number {
  return Math.max(BALL_MIN_R, Math.min(BALL_MAX_R, h * 0.075, w * 0.036));
}

/** mulberry32: a small seeded PRNG, ported exactly in GameReplay.cs. */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class KeepyUppyGame {
  phase: Phase = "idle";
  score = 0;
  touches = 0;
  combo = 0;
  bestCombo = 0;

  /** World size: fixed for a run, so the replay matches whatever the window does. */
  private w = 600;
  private h = 300;
  /** Canvas size in CSS pixels. */
  private viewW = 600;
  private viewH = 300;
  private ball: Ball = { x: 300, y: 150, vx: 0, vy: 0, r: 22, rot: 0 };
  private stars: Star[] = [];
  private particles: Particle[] = [];
  private gusts: Gust[] = [];

  /** Called when the ball picks up a star (for a sound). */
  onStar?: () => void;
  /** Called when the ball hits a script item and the autopilot starts (for a sound). */
  onScript?: () => void;
  private texts: FloatText[] = [];
  private wind = 0;
  private windTimer = 0;
  private keeper: Keeper | null = null;
  private keeperTimer = KEEPER_FIRST_DELAY;
  private keeperExit: KeeperExit | null = null;
  private scriptItem: ScriptItem | null = null;
  private scriptTimer = SCRIPT_FIRST_DELAY;
  /** Touches the autopilot still makes by itself; while above 0, taps do nothing. */
  private autoKicks = 0;
  /** Visual only: the faces shown on script items. */
  private faces: HTMLImageElement[] = [];
  /** True while the developer tools look open: taps do nothing (see utils/devtoolsGuard). */
  private locked = false;
  /** True when the run ended because the goalkeeper took the ball. */
  private grabbed = false;
  private starTimer = 3;
  private cooldown = 0;
  private time = 0;
  private shake = 0;
  private overAt = 0;
  private acc = 0;

  private rng: () => number = Math.random;
  private runSession: { id: string; seed: number } | null = null;
  private tick = 0;
  private startY = 0;
  private taps: TapRecord[] = [];
  private untrustedTaps = 0;

  /**
   * @param takeSession called when a run starts: hands over the server session the run is played
   * under, or null (then the run is not ranked). The widget keeps the session, so nothing outside
   * needs a handle on this object - see GameCanvas, which keeps it out of reach of page scripts.
   */
  constructor(
    private onGameOver: (result: RunResult) => void,
    private takeSession: () => { id: string; seed: number } | null
  ) {}

  resize(w: number, h: number) {
    this.viewW = w;
    this.viewH = h;
    if (this.phase === "playing") return; // the world keeps its size until the ball drops
    this.w = Math.round(w);
    this.h = Math.round(h);
    this.ball.r = ballRadius(this.w, this.h);
    this.ball.x = this.w / 2;
    this.restBall();
  }

  private get floor() {
    return this.h - 22;
  }

  private get gravity() {
    return this.h * (3.6 + Math.min(this.touches, 60) * 0.045);
  }

  private restBall() {
    this.ball.y = this.floor - this.ball.r;
    this.ball.vy = 0;
    this.ball.vx = 0;
  }

  /** Lock or unlock the game; while locked, taps do nothing. */
  setLocked(locked: boolean) {
    this.locked = locked;
  }

  /** Pictures for the script items (visual only). */
  setFaces(faces: HTMLImageElement[]) {
    this.faces = faces;
  }

  /** Back to the start screen, ball resting mid-pitch. */
  reset() {
    this.phase = "idle";
    this.score = 0;
    this.touches = 0;
    this.combo = 0;
    this.bestCombo = 0;
    this.stars = [];
    this.gusts = [];
    this.wind = 0;
    this.windTimer = 0;
    this.keeper = null;
    this.keeperTimer = KEEPER_FIRST_DELAY;
    this.keeperExit = null;
    this.scriptItem = null;
    this.scriptTimer = SCRIPT_FIRST_DELAY;
    this.autoKicks = 0;
    this.grabbed = false;
    this.starTimer = 3;
    this.cooldown = 0;
    this.tick = 0;
    this.taps = [];
    this.untrustedTaps = 0;
    this.runSession = null;
    this.rng = Math.random;
    this.resize(this.viewW, this.viewH);
    this.ball.rot = 0;
  }

  /** A tap at (x, y) in CSS pixels. Returns true if it touched the ball. */
  tap(cssX: number, cssY: number, trusted = true): boolean {
    if (this.phase === "over") {
      // Ignore the taps that were already on their way when the ball landed.
      if (this.time - this.overAt > 0.7) this.reset();
      return false;
    }
    if (this.locked) return false;
    // While the script runs the game plays itself: taps do nothing and are not logged.
    if (this.phase === "playing" && this.autoKicks > 0) return false;
    const x = (cssX * this.w) / this.viewW;
    const y = (cssY * this.h) / this.viewH;
    const b = this.ball;

    if (this.phase === "idle") {
      if (!this.reaches(x, y)) return false;
      // The run starts on the first touch: from here every tap is logged for the replay.
      this.phase = "playing";
      this.runSession = this.takeSession();
      this.rng = this.runSession ? seededRng(this.runSession.seed) : Math.random;
      this.startY = b.y;
      this.tick = 0;
      this.taps = [];
      this.untrustedTaps = 0;
    }
    this.taps.push({ t: this.tick, x, y });
    if (!trusted) this.untrustedTaps += 1;
    return this.kick(x, y);
  }

  private reaches(x: number, y: number) {
    const b = this.ball;
    const dx = x - b.x;
    const dy = y - b.y;
    return Math.sqrt(dx * dx + dy * dy) <= b.r * 1.6 && this.cooldown <= 0;
  }

  private kick(x: number, y: number): boolean {
    const b = this.ball;
    if (!this.reaches(x, y)) return false;

    // Where on the ball you hit decides the sideways push: tap left of centre, ball goes right.
    this.applyKick(Math.max(-1.5, Math.min(1.5, (x - b.x) / b.r)));
    return true;
  }

  /** A kick with the given offset from the ball's centre, in ball radii; shared by taps and the autopilot. */
  private applyKick(offset: number) {
    const b = this.ball;
    const perfect = Math.abs(offset) < 0.35;

    b.vy = -Math.sqrt(2 * this.gravity * this.h * (0.5 + this.rng() * 0.12));
    b.vx = b.vx * 0.25 - offset * this.h * 1.3 + (this.rng() - 0.5) * this.h * 0.15;
    this.cooldown = KICK_COOLDOWN;

    this.touches += 1;
    let points = 1;
    if (perfect) {
      this.combo += 1;
      this.bestCombo = Math.max(this.bestCombo, this.combo);
      if (this.combo >= 2) points += Math.min(this.combo, COMBO_CAP);
      this.addText(b.x, b.y - b.r - 8, this.combo >= 2 ? `PERFECT x${this.combo}` : "PERFECT", "#facc15");
    } else {
      this.combo = 0;
    }
    this.score += points;
    if (points > 1) this.addText(b.x + 30, b.y - b.r - 26, `+${points}`, "#ffffff");

    this.burst(b.x, b.y + b.r * 0.6, perfect ? "#facc15" : "#ffffff", perfect ? 16 : 8);
    if (this.touches % 10 === 0) this.addText(this.w / 2, this.h * 0.32, `${this.touches} TOUCHES!`, "#86efac");
  }

  /** The autopilot: kicks the falling ball near its centre, steering it back to the middle. */
  private autoKick() {
    const b = this.ball;
    if (this.autoKicks <= 0 || b.vy <= 0 || b.y <= this.h * AUTO_KICK_BELOW || this.cooldown > 0) return;
    const half = this.w / 2;
    this.applyKick(((b.x - half) / half) * 0.3);
    this.autoKicks -= 1;
    if (this.autoKicks === 0) this.addText(this.w / 2, this.h * 0.4, "SCRIPT ENDED - YOUR TURN", "#67e8f9");
  }

  /** Advance by real elapsed seconds, in fixed steps so the run can be replayed exactly. */
  update(elapsed: number) {
    // A hidden tab can come back with a huge gap; don't fast-forward through it.
    this.acc += Math.min(Math.max(elapsed, 0), 0.25);
    while (this.acc >= DT) {
      this.acc -= DT;
      this.step();
    }
  }

  private step() {
    const dt = DT;
    this.time += dt;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.shake = Math.max(0, this.shake - dt * 30);
    const b = this.ball;

    if (this.phase === "playing") {
      this.tick += 1;
      b.vy += this.gravity * dt;
      // One boss at a time: no wind while the goalkeeper is in play, until BOTH_BOSSES_FROM points.
      if (this.touches >= WIND_FROM_TOUCH && (!this.keeper || this.score >= BOTH_BOSSES_FROM)) {
        this.windTimer -= dt;
        if (this.windTimer <= 0) {
          this.windTimer = 3 + this.rng() * 3;
          const windScale = 1 + WIND_STEP_GAIN * Math.min(WIND_MAX_STEPS, Math.floor(this.score / WIND_STEP_POINTS));
          this.wind = (this.rng() - 0.5) * this.h * 1.2 * windScale;
          if (Math.abs(this.wind) > this.h * 0.2) {
            this.addText(this.w / 2, this.h * 0.24, this.wind > 0 ? "GUST →" : "← GUST", "#bae6fd");
          }
        }
        b.vx += this.wind * dt;
      }
      b.vx *= 1 - 0.25 * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.rot += (b.vx / b.r) * dt;

      if (b.x - b.r < 0) {
        b.x = b.r;
        b.vx = Math.abs(b.vx) * 0.8;
      } else if (b.x + b.r > this.w) {
        b.x = this.w - b.r;
        b.vx = -Math.abs(b.vx) * 0.8;
      }
      if (b.y - b.r < 0) {
        b.y = b.r;
        b.vy = Math.abs(b.vy) * 0.5;
      }

      this.updateStars(dt);
      this.updateScriptItem(dt);
      this.autoKick();
      const grabbed = this.updateKeeper(dt);

      if (grabbed || b.y + b.r >= this.floor) {
        if (grabbed) {
          const k = this.keeper!;
          this.grabbed = true;
          this.keeper = null;
          this.keeperExit = { x: k.x, y: k.y, t: 0, carrying: true, dir: k.x < this.w / 2 ? -1 : 1, curse: "" };
          b.vx = 0;
          b.vy = 0;
          this.addText(k.x, k.y - b.r * 2, "GRABBED!", "#f472b6");
        } else {
          b.y = this.floor - b.r;
          b.vy = -b.vy * 0.35;
          this.burst(b.x, this.floor, "#a3e635", 18);
        }
        this.phase = "over";
        this.overAt = this.time;
        this.shake = 8;
        this.stars = [];
        const s = this.runSession;
        this.onGameOver({
          score: this.score,
          touches: this.touches,
          bestCombo: this.bestCombo,
          replay: s
            ? {
                sessionId: s.id,
                width: this.w,
                height: this.h,
                startY: this.startY,
                taps: this.taps,
                untrustedTaps: this.untrustedTaps,
              }
            : null,
        });
      }
    } else {
      // Settle after a drop; on the start screen do a little idle bob.
      if (this.phase === "over" && this.grabbed) {
        // The ball goes wherever the goalkeeper carries it.
        if (this.keeperExit) {
          b.x = this.keeperExit.x;
          b.y = this.keeperExit.y + b.r * 0.2;
        }
      } else if (this.phase === "over") {
        b.vy += this.gravity * dt;
        b.y += b.vy * dt;
        b.vx *= 1 - 2 * dt;
        b.x += b.vx * dt;
        b.rot += (b.vx / b.r) * dt;
        if (b.y + b.r >= this.floor) {
          b.y = this.floor - b.r;
          b.vy = Math.abs(b.vy) > 40 ? -b.vy * 0.4 : 0;
        }
      } else {
        b.y = this.floor - b.r - Math.abs(Math.sin(this.time * 3)) * this.h * 0.08;
      }
    }

    for (const p of this.particles) {
      p.life -= dt;
      p.vy += this.h * 1.5 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    this.particles = this.particles.filter((p) => p.life > 0);
    this.updateGusts(dt);
    this.updateKeeperExit(dt);
    for (const t of this.texts) {
      t.life -= dt;
      t.y -= 40 * dt;
    }
    this.texts = this.texts.filter((t) => t.life > 0);
  }

  /** True while the wind is strong enough to show and to matter. */
  private get windy(): boolean {
    return this.phase === "playing" && this.touches >= WIND_FROM_TOUCH && Math.abs(this.wind) > this.h * 0.05;
  }

  /** Streaks of air across the pitch: more, longer and faster the stronger the wind. Visual only
   * (Math.random), so it does not touch the replayed physics. */
  private updateGusts(dt: number) {
    if (this.windy) {
      const dir = Math.sign(this.wind);
      const strength = Math.min(1, Math.abs(this.wind) / (this.h * 0.6));
      if (Math.random() < 0.06 + strength * 0.22) {
        const len = 30 + strength * 70 + Math.random() * 40;
        this.gusts.push({
          x: dir > 0 ? -len : this.w + len,
          y: Math.random() * (this.floor - 8),
          len,
          speed: dir * (260 + Math.abs(this.wind) * 1.6 + Math.random() * 120),
          alpha: 0.18 + strength * 0.3 + Math.random() * 0.12,
        });
      }
    }
    for (const g of this.gusts) g.x += g.speed * dt;
    this.gusts = this.gusts.filter((g) => g.x > -g.len * 2 && g.x < this.w + g.len * 2);
  }

  private updateStars(dt: number) {
    if (this.touches >= STARS_FROM_TOUCH) {
      this.starTimer -= dt;
      if (this.starTimer <= 0 && this.stars.length === 0) {
        this.starTimer = 5 + this.rng() * 4;
        const r = this.ball.r * 0.7;
        this.stars.push({
          x: r * 2 + this.rng() * (this.w - r * 4),
          y: this.h * 0.12 + this.rng() * this.h * 0.4,
          r,
          ttl: 6,
          age: 0,
        });
      }
    }
    const b = this.ball;
    for (const s of this.stars) {
      s.age += dt;
      const dx = s.x - b.x;
      const dy = s.y - b.y;
      if (Math.sqrt(dx * dx + dy * dy) < s.r + b.r) {
        s.age = s.ttl;
        this.score += STAR_POINTS;
        this.onStar?.();
        this.addText(s.x, s.y - 14, `+${STAR_POINTS} STAR`, "#fde047");
        this.burst(s.x, s.y, "#fde047", 20);
      }
    }
    this.stars = this.stars.filter((s) => s.age < s.ttl);
  }

  /**
   * The goalkeeper: part of the replayed physics, so only the seeded rng and + - * / sqrt here.
   * Returns true on the step he grabs the ball.
   */
  private updateKeeper(dt: number): boolean {
    const b = this.ball;
    if (!this.keeper) {
      if (this.touches < KEEPER_FROM_TOUCH || this.autoKicks > 0) return false;
      this.keeperTimer -= dt;
      if (this.keeperTimer > 0) return false;
      this.keeperTimer = KEEPER_GAP_MIN + this.rng() * KEEPER_GAP_SPREAD;
      const margin = b.r * 2;
      this.keeper = { x: margin + this.rng() * (this.w - margin * 2), y: -b.r * 3, t: 0 };
      // Below BOTH_BOSSES_FROM points the wind drops while he is in play; it picks up again with
      // the next gust after he leaves.
      if (this.score < BOTH_BOSSES_FROM) this.wind = 0;
      this.keeperExit = null;
      this.addText(this.w / 2, this.h * 0.4, "KEEPER! KEEP IT AWAY", "#f472b6");
      return false;
    }
    const k = this.keeper;
    k.t += dt;
    if (k.t < KEEPER_ENTER) {
      const fromY = -b.r * 3;
      k.y = fromY + (this.h * 0.3 - fromY) * (k.t / KEEPER_ENTER);
      return false;
    }
    if (k.t >= KEEPER_ENTER + KEEPER_CHASE) {
      // Out of time: he swears and leaves.
      const curse = CURSES[Math.floor(Math.random() * CURSES.length)];
      this.keeperExit = { x: k.x, y: k.y, t: 0, carrying: false, dir: 0, curse };
      this.keeper = null;
      this.addText(this.w / 2, this.h * 0.4, "KEEPER BEATEN!", "#86efac");
      return false;
    }
    const dx = b.x - k.x;
    const dy = b.y - k.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d > 0) {
      const move = Math.min(this.h * KEEPER_SPEED * dt, d);
      k.x += (dx / d) * move;
      k.y += (dy / d) * move;
    }
    const ex = b.x - k.x;
    const ey = b.y - k.y;
    return Math.sqrt(ex * ex + ey * ey) < b.r * KEEPER_REACH;
  }

  /**
   * The script item: part of the replayed physics, so only the seeded rng and + - * / sqrt here.
   * It does not come while the goalkeeper or the autopilot is in play.
   */
  private updateScriptItem(dt: number) {
    const b = this.ball;
    if (!this.scriptItem) {
      if (this.touches < SCRIPT_FROM_TOUCH || this.keeper || this.autoKicks > 0) return;
      this.scriptTimer -= dt;
      if (this.scriptTimer > 0) return;
      this.scriptTimer = SCRIPT_GAP_MIN + this.rng() * SCRIPT_GAP_SPREAD;
      const r = b.r;
      const x = r * 2 + this.rng() * (this.w - r * 4);
      const y = this.h * 0.22 + this.rng() * this.h * 0.3;
      const jumpsLeft = 2 + Math.floor(this.rng() * 3);
      const face = Math.floor(Math.random() * Math.max(1, this.faces.length));
      this.scriptItem = { x, y, r, age: 0, jumpsLeft, jumpCooldown: 0, face, fromX: x, fromY: y, jumpAnim: 1 };
      return;
    }
    const it = this.scriptItem;
    it.age += dt;
    it.jumpCooldown = Math.max(0, it.jumpCooldown - dt);
    it.jumpAnim = Math.min(1, it.jumpAnim + dt * 5);
    const dx = it.x - b.x;
    const dy = it.y - b.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < it.r + b.r) {
      this.autoKicks = 5 + Math.floor(this.rng() * 4);
      this.scriptItem = null;
      this.onScript?.();
      this.burst(it.x, it.y, "#22d3ee", 26);
      this.addText(this.w / 2, this.h * 0.4, "SCRIPTS RUN ENABLED", "#22d3ee");
      return;
    }
    if (it.jumpsLeft > 0 && it.jumpCooldown <= 0 && d < (it.r + b.r) * SCRIPT_SHY) {
      // Jump away to a new spot before the ball gets there.
      it.fromX = it.x;
      it.fromY = it.y;
      it.jumpAnim = 0;
      it.x = it.r * 2 + this.rng() * (this.w - it.r * 4);
      it.y = this.h * 0.22 + this.rng() * this.h * 0.3;
      it.jumpsLeft -= 1;
      it.jumpCooldown = SCRIPT_JUMP_COOLDOWN;
      return;
    }
    if (it.age >= SCRIPT_TTL) this.scriptItem = null;
  }

  /** The goalkeeper leaving: a pause to swear then up and away, or a run off the side with the ball. */
  private updateKeeperExit(dt: number) {
    const e = this.keeperExit;
    if (!e) return;
    e.t += dt;
    if (e.carrying) {
      if (e.t > 0.35) e.x += e.dir * this.h * 1.6 * dt;
    } else if (e.t > 0.9) {
      e.y -= this.h * 1.4 * dt;
    }
    if (e.y < -this.ball.r * 6 || e.x < -this.ball.r * 4 || e.x > this.w + this.ball.r * 4) this.keeperExit = null;
  }

  private addText(x: number, y: number, text: string, color: string) {
    // Keep labels on the pitch when the ball is hugging a touchline.
    const margin = Math.min(70, this.w / 2);
    this.texts.push({ x: Math.max(margin, Math.min(this.w - margin, x)), y: Math.max(20, y), text, color, life: 1 });
  }

  private burst(x: number, y: number, color: string, n: number) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 60 + Math.random() * 180;
      this.particles.push({
        x,
        y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - 80,
        life: 0.5 + Math.random() * 0.4,
        max: 0.9,
        color,
        size: 2 + Math.random() * 3,
      });
    }
  }

  // ---------------------------------------------------------------- drawing

  draw(ctx: CanvasRenderingContext2D, best: number) {
    // The world keeps its size during a run; if the window resized meanwhile, stretch it to fit.
    ctx.save();
    ctx.scale(this.viewW / this.w, this.viewH / this.h);
    this.drawWorld(ctx, best);
    ctx.restore();
  }

  private drawWorld(ctx: CanvasRenderingContext2D, best: number) {
    ctx.save();
    if (this.shake > 0) ctx.translate((Math.random() - 0.5) * this.shake, (Math.random() - 0.5) * this.shake);

    this.drawPitch(ctx);
    this.drawGusts(ctx);
    for (const s of this.stars) this.drawStar(ctx, s);
    if (this.scriptItem) this.drawScriptItem(ctx, this.scriptItem);
    this.drawShadow(ctx);
    if (this.phase === "playing" && this.autoKicks > 0) this.drawScriptAura(ctx);
    if (this.keeperExit?.carrying) {
      this.drawKeeper(ctx, this.keeperExit.x, this.keeperExit.y, false);
      this.drawBall(ctx);
    } else {
      this.drawBall(ctx);
      if (this.keeper) this.drawKeeper(ctx, this.keeper.x, this.keeper.y, this.keeper.t >= KEEPER_ENTER);
      if (this.keeperExit) this.drawKeeper(ctx, this.keeperExit.x, this.keeperExit.y, false, this.keeperExit.curse);
    }

    for (const p of this.particles) {
      ctx.globalAlpha = Math.max(0, p.life / p.max);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    ctx.textAlign = "center";
    for (const t of this.texts) {
      ctx.globalAlpha = Math.max(0, t.life);
      ctx.font = "800 16px Outfit, system-ui, sans-serif";
      ctx.lineWidth = 3;
      ctx.strokeStyle = "rgba(0,0,0,0.45)";
      ctx.strokeText(t.text, t.x, t.y);
      ctx.fillStyle = t.color;
      ctx.fillText(t.text, t.x, t.y);
    }
    ctx.globalAlpha = 1;
    ctx.restore();

    this.drawHud(ctx, best);
    if (this.phase === "playing" && this.autoKicks > 0) this.drawScriptBanner(ctx);
    if (this.locked)
      this.drawOverlay(ctx, "Developer tools are open", "Close them to play.", "The game is locked while they are open");
    if (this.phase === "idle") this.drawOverlay(ctx, "Keepy-Uppy", "Tap the ball to kick it up. Don't let it drop!", "Hit dead centre for PERFECT combos");
    if (this.phase === "over")
      this.drawOverlay(
        ctx,
        `${this.score} pts`,
        this.grabbed
          ? `Grabbed by the keeper · ${this.touches} touches`
          : `${this.touches} touches · best combo x${this.bestCombo}`,
        "Tap anywhere to play again"
      );
  }

  /**
   * A goalkeeper diving head first from the top: gloves at (x, y), reaching for the ball, with
   * his body and legs above. A speech bubble shows his curse when he gives up.
   */
  private drawKeeper(ctx: CanvasRenderingContext2D, x: number, y: number, chasing: boolean, curse = "") {
    const s = this.ball.r;
    ctx.save();
    ctx.lineCap = "round";
    // legs (socks and boots at the top)
    ctx.strokeStyle = "#111827";
    ctx.lineWidth = s * 0.34;
    ctx.beginPath();
    ctx.moveTo(x - s * 0.3, y - s * 2.5);
    ctx.lineTo(x - s * 0.45, y - s * 3.5);
    ctx.moveTo(x + s * 0.3, y - s * 2.5);
    ctx.lineTo(x + s * 0.45, y - s * 3.5);
    ctx.stroke();
    ctx.fillStyle = "#f8fafc";
    ctx.beginPath();
    ctx.arc(x - s * 0.47, y - s * 3.6, s * 0.2, 0, Math.PI * 2);
    ctx.arc(x + s * 0.47, y - s * 3.6, s * 0.2, 0, Math.PI * 2);
    ctx.fill();
    // jersey with the number 1
    ctx.fillStyle = "#ec4899";
    ctx.strokeStyle = "rgba(0,0,0,0.35)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x - s * 0.6, y - s * 1.35);
    ctx.lineTo(x + s * 0.6, y - s * 1.35);
    ctx.lineTo(x + s * 0.5, y - s * 2.6);
    ctx.lineTo(x - s * 0.5, y - s * 2.6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.font = `800 ${Math.round(s * 0.7)}px Outfit, system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("1", x, y - s * 2);
    // arms reaching down to the gloves
    ctx.strokeStyle = "#ec4899";
    ctx.lineWidth = s * 0.3;
    ctx.beginPath();
    ctx.moveTo(x - s * 0.5, y - s * 1.45);
    ctx.lineTo(x - s * 0.5, y - s * 0.2);
    ctx.moveTo(x + s * 0.5, y - s * 1.45);
    ctx.lineTo(x + s * 0.5, y - s * 0.2);
    ctx.stroke();
    // head between the arms
    ctx.fillStyle = "#e0ac69";
    ctx.beginPath();
    ctx.arc(x, y - s * 0.9, s * 0.42, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#3f2a1d";
    ctx.beginPath();
    ctx.arc(x, y - s * 1.0, s * 0.42, Math.PI, 0);
    ctx.fill();
    // eyes, with angry brows while he chases or swears
    ctx.fillStyle = "#111827";
    ctx.beginPath();
    ctx.arc(x - s * 0.15, y - s * 0.78, s * 0.06, 0, Math.PI * 2);
    ctx.arc(x + s * 0.15, y - s * 0.78, s * 0.06, 0, Math.PI * 2);
    ctx.fill();
    if (chasing || curse) {
      ctx.strokeStyle = "#111827";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x - s * 0.27, y - s * 0.98);
      ctx.lineTo(x - s * 0.06, y - s * 0.88);
      ctx.moveTo(x + s * 0.27, y - s * 0.98);
      ctx.lineTo(x + s * 0.06, y - s * 0.88);
      ctx.stroke();
    }
    // gloves
    ctx.fillStyle = "#f97316";
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.5;
    for (const gx of [x - s * 0.5, x + s * 0.5]) {
      ctx.beginPath();
      ctx.arc(gx, y, s * 0.34, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    if (curse) {
      const bx = Math.min(this.w - s * 1.8, Math.max(s * 1.8, x + s * 1.6));
      const by = Math.max(s * 0.9, y - s * 1.6);
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.ellipse(bx, by, s * 1.5, s * 0.65, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(bx - s * 0.8, by + s * 0.4);
      ctx.lineTo(x + s * 0.4, y - s * 1.1);
      ctx.lineTo(bx - s * 0.3, by + s * 0.5);
      ctx.fill();
      ctx.fillStyle = "#dc2626";
      ctx.font = `800 ${Math.round(s * 0.62)}px Outfit, system-ui, sans-serif`;
      ctx.fillText(curse, bx, by + 1);
    }
    ctx.restore();
  }

  private drawPitch(ctx: CanvasRenderingContext2D) {
    const { w, h } = this;
    const stripes = 8;
    for (let i = 0; i < stripes; i++) {
      ctx.fillStyle = i % 2 === 0 ? "#2f6b45" : "#357a4e";
      ctx.fillRect((i * w) / stripes, 0, w / stripes + 1, h);
    }
    // Vignette towards the top so the HUD reads.
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, "rgba(0,0,0,0.28)");
    g.addColorStop(0.5, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = "rgba(255,255,255,0.35)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(w / 2, this.floor, h * 0.38, Math.PI, 0);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(w / 2, 0);
    ctx.lineTo(w / 2, this.floor);
    ctx.stroke();

    ctx.fillStyle = "#1f4d31";
    ctx.fillRect(0, this.floor, w, h - this.floor);
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.fillRect(0, this.floor, w, 3);

    if (this.windy) this.drawWindGauge(ctx);
  }

  /** Each gust is a thin line with a fading tail, pointing the way the wind blows. */
  private drawGusts(ctx: CanvasRenderingContext2D) {
    if (this.gusts.length === 0) return;
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineWidth = 2;
    for (const g of this.gusts) {
      const tail = g.x - Math.sign(g.speed) * g.len;
      const grad = ctx.createLinearGradient(tail, g.y, g.x, g.y);
      grad.addColorStop(0, "rgba(224,242,254,0)");
      grad.addColorStop(1, `rgba(224,242,254,${g.alpha})`);
      ctx.strokeStyle = grad;
      ctx.beginPath();
      ctx.moveTo(tail, g.y);
      ctx.lineTo(g.x, g.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Top-centre badge: wind direction as arrows and strength as a bar. */
  private drawWindGauge(ctx: CanvasRenderingContext2D) {
    const dir = Math.sign(this.wind);
    const strength = Math.min(1, Math.abs(this.wind) / (this.h * 0.6));
    const arrows = (dir > 0 ? "➜" : "⬅").repeat(1 + Math.round(strength * 2));
    const cx = this.w / 2;
    const bw = 132;
    const bh = 34;
    ctx.save();
    ctx.fillStyle = "rgba(8, 47, 73, 0.6)";
    const x0 = cx - bw / 2;
    const rr = 10;
    ctx.beginPath();
    ctx.moveTo(x0 + rr, 8);
    ctx.arcTo(x0 + bw, 8, x0 + bw, 8 + bh, rr);
    ctx.arcTo(x0 + bw, 8 + bh, x0, 8 + bh, rr);
    ctx.arcTo(x0, 8 + bh, x0, 8, rr);
    ctx.arcTo(x0, 8, x0 + bw, 8, rr);
    ctx.closePath();
    ctx.fill();
    ctx.textAlign = "center";
    ctx.fillStyle = "#e0f2fe";
    ctx.font = "800 13px Outfit, system-ui, sans-serif";
    ctx.fillText(`WIND ${arrows}`, cx, 25);
    // strength bar, filled from the side the wind blows from
    const barW = bw - 24;
    ctx.fillStyle = "rgba(224,242,254,0.25)";
    ctx.fillRect(cx - barW / 2, 32, barW, 4);
    ctx.fillStyle = strength > 0.66 ? "#f87171" : strength > 0.33 ? "#facc15" : "#7dd3fc";
    const fill = barW * Math.max(0.08, strength);
    ctx.fillRect(dir > 0 ? cx - barW / 2 : cx + barW / 2 - fill, 32, fill, 4);
    ctx.restore();
  }

  private drawShadow(ctx: CanvasRenderingContext2D) {
    const b = this.ball;
    const height = Math.max(0, this.floor - (b.y + b.r));
    const k = Math.max(0.25, 1 - height / this.h);
    ctx.fillStyle = `rgba(0,0,0,${0.3 * k})`;
    ctx.beginPath();
    ctx.ellipse(b.x, this.floor + 2, b.r * k, b.r * 0.25 * k, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawBall(ctx: CanvasRenderingContext2D) {
    const { x, y, r, rot } = this.ball;
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.clip();

    ctx.rotate(rot);
    ctx.fillStyle = "#111827";
    const pent = (cx: number, cy: number, size: number, turn: number) => {
      ctx.beginPath();
      for (let i = 0; i < 5; i++) {
        const a = turn + (i * 2 * Math.PI) / 5 - Math.PI / 2;
        const px = cx + Math.cos(a) * size;
        const py = cy + Math.sin(a) * size;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
    };
    pent(0, 0, r * 0.36, 0);
    for (let i = 0; i < 5; i++) {
      const a = (i * 2 * Math.PI) / 5 - Math.PI / 2;
      pent(Math.cos(a) * r * 0.95, Math.sin(a) * r * 0.95, r * 0.32, Math.PI / 5 + a);
    }
    ctx.strokeStyle = "#9ca3af";
    ctx.lineWidth = 1;
    for (let i = 0; i < 5; i++) {
      const a = (i * 2 * Math.PI) / 5 - Math.PI / 2;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r * 0.36, Math.sin(a) * r * 0.36);
      ctx.lineTo(Math.cos(a) * r * 0.65, Math.sin(a) * r * 0.65);
      ctx.stroke();
    }
    ctx.restore();

    // Fixed light from top-left, independent of spin.
    ctx.save();
    const g = ctx.createRadialGradient(x - r * 0.4, y - r * 0.4, r * 0.1, x, y, r);
    g.addColorStop(0, "rgba(255,255,255,0.35)");
    g.addColorStop(1, "rgba(0,0,0,0.25)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /** A round face with a glowing cyan ring and a "</>" badge; slides to its new spot after a jump. */
  private drawScriptItem(ctx: CanvasRenderingContext2D, it: ScriptItem) {
    const t = it.jumpAnim;
    const ease = 1 - (1 - t) * (1 - t);
    const x = it.fromX + (it.x - it.fromX) * ease;
    // a little hop while it moves
    const y = it.fromY + (it.y - it.fromY) * ease - Math.sin(t * Math.PI) * it.r * 1.2;
    const pulse = 1 + Math.sin(this.time * 6) * 0.06;
    const r = it.r * pulse;
    const fading = it.age > SCRIPT_TTL - 1 ? Math.max(0.2, SCRIPT_TTL - it.age) : 1;
    ctx.save();
    ctx.globalAlpha = fading;
    ctx.shadowColor = "#22d3ee";
    ctx.shadowBlur = 16;
    ctx.fillStyle = "#0e7490";
    ctx.beginPath();
    ctx.arc(x, y, r + 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.clip();
    const img = this.faces[it.face];
    if (img && img.complete && img.naturalWidth > 0) {
      ctx.drawImage(img, x - r, y - r, r * 2, r * 2);
    } else {
      ctx.fillStyle = "#164e63";
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
    ctx.restore();
    ctx.strokeStyle = "#67e8f9";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(x, y, r + 1.5, 0, Math.PI * 2);
    ctx.stroke();
    // "</>" badge
    const bx = x + r * 0.72;
    const by = y + r * 0.72;
    ctx.fillStyle = "#0f172a";
    ctx.beginPath();
    ctx.arc(bx, by, r * 0.42, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#67e8f9";
    ctx.font = `800 ${Math.max(8, Math.round(r * 0.42))}px ui-monospace, monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("</>", bx, by + 0.5);
    ctx.restore();
  }

  /** A cyan ring around the ball while the autopilot plays it. */
  private drawScriptAura(ctx: CanvasRenderingContext2D) {
    const b = this.ball;
    ctx.save();
    ctx.strokeStyle = "#22d3ee";
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 4]);
    ctx.lineDashOffset = -this.time * 40;
    ctx.beginPath();
    ctx.arc(b.x, b.y, b.r + 6, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  /** Banner under the wind gauge while the autopilot runs. */
  private drawScriptBanner(ctx: CanvasRenderingContext2D) {
    const text = `AUTO · ${this.autoKicks} left`;
    ctx.save();
    ctx.font = "800 12px ui-monospace, monospace";
    const w = ctx.measureText(text).width + 20;
    const x = this.w / 2 - w / 2;
    const y = this.h * 0.2;
    ctx.fillStyle = "rgba(8, 47, 73, 0.85)";
    ctx.fillRect(x, y, w, 22);
    ctx.strokeStyle = "#22d3ee";
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, 21);
    ctx.fillStyle = "#67e8f9";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, this.w / 2, y + 11.5);
    ctx.restore();
  }

  private drawStar(ctx: CanvasRenderingContext2D, s: Star) {
    const fade = s.ttl - s.age < 1 ? (s.ttl - s.age) * (Math.sin(this.time * 20) > 0 ? 1 : 0.3) : 1;
    const pulse = 1 + Math.sin(this.time * 6) * 0.08;
    ctx.save();
    ctx.globalAlpha = Math.max(0, fade);
    ctx.translate(s.x, s.y);
    ctx.rotate(this.time);
    ctx.shadowColor = "#fde047";
    ctx.shadowBlur = 14;
    ctx.fillStyle = "#facc15";
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const rad = (i % 2 === 0 ? s.r : s.r * 0.45) * pulse;
      const a = (i * Math.PI) / 5 - Math.PI / 2;
      if (i === 0) ctx.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
      else ctx.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  private drawHud(ctx: CanvasRenderingContext2D, best: number) {
    if (this.phase === "idle") return;
    ctx.save();
    ctx.textAlign = "left";
    ctx.fillStyle = "#ffffff";
    ctx.font = "800 30px Outfit, system-ui, sans-serif";
    ctx.fillText(String(this.score), 14, 38);
    ctx.font = "500 12px Outfit, system-ui, sans-serif";
    ctx.fillStyle = "rgba(255,255,255,0.8)";
    ctx.fillText(`${this.touches} touches`, 14, 56);
    if (this.combo >= 2) {
      ctx.fillStyle = "#facc15";
      ctx.font = "700 12px Outfit, system-ui, sans-serif";
      ctx.fillText(`COMBO x${this.combo}`, 14, 72);
    }
    ctx.textAlign = "right";
    ctx.fillStyle = "rgba(255,255,255,0.8)";
    ctx.font = "600 12px Outfit, system-ui, sans-serif";
    ctx.fillText(`BEST ${Math.max(best, this.score)}`, this.w - 14, 24);
    ctx.restore();
  }

  private drawOverlay(ctx: CanvasRenderingContext2D, title: string, line1: string, line2: string) {
    const { w, h } = this;
    ctx.save();
    ctx.fillStyle = "rgba(10, 30, 18, 0.55)";
    ctx.fillRect(0, 0, w, h * 0.5);
    ctx.textAlign = "center";
    ctx.fillStyle = "#ffffff";
    ctx.font = "800 28px Outfit, system-ui, sans-serif";
    ctx.fillText(title, w / 2, h * 0.17);
    ctx.font = "500 14px Outfit, system-ui, sans-serif";
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    ctx.fillText(line1, w / 2, h * 0.27);
    ctx.fillStyle = "#facc15";
    ctx.font = "600 13px Outfit, system-ui, sans-serif";
    ctx.fillText(line2, w / 2, h * 0.36);
    ctx.restore();
  }
}
