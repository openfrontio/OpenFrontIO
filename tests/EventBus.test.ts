import { EventBus } from "@openfront/shared/EventBus";
import { describe, expect, it, vi } from "vitest";

class Ping {
  constructor(public n = 0) {}
}
class Pong {}

describe("EventBus", () => {
  it("delivers an event to every subscriber of its class, and no other", () => {
    const bus = new EventBus();
    const ping = vi.fn();
    const pong = vi.fn();
    bus.on(Ping, ping);
    bus.on(Pong, pong);
    bus.emit(new Ping(1));
    expect(ping).toHaveBeenCalledExactlyOnceWith(new Ping(1));
    expect(pong).not.toHaveBeenCalled();
  });

  it("returns an unsubscribe from on()", () => {
    const bus = new EventBus();
    const ping = vi.fn();
    const off = bus.on(Ping, ping);
    off();
    off(); // idempotent
    bus.emit(new Ping());
    expect(ping).not.toHaveBeenCalled();
  });

  it.each([
    ["bus", () => new EventBus()],
    ["scope", () => new EventBus().scope()],
  ])("keeps a stale unsubscribe off a re-subscription (%s)", (_, make) => {
    const bus = make();
    const ping = vi.fn();
    const off = bus.on(Ping, ping);
    off();
    bus.on(Ping, ping);
    off();
    bus.emit(new Ping());
    expect(ping).toHaveBeenCalledOnce();
  });

  it("still calls the next subscriber when one unsubscribes during emit", () => {
    const bus = new EventBus();
    const second = vi.fn();
    const off = bus.on(Ping, () => off());
    bus.on(Ping, second);
    bus.emit(new Ping());
    expect(second).toHaveBeenCalledOnce();
  });

  describe("scope", () => {
    it("emits through to the parent and hears the parent's events", () => {
      const bus = new EventBus();
      const scope = bus.scope();
      const onParent = vi.fn();
      const onScope = vi.fn();
      bus.on(Ping, onParent);
      scope.on(Ping, onScope);
      scope.emit(new Ping());
      bus.emit(new Ping());
      expect(onParent).toHaveBeenCalledTimes(2);
      expect(onScope).toHaveBeenCalledTimes(2);
    });

    it("drops every subscription made through it on dispose", () => {
      const bus = new EventBus();
      const scope = bus.scope();
      const onScope = vi.fn();
      const onParent = vi.fn();
      scope.on(Ping, onScope);
      scope.on(Pong, onScope);
      bus.on(Ping, onParent);
      scope.dispose();
      bus.emit(new Ping());
      bus.emit(new Pong());
      expect(onScope).not.toHaveBeenCalled();
      expect(onParent).toHaveBeenCalledOnce();
    });

    it("skips its subscribers when disposed during an emit", () => {
      const bus = new EventBus();
      const scope = bus.scope();
      const late = vi.fn();
      bus.on(Ping, () => scope.dispose());
      scope.on(Ping, late);
      bus.emit(new Ping());
      expect(late).not.toHaveBeenCalled();
    });

    it("subscribes nothing once disposed", () => {
      const bus = new EventBus();
      const scope = bus.scope();
      scope.dispose();
      const late = vi.fn();
      scope.on(Ping, late)();
      scope.on(Ping, late);
      bus.emit(new Ping());
      expect(late).not.toHaveBeenCalled();
    });

    it("drops emits from a game that has ended", () => {
      const pageBus = new EventBus();
      const firstLobby = pageBus.scope();
      const firstGame = firstLobby.scope();
      firstLobby.dispose();
      const secondLobby = pageBus.scope();
      const intent = vi.fn();
      secondLobby.on(Ping, intent);
      firstGame.emit(new Ping());
      firstLobby.emit(new Ping());
      expect(intent).not.toHaveBeenCalled();
    });

    it("ends a nested scope with its parent", () => {
      const bus = new EventBus();
      const parent = bus.scope();
      const child = parent.scope();
      parent.dispose();
      const late = vi.fn();
      child.on(Ping, late);
      bus.emit(new Ping());
      expect(late).not.toHaveBeenCalled();
      expect(child.ended).toBe(true);
    });

    it("keeps the parent's off() away from a scope's subscription", () => {
      const parent = new EventBus().scope();
      const child = parent.scope();
      const handler = vi.fn();
      child.on(Ping, handler);
      parent.on(Ping, handler);
      parent.off(Ping, handler);
      child.dispose();
      parent.emit(new Ping());
      expect(handler).not.toHaveBeenCalled();
    });

    it("unsubscribes one subscription without touching the rest", () => {
      const bus = new EventBus();
      const scope = bus.scope();
      const a = vi.fn();
      const b = vi.fn();
      const offA = scope.on(Ping, a);
      scope.on(Ping, b);
      offA();
      bus.emit(new Ping());
      scope.dispose(); // must not throw for the subscription already gone
      bus.emit(new Ping());
      expect(a).not.toHaveBeenCalled();
      expect(b).toHaveBeenCalledOnce();
    });

    // The bug this exists for: a HUD element that lives on the page
    // subscribes again in every game. Through a per-game scope, game two
    // hears each event once, not twice.
    it("keeps a subscriber that re-subscribes every game from stacking", () => {
      const pageBus = new EventBus();
      const handler = vi.fn();
      for (let game = 0; game < 3; game++) {
        const gameBus = pageBus.scope();
        gameBus.on(Ping, handler);
        handler.mockClear();
        pageBus.emit(new Ping());
        expect(handler).toHaveBeenCalledOnce();
        gameBus.dispose();
      }
    });
  });
});
