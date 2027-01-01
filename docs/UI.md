# UI

How the menus, pop-ups and in-game HUD are styled: the named colours, text, corners, buttons, pop-ups and layers. It describes how the UI works now, and the standard that later stages of the UI Refactor project move it onto. Much of the UI still uses plain Tailwind colours (`text-white/60`, `bg-blue-600`, ...); new and touched code should use the names here.

## Named colours

Every named colour is a CSS variable on `:root`, declared once in `src/client/styles.css`. Each one has a Tailwind name, so `--ui-primary` is `bg-primary`, `text-primary`, `border-primary/50` and so on.

| Variable          | Tailwind name | Value                | Use it for                                         | Older name     |
| ----------------- | ------------- | -------------------- | -------------------------------------------------- | -------------- |
| `--ui-primary`    | `primary`     | `#0084D1`            | The main action, selected tabs, links, focus rings | `malibu-blue`  |
| `--ui-accent`     | `accent`      | `#3FA9F5`            | Hover on primary, highlights, secondary emphasis   | `aquarius`     |
| `--ui-masters`    | `masters`     | `#FFD700`            | Masters only (badges, Masters rewards)             | `cyber-yellow` |
| `--ui-surface`    | `surface`     | `#0A1628`            | Page, panel and pop-up backgrounds                 | `deep-navy`    |
| `--ui-raised`     | `raised`      | white at 5%          | Cards, rows and inputs on a surface                |                |
| `--ui-line`       | `line`        | white at 10%         | Borders and dividers                               |                |
| `--ui-scrim`      | `scrim`       | black at 60%         | The backdrop behind a pop-up                       |                |
| `--ui-text`       | `text`        | `#FFFFFF`            | Titles and body text                               |                |
| `--ui-text-muted` | `text-muted`  | white at 60%         | Secondary text, labels, descriptions               |                |
| `--ui-text-faint` | `text-faint`  | white at 40%         | Hints, placeholders, disabled text                 |                |
| `--ui-danger`     | `danger`      | Tailwind `red-500`   | Errors, destructive buttons, bans                  |                |
| `--ui-warning`    | `warning`     | Tailwind `amber-500` | Warnings and things about to expire                |                |
| `--ui-success`    | `success`     | Tailwind `green-500` | Success, online, owned                             |                |
| `--ui-focus`      | `focus`       | `--ui-primary`       | Keyboard focus outlines                            |                |

The brand colours (primary, accent, surface) are the brand guide's. The guide has no status colours, surface levels or focus colour: raised, line, scrim, the three text levels and danger, warning and success are the values the UI already uses most (`bg-white/5`, `border-white/10`, `bg-black/60`, `text-white/60`, `text-white/40`, `red-500`, `amber`, `green`).

The older names keep working and now read the `--ui-*` variables. The brand colours that aren't UI colours keep their own names and aren't part of the set: `dawn-blue`, `limestone`, `bright-white`, `hex-cyan`, `frame-orange`.

### Gameplay colours

Some colours tell the player something about the game. They have their own names, so a theme can restyle the UI without changing them by accident:

| Variable      | Tailwind name | Value              | Use it for                     |
| ------------- | ------------- | ------------------ | ------------------------------ |
| `--ui-troops` | `troops`      | `#0084D1`          | The troop bar                  |
| `--ui-gold`   | `gold`        | `#FFD700`          | Gold amounts and the gold chip |
| `--ui-attack` | `attack`      | Tailwind `red-500` | Incoming attack alerts         |

The HUD doesn't use these names yet (the troop bar is `bg-malibu-blue`, gold is `cyber-yellow`, alerts are `red-500`); later stages move it onto them.

### Themes

The `--ui-*` variables are what a theme overrides. Setting one on `:root` changes it everywhere, including inside `o-modal`'s shadow root, because they are declared on `:root` only and the modal inherits them:

```css
:root {
  --ui-primary: #8b5cf6;
  --ui-surface: #1a1025;
}
```

A theme sets the `--ui-*` variables, never the `--color-*` ones. This is how sellable UI packs will work.

The seasonal themes (`halloween.css`, `christmas.css`, `newyear.css`) predate this. They still set the older names (`--color-malibu-blue`, `--color-aquarius`) on `body` and on the home page's modals, which keeps working for everything that uses those names. Classes with the new names (`bg-primary`) don't follow the seasonal themes until they move onto the `--ui-*` variables.

### HUD surfaces

The in-game HUD draws its panels from the same colours (`src/client/styles/hud/tokens.css`): `hud-panel` is `--ui-surface` at the player's HUD opacity with a blur, `hud-modal` is the opaque dialog version, and `--color-hud-line` is `--ui-line` faded the same way.

## Text

| Level   | Classes                                                   | Where                         |
| ------- | --------------------------------------------------------- | ----------------------------- |
| Title   | `text-xl lg:text-2xl font-bold uppercase tracking-widest` | Pop-up titles (`ModalHeader`) |
| Heading | `text-lg font-bold`                                       | Sections inside a page        |
| Body    | `text-sm`, `text-text`                                    | Most text                     |
| Caption | `text-xs`, `text-text-muted`                              | Labels, descriptions, stats   |
| Hint    | `text-xs`, `text-text-faint`                              | Placeholders, footnotes       |

Use `font-bold` for emphasis and `font-mono` for numbers that change in place (timers, counters). The body font is `font-sans`. `font-display` (the OpenFront font) is for titles only.

## Corners

| Class          | Use it for                              |
| -------------- | --------------------------------------- |
| `rounded-md`   | Small things: tags, chips, small inputs |
| `rounded-lg`   | Inputs, list rows, small cards          |
| `rounded-xl`   | Buttons (`o-button`) and cards          |
| `rounded-2xl`  | Pop-ups and large panels                |
| `rounded-full` | Pills, avatars, round icon buttons      |
| `hud-modal`    | In-game dialogs (1.25rem)               |

## Buttons

Use `o-button` (`src/client/components/baseComponents/Button.ts`) rather than styling a `<button>` by hand. Its variants:

| Variant      | Looks like                    | Use it for                       |
| ------------ | ----------------------------- | -------------------------------- |
| `primary`    | Primary fill, accent on hover | The main action (one per view)   |
| `secondary`  | Grey fill                     | Other actions, Cancel            |
| `danger`     | Red fill                      | Delete, leave, ban               |
| `warning`    | Yellow fill, dark text        | Rare, strong calls to action     |
| `ghost`      | No fill, primary text         | Low-key actions, toolbar buttons |
| `dangerLink` | Red text                      | A destructive action as a link   |

Sizes are `xs`, `sm`, `md` and `lg`.

## Pop-ups

Pages and pop-ups use `o-modal` (`src/client/components/baseComponents/Modal.ts`) with a `ModalHeader`. It draws the scrim, the frame (`rounded-2xl`, a `line` border, a dark blurred surface) and the back button, and drops the frame on small screens. A small question over an open modal (confirm, checkout) is a dialog on the "over a modal" layer below.

In-game pop-ups use `hud-modal` and `hud-backdrop` from `src/client/styles/hud/utilities.css`.

## Layers

What sits above what. Use these numbers rather than inventing new ones.

| z-index  | Layer                                             |
| -------- | ------------------------------------------------- |
| 10 to 50 | Inside a page or component                        |
| 40       | In-game alert frame                               |
| 100      | Cosmetic previews, in-game promos                 |
| 150      | Ads                                               |
| 799–999  | In-game HUD: messages, health bars, spawn timers  |
| 1000     | In-game top bar                                   |
| 1001     | Onboarding overlay                                |
| 1200     | In-game report and moderation pop-ups             |
| 9000     | Full-screen tools: replay viewer, scenario editor |
| 9999     | Pop-ups (`o-modal`), the build menu               |
| 10000    | Toasts and notices                                |
| 10002    | Chat and emoji picker                             |
| 10010    | Win screen, new-lobby prompt                      |
| 10020    | Dialogs over a pop-up: confirm, checkout          |
| 45000    | Featured Twitch player                            |

## What can stay custom

These keep their own colours and don't follow a theme:

- The map, territories and everything the WebGL renderer draws.
- Player, team and nation colours.
- Cosmetics: skins, flags, patterns, effects and their previews.
- Seasonal themes and event banners.
- Store offers that have their own art (deluxe offers, bundles).

## Open questions

Some of today's UI doesn't match the brand guide. These are waiting on a separate decision, and nothing here changes them:

- The Tutorial button on the play page is yellow, a Masters-only colour in the guide.
- Gold, some store offers and event banners use the same yellow as Masters.
- The guide's body font, Inter, isn't loaded; the UI falls back to the system sans-serif.
- White text on `primary` has a contrast of 4.0:1, under the 4.5:1 that small text needs.
- Body text is white, where the guide uses light grey (`#CCCCCC`), and captions are white at 60%, where it uses grey (`#999999`).
