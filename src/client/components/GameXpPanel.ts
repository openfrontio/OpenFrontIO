import { GameMode, type GameType } from "@openfront/engine-api/game/GameTypes";
import type {
  CapsBoosterBonus,
  GameXpEligible,
  GameXpResponse,
  GameXpReward,
} from "@openfront/shared/ApiSchemas";
import { html, LitElement, nothing, PropertyValues, TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { getUserMe } from "../Api";
import {
  fetchCosmetics,
  resolveCosmetics,
  type ResolvedCosmetic,
} from "../Cosmetics";
import {
  type Balances,
  claimGameRewards,
  type FlareUnlock,
  flareUnlock,
  type GameRewardsSummary,
  type RewardLine,
  summarizeGameRewards,
  withRefusedHolds,
} from "../GameRewards";
import { trackLoginPrompt } from "../LoginTracking";
import {
  apportionXp,
  ineligibleReasonKey,
  isMilestoneLevel,
  levelFraction,
  levelsReachedInGame,
  MAX_LEVEL,
  type MultiplierKey,
  reachedLegendThisGame,
  subscriberTierOf,
  visibleMultipliers,
  visibleXpLines,
  XP_LINE_LABEL_KEYS,
  type XpLineKey,
} from "../Progression";
import type {
  ProvisionalXp,
  XpDifference,
  XpReconciliation,
} from "../ProvisionalXpAtDeath";
import { prefersReducedMotion } from "../utilities/ReducedMotion";
import "./baseComponents/Button";
import "./CapIcon";
import "./CosmeticPreview";
import "./LevelBadge";
import "./PlutoniumIcon";
import { translateText } from "../Utils";
import { PRESTIGE_HREF } from "./PrestigeLinks";
import type { RewardsChangedDetail } from "./RewardsPanel";
import { formatXp, xpBonusText, xpProgressText } from "./XpBar";

// The XP booster's line on the end screen: Malibu Blue and Aquarius, the
// brand blues its homepage card and Inventory section use.
const BOOSTER_COLORS: readonly [string, string] = ["#0084d1", "#3fa9f5"];

// What the XP section of a finished game is showing. The caller owns the
// fetching; this element only renders, so every state can be set directly.
export type GameXpPanelState =
  // Nothing to show: progression off, a spectator, timed out, a failure.
  | { kind: "hidden" }
  // Not signed in: XP needs an account.
  | { kind: "signed_out" }
  // The player died but the game is still running; XP comes at the end.
  // Shown when there is no provisional figure.
  | { kind: "awaiting_end" }
  // The player died while the game carries on: the figure worked out in the
  // browser (ProvisionalXpAtDeath.ts), marked as provisional. It gets the
  // full reveal, level-ups, milestones and the Legend moment included: most
  // players die before the end and would otherwise miss them. A player still
  // in the game when it ends gets one too, from the finished game, so the
  // server's scoring is never a wait. `confirming` once the game has ended
  // and the server is being asked.
  | { kind: "provisional"; provisional: ProvisionalXp; confirming: boolean }
  // Waiting for the server to process the game. Never shows a number.
  | { kind: "calculating" }
  // The server's figure. `reconciled` when a provisional one was shown
  // first: how the two compare.
  | {
      kind: "result";
      data: GameXpResponse;
      reconciled?: { provisional: ProvisionalXp; outcome: XpReconciliation };
    };

// How the server's figure came to differ from the provisional one. Spelled
// out in full so the translation checks can see the keys. An unverified game
// has no line of its own: the server's figure is then ineligible, and its
// note says so. Nor does the game counted for longer on the server
// (game_length): a little more time, under the provisional figure's line
// (and on its own, confirmed quietly). A win added says "your team won" in a
// team game (TEAM_WIN_KEY).
const DIFFERENCE_KEYS: Partial<Record<XpDifference, string>> = {
  win_added: "progression.reconcile_win",
  win_removed: "progression.reconcile_win_removed",
  feats: "progression.reconcile_feats",
  daily_cap: "progression.reconcile_daily_cap",
  multiplier: "progression.reconcile_multiplier",
  reconnect: "progression.reconcile_reconnect",
  other: "progression.reconcile_other",
};
const TEAM_WIN_KEY = "progression.reconcile_team_win";

// How a reveal runs: in full (a provisional figure too); or as the
// celebration once the server has answered with more than a provisional
// figure that was revealed: the cards are already there and the bar climbs
// on from `from` (with the counter from `countFrom`), playing only the levels
// beyond `celebrated`, the last one the provisional reveal reached
// (`celebratedLegend` when that made the player a Legend).
type RevealMode =
  | { kind: "full" }
  | {
      kind: "celebrate";
      from: number;
      countFrom: number;
      celebrated: number;
      celebratedLegend: boolean;
    };

// Segments the big bar is drawn in. The gaps are decoration: the fill is one
// continuous sweep underneath them.
const BAR_SEGMENTS = 10;

// Reveal pacing, in ms.
const START_MS = 300;
const CAPTION_LEAD_MS = 250; // a caption lands before the bar moves
const CLIMB_MS = 450; // the bar's climb for one XP source (split across legs)
const MIN_LEG_MS = 140; // no leg of a climb is quicker than this
const GAP_MS = 300; // after a source's card lands, before the next caption
const LEVEL_UP_MS = 1100; // the pause on each level reached
const LEGEND_MS = 1900; // the pause on becoming a Legend
const MULTIPLIER_LEAD_MS = 450; // a multiplier caption slams in
const WIPE_MS = 1000; // a multiplier's wipe across the cards, first to last
const WIPE_CARD_SHARE = 0.4; // how much of the wipe each card takes

// When the wipe reaches card `i` of `n`, as a fraction of the wipe.
function wipeStart(i: number, n: number): number {
  return n > 1 ? (i * (1 - WIPE_CARD_SHARE)) / (n - 1) : 0;
}
const MULTIPLIER_HOLD_MS = 400;
const PAYOFF_MS = 900;
// The level rewards, after the last level-up of the game: a cosmetic it
// unlocked wipes into the milestone card once that has landed, then the
// rewards row rises in (later when it follows a card), and its amounts
// count up.
const UNLOCK_DELAY_MS = 700;
const REWARDS_DELAY_MS = 300;
const REWARDS_AFTER_CARD_MS = 900;
const REWARDS_COUNT_LEAD_MS = 360;
const REWARDS_COUNT_MS = 500;
// The balance after a claim counts up from the old one.
const BALANCE_LEAD_MS = 120;
const BALANCE_COUNT_MS = 600;

const easeOut = (f: number) => 1 - Math.pow(1 - f, 3);

// The caption step the panel rests on once the reveal is over.
const REST_STEP = -1;

// The caption over the bar: one XP source at a time, then each multiplier,
// then the payoff. At rest it is the payoff, or just the heading; the number
// lives in the counter under the bar, never in two places.
type Caption =
  | { kind: "line"; key: XpLineKey; amount: number }
  | {
      kind: "multiplier";
      key: MultiplierKey;
      permille: number;
      boosterXp?: number;
    }
  | { kind: "heading" }
  | { kind: "level_up"; level: number }
  | { kind: "legend" };

// One frame of the reveal.
interface RevealFrame {
  // Increments with every caption change; keys the roll-in animation.
  step: number;
  caption: Caption | null;
  // Bar position in level units: 12.25 is a quarter of the way through level
  // 12. The fill is read off it.
  position: number;
  // The level shown at the end of the bar. Separate from `position` so the
  // level ticks over at the level-up moment, while the bar is still full.
  level: number;
  // Set during the pause on a level reached: the level-up moment.
  levelUp: number | null;
  // Set from the moment the player becomes a Legend.
  legend: boolean;
  // The earned-XP counter under the bar, counting up.
  counted: number;
  // Which XP-in-level text to show under the level: before the game, none
  // mid-way (the sizes of the levels in between are not known here), after.
  xpText: "before" | "none" | "after";
  // The cards below the bar: how many source and multiplier cards have
  // landed, and the value on each source card (a multiplier changes them).
  linesShown: number;
  multipliersShown: number;
  lineValues: number[];
  // A multiplier being applied to the cards (its wipe): a boost or a cut.
  applying: "boost" | "cut" | null;
  // The level rewards row has risen in, and how far its amounts have
  // counted up, 0 to 1.
  rewardsShown: boolean;
  rewardsCount: number;
  // The cosmetics the game unlocked have wiped in.
  unlockShown: boolean;
  // The last level, and whether the Legend moment, a provisional reveal
  // already celebrated: their cards stay put rather than landing again.
  celebrated: number;
  celebratedLegend: boolean;
}

// The rewards row's Claim button.
type ClaimState =
  | { status: "idle"; failed: boolean }
  | { status: "claiming" }
  // `to` is the balance after the claim (null if unknown), `from` the one
  // before it, which the shown balance counts up from.
  | { status: "claimed"; from: Balances | null; to: Balances | null };

// Bar position of a level/progress pair, in level units. Level 100 has no
// next level and reads as a full bar. A full level stays just short of the
// next, so the position never reads as a level the player hasn't reached.
function positionOf(level: number, xpInLevel: number, xpForNext: number) {
  if (level >= MAX_LEVEL) return MAX_LEVEL;
  return level + Math.min(1 - 1e-6, levelFraction(xpInLevel, xpForNext));
}

// Where a figure's bar rests.
function endPosition(data: GameXpEligible): number {
  return positionOf(
    data.after.level,
    data.after.xpInLevel,
    data.after.xpForNext,
  );
}

// The source cards' final values: the award split across them, so a
// multiplied award shows on each card and the cards add up to it.
function finalLineValues(data: GameXpEligible): number[] {
  const lines = visibleXpLines(data.breakdown);
  return apportionXp(
    lines.map((l) => l.amount),
    data.breakdown.total,
  );
}

@customElement("game-xp-panel")
export class GameXpPanel extends LitElement {
  @property({ attribute: false }) view: GameXpPanelState = { kind: "hidden" };
  // Whether anyone can see the panel (WinModal hides it with its modal). The
  // reveal only plays on screen: a result that arrives while it is off screen
  // shows in its final state, and going off screen mid-reveal ends it there.
  @property({ attribute: false }) onScreen = true;
  // The finished game's type, when known: picks the copy for a game that
  // didn't earn XP (see ineligibleReasonKey).
  @property({ attribute: false }) gameType: GameType | null = null;
  // What a Caps booster added to the win, when it came after the result. Kept
  // out of `view`, where a change would replay the reveal.
  @property({ attribute: false }) lateCapsBooster: CapsBoosterBonus | null =
    null;

  // The reveal in progress, or null once it has finished (or when there is
  // none: reduced motion, a skip). Null renders the final
  // state, which is also where the reveal ends.
  @state() private reveal: RevealFrame | null = null;
  @state() private barAnimate = false;
  @state() private barDurationMs = CLIMB_MS;
  // The provisional figure whose reveal played on screen, if any. Only then
  // does the server's figure skip what it celebrated; one that arrived off
  // screen (or went off screen mid-reveal) was never seen.
  private revealedProvisional: ProvisionalXp | null = null;
  private animationToken = 0;
  // The Legend result already announced (see announceLegend).
  private announcedLegend: GameXpEligible | null = null;
  private timers: ReturnType<typeof setTimeout>[] = [];
  // The result last announced as settled (see updated()).
  private settledView: GameXpPanelState | null = null;

  // Claiming this game's level rewards. Reset with every new view.
  @state() private claim: ClaimState = { status: "idle", failed: false };
  @state() private claimPressed = false;
  // How far the balance shown after a claim has counted up, 0 to 1.
  @state() private balanceCount = 1;
  private claimedIds = new Set<string>();
  // The ones the API refused as held when claimed from this view, with the
  // hold: shown as held from then on (see rewardsOf).
  private refusedHolds = new Map<string, string>();
  private claimToken = 0;
  private claimTimers: ReturnType<typeof setTimeout>[] = [];
  // The store's catalog, for the previews of what a game unlocked.
  @state() private catalog: readonly ResolvedCosmetic[] = [];
  private catalogRequested = false;

  createRenderRoot() {
    return this;
  }

  disconnectedCallback(): void {
    // Jump to the end: with its timers gone, a reveal left in place would
    // stay half-done (and aria-busy) if the panel were added back.
    this.skipReveal();
    this.clearClaimTimers();
    this.balanceCount = 1;
    super.disconnectedCallback();
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("view")) {
      this.resetClaim();
      const s = this.view;
      if (
        s.kind === "result" &&
        s.data.eligible &&
        (s.data.flares ?? []).length > 0
      ) {
        this.loadCatalog();
      }
      const prev = changed.get("view");
      // The same provisional figure, now being confirmed: a reveal still
      // playing carries on.
      if (
        s.kind === "provisional" &&
        prev?.kind === "provisional" &&
        prev.provisional === s.provisional
      ) {
        return;
      }
      if (!this.onScreen) {
        this.skipReveal();
      } else if (s.kind === "result" && s.data.eligible) {
        const reconciled = s.reconciled;
        const shown = reconciled?.provisional.response;
        if (
          reconciled !== undefined &&
          shown?.eligible &&
          this.revealedProvisional === reconciled.provisional
        ) {
          // The provisional figure had its full reveal at death, levels and
          // milestones included: never a second one.
          // "Matched" compares the figure without an XP booster
          // (reconcileXp), so a boosted game can match and still pay more
          // than was shown: what the booster added goes on to the
          // celebration below.
          if (
            reconciled.outcome.matched &&
            !(
              (s.data.breakdown.boosterXp ?? 0) > 0 &&
              s.data.breakdown.total > shown.breakdown.total
            )
          ) {
            // Confirmed as shown. A reveal still playing carries on.
            return;
          }
          if (s.data.breakdown.total > shown.breakdown.total) {
            // More than was shown (a team win): the cards are in place, the
            // bar climbs on, and only the levels beyond those already
            // celebrated get their moment. A provisional reveal still playing
            // has celebrated only as far as its bar got: carry on from there.
            const samePrestige =
              shown.before.prestige === s.data.before.prestige;
            const live = this.reveal;
            this.startReveal(s.data, {
              kind: "celebrate",
              from: samePrestige ? (live?.position ?? endPosition(shown)) : 0,
              countFrom: live?.counted ?? shown.breakdown.total,
              celebrated: samePrestige ? (live?.level ?? shown.after.level) : 0,
              celebratedLegend:
                samePrestige && (live?.legend ?? shown.after.legend),
            });
          } else {
            // Less: the server's numbers as they are, nothing replayed.
            this.skipReveal();
          }
        } else {
          // No provisional figure, or one that never played on screen: the
          // server's figure gets the reveal the player hasn't seen.
          this.startReveal(s.data, { kind: "full" });
        }
      } else if (s.kind === "provisional" && s.provisional.response.eligible) {
        this.revealedProvisional = s.provisional;
        this.startReveal(s.provisional.response, { kind: "full" });
      } else {
        this.skipReveal();
      }
    } else if (changed.has("onScreen") && !this.onScreen) {
      // A provisional reveal cut short never showed its levels: the server's
      // figure plays in full instead.
      if (this.reveal !== null && this.view.kind === "provisional") {
        this.revealedProvisional = null;
      }
      this.skipReveal();
    }
  }

  private clearTimers(): void {
    this.animationToken++;
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  private later(ms: number, fn: () => void): void {
    this.timers.push(setTimeout(fn, ms));
  }

  // Tapping the panel skips to the end. Each multiplier is applied to the
  // source cards already on screen, turning each over to its share of the
  // multiplied award, rather than to the subtotal, so the cards always add
  // up to the counter.
  private startReveal(data: GameXpEligible, mode: RevealMode): void {
    this.clearTimers();
    if (prefersReducedMotion()) {
      this.reveal = null;
      return;
    }
    const token = this.animationToken;
    const at = (ms: number, fn: () => void) =>
      this.later(ms, () => {
        if (token === this.animationToken && this.reveal !== null) fn();
      });
    const patch = (next: Partial<RevealFrame>) => {
      if (this.reveal !== null) this.reveal = { ...this.reveal, ...next };
    };
    let stepCount = 0;
    const showCaption = (ms: number, caption: Caption) => {
      const step = ++stepCount;
      at(ms, () => patch({ step, caption, levelUp: null }));
    };

    const { breakdown } = data;
    const lines = visibleXpLines(breakdown);
    const faces = lines.map((l) => l.amount);
    const multipliers = visibleMultipliers(breakdown);
    const start = positionOf(
      data.before.level,
      data.before.xpInLevel,
      data.before.xpForNext,
    );
    const end = endPosition(data);
    const celebrate = mode.kind === "celebrate";
    // The celebration picks up where the provisional bar was left.
    const from = celebrate ? Math.min(end, Math.max(start, mode.from)) : start;
    if (celebrate && from >= end && mode.countFrom === data.breakdown.total) {
      // Confirmed as shown, and no level to celebrate: nothing moves.
      this.reveal = null;
      return;
    }
    // The bar climbs in proportion to XP. When the multipliers cut the award
    // (private and singleplayer games), each source moves the bar its scaled
    // share, so the bar never goes backwards; when they boost it, the sources
    // move it their face value and each multiplier adds its part.
    const total = breakdown.total;
    const subtotal = Math.max(1, breakdown.subtotal);
    const scale = total < subtotal ? total / subtotal : 1;
    const positionAfterXp = (xp: number) =>
      total <= 0 ? start : start + ((end - start) * xp) / total;

    // The rewards and unlocks come after the game's last level-up.
    const reachedLevels = levelsReachedInGame(data);
    const lastLevel =
      reachedLevels.length > 0
        ? reachedLevels[reachedLevels.length - 1].level
        : null;
    // Only the server's confirmed result has rewards or unlocks.
    const confirmed = this.view.kind === "result";
    const rewards = confirmed ? summarizeGameRewards(data.rewards ?? []) : null;
    const unlocks = confirmed && (data.flares ?? []).length > 0;
    const card =
      reachedLegendThisGame(data) || this.milestoneOf(data) !== undefined;
    const scheduleRewards = (t0: number) => {
      if (unlocks) at(t0 + UNLOCK_DELAY_MS, () => patch({ unlockShown: true }));
      if (rewards === null) return;
      const rowAt =
        t0 + (unlocks || card ? REWARDS_AFTER_CARD_MS : REWARDS_DELAY_MS);
      at(rowAt, () => patch({ rewardsShown: true }));
      const countAt = rowAt + REWARDS_COUNT_LEAD_MS;
      const steps = Math.max(2, Math.round(REWARDS_COUNT_MS / 40));
      for (let i = 1; i <= steps; i++) {
        at(countAt + (REWARDS_COUNT_MS * i) / steps, () =>
          patch({ rewardsCount: easeOut(i / steps) }),
        );
      }
    };

    this.barAnimate = false;
    this.reveal = {
      step: 0,
      caption: celebrate ? { kind: "heading" } : null,
      position: from,
      level: Math.min(MAX_LEVEL, Math.floor(from)),
      levelUp: null,
      // A player who was already a Legend before this game shows the Legend
      // frame throughout; one who becomes one this game gets it at the
      // level-100 moment (or already had it in the provisional reveal).
      legend:
        data.after.legend &&
        (!reachedLegendThisGame(data) || (celebrate && mode.celebratedLegend)),
      counted: celebrate ? mode.countFrom : 0,
      xpText: celebrate ? "none" : "before",
      linesShown: celebrate ? lines.length : 0,
      multipliersShown: celebrate ? multipliers.length : 0,
      lineValues: celebrate ? finalLineValues(data) : [...faces],
      applying: null,
      rewardsShown: false,
      rewardsCount: 0,
      unlockShown: false,
      celebrated: celebrate ? mode.celebrated : 0,
      celebratedLegend: celebrate && mode.celebratedLegend,
    };

    // Schedules the bar's climb from where it is to `to` starting at `t`,
    // with a level-up moment at every boundary it crosses. `progress` gives
    // the frame changes (counter, card values) for how far through the climb
    // it is, 0 to 1; they run across the climbing legs, not the pauses. A
    // climb that doesn't move the bar still runs its progress when `hold`.
    // `totalMs` is how long the climbing takes, pauses aside. Returns when it
    // ends.
    let position = from;
    // The levels to stop on, in order, as the server reports them: flooring
    // the bar's interpolated position skips the first one when the player
    // starts the game on a full bar. A celebration stops only on the levels
    // beyond those the provisional reveal already celebrated.
    const passed = celebrate
      ? Math.max(data.before.level, mode.celebrated)
      : data.before.level;
    const pendingLevels = levelsReachedInGame(data)
      .map((l) => l.level)
      .filter((l) => l > passed && l <= MAX_LEVEL)
      .sort((a, b) => a - b);
    // A celebration whose last level the provisional reveal already reached
    // has no level-up to bring the rewards in after: they come in at once.
    if (celebrate && lastLevel !== null && lastLevel <= passed) {
      scheduleRewards(START_MS);
    }
    const climb = (
      t: number,
      to: number,
      caption: Caption,
      progress: (f: number) => Partial<RevealFrame>,
      hold = false,
      totalMs = CLIMB_MS,
    ): number => {
      const from = position;
      const runProgress = (
        legT: number,
        ms: number,
        f0: number,
        f1: number,
      ) => {
        const steps = Math.max(2, Math.round(ms / 40));
        for (let i = 1; i <= steps; i++) {
          const f = f0 + ((f1 - f0) * i) / steps;
          at(legT + (ms * i) / steps, () => patch(progress(f)));
        }
      };
      if (to <= from) {
        if (!hold) return t;
        runProgress(t, totalMs, 0, 1);
        return t + totalMs;
      }
      position = to;
      const boundaries: number[] = [];
      while (pendingLevels.length > 0 && pendingLevels[0] <= to) {
        boundaries.push(pendingLevels.shift()!);
      }
      const distance = to - from;
      const legMs = (a: number, b: number) =>
        Math.max(MIN_LEG_MS, Math.round((totalMs * (b - a)) / distance));

      let cursor = from;
      for (const b of boundaries) {
        const ms = legMs(cursor, b);
        runProgress(t, ms, (cursor - from) / distance, (b - from) / distance);
        at(t, () => {
          this.barDurationMs = ms;
          this.barAnimate = true;
          patch({ position: b - 1e-6, xpText: "none" });
        });
        t += ms;
        // The level-up moment: the bar is full, the level ticks over.
        const reached = b;
        const legend = reached >= MAX_LEVEL && data.after.legend;
        at(t, () => {
          this.barAnimate = false;
          // Becoming a Legend: when the page takes the moment full screen
          // (the Legend ceremony), the panel rests on its final state behind
          // it instead of playing its own, smaller one.
          if (legend && this.announceLegend(data)) {
            this.skipReveal();
            return;
          }
          patch({
            level: Math.min(MAX_LEVEL, reached),
            levelUp: reached,
            legend,
          });
        });
        if (reached === lastLevel) scheduleRewards(t);
        t += legend ? LEGEND_MS : LEVEL_UP_MS;
        // Empty the bar and carry on with the rest of this step.
        const resume = stepCount + 1;
        stepCount = resume;
        at(t, () => {
          this.barAnimate = false;
          patch({
            position: reached,
            levelUp: null,
            step: resume,
            caption,
          });
        });
        t += 60;
        cursor = b;
      }
      if (to > cursor) {
        const ms = legMs(cursor, to);
        runProgress(t, ms, (cursor - from) / distance, 1);
        at(t, () => {
          this.barDurationMs = ms;
          this.barAnimate = true;
          patch({ position: to });
        });
        t += ms;
      }
      return t;
    };

    let t = START_MS;
    let barXp = 0;
    let counted = celebrate ? mode.countFrom : 0;
    // The celebration starts with every card in place.
    (celebrate ? [] : lines).forEach((line, i) => {
      const caption: Caption = {
        kind: "line",
        key: line.key,
        amount: line.amount,
      };
      showCaption(t, caption);
      t += CAPTION_LEAD_MS;
      barXp = Math.min(total, barXp + line.amount * scale);
      const countFrom = counted;
      counted += line.amount;
      const countTo = counted;
      t = climb(t, positionAfterXp(barXp), caption, (f) => ({
        counted: Math.round(countFrom + (countTo - countFrom) * f),
      }));
      // The caption is done with: its card lands below.
      at(t, () => patch({ counted: countTo, linesShown: i + 1 }));
      t += GAP_MS;
    });

    // Each multiplier applied to the cards on screen, in turn. The value
    // after the last one is the award, exactly.
    let values = [...faces];
    let product = 1;
    (celebrate ? [] : multipliers).forEach((m, k) => {
      const caption: Caption = {
        kind: "multiplier",
        key: m.key,
        permille: m.permille,
        boosterXp: m.boosterXp,
      };
      showCaption(t, caption);
      t += MULTIPLIER_LEAD_MS;
      product *= m.permille / 1000;
      const stageTotal =
        k === multipliers.length - 1 ? total : Math.round(subtotal * product);
      const fromValues = values;
      const toValues = apportionXp(faces, stageTotal);
      values = toValues;
      const countFrom = counted;
      counted = stageTotal;
      const applying = m.permille > 1000 ? "boost" : "cut";
      at(t, () => patch({ applying }));
      barXp = Math.max(barXp, Math.min(total, stageTotal));
      // A wipe runs across the cards, first to last; each card's value
      // turns over to its multiplied share as the wipe crosses it.
      const n = faces.length;
      const climbEnd = climb(
        t,
        positionAfterXp(barXp),
        caption,
        (f) => ({
          counted: Math.round(countFrom + (stageTotal - countFrom) * f),
          lineValues: fromValues.map((v, i) => {
            const fi = Math.min(
              1,
              Math.max(0, (f - wipeStart(i, n)) / WIPE_CARD_SHARE),
            );
            return Math.round(v + (toValues[i] - v) * fi);
          }),
        }),
        true,
        WIPE_MS,
      );
      t = Math.max(climbEnd, t + WIPE_MS);
      at(t, () =>
        patch({
          counted: stageTotal,
          lineValues: toValues,
          multipliersShown: k + 1,
          applying: null,
        }),
      );
      t += MULTIPLIER_HOLD_MS;
    });

    // Land exactly on the award, whatever rounding happened on the way.
    const last: Caption | null =
      multipliers.length > 0 && !celebrate
        ? {
            kind: "multiplier",
            key: multipliers[multipliers.length - 1].key,
            permille: multipliers[multipliers.length - 1].permille,
            boosterXp: multipliers[multipliers.length - 1].boosterXp,
          }
        : null;
    const settleFrom = counted;
    t = climb(
      t,
      end,
      last ?? { kind: "heading" },
      (f) => ({
        counted: Math.round(settleFrom + (total - settleFrom) * f),
      }),
      // The celebration counts from the provisional total to the server's
      // even when the bar has nowhere to go.
      celebrate && settleFrom !== total,
    );
    const finalValues = finalLineValues(data);
    at(t, () =>
      patch({ counted: total, lineValues: finalValues, xpText: "after" }),
    );
    t += GAP_MS;

    // The payoff caption is the one the panel rests on, so it takes the
    // resting step: when the reveal ends it stays the same element instead
    // of rolling in a second time.
    const payoff = this.payoffCaption(data);
    if (payoff !== null) {
      at(t, () => patch({ step: REST_STEP, caption: payoff, levelUp: null }));
      t += PAYOFF_MS;
    }
    at(t, () => {
      this.barAnimate = false;
      this.reveal = null;
    });
  }

  // Tells the host once a result (or provisional figure) is showing in full: its reveal has ended or
  // been skipped, or there was none. Once per result (`detail` is the view).
  private announceSettled(): void {
    const view = this.view;
    // A provisional figure (an early death, an XP wait that timed out) is
    // shown in full and reveals like a result, so it settles too.
    if (view.kind !== "result" && view.kind !== "provisional") return;
    if (this.reveal !== null || this.settledView === view) return;
    this.settledView = view;
    this.dispatchEvent(
      new CustomEvent<GameXpPanelState>("xp-reveal-settled", {
        detail: view,
        bubbles: true,
      }),
    );
  }

  // Tells the page this result made the player a Legend, once per result:
  // `xp-legend` (detail: the result), cancelable. A listener that takes the
  // moment (plays the Legend ceremony) cancels it. Only ever for a result the
  // server sent (a `result` view), never anything provisional.
  private announceLegend(data: GameXpEligible): boolean {
    if (this.announcedLegend === data) return false;
    this.announcedLegend = data;
    const event = new CustomEvent<GameXpEligible>("xp-legend", {
      detail: data,
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    return !this.dispatchEvent(event);
  }

  protected updated(changed: PropertyValues<this>): void {
    super.updated(changed);
    this.announceSettled();
    // A Legend result shown without its reveal reaching level 100 (reduced
    // motion, a skip, or it arrived while the popup was hidden) still gets
    // its moment, once it's on screen.
    const s = this.view;
    if (
      s.kind === "result" &&
      s.data.eligible &&
      this.reveal === null &&
      this.onScreen &&
      reachedLegendThisGame(s.data)
    ) {
      this.announceLegend(s.data);
    }
  }

  // Ends any reveal on its final state (a no-op when none is playing).
  private skipReveal(): void {
    this.clearTimers();
    this.barAnimate = false;
    this.reveal = null;
  }

  private payoffCaption(data: GameXpEligible): Caption | null {
    // Confirmed below a level the provisional figure celebrated: the
    // adjustment note says so, and nothing is celebrated again.
    const s = this.view;
    if (
      s.kind === "result" &&
      s.reconciled?.provisional === this.revealedProvisional &&
      this.adjustedLevel() !== null
    ) {
      return null;
    }
    if (reachedLegendThisGame(data)) return { kind: "legend" };
    const reached = levelsReachedInGame(data);
    if (reached.length === 0) return null;
    return { kind: "level_up", level: reached[reached.length - 1].level };
  }

  // The colours of a multiplier's bonus: a subscription tier's own (see
  // SUBSCRIBER_TIERS), the XP booster's brand blues, or null for the default
  // lime.
  private accentOf(m: {
    key: MultiplierKey;
    permille: number;
  }): readonly [string, string] | null {
    if (m.key === "booster") return BOOSTER_COLORS;
    if (m.key !== "subscriber") return null;
    return subscriberTierOf(m.permille)?.colors ?? null;
  }

  // The bonus colours the panel is showing: those of the multiplier being
  // applied, mid-reveal; otherwise the subscription tier's, if the game had
  // a tier's boost.
  private panelAccent(data: GameXpEligible): string | undefined {
    const multipliers = visibleMultipliers(data.breakdown);
    const r = this.reveal;
    const current =
      r !== null && r.applying !== null
        ? multipliers[r.multipliersShown]
        : multipliers.find((m) => this.accentOf(m) !== null);
    const accent = current === undefined ? null : this.accentOf(current);
    return accent === null
      ? undefined
      : `--accent-a: ${accent[0]}; --accent-b: ${accent[1]}`;
  }

  private frame(
    content: TemplateResult,
    stateName: string,
    style?: string,
  ): TemplateResult {
    const revealing = this.reveal !== null;
    return html`<section
      data-xp-panel
      data-xp-state=${stateName}
      data-xp-revealing=${revealing ? "true" : nothing}
      style=${style ?? nothing}
      class="relative mb-4 rounded-lg bg-white/6 p-3 text-left text-white ${
        revealing ? "cursor-pointer" : ""
      }"
      aria-live="polite"
      aria-busy=${revealing ? "true" : "false"}
      title=${revealing ? translateText("progression.tap_to_skip") : nothing}
      @click=${() => this.skipReveal()}
    >
      ${
        revealing
          ? // Tapping anywhere skips; this is the same for the keyboard. Out of
            // sight until focused, so the panel looks the same for a pointer.
            html`<button
              type="button"
              data-xp-skip
              class="sr-only focus:not-sr-only focus:absolute focus:right-2 focus:top-2 focus:z-10 focus:rounded-sm focus:bg-black/80 focus:px-2 focus:py-1 focus:text-xs focus:font-bold focus:text-white"
              @click=${(e: Event) => {
                e.stopPropagation();
                this.skipReveal();
              }}
            >
              ${translateText("progression.skip_reveal")}
            </button>`
          : nothing
      }
      ${content}
    </section>`;
  }

  private renderNote(key: string, stateName: string): TemplateResult {
    return this.frame(
      html`<p class="m-0 text-sm text-white/80">${translateText(key)}</p>`,
      stateName,
    );
  }

  // Why a game earned no XP, with the provisional label, or the comparison
  // with a provisional figure shown before, when there is one.
  private renderIneligible(reason: string, stateName: string): TemplateResult {
    return this.frame(
      html`${this.renderStatus()}
        <p class="m-0 text-sm text-white/80">
          ${translateText(ineligibleReasonKey(reason, this.gameType))}
        </p>
        ${this.renderCapsBooster()} ${this.renderReconcileNotes()}`,
      stateName,
    );
  }

  private renderCalculating(): TemplateResult {
    return this.frame(
      html`<div class="flex items-center gap-2 text-sm text-white/80">
        <span
          class="w-4 h-4 shrink-0 border-2 border-white/30 border-t-white/80 rounded-full animate-spin motion-reduce:animate-none"
          aria-hidden="true"
        ></span>
        <span>${translateText("progression.calculating")}</span>
      </div>`,
      "calculating",
    );
  }

  // ---------------------------------------------------------------------------
  // Full panel (WinModal): rolling caption, segmented bar, counter, level.
  // ---------------------------------------------------------------------------

  private captionContent(caption: Caption): TemplateResult {
    switch (caption.kind) {
      case "line":
        return html`${translateText(XP_LINE_LABEL_KEYS[caption.key])}
          <span class="text-yellow-300"
            >${translateText("progression.xp_total", {
              xp: formatXp(caption.amount),
            })}</span
          >`;
      case "multiplier":
        return html`${xpBonusText(
          caption.key,
          caption.permille,
          caption.boosterXp,
        )}`;
      case "heading":
        return html`${translateText("progression.xp_heading")}`;
      case "level_up":
        return html`<span class="text-yellow-300"
          >${translateText("progression.level_reached", {
            level: caption.level,
          })}</span
        >`;
      case "legend":
        return html`<span class="text-yellow-300"
          >${translateText("progression.legend_reached_title")}</span
        >`;
    }
  }

  private renderCaption(data: GameXpEligible): TemplateResult {
    const r = this.reveal;
    const levelUp = r?.levelUp ?? null;
    let content: TemplateResult | typeof nothing = nothing;
    let key: string;
    if (levelUp !== null && r?.legend) {
      // Becoming a Legend: the biggest moment on the track.
      key = "legend";
      content = html`<div
        class="xp-levelup-in xp-legend-text text-center text-2xl font-black uppercase italic tracking-wide sm:text-3xl"
        data-xp-caption-levelup=${levelUp}
        data-xp-caption-legend
      >
        ${translateText("progression.legend_reached_title")}
      </div>`;
    } else if (levelUp !== null) {
      // The level-up moment: a big "LEVEL 24!" that slams in.
      key = `lvl-${levelUp}`;
      content = html`<div
        class="xp-levelup-in text-center text-2xl font-black uppercase italic tracking-wide text-yellow-300 drop-shadow-[0_0_10px_rgba(250,204,21,0.8)] sm:text-3xl"
        data-xp-caption-levelup=${levelUp}
      >
        ${translateText("progression.level_reached", { level: levelUp })}
      </div>`;
    } else {
      key = `s-${r?.step ?? REST_STEP}`;
      // After the reveal the caption rests on the payoff, or the heading.
      const caption =
        r === null
          ? (this.payoffCaption(data) ?? { kind: "heading" as const })
          : r.caption;
      if (caption?.kind === "multiplier") {
        // A multiplier slams in, and a wipe runs through it: lime for a
        // bonus, blue for a cut.
        const boost = caption.permille > 1000;
        // In its own bonus's colours from slam-in to hold, whatever the panel
        // wears meanwhile ("initial" goes back to the default lime).
        const [a, b] = this.accentOf(caption) ?? ["initial", "initial"];
        content = html`<div
          style=${boost ? `--accent-a: ${a}; --accent-b: ${b}` : nothing}
          class="xp-levelup-in xp-bonus-text ${
            boost ? "" : "xp-bonus-text-cut"
          } text-center text-xl font-black uppercase italic tracking-wide sm:text-2xl"
          data-xp-caption-step=${r?.step ?? REST_STEP}
        >
          ${this.captionContent(caption)}
        </div>`;
      } else if (caption !== null) {
        content = html`<div
          class="xp-caption-in text-center text-lg font-black uppercase italic tracking-wide sm:text-xl"
          data-xp-caption-step=${r?.step ?? REST_STEP}
        >
          ${this.captionContent(caption)}
        </div>`;
      }
    }
    // A fresh element per step (or per level reached), so each replays its
    // entrance animation.
    return html`<div
      class="flex h-9 items-end justify-center overflow-visible"
      data-xp-caption
    >
      ${keyed(key, content)}
    </div>`;
  }

  private renderSegmentedBar(
    fillPercent: number,
    flashing: boolean,
    valueText: string,
  ): TemplateResult {
    return html`<div
      data-xp-bar
      class="relative h-3 w-full overflow-hidden rounded-sm bg-white/15 ${
        flashing ? "xp-bar-flash" : ""
      }"
      role="progressbar"
      aria-label=${translateText("progression.xp_bar_label")}
      aria-valuemin="0"
      aria-valuemax="100"
      aria-valuenow=${Math.round(fillPercent)}
      aria-valuetext=${valueText === "" ? nothing : valueText}
    >
      <div
        data-xp-bar-fill
        class="h-full bg-yellow-400 shadow-[0_0_10px_rgba(250,204,21,0.7)] ${
          this.barAnimate ? "xp-bar-filling transition-[width] ease-linear" : ""
        }"
        style="width: ${fillPercent}%; transition-duration: ${
          this.barDurationMs
        }ms"
      ></div>
      ${Array.from(
        { length: BAR_SEGMENTS - 1 },
        (_, i) =>
          html`<span
            aria-hidden="true"
            class="absolute top-0 h-full w-[3px] -translate-x-1/2 bg-zinc-900"
            style="left: ${((i + 1) * 100) / BAR_SEGMENTS}%"
          ></span>`,
      )}
    </div>`;
  }

  private renderFull(data: GameXpEligible): TemplateResult {
    const { after } = data;
    const r = this.reveal;
    const provisional = this.view.kind === "provisional";
    const position = r?.position ?? endPosition(data);
    const level = r?.level ?? Math.min(MAX_LEVEL, Math.floor(position));
    const legend = r === null ? after.legend : r.legend;
    const barLevel = Math.floor(position);
    const fill =
      position >= MAX_LEVEL ? 100 : Math.max(0, (position - barLevel) * 100);
    const levelUp = r?.levelUp ?? null;
    const progressText =
      r === null || r.xpText === "after"
        ? xpProgressText(after.xpInLevel, after.xpForNext)
        : r.xpText === "before"
          ? xpProgressText(data.before.xpInLevel, data.before.xpForNext)
          : "";
    const counted = r?.counted ?? data.breakdown.total;
    const applying = r?.applying ?? null;
    // The bar runs from the level the player is on (left) to the next one
    // (right). At a level-up moment the right badge is the level being
    // reached, popping; after it, both move on. At level 100 there is no next
    // level: the left badge is 100 (the crown for a Legend) and the right
    // slot is empty.
    const prestige = r !== null ? data.before.prestige : after.prestige;
    const current = levelUp !== null ? levelUp - 1 : level;
    const next = levelUp ?? (level < MAX_LEVEL ? level + 1 : null);
    const levelBadge = (lvl: number, isLegend: boolean) =>
      html`<level-badge
        .level=${lvl}
        .prestige=${prestige}
        .legend=${isLegend}
        .size=${40}
      ></level-badge>`;
    // A badge that changes during the reveal settles in, rather than
    // swapping in place.
    const settle = r !== null ? "xp-badge-in" : "";

    return this.frame(
      html`
        ${this.renderStyles()} ${this.renderStatus()}
        ${this.renderCaption(data)}
        <!-- Every box here is a fixed size, so nothing moves while the
             numbers and the level change. -->
        <div class="mt-1 flex items-start gap-3">
          <!-- The level the player is on. The same width as the next level's
               badge on the right, so the bar, and the counter under it, are
               centred in the panel like the caption above. -->
          <div class="grid h-10 w-10 shrink-0 place-items-center">
            ${keyed(
              `${current}-${legend && current >= MAX_LEVEL}`,
              html`<span
                data-xp-current-badge
                data-level=${current}
                class="inline-block ${settle}"
                >${levelBadge(current, legend && current >= MAX_LEVEL)}</span
              >`,
            )}
          </div>
          <div class="@container min-w-0 flex-1 pt-3.5">
            ${this.renderSegmentedBar(fill, levelUp !== null, progressText)}
            <!-- The counter centred under the bar, the level's progress at
                 its right end. A bar too narrow for both side by side (a
                 phone) stacks them, centred, so they never run together.
                 Fixed heights either way: nothing moves during the reveal. -->
            <div
              data-xp-counter-row
              class="mt-1 flex h-9 flex-col items-center @min-[16rem]:grid @min-[16rem]:h-5 @min-[16rem]:grid-cols-[1fr_auto_1fr] @min-[16rem]:gap-x-2"
            >
              <span class="hidden @min-[16rem]:block"></span>
              <span
                data-xp-total
                class="text-sm font-bold tabular-nums transition-colors ${
                  applying === "boost"
                    ? "xp-accent-text"
                    : applying === "cut"
                      ? "text-sky-300"
                      : "text-white/90"
                }"
              >
                ${translateText("progression.xp_total", {
                  xp: formatXp(counted),
                })}
              </span>
              <span
                data-xp-header-level
                class="max-w-full truncate text-center text-[11px] tabular-nums text-white/60 @min-[16rem]:text-right"
              >
                ${progressText}
              </span>
            </div>
          </div>
          <div class="relative grid h-10 w-10 shrink-0 place-items-center">
            ${
              levelUp !== null
                ? keyed(
                    `${levelUp}-${legend}`,
                    html`<span
                        aria-hidden="true"
                        class="xp-burst pointer-events-none absolute inset-0 rounded-full border-2 border-yellow-200 shadow-[0_0_12px_rgba(250,204,21,0.9)]"
                      ></span
                      ><span
                        aria-hidden="true"
                        class="xp-burst-late pointer-events-none absolute inset-0 rounded-full border border-white/80"
                      ></span>`,
                  )
                : nothing
            }
            ${
              next === null && this.prestigeOffered(data) && r === null
                ? html`<span
                    data-xp-next-rank
                    class="xp-rank-in inline-block"
                    title=${translateText("progression.prestige", {
                      prestige: after.prestige + 1,
                    })}
                    >${html`<level-badge
                      .level=${1}
                      .prestige=${after.prestige + 1}
                      .legend=${false}
                      .size=${40}
                    ></level-badge>`}</span
                  >`
                : nothing
            }
            ${
              next !== null
                ? keyed(
                    `${next}-${levelUp !== null}-${legend}`,
                    html`<span
                      data-xp-next-badge
                      data-level=${next}
                      class="relative inline-block ${
                        levelUp !== null
                          ? legend
                            ? "xp-legend-pop"
                            : "xp-badge-pop"
                          : `opacity-60 ${settle}`
                      }"
                      >${levelBadge(
                        next,
                        levelUp !== null && legend && next >= MAX_LEVEL,
                      )}</span
                    >`,
                  )
                : nothing
            }
          </div>
        </div>
        ${this.renderBonuses(data)}
        <div data-xp-recap>${this.renderRecap(data)}</div>
        ${this.renderReconcileNotes()}
      `,
      provisional ? "provisional" : "result",
      this.panelAccent(data),
    );
  }

  // Over a provisional figure: what it is, and once the game has ended, that
  // the server is being asked. Over the server's figure after a provisional
  // one that matched: a quiet "confirmed".
  private renderStatus(): TemplateResult | typeof nothing {
    const s = this.view;
    if (s.kind === "provisional") {
      return html`<div
        data-xp-provisional
        class="mb-1 flex items-center justify-center gap-2 text-[11px] font-bold uppercase tracking-wider text-amber-300"
      >
        ${
          s.confirming
            ? html`<span
                data-xp-confirming
                class="h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-amber-300/30 border-t-amber-300 motion-reduce:animate-none"
                aria-hidden="true"
              ></span>`
            : nothing
        }
        <span
          >${translateText(
            s.confirming
              ? "progression.provisional_confirming"
              : "progression.provisional_label",
          )}</span
        >
      </div>`;
    }
    if (s.kind === "result" && s.reconciled?.outcome.matched) {
      return html`<div
        data-xp-confirmed
        class="mb-1 text-center text-[11px] font-bold uppercase tracking-wider text-green-400"
      >
        ${translateText("progression.xp_confirmed")}
      </div>`;
    }
    return nothing;
  }

  // The level the server's figure leaves the player on, when that is below
  // one the provisional reveal celebrated; otherwise null.
  private adjustedLevel(): number | null {
    const s = this.view;
    if (s.kind !== "result" || s.reconciled === undefined) return null;
    const shown = s.reconciled.provisional.response;
    if (!shown.eligible || levelsReachedInGame(shown).length === 0) {
      return null;
    }
    if (!s.data.eligible) return shown.before.level;
    if (s.data.after.prestige !== shown.after.prestige) return null;
    return s.data.after.level < shown.after.level ? s.data.after.level : null;
  }

  // Under a provisional figure: what the end of the game may still add.
  // Under the server's figure after a provisional one that differed: what it
  // was, why it changed where that's known, and the level it settled on if
  // that is below one already celebrated. Lines the ineligibility note
  // already says (an unverified game, the daily limit) are left out.
  private renderReconcileNotes(): TemplateResult | typeof nothing {
    const s = this.view;
    const lines: { key: string; params?: Record<string, string> }[] = [];
    if (s.kind === "provisional") {
      if (!s.provisional.response.eligible) return nothing;
      if (s.provisional.teamWinPending) {
        lines.push({ key: "progression.provisional_team_win_pending" });
      }
      // Only while feats pay XP: otherwise there is nothing to add.
      if (s.provisional.featsPending) {
        lines.push({ key: "progression.provisional_feats_pending" });
      }
    } else if (s.kind === "result" && s.reconciled !== undefined) {
      const { outcome } = s.reconciled;
      if (outcome.matched) return nothing;
      if (outcome.provisionalTotal !== null) {
        lines.push({
          key: "progression.provisional_was",
          params: { xp: formatXp(outcome.provisionalTotal) },
        });
      }
      const teamGame =
        s.reconciled.provisional.inputs.gameMode === GameMode.Team;
      for (const difference of outcome.differences) {
        const key =
          difference === "win_added" && teamGame
            ? TEAM_WIN_KEY
            : DIFFERENCE_KEYS[difference];
        // The ineligibility note already says it.
        if (
          key === undefined ||
          (!s.data.eligible && difference === s.data.reason)
        ) {
          continue;
        }
        lines.push({ key });
      }
      const adjusted = this.adjustedLevel();
      if (adjusted !== null) {
        lines.push({
          key: "progression.reconcile_level_adjusted",
          params: { level: String(adjusted) },
        });
      }
    } else {
      return nothing;
    }
    if (lines.length === 0) return nothing;
    return html`<div data-xp-reconcile class="mt-3 space-y-0.5">
      ${lines.map(
        (line) =>
          html`<p
            data-xp-note=${line.key}
            class="m-0 text-center text-xs text-white/60"
          >
            ${translateText(line.key, line.params)}
          </p>`,
      )}
    </div>`;
  }

  private renderStyles(): TemplateResult {
    return html`<style>
      @keyframes xp-caption-in {
        from {
          opacity: 0;
          transform: translateY(70%) skewX(-8deg);
        }
        to {
          opacity: 1;
          transform: none;
        }
      }
      .xp-caption-in {
        animation: xp-caption-in 220ms ease-out;
      }
      @keyframes xp-levelup-in {
        0% {
          opacity: 0;
          transform: scale(2.2) skewX(-8deg);
        }
        55% {
          opacity: 1;
          transform: scale(0.92) skewX(-8deg);
        }
        100% {
          transform: scale(1) skewX(0);
        }
      }
      .xp-levelup-in {
        animation: xp-levelup-in 420ms cubic-bezier(0.2, 0.9, 0.3, 1.2);
      }
      @keyframes xp-bar-flash {
        0%,
        100% {
          filter: brightness(1);
          box-shadow: none;
        }
        50% {
          filter: brightness(1.9);
          box-shadow: 0 0 16px 2px rgba(255, 255, 255, 0.85);
        }
      }
      .xp-bar-flash {
        animation: xp-bar-flash 450ms ease-in-out 2;
      }
      /* While the bar fills, its leading edge glows white-hot and a sheen
         runs along the fill. Both are pseudo-elements clipped to the fill;
         the sheen moves by transform, one tile per loop. */
      [data-xp-panel] [data-xp-bar-fill] {
        position: relative;
        overflow: hidden;
      }
      [data-xp-panel] [data-xp-bar-fill]::after {
        content: "";
        position: absolute;
        top: 0;
        bottom: 0;
        right: 0;
        width: 42px;
        pointer-events: none;
        background: linear-gradient(
          90deg,
          rgba(255, 255, 255, 0),
          rgba(255, 250, 210, 0.95)
        );
        opacity: 0;
        transition: opacity 160ms ease-out;
      }
      [data-xp-panel] .xp-bar-filling::after {
        opacity: 1;
      }
      [data-xp-panel] .xp-bar-filling::before {
        content: "";
        position: absolute;
        top: 0;
        bottom: 0;
        left: -48px;
        right: 0;
        pointer-events: none;
        background-image: repeating-linear-gradient(
          115deg,
          rgba(255, 255, 255, 0) 0 10px,
          rgba(255, 255, 255, 0.28) 10px 14px,
          rgba(255, 255, 255, 0) 14px 24px
        );
        background-size: 48px 100%;
        animation: xp-bar-sheen 420ms linear infinite;
      }
      @keyframes xp-bar-sheen {
        to {
          transform: translateX(48px);
        }
      }
      @keyframes xp-badge-pop {
        0% {
          transform: scale(1);
        }
        30% {
          transform: scale(1.45);
        }
        60% {
          transform: scale(0.95);
        }
        100% {
          transform: scale(1);
        }
      }
      .xp-badge-pop {
        animation: xp-badge-pop 650ms ease-out;
      }
      /* Prestige offered: the next rank's emblem pops once as the prompt
         slides open under the bar, and the Prestige press brightens once
         after it. Then both stay still. */
      .xp-rank-in {
        animation: xp-badge-pop 650ms ease-out 260ms both;
      }
      @keyframes xp-prestige-glint {
        0%,
        100% {
          color: #fde047;
        }
        40% {
          color: #fefce8;
        }
      }
      .xp-prestige-glint {
        animation: xp-prestige-glint 900ms ease-out 520ms;
      }
      /* A level badge moving on after a level-up. No end opacity, so the
         next level's badge settles at its own dimmed opacity. */
      @keyframes xp-badge-in {
        from {
          opacity: 0;
          transform: scale(0.6);
        }
        to {
          transform: none;
        }
      }
      .xp-badge-in {
        animation: xp-badge-in 280ms cubic-bezier(0.2, 0.9, 0.3, 1.2);
      }
      @keyframes xp-legend-pop {
        0% {
          transform: scale(1) rotate(0);
          filter: brightness(1);
        }
        25% {
          transform: scale(1.8) rotate(-8deg);
          filter: brightness(2);
        }
        50% {
          transform: scale(1.3) rotate(6deg);
        }
        100% {
          transform: scale(1.15) rotate(0);
          filter: brightness(1.2);
        }
      }
      .xp-legend-pop {
        animation: xp-legend-pop 1100ms cubic-bezier(0.2, 0.9, 0.3, 1.2)
          forwards;
      }
      @keyframes xp-burst {
        from {
          transform: scale(0.6);
          opacity: 1;
        }
        to {
          transform: scale(2.4);
          opacity: 0;
        }
      }
      .xp-burst {
        animation: xp-burst 700ms ease-out forwards;
      }
      .xp-burst-late {
        opacity: 0;
        animation: xp-burst 700ms ease-out 180ms forwards;
      }
      /* A multiplier's wipe: a bright band runs across the caption, then
         across each card in turn (each card's own delay comes from its
         --wipe-delay), and the card's value turns over as it passes. In the
         bonus's colours: --accent-a to --accent-b, set on the panel for a
         subscription tier (Sovereign gold, Warlord cyan, Vanguard green),
         lime otherwise; blue for a cut. */
      @keyframes xp-wipe {
        from {
          background-position: 100% 0;
        }
        to {
          background-position: 0 0;
        }
      }
      @keyframes xp-text-wipe {
        from {
          background-position:
            100% 0,
            0 0;
        }
        to {
          background-position:
            0 0,
            0 0;
        }
      }
      .xp-bonus-text {
        background:
          linear-gradient(
            100deg,
            transparent 42%,
            #ffffff 50%,
            transparent 58%
          ),
          linear-gradient(
            90deg,
            var(--accent-a, #bef264),
            var(--accent-b, #bef264)
          );
        background-size:
          300% 100%,
          100% 100%;
        background-position:
          100% 0,
          0 0;
        -webkit-background-clip: text;
        background-clip: text;
        color: transparent;
        filter: drop-shadow(
          0 0 8px color-mix(in srgb, var(--accent-a, #a3e635) 55%, transparent)
        );
      }
      .xp-bonus-text-cut {
        --accent-a: #7dd3fc;
        --accent-b: #7dd3fc;
      }
      .xp-levelup-in.xp-bonus-text {
        animation:
          xp-levelup-in 420ms cubic-bezier(0.2, 0.9, 0.3, 1.2),
          xp-text-wipe 900ms ease-in-out 250ms both;
      }
      /* The bonus line under the counter, in the same colours. */
      .xp-bonus-line {
        background: linear-gradient(
          90deg,
          var(--accent-a, #bef264),
          var(--accent-b, #bef264)
        );
        -webkit-background-clip: text;
        background-clip: text;
        color: transparent;
      }
      .xp-accent-text {
        color: var(--accent-b, #bef264);
      }
      .xp-card-wipe {
        --wipe-glow: color-mix(
          in srgb,
          var(--accent-a, #bef264) 60%,
          transparent
        );
      }
      .xp-card-wipe.xp-wipe-cut {
        --wipe-glow: rgba(125, 211, 252, 0.55);
      }
      .xp-card-wipe::before {
        content: "";
        position: absolute;
        inset: 0;
        border-radius: inherit;
        pointer-events: none;
        background: linear-gradient(
          100deg,
          transparent 36%,
          var(--wipe-glow) 46%,
          rgba(255, 255, 255, 0.7) 50%,
          var(--wipe-glow) 54%,
          transparent 64%
        );
        background-size: 300% 100%;
        background-position: 100% 0;
        animation: xp-wipe var(--wipe-ms, 400ms) ease-in-out
          var(--wipe-delay, 0ms) both;
      }
      .xp-card-boosted {
        border-color: color-mix(
          in srgb,
          var(--accent-a, #a3e635) 40%,
          transparent
        ) !important;
      }
      .xp-card-boosted [data-xp-card-value] {
        color: var(--accent-b, #d9f99d);
        text-shadow: 0 0 8px
          color-mix(in srgb, var(--accent-a, #a3e635) 50%, transparent);
      }
      .xp-card-cut {
        border-color: rgba(125, 211, 252, 0.35) !important;
      }
      .xp-card-cut [data-xp-card-value] {
        color: #bae6fd;
      }
      /* A card phasing in: it rises out of a blur, flares, overshoots a
         touch and settles, and a shine sweeps across it. */
      @keyframes xp-card-in {
        0% {
          opacity: 0;
          transform: translateY(18px) scale(0.82);
          filter: blur(8px) brightness(2.2);
        }
        55% {
          opacity: 1;
          transform: translateY(-3px) scale(1.05);
          filter: blur(0) brightness(1.7);
        }
        100% {
          opacity: 1;
          transform: none;
          filter: none;
        }
      }
      .xp-card-in {
        animation: xp-card-in 560ms cubic-bezier(0.2, 0.8, 0.3, 1) both;
      }
      @keyframes xp-card-shine {
        from {
          background-position: 100% 0;
        }
        to {
          background-position: 0 0;
        }
      }
      .xp-shine {
        position: relative;
      }
      .xp-card-in.xp-shine::after,
      .xp-card-in .xp-shine::after {
        content: "";
        position: absolute;
        inset: 0;
        border-radius: inherit;
        pointer-events: none;
        background: linear-gradient(
          100deg,
          transparent 40%,
          rgba(255, 255, 255, 0.4) 50%,
          transparent 60%
        );
        background-size: 300% 100%;
        animation: xp-card-shine 750ms ease-out 150ms both;
      }
      /* Inside a space that is sliding open: wait for it to open first. */
      .xp-card-in.xp-after-slide,
      .xp-after-slide .xp-badge-pop {
        animation-delay: 260ms;
      }
      .xp-card-in.xp-after-slide.xp-shine::after {
        animation-delay: 410ms;
      }
      /* A cosmetic unlocked: the divider draws, the half wipes in from it,
         its preview pops. The rewards row's claimed state rises in. */
      @keyframes xp-unlock-sep {
        from {
          transform: scaleY(0);
        }
      }
      .xp-unlock-sep {
        animation: xp-unlock-sep 220ms ease-out both;
      }
      @keyframes xp-unlock-in {
        from {
          clip-path: inset(0 100% 0 0);
        }
        to {
          clip-path: inset(0 0 0 0);
        }
      }
      .xp-unlock-in {
        animation: xp-unlock-in 480ms cubic-bezier(0.2, 0.8, 0.2, 1) 120ms both;
      }
      @keyframes xp-unlock-pop {
        from {
          transform: scale(0.4);
          opacity: 0;
        }
      }
      .xp-unlock-pop {
        animation: xp-unlock-pop 420ms cubic-bezier(0.2, 0.9, 0.3, 1.35) 300ms
          both;
      }
      @keyframes xp-claimed-in {
        from {
          opacity: 0;
          transform: translateY(6px);
        }
      }
      .xp-claimed-in {
        animation: xp-claimed-in 280ms ease-out both;
      }
      @keyframes xp-check-in {
        from {
          transform: scale(0.3);
          opacity: 0;
        }
      }
      .xp-check-in {
        animation: xp-check-in 380ms cubic-bezier(0.2, 0.9, 0.3, 1.5) both;
      }
      .xp-legend-text {
        background: linear-gradient(90deg, #fde047, #f0abfc, #fde047);
        background-size: 200% 100%;
        -webkit-background-clip: text;
        background-clip: text;
        color: transparent;
        filter: drop-shadow(0 0 10px rgba(250, 204, 21, 0.8));
      }
      :where(:root.reduce-motion) [data-xp-panel] .xp-bar-filling::before,
      :where(:root.reduce-motion) [data-xp-panel] .xp-bar-filling::after {
        display: none;
      }
      :where(:root.reduce-motion) .xp-caption-in,
      :where(:root.reduce-motion) .xp-levelup-in,
      :where(:root.reduce-motion) .xp-bar-flash,
      :where(:root.reduce-motion) .xp-badge-pop,
      :where(:root.reduce-motion) .xp-rank-in,
      :where(:root.reduce-motion) .xp-prestige-glint,
      :where(:root.reduce-motion) .xp-badge-in,
      :where(:root.reduce-motion) .xp-legend-pop,
      :where(:root.reduce-motion) .xp-burst,
      :where(:root.reduce-motion) .xp-burst-late,
      :where(:root.reduce-motion) .xp-levelup-in.xp-bonus-text,
      :where(:root.reduce-motion) .xp-card-wipe::before,
      :where(:root.reduce-motion) .xp-card-in,
      :where(:root.reduce-motion) .xp-card-in.xp-shine::after,
      :where(:root.reduce-motion) .xp-card-in .xp-shine::after,
      :where(:root.reduce-motion) .xp-unlock-sep,
      :where(:root.reduce-motion) .xp-unlock-in,
      :where(:root.reduce-motion) .xp-unlock-pop,
      :where(:root.reduce-motion) .xp-claimed-in,
      :where(:root.reduce-motion) .xp-check-in {
        animation: none;
      }
    </style>`;
  }

  // Under the bar: the milestone card and a card per XP source. The source
  // cards' slots are laid out from the start (they are coming either way) and
  // fill in as the reveal gets to them. What might not come (a milestone, a
  // bonus, the left-early note) takes no space until it does: then its space
  // slides open and it pops in, so the empty space never gives it away.
  private renderRecap(data: GameXpEligible): TemplateResult {
    const r = this.reveal;
    return html`
      ${this.renderLevelUp(data)} ${this.renderPrestigePrompt(data)}
      ${this.renderRewards(data)} ${this.renderBreakdown(data)}
      ${this.renderCapsBooster()}
      ${
        data.breakdown.leftEarly
          ? this.collapsible(
              r === null,
              html`<p
                data-xp-left-early
                class="m-0 mt-3 text-xs text-amber-300"
              >
                ${translateText("progression.left_early")}
              </p>`,
            )
          : nothing
      }
    `;
  }

  // At level 100 with ranks left, on the server's figure (a provisional one
  // can't prestige). Not for a Legend: there is no rank left.
  private prestigeOffered(data: GameXpEligible): boolean {
    return (
      this.view.kind === "result" &&
      data.after.canPrestige &&
      !data.after.legend
    );
  }

  // Under the bar at level 100: XP now only adds to the lifetime total, and
  // Prestige, which the next rank's emblem at the bar's end points to. The
  // press leaves the game for the Account page with the confirmation up.
  private renderPrestigePrompt(
    data: GameXpEligible,
  ): TemplateResult | typeof nothing {
    if (!this.prestigeOffered(data)) return nothing;
    const shown = this.reveal === null;
    return this.collapsible(
      shown,
      html`<div
        data-xp-prestige
        class="mt-3 flex items-center justify-between gap-4 ${this.slideSlotClass(
          shown,
        )}"
      >
        <p class="m-0 min-w-0 text-sm text-white/60">
          ${translateText("progression.prestige_waiting")}
        </p>
        <button
          type="button"
          data-xp-prestige-button
          class="${shown ? "xp-prestige-glint" : ""} flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-sm font-medium text-yellow-300 transition-colors hover:bg-white/10 hover:text-yellow-200 focus-visible:outline-2 focus-visible:outline-yellow-300"
          @click=${(e: Event) => {
            e.stopPropagation();
            this.openPrestige();
          }}
        >
          ${translateText("prestige.button")}
          <svg
            class="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="m9 18 6-6-6-6" />
          </svg>
        </button>
      </div>`,
    );
  }

  // Replaceable for tests: leaving the page isn't something jsdom can do.
  openPrestige = (): void => {
    window.location.href = PRESTIGE_HREF;
  };

  // Classes for a slot that waits for the reveal: hidden until it lands, then
  // animated in.
  private slotClass(shown: boolean): string {
    if (this.reveal === null) return "";
    return shown ? "xp-card-in" : "invisible";
  }

  // The same for a slot inside a collapsible: it pops in once its space has
  // slid open.
  private slideSlotClass(shown: boolean): string {
    if (this.reveal === null) return "";
    return shown ? "xp-card-in xp-after-slide" : "invisible";
  }

  // Space that is closed until `open`, then slides open (the content below
  // moves down with it). Closed, the content is laid out but clipped to
  // nothing.
  private collapsible(open: boolean, content: TemplateResult): TemplateResult {
    return html`<div
      data-xp-collapsible=${open ? "open" : "closed"}
      class="grid transition-[grid-template-rows] duration-300 ease-out ${
        open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
      }"
    >
      <div class="min-h-0 ${open ? "" : "overflow-hidden"}">${content}</div>
    </div>`;
  }

  // The one game that makes a player a Legend gets its own moment instead of
  // the ordinary level-up card: it is the end of the whole track.
  private renderLegendMoment(data: GameXpEligible): TemplateResult {
    const r = this.reveal;
    const shown = r === null || r.legend;
    // Already celebrated by the provisional reveal: it stays put.
    const settled = r?.celebratedLegend ?? false;
    return this.collapsible(
      shown,
      html`<div
        data-xp-legend
        data-xp-slot-hidden=${shown ? nothing : "true"}
        class="xp-shine mt-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-2 rounded-xl border border-yellow-300/50 bg-gradient-to-r from-transparent via-fuchsia-500/15 to-transparent px-3 py-2.5 ${
          settled ? "" : this.slideSlotClass(shown)
        }"
      >
        <level-badge
          .level=${100}
          .prestige=${data.after.prestige}
          .legend=${true}
          .size=${48}
        ></level-badge>
        <div class="min-w-0">
          <div
            class="text-[10px] font-bold uppercase tracking-[0.18em] text-yellow-300"
          >
            ${translateText("progression.legend")}
          </div>
          <div class="text-sm text-white/80">
            ${translateText("progression.legend_reached_body", {
              xp: formatXp(data.after.lifetimeXp),
            })}
          </div>
        </div>
        ${this.renderUnlocks(data, true)}
      </div>`,
    );
  }

  // A card for a milestone reached this game (10, 25, 50, 75), or the Legend
  // card. An ordinary level-up gets no card: the caption and the badge at the
  // end of the bar say it. During the reveal its space slides open when the
  // bar reaches the milestone, and the card pops in; one the provisional
  // reveal already celebrated stays put.
  // The highest milestone level reached this game, if any.
  private milestoneOf(data: GameXpEligible) {
    return [...levelsReachedInGame(data)]
      .reverse()
      .find((lvl) => isMilestoneLevel(lvl.level));
  }

  private renderLevelUp(data: GameXpEligible): TemplateResult | typeof nothing {
    if (reachedLegendThisGame(data)) return this.renderLegendMoment(data);
    const milestones = levelsReachedInGame(data).filter((lvl) =>
      isMilestoneLevel(lvl.level),
    );
    if (milestones.length === 0) return this.renderUnlockCard(data);
    const r = this.reveal;
    // The latest milestone the bar has reached, or (closed until then) the
    // one it is heading for.
    const reached = milestones.filter(
      (lvl) => r === null || r.level >= lvl.level,
    );
    const milestone =
      reached.length > 0
        ? reached[reached.length - 1]
        : milestones[milestones.length - 1];
    const shown = reached.length > 0;
    const settled = r !== null && milestone.level <= r.celebrated;
    return this.collapsible(
      shown,
      html`<div
        data-xp-levelup
        data-xp-milestone=${milestone.level}
        data-xp-slot-hidden=${shown ? nothing : "true"}
        class="xp-shine mt-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-2 rounded-xl border border-yellow-400/30 bg-gradient-to-r from-transparent via-yellow-400/15 to-transparent px-3 py-2 ${
          settled ? "" : this.slideSlotClass(shown)
        }"
      >
        <span
          data-xp-level-reached=${milestone.level}
          class="grid h-11 w-11 shrink-0 place-items-center rounded-full shadow-[0_0_16px_rgba(250,204,21,0.55)] ${
            r !== null && shown && !settled ? "xp-badge-pop" : ""
          }"
        >
          <level-badge
            .level=${milestone.level}
            .prestige=${milestone.prestige}
            .size=${40}
          ></level-badge>
        </span>
        <div class="min-w-0">
          <div
            class="text-[10px] font-bold uppercase tracking-[0.18em] text-yellow-300"
          >
            ${translateText("progression.new_milestone")}
          </div>
          <div class="text-lg font-black leading-tight text-white">
            ${translateText("progression.level", { level: milestone.level })}
          </div>
        </div>
        ${this.renderUnlocks(data, true)}
      </div>`,
    );
  }

  // What the game unlocked, resolved against the store's catalog.
  // Only for the server's confirmed result, like the rewards.
  private unlocks(data: GameXpEligible): FlareUnlock[] {
    if (this.view.kind !== "result") return [];
    return (data.flares ?? []).map((f) => flareUnlock(f, this.catalog));
  }

  private loadCatalog(): void {
    if (this.catalogRequested) return;
    this.catalogRequested = true;
    void fetchCosmetics()
      .then((cosmetics) => {
        this.catalog = resolveCosmetics(cosmetics, false, null);
      })
      .catch(() => {
        // Named from the flare alone, without a preview.
      });
  }

  // The "Unlocked" half of a milestone (or Legend) card, one per cosmetic
  // the game unlocked: after the card has landed, a divider draws and the
  // half wipes in from it, its preview popping in. Its space is kept from
  // the start, so the card never changes size. On a phone it wraps under
  // the milestone.
  private renderUnlocks(
    data: GameXpEligible,
    divider: boolean,
  ): TemplateResult | typeof nothing {
    const unlocks = this.unlocks(data);
    if (unlocks.length === 0) return nothing;
    const r = this.reveal;
    const shown = r === null || r.unlockShown;
    const animate = r !== null && shown;
    const hidden = shown ? "" : "invisible";
    return html`${unlocks.map(
      (u) =>
        html`${
            divider
              ? html`<span
                  aria-hidden="true"
                  class="hidden w-px self-stretch bg-yellow-400/30 sm:block ${hidden} ${
                    animate ? "xp-unlock-sep" : ""
                  }"
                ></span>`
              : nothing
          }
          <div
            data-xp-unlock=${u.flare.flareName}
            data-xp-slot-hidden=${shown ? nothing : "true"}
            class="flex min-w-0 basis-full items-center justify-center gap-2.5 sm:basis-auto ${hidden} ${
              animate ? "xp-unlock-in" : ""
            }"
          >
            <span
              class="grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-lg border border-purple-400/60 bg-white/5 p-0.5 shadow-[0_0_14px_rgba(192,132,252,0.45)] ${
                animate ? "xp-unlock-pop" : ""
              }"
            >
              ${
                u.resolved !== null
                  ? html`<cosmetic-preview
                      class="block h-full w-full"
                      .resolved=${u.resolved}
                      size="card"
                    ></cosmetic-preview>`
                  : html`<span
                      aria-hidden="true"
                      class="text-xl text-purple-200"
                      >★</span
                    >`
              }
            </span>
            <div class="min-w-0 text-left">
              <div
                class="text-[10px] font-bold uppercase tracking-[0.18em] text-purple-300"
              >
                ${translateText("progression.unlocked")}
              </div>
              <div
                data-xp-unlock-name
                class="truncate text-base font-black leading-tight text-white"
              >
                ${u.name}
              </div>
              <div class="truncate text-[11px] text-white/55">
                ${translateText("progression.unlock_in_locker", {
                  type: u.typeLabel,
                })}
              </div>
            </div>
          </div>`,
    )}`;
  }

  // A cosmetic unlocked at a level with no milestone card of its own: the
  // "Unlocked" half on a card by itself, its space sliding open.
  private renderUnlockCard(
    data: GameXpEligible,
  ): TemplateResult | typeof nothing {
    if ((data.flares ?? []).length === 0) return nothing;
    const r = this.reveal;
    const shown = r === null || r.unlockShown;
    return this.collapsible(
      shown,
      html`<div
        data-xp-unlock-card
        class="xp-shine mt-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-2 rounded-xl border border-purple-400/30 bg-gradient-to-r from-transparent via-purple-500/10 to-transparent px-3 py-2"
      >
        ${this.renderUnlocks(data, false)}
      </div>`,
    );
  }

  // ---------------------------------------------------------------------------
  // Level rewards: the row under the level-up, and claiming it.
  // ---------------------------------------------------------------------------

  // What a Caps booster added to this game's win, in the amber Caps wear,
  // once the reveal is over. Only for the server's result: a provisional
  // figure knows nothing of the win's Caps.
  private renderCapsBooster(): TemplateResult | typeof nothing {
    if (this.view.kind !== "result") return nothing;
    const caps = this.view.data.capsBooster ?? this.lateCapsBooster;
    if (caps === null) return nothing;
    const base = Number(caps.baseCaps);
    const bonus = Number(caps.bonusCaps);
    if (!(base > 0) || !(bonus > 0)) return nothing;
    return this.collapsible(
      this.reveal === null,
      html`<p
        data-xp-caps-booster
        class="m-0 mt-3 text-center text-sm font-bold uppercase italic tracking-wide text-amber-300"
      >
        ${translateText("progression.caps_booster_line", {
          caps: bonus.toLocaleString(),
          multiplier: String(Number(((base + bonus) / base).toFixed(2))),
        })}
      </p>`,
    );
  }

  // The rewards row, once the reveal has reached the game's last level-up:
  // its space slides open and it rises in like a source card, its amounts
  // counting up. Only for the server's result (never a provisional figure),
  // and not in the past-game summary.
  private renderRewards(data: GameXpEligible): TemplateResult | typeof nothing {
    const summary = summarizeGameRewards(this.rewardsOf(data));
    if (summary === null) return nothing;
    const r = this.reveal;
    const shown = r === null || r.rewardsShown;
    const count = r === null ? 1 : r.rewardsCount;
    return this.collapsible(
      shown,
      html`<div
        data-xp-rewards
        data-xp-slot-hidden=${shown ? nothing : "true"}
        class="xp-shine mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-white/10 bg-white/5 px-3.5 py-2.5 ${this.slideSlotClass(
          shown,
        )}"
      >
        <div class="min-w-0 flex-[1_1_220px]">
          <div
            data-xp-rewards-heading
            class="mb-1 text-[10px] font-bold uppercase tracking-[0.18em] text-white/50"
          >
            ${translateText(summary.headingKey, summary.headingParams)}
          </div>
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1">
            ${summary.lines.map((line) => this.renderRewardLine(line, count))}
            ${summary.heldLines.map((line) =>
              this.renderRewardLine(line, count, line.labelKey),
            )}
          </div>
        </div>
        <div data-xp-claim-area class="ml-auto flex items-center gap-2">
          ${this.renderClaim(data, summary)}
        </div>
      </div>`,
    );
  }

  // A held line (`heldKey`) also says why it can't be claimed yet, as the
  // rewards panel does; the Claim button leaves it out.
  private renderRewardLine(
    line: RewardLine,
    count: number,
    heldKey?: string,
  ): TemplateResult {
    const soft = line.currency === "soft";
    const amount =
      count >= 1
        ? line.total.toLocaleString()
        : Math.round(Number(line.total) * count).toLocaleString();
    return html`<div
      data-xp-reward=${line.currency}
      ?data-xp-reward-held-line=${heldKey !== undefined}
      class="flex items-center gap-1.5"
    >
      ${
        soft
          ? html`<cap-icon .size=${24}></cap-icon>`
          : html`<plutonium-icon .size=${20}></plutonium-icon>`
      }
      <span
        data-xp-reward-amount
        class="text-xl font-black tabular-nums ${
          soft ? "text-amber-700" : "text-green-400"
        }"
        >+${amount}</span
      >
      <span class="text-[13px] font-bold text-white/80"
        >${translateText(soft ? "cosmetics.soft" : "cosmetics.hard")}</span
      >
      ${
        line.each !== null
          ? html`<span data-xp-reward-each class="text-xs text-white/45"
              >${translateText("progression.rewards_each", {
                count: line.count,
                amount: line.each.toLocaleString(),
              })}</span
            >`
          : nothing
      }
      ${
        heldKey !== undefined
          ? html`<span
              data-xp-reward-held
              class="text-xs font-bold text-white/60"
              >${translateText(heldKey)}</span
            >`
          : nothing
      }
    </div>`;
  }

  private renderClaim(
    data: GameXpEligible,
    summary: GameRewardsSummary,
  ): TemplateResult | typeof nothing {
    const claim = this.claim;
    // Every reward held: nothing to claim, and nothing was.
    if (!summary.claimable) return nothing;
    if (
      claim.status === "claimed" ||
      (claim.status === "idle" && summary.allClaimed)
    ) {
      const to = claim.status === "claimed" ? claim.to : null;
      const from = claim.status === "claimed" ? claim.from : null;
      return this.renderClaimed(summary, from, to);
    }
    const claiming = claim.status === "claiming";
    return html`<div class="flex flex-col items-end gap-1">
      <span
        data-xp-claim
        class="inline-flex transition-transform duration-75 ${
          this.claimPressed && !claiming ? "scale-95" : ""
        }"
        @pointerdown=${(e: PointerEvent) => {
          e.stopPropagation();
          this.claimPressed = true;
        }}
        @pointerup=${() => (this.claimPressed = false)}
        @pointerleave=${() => (this.claimPressed = false)}
        @pointercancel=${() => (this.claimPressed = false)}
        @click=${(e: Event) => {
          // The rest of the panel skips the reveal; this button doesn't.
          e.stopPropagation();
          void this.claimRewards(data);
        }}
      >
        <o-button
          variant="primary"
          size="sm"
          translationKey=${
            claiming ? "progression.rewards_claiming" : "account_modal.claim"
          }
          .disable=${claiming}
          .icon=${
            claiming
              ? html`<span
                  data-xp-claim-spinner
                  aria-hidden="true"
                  class="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-white/35 border-t-white motion-reduce:animate-none"
                ></span>`
              : undefined
          }
        ></o-button>
      </span>
      ${
        claim.status === "idle" && claim.failed
          ? html`<span
              data-xp-claim-error
              role="alert"
              class="text-xs text-red-300"
              >${translateText("account_modal.claim_failed")}</span
            >`
          : nothing
      }
    </div>`;
  }

  private renderClaimed(
    summary: GameRewardsSummary,
    from: Balances | null,
    to: Balances | null,
  ): TemplateResult {
    const f = this.balanceCount;
    const at = (key: keyof Balances) =>
      to === null
        ? ""
        : Math.round(
            (from?.[key] ?? to[key]) + (to[key] - (from?.[key] ?? to[key])) * f,
          ).toLocaleString();
    const plutonium = summary.lines.some((l) => l.currency === "hard");
    return html`<div
      data-xp-claimed
      class="xp-claimed-in flex flex-col items-end gap-0.5"
    >
      <span
        class="inline-flex items-center gap-1.5 text-sm font-extrabold text-emerald-400"
      >
        <svg
          class="xp-check-in h-4 w-4"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="3.2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M5 12.5l4.5 4.5L19 7.5"></path>
        </svg>
        ${translateText("progression.rewards_claimed")}
      </span>
      ${
        to !== null
          ? html`<span
              data-xp-balance
              class="text-[11px] tabular-nums text-white/50"
              >${
                plutonium
                  ? translateText("progression.rewards_balance", {
                      caps: at("soft"),
                      plutonium: at("hard"),
                    })
                  : translateText("progression.rewards_balance_caps", {
                      caps: at("soft"),
                    })
              }</span
            >`
          : nothing
      }
    </div>`;
  }

  private resetClaim(): void {
    this.claimToken++;
    this.clearClaimTimers();
    this.claim = { status: "idle", failed: false };
    this.claimPressed = false;
    this.balanceCount = 1;
    this.claimedIds = new Set();
    this.refusedHolds = new Map();
  }

  // The game's rewards, those refused as held since arriving marked held:
  // the row then shows them with why, and neither claims nor counts them.
  // Only the server's confirmed result has rewards: a provisional figure
  // never shows (or claims) any.
  private rewardsOf(data: GameXpEligible): readonly GameXpReward[] {
    if (this.view.kind !== "result") return [];
    return withRefusedHolds(data.rewards ?? [], this.refusedHolds);
  }

  private clearClaimTimers(): void {
    for (const t of this.claimTimers) clearTimeout(t);
    this.claimTimers = [];
  }

  // Claims this game's rewards, and only these: never the player's other
  // pending rewards. Works mid-reveal too.
  private async claimRewards(data: GameXpEligible): Promise<void> {
    if (this.claim.status !== "idle") return;
    const token = this.claimToken;
    this.claim = { status: "claiming" };
    const outcome = await claimGameRewards(
      this.rewardsOf(data),
      this.claimedIds,
    );
    if (token !== this.claimToken) return;
    for (const id of outcome.claimedIds) this.claimedIds.add(id);
    if (outcome.held.length > 0) {
      const holds = new Map(this.refusedHolds);
      for (const { id, held } of outcome.held) holds.set(id, held);
      this.refusedHolds = holds;
    }
    if (!outcome.ok) {
      this.claim = { status: "idle", failed: true };
      return;
    }
    // Read afresh: the claims dropped the cached copy.
    const me = await getUserMe();
    if (token !== this.claimToken) return;
    const to =
      outcome.currency ?? (me === false ? null : (me.player.currency ?? null));
    const from =
      to === null || outcome.currency === null
        ? to
        : {
            soft: to.soft - outcome.credited.soft,
            hard: to.hard - outcome.credited.hard,
          };
    this.claim = { status: "claimed", from, to };
    this.countBalance();
    if (me !== false) {
      this.dispatchEvent(
        new CustomEvent<RewardsChangedDetail>("rewards-changed", {
          detail: { currency: to, rewards: me.player.rewards ?? [] },
          bubbles: true,
          composed: true,
        }),
      );
    }
  }

  private countBalance(): void {
    this.clearClaimTimers();
    if (prefersReducedMotion()) {
      this.balanceCount = 1;
      return;
    }
    this.balanceCount = 0;
    const steps = Math.max(2, Math.round(BALANCE_COUNT_MS / 30));
    for (let i = 1; i <= steps; i++) {
      this.claimTimers.push(
        setTimeout(
          () => (this.balanceCount = easeOut(i / steps)),
          BALANCE_LEAD_MS + (BALANCE_COUNT_MS * i) / steps,
        ),
      );
    }
  }

  // One small card per XP source and multiplier, like the stats page tiles:
  // a label over a big number.
  // The slot (entrance) and the card (the multiplier's wipe) are separate
  // elements, so their animations don't replace each other.
  private renderXpCard(
    label: string,
    value: string,
    classes: string,
    attrs: { line?: XpLineKey; shown: boolean; style?: string },
  ): TemplateResult {
    return html`<div
      class="w-[calc(50%-0.25rem)] min-w-0 sm:w-[calc(25%-0.375rem)] ${this.slotClass(
        attrs.shown,
      )}"
      data-xp-slot-hidden=${attrs.shown ? nothing : "true"}
    >
      <div
        data-xp-card
        title=${label}
        class="xp-shine h-full rounded-xl border bg-white/5 px-2 py-2.5 text-center ${classes}"
        style=${attrs.style ?? nothing}
      >
        <div
          data-xp-line=${attrs.line ?? nothing}
          class="truncate text-[10px] font-bold uppercase tracking-wider text-blue-200/55"
        >
          ${label}
        </div>
        <div
          data-xp-card-value
          class="mt-1 truncate text-lg font-black leading-none tabular-nums"
        >
          ${value}
        </div>
      </div>
    </div>`;
  }

  // The multiplier lines under the counter. During the reveal their row
  // slides open when the first multiplier's wipe has crossed the cards, and
  // each line pops in as its multiplier lands.
  private renderBonuses(data: GameXpEligible): TemplateResult | typeof nothing {
    const multipliers = visibleMultipliers(data.breakdown);
    if (multipliers.length === 0) return nothing;
    const r = this.reveal;
    return this.collapsible(
      r === null || r.multipliersShown > 0,
      html`<div
        data-xp-bonuses
        class="mt-1 flex min-h-5 flex-wrap items-center justify-center gap-x-5"
      >
        ${multipliers.map((m, k) => {
          const shown = r === null || k < r.multipliersShown;
          // Each line in its own bonus's colours.
          const accent = this.accentOf(m);
          return html`<span
            data-xp-multiplier=${m.key}
            data-xp-tier=${
              m.key === "subscriber"
                ? (subscriberTierOf(m.permille)?.tier ?? nothing)
                : nothing
            }
            data-xp-slot-hidden=${shown ? nothing : "true"}
            style=${
              accent === null
                ? nothing
                : `--accent-a: ${accent[0]}; --accent-b: ${accent[1]}`
            }
            class="inline-block text-sm font-bold uppercase italic tracking-wide ${
              m.permille > 1000 ? "xp-bonus-line" : "text-sky-300"
            } ${this.slideSlotClass(shown)}"
            >${xpBonusText(m.key, m.permille, m.boosterXp)}</span
          >`;
        })}
      </div>`,
    );
  }

  private renderBreakdown(data: GameXpEligible): TemplateResult {
    const lines = visibleXpLines(data.breakdown);
    if (lines.length === 0) return html``;
    const r = this.reveal;
    const values = r?.lineValues ?? finalLineValues(data);
    const applying = r?.applying ?? null;
    return html`<div
      data-xp-breakdown
      class="mt-3 flex flex-wrap justify-center gap-2"
    >
      ${lines.map((line, i) => {
        const shown = r === null || i < r.linesShown;
        // Once a multiplier has turned a card over it keeps the colour:
        // lime for a bonus, blue for a cut.
        const tone =
          values[i] > line.amount
            ? "xp-card-boosted"
            : values[i] < line.amount
              ? "xp-card-cut"
              : "";
        // During a multiplier the wipe crosses the cards in order.
        const wiping = applying !== null && shown;
        const wipe = wiping
          ? `xp-card-wipe ${applying === "cut" ? "xp-wipe-cut" : ""}`
          : "";
        const style = wiping
          ? `--wipe-delay: ${Math.round(wipeStart(i, lines.length) * WIPE_MS)}ms; --wipe-ms: ${Math.round(WIPE_CARD_SHARE * WIPE_MS)}ms`
          : undefined;
        return this.renderXpCard(
          translateText(XP_LINE_LABEL_KEYS[line.key]),
          translateText("progression.xp_total", { xp: formatXp(values[i]) }),
          `text-yellow-300 border-yellow-400/20 ${tone} ${wipe}`,
          { line: line.key, shown, style },
        );
      })}
    </div>`;
  }

  render() {
    const s = this.view;
    switch (s.kind) {
      case "hidden":
        return nothing;
      case "signed_out":
        if (this.onScreen) trackLoginPrompt("xp_panel");
        return this.renderNote("progression.sign_in_to_earn", "signed_out");
      case "awaiting_end":
        return this.renderNote("progression.awaiting_end", "awaiting_end");
      case "provisional":
        if (!s.provisional.response.eligible) {
          return this.renderIneligible(
            s.provisional.response.reason,
            "provisional_ineligible",
          );
        }
        return this.renderFull(s.provisional.response);
      case "calculating":
        return this.renderCalculating();
      case "result":
        if (!s.data.eligible) {
          return this.renderIneligible(s.data.reason, "ineligible");
        }
        return this.renderFull(s.data);
    }
  }
}
