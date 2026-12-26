import { html, LitElement } from "lit";
import { customElement, property } from "lit/decorators.js";
import { serverNow } from "../ServerClock";
import { translateText } from "../Utils";

/** "Ends in 2d 5h", "Ends in 3h 12m" or "Ends in 8m" until a sale ends. */
export function saleEndsIn(endsAt: string, now: number = serverNow()): string {
  const left = twoUnits(endsAt, now);
  if (left.unit === "days") {
    return translateText("store.sale_ends_in_days", {
      days: left.days,
      hours: left.hours,
    });
  }
  if (left.unit === "hours") {
    return translateText("store.sale_ends_in_hours", {
      hours: left.hours,
      minutes: left.minutes,
    });
  }
  return translateText("store.sale_ends_in_minutes", { minutes: left.minutes });
}

/**
 * The swap clock's value: "2d 4h", "5h 12m" or "8m" until `endsAt`. Its own
 * keys, since the swap doesn't end the way a sale does ("Ends in").
 */
export function durationUntil(
  endsAt: string,
  now: number = serverNow(),
): string {
  const left = twoUnits(endsAt, now);
  if (left.unit === "days") {
    return translateText("store.duration_days_hours", {
      days: left.days,
      hours: left.hours,
    });
  }
  if (left.unit === "hours") {
    return translateText("store.duration_hours_minutes", {
      hours: left.hours,
      minutes: left.minutes,
    });
  }
  return translateText("store.duration_minutes", { minutes: left.minutes });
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

/**
 * Time left, split into the swap clock's two units: days and hours, hours and
 * minutes, or minutes alone. A deadline never reads shorter than it is: the
 * smaller unit rounds up, so 2d 5h 10m is "2d 6h", 2d 23h 58m is "3d 0h", and
 * 4h 10m 5s is "4h 11m". A part-minute reads as a minute, never zero.
 */
function twoUnits(
  endsAt: string,
  now: number,
):
  | { unit: "days"; days: number; hours: number }
  | { unit: "hours"; hours: number; minutes: number }
  | { unit: "minutes"; minutes: number } {
  const totalMinutes = Math.max(
    Math.ceil((new Date(endsAt).getTime() - now) / 60_000),
    1,
  );
  if (totalMinutes >= 24 * 60) {
    // Round up to the whole hour: the days form shows no minutes.
    const hours = Math.ceil(totalMinutes / 60);
    return { unit: "days", days: Math.floor(hours / 24), hours: hours % 24 };
  }
  const hours = Math.floor(totalMinutes / 60);
  if (hours > 0) return { unit: "hours", hours, minutes: totalMinutes % 60 };
  return { unit: "minutes", minutes: totalMinutes };
}

/** The "Leaving" foot's value, in the swap clock's style: "2d 4h", "9h 12m" or "45m". */
export function leavingShort(
  endsAt: string,
  now: number = serverNow(),
): string {
  return durationUntil(endsAt, now);
}

/**
 * The same for screen readers: "Leaving the store in 2 days and 4 hours",
 * or "in 2 days" on the hour.
 */
export function leavingSpoken(
  endsAt: string,
  now: number = serverNow(),
): string {
  const left = twoUnits(endsAt, now);
  if (left.unit === "days") {
    return left.hours === 0
      ? translateText("store.leaving_in_days_sr", { days: left.days })
      : translateText("store.leaving_in_days_hours_sr", {
          days: left.days,
          hours: left.hours,
        });
  }
  if (left.unit === "hours") {
    return left.minutes === 0
      ? translateText("store.leaving_in_hours_sr", { hours: left.hours })
      : translateText("store.leaving_in_hours_minutes_sr", {
          hours: left.hours,
          minutes: left.minutes,
        });
  }
  return translateText("store.leaving_in_minutes_sr", {
    minutes: left.minutes,
  });
}

/**
 * Time left on a sale, ticking on its own so the store around it doesn't
 * re-render: "Ends in 2d 5h" every half minute, or a "1:23:45" clock every
 * second for a flash sale's short slots. `duration` is the swap clock's
 * "2d 4h". `short` is the "Leaving" foot's
 * "2d 4h" too (shown, aria-hidden) beside its spoken phrase (sr-only). Judged on the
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
