import { EventBus } from "@openfront/shared/EventBus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../resources/lang/en.json";
import { ChatModal } from "../../src/client/hud/layers/ChatModal";
import { SendQuickChatEvent } from "../../src/client/Transport";
import type { PlayerView } from "../../src/client/view";
import { makeGameView, makePlayerView } from "../util/viewStubs";

// Real English text, so short labels and full phrases can be told apart.
function lookup(key: string): string {
  let node: unknown = en;
  for (const part of key.split(".")) {
    node = (node as Record<string, unknown> | undefined)?.[part];
  }
  return typeof node === "string" ? node : key;
}

// Whether the player's language has its own short chip labels.
let ownShortLabels = true;

vi.mock("../../src/client/Utils", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/Utils")>();
  return {
    ...actual,
    translateText: (key: string) => lookup(key),
    hasOwnTranslation: (key: string) =>
      (ownShortLabels || !key.startsWith("chat.short.")) && lookup(key) !== key,
  };
});

describe("ChatModal", () => {
  let modal: ChatModal;
  let sent: SendQuickChatEvent[];
  let me: PlayerView;
  let bob: PlayerView;
  let players: PlayerView[];

  const player = (
    displayName: string,
    smallID: number,
    tilesOwned: number,
    attacks: { attackerID: number; targetID: number }[] = [],
  ) =>
    makePlayerView({
      data: {
        displayName,
        id: displayName.toLowerCase(),
        smallID,
        tilesOwned,
        outgoingAttacks: attacks.map((a) => ({
          ...a,
          troops: 1,
          id: `${a.attackerID}-${a.targetID}`,
          retreating: false,
        })),
      },
    });

  const chip = (text: string) =>
    Array.from(modal.querySelectorAll("section button")).find(
      (b) => b.textContent?.trim() === text,
    ) as HTMLButtonElement;

  const pickerNames = () =>
    Array.from(modal.querySelectorAll(".grid button"), (b) =>
      b.textContent?.trim(),
    );

  beforeEach(async () => {
    ownShortLabels = true;
    localStorage.clear();
    me = player("Me", 1, 100);
    bob = player("Bob", 2, 300);
    players = [
      me,
      bob,
      player("Small", 3, 50),
      player("Huge", 4, 5000),
      player("Rival", 5, 200),
    ];
    // I'm attacking Rival, so Rival is the likeliest subject.
    me = player("Me", 1, 100, [{ attackerID: 1, targetID: 5 }]);
    players[0] = me;

    modal = new ChatModal();
    modal.g = makeGameView();
    vi.spyOn(modal.g, "players").mockReturnValue(players);
    const eventBus = new EventBus();
    sent = [];
    eventBus.on(SendQuickChatEvent, (e) => sent.push(e));
    modal.initEventBus(eventBus);
    document.body.append(modal);
    modal.open(me, bob);
    await modal.updateComplete;
  });

  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  const allPhrasesSwitch = () =>
    modal.querySelector('button[role="switch"]') as HTMLButtonElement;

  const headings = () =>
    Array.from(modal.querySelectorAll("section h3"), (h) =>
      h.textContent?.trim(),
    );

  const sectionTitles = (heading: string) =>
    Array.from(
      Array.from(modal.querySelectorAll("section"))
        .find((sec) => sec.querySelector("h3")?.textContent?.trim() === heading)
        ?.querySelectorAll("button") ?? [],
      (b) => b.title,
    );

  // A new modal, as in the next game: only localStorage carries over.
  const reloadModal = async () => {
    const next = new ChatModal();
    next.g = modal.g;
    next.initEventBus(new EventBus());
    modal.remove();
    document.body.append(next);
    next.open(me, bob);
    await next.updateComplete;
    modal = next;
  };

  const searchPhrases = async (text: string) => {
    const input = modal.querySelector("input")!;
    input.value = text;
    input.dispatchEvent(new Event("input"));
    await modal.updateComplete;
  };

  it("shows the core phrases of every category at once", () => {
    expect(headings()).toEqual([
      "Help",
      "Attack",
      "Defend",
      "Greetings",
      "Miscellaneous",
      "Warnings",
    ]);
    expect(chip("GG!")).toBeDefined();
    expect(chip("Thanks!")).toBeDefined();
    expect(chip("Bye!")).toBeUndefined();
  });

  it("switches between the core phrases and all of them, remembering the choice", async () => {
    allPhrasesSwitch().click();
    await modal.updateComplete;
    expect(allPhrasesSwitch().getAttribute("aria-checked")).toBe("true");
    expect(chip("Bye!")).toBeDefined();
    expect(chip("GG!")).toBeDefined();

    modal.close();
    modal.open(me, bob);
    await modal.updateComplete;
    expect(chip("Bye!")).toBeDefined();

    allPhrasesSwitch().click();
    await modal.updateComplete;
    expect(chip("Bye!")).toBeUndefined();
  });

  it("keeps core phrases first in each category with all phrases on", async () => {
    allPhrasesSwitch().click();
    await modal.updateComplete;
    const greetings = Array.from(modal.querySelectorAll("section"))
      .find(
        (sec) => sec.querySelector("h3")?.textContent?.trim() === "Greetings",
      )!
      .querySelectorAll("button");
    expect(
      Array.from(greetings)
        .slice(0, 4)
        .map((b) => b.title),
    ).toEqual(["Hello!", "Good luck!", "GG!", "Thanks!"]);
  });

  it("sends a phrase without a player in one click", async () => {
    chip("GG!").click();
    await modal.updateComplete;

    expect(sent).toHaveLength(1);
    expect(sent[0].recipient).toBe(bob);
    expect(sent[0].quickChatKey).toBe("greet.gg");
    expect(sent[0].target).toBeUndefined();
    expect(modal.isOpen).toBe(false);
  });

  it("shows some phrases under another category, sending their own key", async () => {
    const section = (heading: string) =>
      Array.from(modal.querySelectorAll("section")).find(
        (sec) => sec.querySelector("h3")?.textContent?.trim() === heading,
      )!;
    const titles = (heading: string) =>
      Array.from(section(heading).querySelectorAll("button"), (b) => b.title);

    expect(titles("Miscellaneous")).toEqual([
      "Let’s go!",
      "Oops, wrong button!",
    ]);
    expect(titles("Attack")).toEqual([
      "Attack ___!",
      "Launch a MIRV at ___!",
      "Attack the crown!",
      "Let’s team up against ___!",
    ]);
    expect(titles("Greetings")).not.toContain("Oops, wrong button!");

    chip("Oops, wrong button!").click();
    expect(sent[0].quickChatKey).toBe("greet.oops");
  });

  it("shows long phrases by their short label, with the full phrase on hover", async () => {
    allPhrasesSwitch().click();
    await modal.updateComplete;
    const button = chip("Peace? Stalemate.");
    expect(button.title).toBe(
      "Let's make peace. This is a stalemate, we will both lose.",
    );
  });

  it("shows the full phrase when the player's language lacks the short label", async () => {
    ownShortLabels = false;
    allPhrasesSwitch().click();
    await modal.updateComplete;
    expect(chip("Peace? Stalemate.")).toBeUndefined();
    expect(
      chip("Let's make peace. This is a stalemate, we will both lose."),
    ).toBeDefined();
  });

  it("asks for the player a phrase names, then sends with that player", async () => {
    const attack = Array.from(modal.querySelectorAll("section button")).find(
      (b) => b.getAttribute("title") === "Attack ___!",
    ) as HTMLButtonElement;
    attack.click();
    await modal.updateComplete;
    expect(sent).toHaveLength(0);

    // Players fighting me or Bob first, then by size.
    expect(pickerNames()).toEqual(["Rival", "Huge", "Bob", "Me", "Small"]);

    (modal.querySelectorAll(".grid button")[1] as HTMLButtonElement).click();
    expect(sent).toHaveLength(1);
    expect(sent[0].quickChatKey).toBe("attack.attack");
    expect(sent[0].target).toBe("huge");
    expect(modal.isOpen).toBe(false);
  });

  it("filters the players by search and sends the top match on Enter", async () => {
    modal.openWithSelection("attack", "focus", me, bob);
    await modal.updateComplete;

    const input = modal.querySelector("input")!;
    expect(document.activeElement).toBe(input);
    input.value = "sm";
    input.dispatchEvent(new Event("input"));
    await modal.updateComplete;
    expect(pickerNames()).toEqual(["Small"]);

    modal
      .querySelector("input")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(sent).toHaveLength(1);
    expect(sent[0].quickChatKey).toBe("attack.focus");
    expect(sent[0].target).toBe("small");
  });

  it("finds a staff player by their clan, with or without brackets", async () => {
    const quill = makePlayerView({
      data: {
        name: "Quill",
        displayName: "[ABC] Quill",
        clanTag: "ABC",
        id: "quill",
        smallID: 6,
        tilesOwned: 400,
      },
      cosmetics: { staff: "mod" },
    });
    players.push(quill);
    modal.openWithSelection("attack", "focus", me, bob);
    await modal.updateComplete;
    const search = async (text: string) => {
      const input = modal.querySelector("input")!;
      input.value = text;
      input.dispatchEvent(new Event("input"));
      await modal.updateComplete;
      return pickerNames();
    };
    expect(quill.displayName()).not.toContain("ABC");
    for (const q of ["abc", "[abc]", "[ABC] Qu", "quill"]) {
      expect(await search(q)).toEqual([quill.displayName()]);
    }
  });

  it("ignores Enter that confirms an IME composition", async () => {
    modal.openWithSelection("attack", "focus", me, bob);
    await modal.updateComplete;

    modal
      .querySelector("input")!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", isComposing: true }),
      );
    expect(sent).toHaveLength(0);
    expect(modal.isOpen).toBe(true);
  });

  it("goes back from the player picker to the phrases", async () => {
    modal.openWithSelection("attack", "focus", me, bob);
    await modal.updateComplete;

    (
      modal.querySelector('button[aria-label="Back"]') as HTMLButtonElement
    ).click();
    await modal.updateComplete;

    expect(chip("GG!")).toBeDefined();
    expect(sent).toHaveLength(0);
  });

  it("lists the last ten phrases sent first, newest on top, across games", async () => {
    const sendPhrase = async (title: string) => {
      modal.open(me, bob);
      await modal.updateComplete;
      (
        Array.from(modal.querySelectorAll("section button")).find(
          (b) => b.getAttribute("title") === title,
        ) as HTMLButtonElement
      ).click();
    };
    allPhrasesSwitch().click();
    for (const title of [
      "Hello!",
      "GG!",
      "Thanks!",
      "Bye!",
      "Please give me gold!",
      "Please give me troops!",
      "Let’s go!",
      "This game is fun!",
      "Attack the crown!",
      "Good luck!",
      "Have fun!",
      // Sending one again moves it back to the top.
      "Thanks!",
    ]) {
      await sendPhrase(title);
    }
    modal.open(me, bob);
    await modal.updateComplete;

    const expected = [
      "Thanks!",
      "Have fun!",
      "Good luck!",
      "Attack the crown!",
      "This game is fun!",
      "Let’s go!",
      "Please give me troops!",
      "Please give me gold!",
      "Bye!",
      "GG!",
    ];
    expect(headings()[0]).toBe("Recent");
    expect(sectionTitles("Recent")).toEqual(expected);

    await reloadModal();
    expect(sectionTitles("Recent")).toEqual(expected);
  });

  it("drops stored recent phrases that no longer exist", async () => {
    localStorage.setItem(
      "quick-chat-recent",
      JSON.stringify(["greet.removed", "greet.gg", 7]),
    );
    await reloadModal();
    expect(sectionTitles("Recent")).toEqual(["GG!"]);
  });

  it("uses light text in the dark phrase search field", async () => {
    allPhrasesSwitch().click();
    await modal.updateComplete;

    const search = modal.querySelector("input");
    expect(search?.classList.contains("text-white")).toBe(true);
  });

  it("searches all phrases by their text once all phrases are on", async () => {
    expect(modal.querySelector("input")).toBeNull();
    chip("GG!").click();
    modal.open(me, bob);
    allPhrasesSwitch().click();
    await modal.updateComplete;
    expect(headings()[0]).toBe("Recent");

    await searchPhrases("  TROOPS ");
    expect(headings()).toEqual(["Help"]);
    expect(sectionTitles("Help")).toEqual([
      "Please give me troops!",
      "Send troops to the frontlines!",
      "Send troops to ___!",
    ]);

    // Matches the short label too.
    await searchPhrases("front!");
    expect(sectionTitles("Help")).toEqual(["Send troops to the frontlines!"]);

    await searchPhrases("zzz");
    expect(modal.querySelectorAll("section")).toHaveLength(0);
    expect(modal.textContent).toContain("No matching phrases");
  });

  it("picks the top phrase match on Enter", async () => {
    allPhrasesSwitch().click();
    await modal.updateComplete;
    await searchPhrases("troops");
    modal
      .querySelector("input")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(sent).toHaveLength(1);
    expect(sent[0].quickChatKey).toBe("help.troops");
  });

  it("closes from the header's close button without sending", async () => {
    (
      modal.querySelector('button[aria-label="Close"]') as HTMLButtonElement
    ).click();
    await modal.updateComplete;
    expect(modal.isOpen).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it("closes on a click on the backdrop, not on one inside the panel", async () => {
    const dialog = modal.querySelector('[role="dialog"]') as HTMLElement;
    dialog.click();
    await modal.updateComplete;
    expect(modal.isOpen).toBe(true);

    (dialog.parentElement as HTMLElement).click();
    await modal.updateComplete;
    expect(modal.isOpen).toBe(false);
  });

  it("names the recipient in the header", () => {
    const dialog = modal.querySelector('[role="dialog"]')!;
    const title = modal.querySelector(
      `#${dialog.getAttribute("aria-labelledby")}`,
    )!;
    expect(title.textContent?.trim()).toBe("Quick Chat");
    expect(title.parentElement!.textContent).toContain("Bob");
  });

  it("does not offer the all phrases switch while picking a player", async () => {
    modal.openWithSelection("attack", "focus", me, bob);
    await modal.updateComplete;
    expect(allPhrasesSwitch()).toBeNull();

    (
      modal.querySelector('button[aria-label="Back"]') as HTMLButtonElement
    ).click();
    await modal.updateComplete;
    expect(allPhrasesSwitch()).not.toBeNull();
  });
});
