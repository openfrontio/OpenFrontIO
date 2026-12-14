# GrandStrategy — Roadmap

This roadmap separates completed work, active work, and ideas that still need design. A milestone is complete only when its implementation and validation are both finished.

## Phase 0 — Project foundation

- [x] Create the GrandStrategy fork repository.
- [x] Add an isolated feature branch for the first country-identity implementation.
- [x] Add a first-launch country selector with search and flag display.
- [x] Store the selection locally and allow it to be changed.
- [x] Use the selected country name as the initial player identity through the existing username flow.
- [x] Add a project design brief and this roadmap.
- [x] Replace the home-page mobile header wordmark with a GrandStrategy text identity.
- [x] Replace upstream-specific page metadata with GrandStrategy descriptions and structured game metadata.
- [ ] Run typecheck, lint, tests, and a production build on the repository's required Node/npm versions.

## Player-selected feature programme

The selected work order is diplomacy, progression/statistics/history, interface/HUD, economy, technology research, then balancing and tests.

### A. Diplomacy

- [x] Reuse the existing alliance, relation, embargo, and resource-donation systems.
- [x] Show relation status for human players as well as AI nations in the player panel.
- [x] Show trade as stopped if either side has an active embargo against the other.
- [ ] Add a diplomacy overview that lists allies, active requests, trade restrictions, and alliance expiry in one place.
- [ ] Specify and implement additional treaty types only with authoritative engine state, expiry rules, and snapshot support.

### B. Progression, statistics, and history

- [x] Reuse existing player statistics, leaderboard ladders, and archived game history.
- [ ] Improve the presentation of a player's recent results and long-term performance.
- [ ] Connect country identity to historical records only through validated server-side profile data.
- [ ] Add regression tests for historical records and leaderboard loading.

### C. Interface and HUD

- [x] Keep the existing responsive HUD, player panel, stats tables, and modal framework.
- [ ] Audit desktop, tablet, and mobile layouts for the main strategic actions.
- [ ] Improve the visual hierarchy of economy, diplomacy, and match status.
- [ ] Add keyboard/focus and screen-reader checks to new controls.

### D. Economy

- [x] Reuse the existing gold, troop, worker-income, trade-ship, donation, structure, and upgrade systems.
- [ ] Add clearer income and expenditure breakdowns.
- [ ] Document the cost curve for structure upgrades and economy choices.
- [ ] Run simulations across representative game modes before changing any economic values.

### E. Technology research

- [ ] Specify research points or costs, prerequisites, tiers, and mutually exclusive choices.
- [ ] Define a small initial set of technologies with measurable effects on existing mechanics.
- [ ] Add authoritative player research state, snapshots, serialization, and network updates.
- [ ] Add deterministic engine tests for research purchase, prerequisites, costs, and effects.
- [ ] Add a responsive research interface that reflects server-authoritative state.

### F. Balance and quality

- [ ] Establish baseline metrics for match duration, economy growth, territory growth, and win rates.
- [ ] Add deterministic tests for each new engine rule.
- [ ] Run typecheck, lint, test suite, and production build with Node 24.15.x/npm 12.1.x.
- [ ] Complete desktop and mobile multiplayer smoke tests before merge.

## Phase 1 — Finish country identity

- [x] Populate the selector from the repository catalogue (253 two-letter identifiers with matching flag assets).
- [ ] Add localized country names and accessible labels.
- [ ] Add keyboard support: focus management, Escape behavior where appropriate, and predictable tab order.
- [ ] Verify first-visit, returning-visit, change-country, privacy-name, and verified-name flows.
- [ ] Show the selected identity consistently in the lobby, player lists, and in-game HUD where the existing data contracts permit it.
- [ ] Decide whether identity should synchronize to a signed-in account; if so, add a server-validated schema and migration rather than trusting local storage.

**Acceptance criteria:** a player can select, see, change, and retain a supported nation identity without breaking existing username, privacy, or account behavior.

## Phase 2 — Improve the first match

- [ ] Review the existing home-page route from launch to joining a match on desktop and mobile.
- [ ] Make game-mode descriptions and match entry points easier to understand.
- [ ] Evaluate the existing tutorial/guide against first-time-player needs.
- [ ] Add a short guided first-match flow only after the current tutorial proposal and engine requirements have been reviewed.
- [ ] Add focused client tests for new onboarding behavior.

**Acceptance criteria:** a new player can identify the primary action, enter a match, and understand the first basic actions without needing external instructions.

## Phase 3 — Strategy readability and depth

- [ ] Audit the HUD for territory, resources, troops, structures, alliances, and threats.
- [ ] Improve information hierarchy and responsive behavior without removing advanced controls.
- [ ] Identify which existing strategic systems need clearer feedback before proposing new mechanics.
- [ ] Write separate design specifications for any new economy, technology, national traits, or progression system.
- [ ] Keep simulation changes deterministic and add engine tests for every new rule.

**Acceptance criteria:** every new mechanic has a written rule, UI feedback, balance rationale, and automated tests before release.

## Phase 4 — Production readiness

- [ ] Choose and configure the public domain.
- [ ] Audit inherited API, authentication, matchmaking, CDN, storage, and environment-variable dependencies.
- [ ] Decide which upstream services can legally and technically be used and which must be replaced.
- [ ] Configure production hosting for both the web client and required server services.
- [ ] Add a real canonical URL, sitemap, and production Open Graph image only after the domain and assets are confirmed.
- [ ] Verify HTTPS, mobile layout, browser compatibility, privacy notices, and error monitoring.
- [ ] Deploy a staging build and complete a multiplayer smoke test before public launch.

**Acceptance criteria:** a new visitor can reach the deployed site, load assets, join a match, and complete a full game without depending on an undocumented developer setup.

## Phase 5 — Search and public release

- [ ] Publish a crawlable landing page with an accurate game description.
- [ ] Confirm that `robots.txt` permits crawling.
- [ ] Publish a sitemap containing only canonical public pages.
- [ ] Verify the production domain in Google Search Console and submit the sitemap.
- [ ] Monitor indexing and fix crawl or rendering issues.
- [ ] Publish release notes and a clear statement that GrandStrategy is an independent fork.

**Acceptance criteria:** Google can crawl the public landing page and the search result accurately describes the game. Search indexing is not guaranteed by configuration alone.

## Validation checklist for every pull request

- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] `npm run lint`
- [ ] `npm run build-prod`
- [ ] Manual desktop and mobile smoke test for visible UI changes.
- [ ] Confirm that no proprietary upstream assets have been copied, modified, or redistributed.
- [ ] Confirm that required upstream attribution notices remain visible.

## Dependencies and limitations

The repository's documented toolchain requires Node.js 24.15.x and npm 12.1.x. Checks must be run with those versions.

The inherited architecture relies on services outside this repository, including API and asset/CDN infrastructure. A GitHub Pages deployment alone is not sufficient to run the full multiplayer game. A production domain, service configuration, and deployment credentials are still required.
