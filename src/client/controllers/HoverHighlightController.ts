/**
 * HoverHighlightController — pushes the cursor's tile-owner to the WebGL
 * view so the territory + border passes can highlight the hovered player.
 *
 * Replaces the hover path inside the renderer's MapInteraction class (which
 * was bound to the WebGL canvas; that canvas has pointer-events: none in the
 * current input architecture so its listeners never fired). All input flows
 * through InputHandler → MouseMoveEvent on the EventBus, so we just listen.
 */

import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { EventBus } from "@openfront/shared/EventBus";
import { Controller } from "../Controller";
import { AllianceViewEvent, MouseMoveEvent } from "../InputHandler";
import { MapRenderer } from "../render/gl";
import { OWNER_MASK } from "../render/gl/utils/TileCodec";
import { TransformHandler } from "../TransformHandler";
import { GameView, UnitView } from "../view";

export class HoverHighlightController implements Controller {
  private lastOwnerID = 0;
  private allianceViewHeld = false;
  private lastMouseMove: MouseMoveEvent | null = null;

  constructor(
    private game: GameView,
    private eventBus: EventBus,
    private transformHandler: TransformHandler,
    private view: MapRenderer,
  ) {}

  init() {
    this.eventBus.on(MouseMoveEvent, (e) => this.onMouseMove(e));
    this.eventBus.on(AllianceViewEvent, (e) => {
      this.allianceViewHeld = e.active;
      this.updateAllianceView();
    });

    // The map can move under a still cursor, even while the game is paused.
    const followMap = () => {
      if (this.allianceViewHeld && this.lastMouseMove) {
        this.onMouseMove(this.lastMouseMove);
      }
      frame = requestAnimationFrame(followMap);
    };
    let frame = requestAnimationFrame(followMap);
    return () => cancelAnimationFrame(frame);
  }

  tick() {
    if (this.allianceViewHeld) this.updateAllianceView();
  }

  private navalHighlightEnabled(): boolean {
    // getSettings() returns {} while the renderer is absent (before init, or
    // after a lost WebGL context), so mapOverlay may be missing.
    return this.view.getSettings().mapOverlay?.navalHighlight ?? false;
  }

  private updateAllianceView(): void {
    const hovered = this.game.playerBySmallID(this.lastOwnerID);
    if (!this.allianceViewHeld || !hovered.isPlayer()) {
      this.view.setAllies([]);
      return;
    }
    this.view.setAllies(hovered.allies().map((ally) => ally.smallID()));
  }

  private setHighlightOwner(ownerID: number): void {
    if (ownerID === this.lastOwnerID) return;
    this.lastOwnerID = ownerID;
    this.view.setHighlightOwner(ownerID);
    if (this.allianceViewHeld) this.updateAllianceView();
  }

  private onMouseMove(e: MouseMoveEvent): void {
    this.lastMouseMove = e;
    const world = this.transformHandler.screenToWorldCoordinatesFloat(e.x, e.y);
    this.view.setMouseWorldPos(world.x, world.y);

    const cell = this.transformHandler.screenToWorldCoordinates(e.x, e.y);
    if (!this.game.isValidCoord(cell.x, cell.y)) {
      this.setHighlightOwner(0);
      return;
    }
    let ownerID = 0;

    const ref = this.game.ref(cell.x, cell.y);
    if (this.game.isLand(ref)) {
      ownerID = this.game.tileState(ref) & OWNER_MASK;
    } else if (this.navalHighlightEnabled()) {
      // Avoid square root for performance; 50 tile radius = 2500 tiles²
      let closestUnit: UnitView | null = null;
      let closestDistSquared = 2500;
      for (const u of this.game.units(
        UnitType.Warship,
        UnitType.TradeShip,
        UnitType.TransportShip,
      )) {
        const distSquared = this.game.euclideanDistSquared(ref, u.tile());
        if (distSquared < closestDistSquared) {
          closestDistSquared = distSquared;
          closestUnit = u;
        }
      }
      if (closestUnit !== null) {
        ownerID = closestUnit.owner().smallID();
      }
    }

    this.setHighlightOwner(ownerID);
  }
}
