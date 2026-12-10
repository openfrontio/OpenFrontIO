import { html, LitElement } from "lit";
import { customElement, property } from "lit/decorators.js";
import { serverNow } from "../ServerClock";
import { translateText } from "../Utils";

/** "Ends in 2d 5h", "Ends in 3h 12m" or "Ends in 8m" until a sale ends. */
export function saleEndsIn(endsAt: string, now: number = serverNow()): string {
  const totalMinutes = Math.max(
    Math.ceil((new Date(endsAt).getTime() - now) / 60_000),
    1,
  );
  const hours = Math.floor(totalMinutes / 60);
  if (hours >= 24) {
    return translateText("store.sale_ends_in_days", {
      days: Math.floor(hours / 24),
      hours: hours % 24,
    });
  }
  if (hours > 0) {
    return translateText("store.sale_ends_in_hours", {
      hours,
      minutes: totalMinutes % 60,
    });
  }
  return translateText("store.sale_ends_in_minutes", {
    minutes: totalMinutes,
  });
}

/**
 * The swap clock's value: "2d 4h", "5h 12m" or "8m" until `endsAt`. Its own
 * keys, since the swap doesn't end the way a sale does ("Ends in").
 */
export function durationUntil(
  endsAt: string,
  now: number = serverNow(),
): string {
  const totalMinutes = Math.max(
    Math.ceil((new Date(endsAt).getTime() - now) / 60_000),
    1,
  );
  const hours = Math.floor(totalMinutes / 60);
  if (hours >= 24) {
    return translateText("store.duration_days_hours", {
      days: Math.floor(hours / 24),
      hours: hours % 24,
    });
  }
  if (hours > 0) {
    return translateText("store.duration_hours_minutes", {
      hours,
      minutes: totalMinutes % 60,
    });
  }
  return translateText("store.duration_minutes", { minutes: totalMinutes });
}

/** "1:23:45" (or "23:45" under an hour) until `endsAt`; "0:00" once past. */
export function clockUntil(endsAt: string, now: number = serverNow()): string {
  const total = Math.max(
    Math.ceil((new Date(endsAt).getTime() - now) / 1000),
    0,
  );
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

/** Whole days, hours or minutes left (at least a minute), largest unit only. */
function shortParts(
  endsAt: string,
  now: number,
): { unit: "days" | "hours" | "minutes"; value: number } {
  const totalMinutes = Math.max(
    Math.ceil((new Date(endsAt).getTime() - now) / 60_000),
    1,
  );
  const hours = Math.floor(totalMinutes / 60);
  if (hours >= 24) return { unit: "days", value: Math.floor(hours / 24) };
  if (hours > 0) return { unit: "hours", value: hours };
  return { unit: "minutes", value: totalMinutes };
}

/** The "Leaving" foot's value: "2d", "9h" or "45m". */
export function leavingShort(
  endsAt: string,
  now: number = serverNow(),
): string {
  const { unit, value } = shortParts(endsAt, now);
  if (unit === "days")
    return translateText("store.leaving_days", { days: value });
  if (unit === "hours") {
    return translateText("store.leaving_hours", { hours: value });
  }
  return translateText("store.leaving_minutes", { minutes: value });
}

/** The same for screen readers: "Leaving the store in 2 days". */
export function leavingSpoken(
  endsAt: string,
  now: number = serverNow(),
): string {
  const { unit, value } = shortParts(endsAt, now);
  if (unit === "days") {
    return translateText("store.leaving_in_days_sr", { days: value });
  }
  if (unit === "hours") {
    return translateText("store.leaving_in_hours_sr", { hours: value });
  }
  return translateText("store.leaving_in_minutes_sr", { minutes: value });
}

/**
 * Time left on a sale, ticking on its own so the store around it doesn't
 * re-render: "Ends in 2d 5h" every half minute, or a "1:23:45" clock every
 * second for a flash sale's short slots. `duration` is the swap clock's
 * "2d 4h". `short` is the "Leaving" foot's
 * "2d" (shown, aria-hidden) beside its spoken phrase (sr-only). Judged on the
 * server's clock.
 */
@customElement("sale-countdown")
export class SaleCountdown extends LitElement {
  @property({ type: String })
  endsAt = "";

  @property({ type: String })
  format: "ends-in" | "clock" | "short" | "duration" = "ends-in";

  private timer: ReturnType<typeof setInterval> | null = null;

  createRenderRoot() {
    return this;
  }

  connectedCallback() {
    super.connectedCallback();
    this.restartTimer();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  protected updated(changed: Map<string, unknown>) {
    if (changed.has("format")) this.restartTimer();
  }

  private restartTimer() {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = setInterval(
      () => this.requestUpdate(),
      this.format === "clock" ? 1000 : 30_000,
    );
  }

  render() {
    if (!this.endsAt) return html``;
    const now = serverNow();
    if (this.format === "short") {
      return html`<span aria-hidden="true"
          >${leavingShort(this.endsAt, now)}</span
        ><span class="sr-only">${leavingSpoken(this.endsAt, now)}</span>`;
    }
    if (this.format === "duration") return durationUntil(this.endsAt, now);
    return this.format === "clock"
      ? clockUntil(this.endsAt, now)
      : saleEndsIn(this.endsAt, now);
  }
}
