import { LitElement, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { translateText } from "../Utils";
import type { RateableScenario } from "./RateableScenario";
import {
  getMyScenarioVote,
  listMyScenarios,
  type ScenarioVote,
  voteOnScenario,
} from "./ScenariosApi";
import { mirrorVoteToWorkshop } from "./WorkshopVote";

type Result = "own" | "sign_in" | "failed";

const isVote = (v: unknown): v is ScenarioVote =>
  v === null || v === "up" || v === "down";

/**
 * Thumbs up and down for the scenario or map a game was played on, on the
 * game-over screen. Shown only to a signed-in player who isn't its author,
 * with the vote they already gave pressed. Pressing the pressed thumb takes
 * the vote back.
 */
@customElement("scenario-vote-panel")
export class ScenarioVotePanel extends LitElement {
  @property({ attribute: false }) scenario: RateableScenario | null = null;

  /** The player's vote; undefined until known, or when not to be asked. */
  @state() private myVote: ScenarioVote | undefined = undefined;
  @state() private sending = false;
  @state() private result: Result | null = null;
  /** A vote's answer was lost and reading the stored vote failed too. */
  private voteUnsure = false;

  createRenderRoot() {
    return this;
  }

  protected willUpdate(changed: Map<string, unknown>) {
    if (changed.has("scenario")) {
      this.myVote = undefined;
      this.voteUnsure = false;
      this.sending = false;
      this.result = null;
      if (this.scenario !== null) void this.load(this.scenario);
    }
  }

  private async load(scenario: RateableScenario) {
    const [vote, mine] = await Promise.all([
      getMyScenarioVote(scenario.id),
      listMyScenarios(),
    ]);
    if (this.scenario !== scenario) return;
    // Signed out, or not a public scenario: nothing to ask.
    if (!isVote(vote)) return;
    // The author's own (when the list failed, the vote's answer says so).
    if (Array.isArray(mine) && mine.some((s) => s.id === scenario.id)) {
      return;
    }
    this.myVote = vote;
  }

  private async cast(vote: "up" | "down") {
    const scenario = this.scenario;
    if (scenario === null) return;
    this.sending = true;
    this.result = null;
    // The vote shown may not be the one stored: read it first, and when it
    // differs show it rather than send a toggle built on the wrong one.
    if (this.voteUnsure) {
      const stored = await getMyScenarioVote(scenario.id);
      if (this.scenario !== scenario) return;
      if (!isVote(stored)) {
        this.result = "failed";
        this.sending = false;
        return;
      }
      this.voteUnsure = false;
      if (stored !== this.myVote) {
        this.myVote = stored;
        this.sending = false;
        return;
      }
    }
    const next = this.myVote === vote ? null : vote;
    const result = await voteOnScenario(scenario.id, next);
    if (typeof result !== "string") {
      void mirrorVoteToWorkshop(scenario.id, result.vote);
    }
    if (this.scenario !== scenario) return;
    if (typeof result === "string") {
      this.result =
        result === "own_scenario"
          ? "own"
          : result === "unauthorized"
            ? "sign_in"
            : "failed";
      // The vote may have been stored though its answer was lost: show what's
      // stored, so the next press sends the right thing. The thumbs stay held
      // until then, so this can't overwrite a later vote.
      if (this.result === "failed") {
        const stored = await getMyScenarioVote(scenario.id);
        if (this.scenario !== scenario) return;
        if (isVote(stored)) this.myVote = stored;
        else this.voteUnsure = true;
      }
    } else {
      this.myVote = result.vote;
    }
    this.sending = false;
  }

  render() {
    if (this.scenario === null || this.myVote === undefined) return nothing;
    const thumb = (vote: "up" | "down") => {
      const pressed = this.myVote === vote;
      const label = translateText(`scenario_browser.vote_${vote}`);
      return html`<button
        type="button"
        class="flex items-center px-3 py-1.5 rounded-lg transition-colors border disabled:opacity-50 ${
          pressed
            ? "bg-blue-600/30 border-blue-400/60 text-white"
            : "bg-white/5 hover:bg-white/10 border-white/10 text-white/80"
        }"
        data-vote=${vote}
        aria-pressed=${pressed ? "true" : "false"}
        aria-label=${label}
        title=${label}
        ?disabled=${this.sending}
        @click=${() => void this.cast(vote)}
      >
        <svg
          class="w-5 h-5 ${vote === "down" ? "rotate-180" : ""}"
          viewBox="0 0 24 24"
          fill=${pressed ? "currentColor" : "none"}
          stroke="currentColor"
          stroke-width="1.5"
          aria-hidden="true"
        >
          <path
            d="M7 10v11H3V10h4zm0 0 4-8a3 3 0 0 1 3 3v4h5.5a2 2 0 0 1 2 2.3l-1.4 8A2 2 0 0 1 18.1 21H7"
          />
        </svg>
      </button>`;
    };
    return html`<div
      class="flex flex-col items-center gap-1.5 mb-3 text-center"
      data-scenario-vote
    >
      <h3 class="text-xs font-bold uppercase tracking-wide text-white/70">
        ${translateText(
          this.scenario.kind === "map"
            ? "win_modal.rate_map"
            : "win_modal.rate_scenario",
        )}
      </h3>
      <div class="flex items-center gap-2">${thumb("up")} ${thumb("down")}</div>
      ${
        this.result === null
          ? nothing
          : html`<p
              class="text-sm text-red-400"
              data-vote-result=${this.result}
            >
              ${translateText(`scenario_browser.vote_${this.result}`)}
            </p>`
      }
    </div>`;
  }
}
