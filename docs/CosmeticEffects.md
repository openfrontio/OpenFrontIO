# Cosmetic effects

A cosmetic effect changes how a player's trails, explosions, buildings, warships, trains or railroads look. This page is about their settings and about the explosion styles: how to add one of either, and what else has to change with it.

## The words

- **Kind**: what the effect is for, such as `nukeTrail` or `nukeExplosion`.
- **Style**: one look of a kind, such as Gradient or Boil. It is the effect's `type`.
- **Setting**: a number an artist can choose, such as a size or a speed.
- **Item**: one effect in the catalogue. Its `attributes` hold a style, its colours, its settings and, for an explosion, the bomb (`nukeType`: `atom`, `hydro` or `mirvWarhead`).

## Where things are

| File                                                                            | What it has                                                                                                      |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| [EffectSettings.ts](../packages/shared/src/EffectSettings.ts)                   | `EFFECT_SETTINGS`: every kind, style and setting, with labels, help, ranges and defaults. Start here.            |
| [effect-settings.json](../packages/shared/effect-settings.json)                 | The same list for other repos. A test writes it.                                                                 |
| [CosmeticSchemas.ts](../packages/shared/src/CosmeticSchemas.ts)                 | What the game accepts from the catalogue.                                                                        |
| [WebGLFrameBuilder.ts](../src/client/WebGLFrameBuilder.ts)                      | `attributesToExplosionParams()`: from an item's attributes to what the renderer needs.                           |
| [BlastStyles.ts](../src/client/render/gl/passes/fx-pass/BlastStyles.ts)         | `BLAST_STYLES`: how each explosion style is drawn.                                                               |
| [BlastLimits.ts](../src/client/render/gl/passes/fx-pass/BlastLimits.ts)         | `effectLimits()`, and the numbers that explosions are drawn with.                                                |
| [FxBlastPass.ts](../src/client/render/gl/passes/fx-pass/FxBlastPass.ts)         | Draws the new explosion styles. Its shaders are in [shaders/fx/blast](../src/client/render/gl/shaders/fx/blast). |
| [FxShockwavePass.ts](../src/client/render/gl/passes/fx-pass/FxShockwavePass.ts) | Draws the three old ones.                                                                                        |
| [ExplosionCards.ts](../src/client/ExplosionCards.ts)                            | `EXPLOSION_CARDS`: where each style's picture is on the card sheet.                                              |

To try things out, use the **Effect Editor** in the game's debug panel, which a button in the in-match settings opens. Its sliders come from `EFFECT_SETTINGS`, so a new setting or style appears there by itself. The new explosions also need **Redrawn Explosions**, under Render Settings.

## The switch

`REDRAWN_EXPLOSIONS_LIVE` in `EffectSettings.ts` says whether players see the new explosion styles. While it is `false`:

- an item with a new style is hidden from players, and so is every pack with one in it: in the Store, the Inventory, sales, saved looks and the random choice. Somebody who has it on keeps the choice, but it isn't sent to the match;
- in a match, such a style would play the normal explosion;
- in the preview package, for OpenDash, it plays as it will look.

The three old styles look the same either way, and are never hidden. `isWaitingStyle()` in `CosmeticSchemas.ts` says which styles are hidden. `BOAT_WAKES_LIVE` does the same for the boat wakes.

## Add a setting

1. **Add it to the style in `EffectSettings.ts`.** For an explosion style with settings of its own, that is one more `own(...)` in its list. Those styles can have three at most, and their order matters: the shader gets them as `knobs.x`, `knobs.y` and `knobs.z`. Leave a bomb out with `bombs`.
2. **Read it where the effect is drawn.** For those styles there is nothing to pass on: use the knob in the shader. Shockwave, Sparkles and the three Pixels styles need three more changes. Name it in `newStyleParams()` in `WebGLFrameBuilder.ts` and in `NukeExplosionRenderParams` in [render/types/Renderer.ts](../src/client/render/types/Renderer.ts). Then read it in `push()` in `FxBlastPass.ts`: for Shockwave with its other knobs, for Pixels in `pixelsKnobs()`, whose three knobs are all taken, and for Sparkles where it adds a stamp. The other kinds also need it in `CosmeticSchemas.ts`, which only keeps the keys it knows.
3. **If it stops making a difference somewhere, say so in `effectLimits()`.** An example is a line that can't be thinner than one pixel.
4. **Write the JSON again**, then look at what changed:

   ```bash
   npx vitest run tests/EffectSettings.test.ts -u
   ```

5. **Look at both ends of the slider**, with the other settings at their ends too. See [Check a new look](#check-a-new-look).

Two rules for a style that is already sold:

- A new setting must be `optional` (`own()` makes it so), or the items there are would no longer pass the check when somebody edits them. Its default must draw them as they are now.
- Items can leave an optional setting out, so changing its default changes how they look. Making a range smaller also changes the new explosions outside it: the game moves their value to the nearest end.

`step` only guides sliders. A value between two steps is allowed.

## Add an explosion style

1. **The list.** In `EffectSettings.ts`, add its id to `NEW_EXPLOSION_STYLES` and the style to `NEW_STYLES`, with `newStyle(...)`. The id is stored in items, so it can't change later; the label can. If it needs small pixels to be readable, add it to `FINE_STYLES`. If it isn't for every bomb, give it `bombs`.
2. **`BLAST_STYLES`.** In `BlastStyles.ts`, add it to `LISTED` with a free number (`kind`), the shader file it goes in (`group`) and the moment to show for reduced motion (`stillAge`).
3. **Impact, if it has one clear shape to hold at the start.** Add it to `IMPACT` in `EffectSettings.ts`, and give it a `holdAge` in `BlastStyles.ts`.
4. **The shader.** Write a function in that file of `shaders/fx/blast` and call it from `main()` for its number. It gets a place (`p`, from -1 to 1) and the time in steps (`t`), and returns one of four colours, 0 (bright) to 3 (dark), or -1 for nothing. `common.glsl` comes first in every file and has what they share. Then:
   - Draw a simple version for a warhead (`lite`), which is only 36 tiles wide.
   - Leave loose detail out when `PLAIN` is 1: in a crowd or far out. A style that is already simple can go in `STAYS_FULL` instead.
   - Call `artPixel()` and `paint()` once, in `main()`, outside any branch. Direct3D's compiler can fail otherwise.
5. **The card sheet.** Add the id to the end of `EXPLOSION_CARD_STYLES` in `ExplosionCards.ts`. Then press **Save card pictures** in the Effect Editor, in the folder **Nuke Explosion**. It downloads two files, and the browser may ask before it saves the second: put both `explosion-cards.png` and `explosion-cards-meta.json` in `resources/atlases/`, or `tests/ExplosionCards.test.ts` fails. If the picture isn't its best moment, choose one in `BEST_AGE` in `ExplosionCardSheet.ts` and save it again.
6. **`effectLimits()`**, if one of its settings limits another, as with a setting above.
7. **The JSON**, as above. Then the tests: many go through every style by themselves, but `tests/BlastStyles.test.ts` lists the ids of all styles, and which setting is which knob. Add the new one there.

`CosmeticSchemas.ts` accepts the new id by itself. A client that doesn't know a style leaves the item out, so release the game before an item with it.

### Check a new look

- **No shapes that could be misread.** Look at every random look (there are 97), at both ends of every setting, at every step, on its own and in a crowd. Watch for a symbol that isn't meant to be there, also when part of it is hidden, or when the land has one of its colours. Avoid three, four, six, eight or twelve of the same thing around a middle, above all if they bend. Some limits in the code are there for this: `WHORL_LIMITS`, `THUNDER_LIMITS`, `SHATTER_LIMITS`, `MAX_BLOOM_PETALS`, `MAX_SPILL_PEAKS` and `safeKnobs()` in `FxBlastPass.ts`. To go through them all, let a test draw them: `drawBlast()` in [runBlastShader.ts](../tests/client/render/gl/runBlastShader.ts) gives any style's picture for a `seed` of 1 to 97. [Bloom.test.ts](../tests/client/render/gl/Bloom.test.ts) does it with each colour hidden in turn, and measures whether a shape leans the same way all round.
- **No flicker.** Large areas must not flash more than three times a second.
- **No slower.** Compare it with the old styles in a full MIRV and with ten atom bombs, on a weak graphics chip too. `npm run perf:pipeline` times the processor's part only. For the graphics card's, play such a match with **Redrawn Explosions** on and off.

## Old styles

Shockwave (old), Sparkles (old) and Embers (old) are marked `retired`. Players own items with them, so:

- they look the way they did when they were sold, drawn by `FxShockwavePass`;
- `checkEffectAttributes()` refuses them for a new item, and for an item that has another style now;
- an item that has one keeps it, and its settings can still be changed.

To retire a style, add `retired: true` to it. Don't remove it or change its id: its items would no longer show.

This is not the `retired` of a shop item, which says that the item left the shop.

## What the API and OpenDash copy

Both work from what this repo makes. After a change here, update both, or they go on with the old list.

- **The API** has a copy of `effect-settings.json`. It checks items against it when they are saved.
- **OpenDash**, where artists make effects, installs the package `@openfront/cosmetic-preview`. `npm run build:cosmetic-preview` builds it from this repo, so its sliders, its checks and its preview are the game's own.

The package's `@openfront/cosmetic-preview/checks` entry works without a page, on a server too ([checks.ts](../src/client/cosmetic-preview/checks.ts)). It has:

| Name                      | What it is for                                                                                                                                                                                                            |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EFFECT_SETTINGS`         | The list: which styles and sliders to offer. `effectStyle()` finds a style in it, and `perBomb()` a range or default for one bomb.                                                                                        |
| `checkEffectAttributes()` | Whether an item may be saved. It gives back the attributes without leftovers from another style, or an error to show. Pass what is stored now as `stored`, so that an item can keep an old style.                         |
| `effectLimits()`          | Which part of each slider makes a difference with the other settings as they are, whether it does anything at all (`hasEffect`), and how long an explosion plays (`seconds`). It only guides sliders: it refuses nothing. |
| `EXPLOSION_CARDS`         | The sheet with a still picture of every new explosion style: its file, the size of a picture, and which row and column is which. The pictures are in four greys, which stand for the four colours.                        |
| `explosionInkColors()`    | The four colours to put in place of those greys, from an item's own colours (one to four). The missing ones are filled in as the game does it.                                                                            |
| `PREVIEW_BLASTS`          | What the preview's `setBlasts()` can show for each bomb: `single`, `salvo` (five in a row) or `crowd` (30 in a second). A warhead has no salvo.                                                                           |
| `PREVIEW_TEAMS`           | The teams that the preview's `setTeamView()` can show, in the game's order. The cosmetic's owner is on that team, and the land beside theirs is the next team's.                                                          |

`scripts/cosmeticPreviewTypes.ts` has the types of that entry. If you export something new from it, add it there as well: a test compares the two.
