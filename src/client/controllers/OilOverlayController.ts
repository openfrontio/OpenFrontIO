/**
 * OilOverlayController (GrosFront) — while the alternate view is held (Space),
 * draws the oil deposits as black dots on a click-through canvas above the map.
 * A deposit with a derrick on it gets a bright ring. Nothing is drawn while
 * the game is still in its spawn phase, so the deposits stay hidden until the
 * game really starts.
 */
import { Cell, UnitType } from "@openfront/engine-api/game/GameTypes";
import { EventBus } from "@openfront/shared/EventBus";
import { Controller } from "../Controller";
import { AlternateViewEvent } from "../InputHandler";
import { TransformHandler } from "../TransformHandler";
import { GameView } from "../view";

export class OilOverlayController implements Controller {
  private canvas: HTMLCanvasElement | null = null;
  private visible = false;
  private frame = 0;

  constructor(
    private game: GameView,
    private eventBus: EventBus,
    private transformHandler: TransformHandler,
  ) {}

  init() {
    this.eventBus.on(AlternateViewEvent, (e) =>
      this.setVisible(e.alternateView),
    );
  }

  dispose() {
    this.setVisible(false);
  }

  private setVisible(on: boolean) {
    if (on === this.visible) return;
    this.visible = on;
    if (on) {
      const canvas = document.createElement("canvas");
      canvas.id = "oil-overlay";
      canvas.style.cssText =
        "position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:5;";
      document.body.appendChild(canvas);
      this.canvas = canvas;
      this.frame = requestAnimationFrame(() => this.draw());
    } else {
      cancelAnimationFrame(this.frame);
      this.canvas?.remove();
      this.canvas = null;
    }
  }

  private draw() {
    const canvas = this.canvas;
    if (canvas === null) return;
    const dpr = window.devicePixelRatio || 1;
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (
      canvas.width !== Math.round(w * dpr) ||
      canvas.height !== Math.round(h * dpr)
    ) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (ctx !== null) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      if (!this.game.inSpawnPhase()) this.drawDeposits(ctx, w, h);
    }
    this.frame = requestAnimationFrame(() => this.draw());
  }

  private drawDeposits(ctx: CanvasRenderingContext2D, w: number, h: number) {
    const taken = new Set(
      this.game.units(UnitType.OilDerrick).map((u) => u.tile()),
    );
    const radius = Math.max(5, Math.min(18, this.transformHandler.scale * 3));
    for (const tile of this.game.oilDeposits()) {
      const p = this.transformHandler.worldToScreenCoordinates(
        new Cell(this.game.x(tile), this.game.y(tile)),
      );
      if (
        p.x < -radius ||
        p.y < -radius ||
        p.x > w + radius ||
        p.y > h + radius
      ) {
        continue;
      }
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = "#0b0b0a";
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = taken.has(tile) ? "#aab473" : "#8d9560";
      ctx.stroke();
      if (taken.has(tile)) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, radius * 0.4, 0, Math.PI * 2);
        ctx.fillStyle = "#aab473";
        ctx.fill();
      }
    }
  }
}
