# GrandStrategy — Game Design

## 1. Vision

GrandStrategy is a browser-based real-time strategy game built around territorial expansion, resource management, military decisions, and diplomacy. The player should be able to enter a match quickly, understand who they are playing as, and make meaningful strategic decisions without fighting the interface.

The project is an independent fork of OpenFrontIO. Its existing game engine and multiplayer foundation are the starting point; GrandStrategy-specific systems will be introduced in small, testable increments.

## 2. Design pillars

1. **A recognizable nation identity** — the player chooses a country and flag before entering a match. The choice should be visible wherever the game displays that player's identity.
2. **Readable strategy** — territory, resources, threats, alliances, and available actions should be understandable at a glance.
3. **Fast entry into a match** — the path from the home screen to a game should be short, with optional help rather than a wall of instructions.
4. **Meaningful decisions** — expansion, economy, defense, attacks, and diplomacy should involve trade-offs rather than one dominant action.
5. **Fair multiplayer** — game rules must be consistent for every player, and authoritative game state must not depend on cosmetic client-only choices.
6. **Web-first accessibility** — the game should work on modern desktop and mobile browsers, with responsive controls and clear keyboard/touch affordances.

## 3. Player identity

### First-launch flow

- On the first visit, show a country-selection dialog before the player starts.
- Provide a searchable list and show each country's flag.
- Save the selection locally so it survives a page refresh.
- Display the selected flag and country on the home screen.
- Use the country name as the initial player display name through the existing username validation flow.
- Let the player reopen the selector and change the choice.

The selector is populated from the repository's country catalogue: 253 two-letter country, territory, and regional identifiers with matching flag assets. This avoids a separate hand-maintained list and keeps available identities aligned with the game assets.

### Identity rules

- A country choice is a player identity/display preference. It must not silently change the game rules, map ownership, spawn location, or a player's team.
- Existing privacy and verified-name settings take precedence over an automatically suggested display name.
- A later account-backed implementation should synchronize identity across devices, while retaining a sensible local fallback.
- The flag shown in the player list and in-game HUD should use the same validated country identifier as the home screen.

## 4. Core match loop

The inherited game foundation supports a real-time territorial strategy loop:

1. Join a game and establish a starting position.
2. Expand into available territory.
3. Manage the balance between available troops, resources, and expansion.
4. Build and improve strategic structures.
5. Assess nearby opponents and coordinate or compete through diplomacy and alliances.
6. Defend territory, choose engagements, and pursue the match objective.

GrandStrategy should improve the clarity and pacing of this loop without changing established engine rules accidentally.

## 5. Main experience

### Home screen

The home screen should answer three questions immediately:

- Who am I playing as? (country, flag, and display name)
- What kind of match can I start?
- Where can I find help or settings?

The layout should remain simple, responsive, and consistent with the existing game interface.

### In a match

The game should make the following information easy to find:

- Player identity and nation flag.
- Territory and nearby opponents.
- Current resources and troop availability.
- Available buildings and actions.
- Active alliances and diplomatic state.
- Match status and the current objective.

### Onboarding

The first session should teach the minimum actions needed to participate: spawn, expand, understand troop availability, and make a first attack. Advanced mechanics can remain in contextual help and the existing guide.

## 6. Technical principles

- Preserve the deterministic simulation boundary in `packages/engine`.
- Keep browser APIs, local storage, DOM events, and network access outside the deterministic engine.
- Validate and serialize player-facing identity through existing shared schemas and server contracts.
- Treat a country selection as untrusted client input; validate it against supported identifiers before using it in shared game state.
- Prefer small changes with focused tests over broad rewrites.
- Keep desktop, mobile, keyboard, and touch flows usable.

See [Architecture.md](Architecture.md) for the existing client/server/engine boundaries.

## 8. Selected GrandStrategy feature priorities

The next development scope follows the player's selected priorities:

1. **Diplomacy** — improve the visibility and usability of relations, alliances, trade restrictions, and resource support. The inherited engine already has alliance requests, timed alliances, relation states, embargoes, and gold/troop donations. New treaty types must be server-authoritative and deterministic.
2. **Progression and match records** — improve access to existing player statistics, leaderboards, and game history. Do not duplicate the inherited ranking or archive services.
3. **Interface and HUD** — improve information hierarchy, readability, responsive layouts, and accessibility while preserving advanced controls.
4. **Economy** — clarify gold income, trade, donations, structure costs, and upgrade decisions. Any balance change must be measured and tested against existing game modes.
5. **Technology research** — design a new research layer only after its costs, prerequisites, effects, and multiplayer synchronization are specified. Research must change actual authoritative game rules; a cosmetic-only technology tree is not considered complete.
6. **Balance and testing** — add deterministic engine tests for every rule change, client tests for new interactions, and production-build checks.

## 9. Not part of the current implementation

The following are goals or possible future work, not features that this branch claims to have completed:

- Persistent nation identity synchronized to an account.
- Country-specific bonuses, unique national units, or asymmetric starting conditions.
- A new economy, technology tree, campaign, or progression system.
- New matchmaking, ranking, or competitive seasons.
- A standalone production backend and domain independent of upstream services.

These systems need separate specifications, balancing decisions, and implementation plans before code is added.
