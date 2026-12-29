import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../../src/client/components/baseComponents/stats/DiscordUserHeader";
import type { DiscordUserHeader } from "../../src/client/components/baseComponents/stats/DiscordUserHeader";
import "../../src/client/components/baseComponents/stats/SteamUserHeader";
import type { SteamUserHeader } from "../../src/client/components/baseComponents/stats/SteamUserHeader";
import { gamePortal } from "../../src/client/GamePortal";
import { updateAccountNavButton } from "../../src/client/NavAccountButton";
import { updatePortalNavButton } from "../../src/client/PortalAccountButton";
import {
  STREAMER_MODE_KEY,
  STREAMER_MODE_MASK,
  USER_SETTINGS_CHANGED_EVENT,
  UserSettings,
} from "../../src/client/UserSettings";

describe("Streamer Mode", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    localStorage.clear();
    const settings = new UserSettings();
    if (settings.streamerMode()) settings.toggleStreamerMode();
  });

  it("defaults to false and emits a change event when toggled", () => {
    const settings = new UserSettings();
    expect(settings.streamerMode()).toBe(false);

    const listener = vi.fn();
    globalThis.addEventListener(
      `${USER_SETTINGS_CHANGED_EVENT}:${STREAMER_MODE_KEY}`,
      listener,
    );
    try {
      settings.toggleStreamerMode();
      expect(settings.streamerMode()).toBe(true);
      expect(listener).toHaveBeenCalledOnce();
    } finally {
      globalThis.removeEventListener(
        `${USER_SETTINGS_CHANGED_EVENT}:${STREAMER_MODE_KEY}`,
        listener,
      );
    }
  });

  it("masks Discord username and hides avatar URL when masked", async () => {
    const el = document.createElement(
      "discord-user-header",
    ) as DiscordUserHeader;
    el.data = {
      id: "123456789012345678",
      username: "secret_discord",
      avatar: "abcdef",
      discriminator: "0",
      global_name: "Secret",
    };
    document.body.appendChild(el);
    await el.updateComplete;

    expect(el.textContent).toContain("secret_discord");
    expect(el.querySelector("img")).not.toBeNull();

    el.masked = true;
    await el.updateComplete;

    expect(el.textContent).toContain(STREAMER_MODE_MASK);
    expect(el.textContent).not.toContain("secret_discord");
    expect(el.querySelector("img")).toBeNull();

    el.data = null;
    await el.updateComplete;

    expect(el.textContent).not.toContain(STREAMER_MODE_MASK);
  });

  it("masks Steam persona name and hides avatar URL when masked", async () => {
    const el = document.createElement("steam-user-header") as SteamUserHeader;
    el.data = {
      steamId: "76561198000000000",
      personaName: "secret_steam",
      avatarUrl: "https://avatars.steamstatic.com/secret.jpg",
    };
    document.body.appendChild(el);
    await el.updateComplete;

    expect(el.textContent).toContain("secret_steam");
    expect(el.querySelector("img")).not.toBeNull();

    el.masked = true;
    await el.updateComplete;

    expect(el.textContent).toContain(STREAMER_MODE_MASK);
    expect(el.textContent).not.toContain("secret_steam");
    expect(el.querySelector("img")).toBeNull();
  });

  it("hides Discord and Steam avatars on the nav account button when enabled", () => {
    document.body.innerHTML = `
      <button data-account-trigger>
        <img data-account-avatar class="hidden" />
        <span data-account-person-icon></span>
        <span data-account-email-badge class="hidden"></span>
        <span data-account-signin-text></span>
      </button>
    `;
    const discordMe = {
      user: {
        id: "u1",
        discord: {
          id: "123",
          username: "secret_discord",
          avatar: "abc",
          discriminator: "0",
          global_name: null,
        },
      },
    } as unknown as UserMeResponse;

    const steamMe = {
      user: {
        id: "u2",
        steam: {
          steamId: "76561198000000000",
          personaName: "secret_steam",
          avatarUrl: "https://avatars.steamstatic.com/secret.jpg",
        },
      },
    } as unknown as UserMeResponse;

    updateAccountNavButton(discordMe);
    const avatar = document.querySelector<HTMLImageElement>(
      "[data-account-avatar]",
    )!;
    expect(avatar.classList.contains("hidden")).toBe(false);

    new UserSettings().toggleStreamerMode();

    updateAccountNavButton(discordMe);
    expect(avatar.classList.contains("hidden")).toBe(true);

    updateAccountNavButton(steamMe);
    expect(avatar.classList.contains("hidden")).toBe(true);
  });

  it("hides portal avatars on the nav account button when enabled", async () => {
    document.body.innerHTML = `
      <button data-account-trigger>
        <img data-account-avatar class="hidden" />
        <span data-account-person-icon></span>
        <span data-account-email-badge class="hidden"></span>
        <span data-account-signin-text></span>
      </button>
    `;
    const onPortalSpy = vi
      .spyOn(gamePortal, "isOnGamePortal")
      .mockReturnValue(true);
    const profileSpy = vi
      .spyOn(gamePortal, "getUserProfile")
      .mockResolvedValue({
        username: "portal_player",
        profilePictureUrl: "https://example.com/portal-avatar.png",
      });
    try {
      await updatePortalNavButton();
      const avatar = document.querySelector<HTMLImageElement>(
        "[data-account-avatar]",
      )!;
      const personIcon = document.querySelector<HTMLElement>(
        "[data-account-person-icon]",
      )!;
      expect(avatar.classList.contains("hidden")).toBe(false);
      expect(personIcon.classList.contains("hidden")).toBe(true);

      new UserSettings().toggleStreamerMode();
      await updatePortalNavButton();
      expect(avatar.classList.contains("hidden")).toBe(true);
      expect(avatar.hasAttribute("src")).toBe(false);
      expect(personIcon.classList.contains("hidden")).toBe(false);
    } finally {
      onPortalSpy.mockRestore();
      profileSpy.mockRestore();
    }
  });
});
