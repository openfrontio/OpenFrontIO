# GrandStrategy

[![CI](https://github.com/benjaminb3012/GrandStrategy/actions/workflows/ci.yml/badge.svg)](https://github.com/benjaminb3012/GrandStrategy/actions/workflows/ci.yml)

**GrandStrategy** is an independent browser-based real-time strategy game project built on an open-source territorial strategy codebase. The goal is to make the game easy to start, readable on desktop and mobile, and focused on choosing a nation and building a recognizable player identity.

> This repository is an independent fork of OpenFrontIO. It is not the official OpenFront service and is not endorsed by OpenFront Inc. The upstream project and its contributors retain their required attribution.

## Project status

The current branch adds a first-launch nation selector. A player can choose a country, see its flag on the home screen, and use the country name as their initial in-game identity. The selection is stored in the browser and can be changed later.

The underlying game already provides a real-time territorial strategy foundation, including map-based play, expansion, resource management, buildings, alliances, and multiplayer infrastructure. GrandStrategy-specific changes are being developed incrementally; planned work is not presented as completed functionality.

## What is planned

- **Player identity:** nation selection, flag display, and consistent identity across the home page and game.
- **A clearer first session:** accessible menus, concise onboarding, and a smoother route into a match.
- **Strategy depth:** improve the presentation of diplomacy, territory, economy, and military decisions without breaking deterministic simulation.
- **Web release:** prepare a stable public deployment, crawlable metadata, and search-engine discovery once the production domain and backend are configured.

See [the game design](docs/GAME_DESIGN.md) and [the roadmap](docs/ROADMAP.md) for scope and milestones.

## Run locally

### Requirements

- Node.js **24.15.0 or newer in the Node 24 release line**
- npm **12.1.0 or newer in the npm 12 release line**
- A modern browser

Upgrade npm if the Node installation bundles an older version:

```bash
npm install --global --ignore-scripts npm@12.1.0
```

### Install

```bash
git clone https://github.com/benjaminb3012/GrandStrategy.git
cd GrandStrategy
npm run inst
```

Use `npm run inst` rather than `npm install`: the repository uses `npm ci --ignore-scripts` to install the exact lockfile dependencies.

### Start development

```bash
npm run dev
```

Useful checks:

```bash
npm run typecheck
npm test
npm run lint
npm run build-prod
```

The repository requires the Node/npm versions listed above. Running checks with older versions can fail for reasons unrelated to the code changes.

## Architecture

- `src/client` — browser interface and rendering
- `src/server` — game server and coordination
- `packages/engine` — deterministic game simulation
- `packages/engine-api` — simulation contracts and schemas
- `packages/engine-lib` — shared simulation helpers and map rules
- `packages/shared` — client/server schemas and shared utilities
- `resources` — maps and open game assets

The simulation is deterministic and runs in a worker on each client. Game intents are relayed by the server and applied through the engine. Keep game-rule changes inside the established engine boundaries; do not add network or browser dependencies to the deterministic engine.

## Deployment and search indexing

A public GitHub repository is not itself a playable website. A production release needs a configured public domain, the required server/API services, CDN asset hosting, and production environment variables. The inherited deployment workflow and backend integrations must be reviewed before an independent public launch.

The HTML template includes descriptive metadata and structured game information. A canonical URL and sitemap should only be published after the final domain is known. Once deployed, submit the sitemap in Google Search Console and verify that the live pages are crawlable.

## Licensing and attribution

This project contains code and assets from OpenFrontIO and must comply with the repository's AGPL-3.0 terms and additional attribution requirements. Preserve the visible notices **“© OpenFront and Contributors”** in the footer and loading screen, and do not imply that this fork is the official OpenFront service.

Asset licensing is separate from source-code licensing:

- `/resources` assets are identified as CC BY-SA 4.0 in [LICENSE-ASSETS](LICENSE-ASSETS).
- `/proprietary` assets are marked All Rights Reserved and are not licensed for independent reuse or modification.

Do not copy proprietary assets into new GrandStrategy branding or redistribute them separately. Review [LICENSING.md](LICENSING.md), [LICENSE](LICENSE), and [LICENSE-ASSETS](LICENSE-ASSETS) before publishing modified builds.

## Credits

- OpenFrontIO and its contributors — upstream codebase and game foundation.
- WarFront.io — credited by the upstream project as an earlier source.
