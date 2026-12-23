import { UserSettings } from "../../src/client/UserSettings";

// Browsers that block site data throw a SecurityError as soon as
// `localStorage` is read; some Android WebViews expose it as null. Settings
// must fall back to their defaults and the in-memory cache, not throw.
const realDescriptor = Object.getOwnPropertyDescriptor(window, "localStorage")!;

function resetUserSettingsState() {
  const statics = UserSettings as unknown as {
    cache: Map<string, string | null>;
    unsavedKeys: Set<string>;
    leftovers: Map<string, string>;
    playerId: string | null;
  };
  statics.cache.clear();
  statics.unsavedKeys.clear();
  statics.leftovers.clear();
  statics.playerId = null;
}

function stubLocalStorage(get: () => Storage | null) {
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    get,
  });
}

const cases: [string, () => Storage | null][] = [
  [
    "blocked (SecurityError on access)",
    () => {
      throw new DOMException("Access is denied", "SecurityError");
    },
  ],
  ["null (Android WebView)", () => null],
];

describe.each(cases)("UserSettings with localStorage %s", (_, get) => {
  beforeEach(() => {
    realDescriptor.get?.call(window)?.clear();
    resetUserSettingsState();
    stubLocalStorage(get);
  });

  afterEach(() => {
    Object.defineProperty(window, "localStorage", realDescriptor);
    resetUserSettingsState();
  });

  it("reads defaults instead of throwing", () => {
    const settings = new UserSettings();
    expect(() => settings.emojis()).not.toThrow();
    expect(settings.emojis()).toBe(true);
    expect(settings.alertFrame()).toBe(true);
    expect(settings.getDevOnlyPattern()).toBeUndefined();
  });

  it("keeps values set during the session in the cache", () => {
    const settings = new UserSettings();
    expect(() => settings.toggleEmojis()).not.toThrow();
    expect(settings.emojis()).toBe(false);
    expect(new UserSettings().emojis()).toBe(false);
  });

  it("reports a lobby preset save as failed", () => {
    expect(new UserSettings().setLobbyPresets([{ name: "x" }])).toBe(false);
    expect(new UserSettings().setLobbyPresets([])).toBe(false);
  });

  it("moves logged-out selections on login without throwing", () => {
    expect(() => UserSettings.setPlayerId("player-1")).not.toThrow();
  });

  it("keeps a selection made while logged out through login", () => {
    new UserSettings().setSelectedCrownName("gold");
    UserSettings.setPlayerId("player-1");
    expect(new UserSettings().getSelectedCrownName()).toBe("gold");
  });

  it("does not migrate the same logged-out selection again on a later login", () => {
    new UserSettings().setSelectedCrownName("gold");
    UserSettings.setPlayerId("player-1");
    new UserSettings().setSelectedCrownName("silver");
    UserSettings.setPlayerId(null);
    UserSettings.setPlayerId("player-1");
    expect(new UserSettings().getSelectedCrownName()).toBe("silver");
  });
});

describe("UserSettings login migration when the scoped write fails", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    resetUserSettingsState();
  });

  it("keeps the stored logged-out selection for a later retry", () => {
    resetUserSettingsState();
    localStorage.setItem("crown", "gold");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    });

    UserSettings.setPlayerId("player-1");

    expect(new UserSettings().getSelectedCrownName()).toBe("gold");
    expect(localStorage.getItem("crown")).toBe("gold");
  });

  it("migrates a logged-out selection that storage had no room for", () => {
    resetUserSettingsState();
    localStorage.setItem("crown", "gold");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    });
    new UserSettings().setSelectedCrownName("silver");

    UserSettings.setPlayerId("player-1");

    expect(new UserSettings().getSelectedCrownName()).toBe("silver");
  });

  it("does not migrate the kept copy over a newer selection this session", () => {
    resetUserSettingsState();
    localStorage.setItem("crown", "gold");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    });

    UserSettings.setPlayerId("player-1");
    new UserSettings().setSelectedCrownName("silver");
    UserSettings.setPlayerId(null);
    UserSettings.setPlayerId("player-1");

    expect(new UserSettings().getSelectedCrownName()).toBe("silver");
  });

  it("migrates a newer logged-out selection after a failed move", () => {
    resetUserSettingsState();
    localStorage.setItem("crown", "gold");
    const spy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      });
    UserSettings.setPlayerId("player-1");
    UserSettings.setPlayerId(null);
    spy.mockRestore();
    localStorage.setItem("crown", "silver"); // another tab, logged out

    UserSettings.setPlayerId("player-1");

    expect(new UserSettings().getSelectedCrownName()).toBe("silver");
  });

  it("migrates the same selection again when it was picked again", () => {
    resetUserSettingsState();
    localStorage.setItem("crown", "gold");
    const spy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      });
    UserSettings.setPlayerId("player-1");
    new UserSettings().setSelectedCrownName("silver");
    UserSettings.setPlayerId(null);
    spy.mockRestore();
    new UserSettings().setSelectedCrownName("gold");

    UserSettings.setPlayerId("player-1");

    expect(new UserSettings().getSelectedCrownName()).toBe("gold");
  });

  it("migrates another tab's pick that matches one never stored", () => {
    resetUserSettingsState();
    const spy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      });
    new UserSettings().setSelectedCrownName("gold");
    UserSettings.setPlayerId("player-1");
    new UserSettings().setSelectedCrownName("silver");
    UserSettings.setPlayerId(null);
    spy.mockRestore();
    localStorage.setItem("crown", "gold"); // another tab, logged out

    UserSettings.setPlayerId("player-1");

    expect(new UserSettings().getSelectedCrownName()).toBe("gold");
  });

  it("drops the kept copy once a newer selection is saved", () => {
    resetUserSettingsState();
    localStorage.setItem("crown", "gold");
    const spy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      });
    UserSettings.setPlayerId("player-1");
    spy.mockRestore();
    new UserSettings().setSelectedCrownName("silver");
    expect(localStorage.getItem("crown")).toBeNull();

    resetUserSettingsState(); // the next page load
    UserSettings.setPlayerId("player-1");

    expect(new UserSettings().getSelectedCrownName()).toBe("silver");
  });
});

describe("UserSettings login migration when storage stops being readable", () => {
  afterEach(() => {
    Object.defineProperty(window, "localStorage", realDescriptor);
    localStorage.clear();
    resetUserSettingsState();
  });

  it("keeps a logged-out selection that was saved before", () => {
    resetUserSettingsState();
    new UserSettings().setSelectedCrownName("gold");
    stubLocalStorage(() => null);

    UserSettings.setPlayerId("player-1");

    expect(new UserSettings().getSelectedCrownName()).toBe("gold");
  });

  it("keeps the player's own selection through a logout and login", () => {
    resetUserSettingsState();
    UserSettings.setPlayerId("player-1");
    new UserSettings().setSelectedCrownName("gold");
    stubLocalStorage(() => null);

    UserSettings.setPlayerId(null);
    UserSettings.setPlayerId("player-1");

    expect(new UserSettings().getSelectedCrownName()).toBe("gold");
  });
});
