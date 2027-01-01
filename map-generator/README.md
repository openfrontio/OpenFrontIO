# MapGenerator

This folder holds the source of every map: `assets/maps/<mapname>/image.png` and its `info.json`. `npm run gen-maps` turns them into the map files the game loads.

The generator is TypeScript. Its terrain rules are a library in `../packages/engine-lib/src/mapgen/`, which the engine and the scenario editor use too. The command-line tool around it (files, PNG, WebP, codegen) is in `../scripts/gen-maps/`.

The map generator reads PNG files and converts pixels into terrain based primarily on the **Blue** channel.
Because only blue values are used, grayscale and other formats are fully supported. Many maps in `assets/maps/<mapname>` are grayscale.

Additional Guides, Tutorials, Scripts, Resources, and Third Party Unofficial Applications can be found on
the [Official Openfront Wiki](https://openfront.wiki/Map_Making)

## Installation

1. Install the repo's dependencies from the root directory: `npm run inst`
2. Run the generator for all maps: `npm run gen-maps`

## Creating a new map

Maps are discovered automatically from the `assets/maps/` folders — `info.json` holds everything the game needs to know about a map.

1. Create a new folder in `assets/maps/<map_name>`
2. Create `assets/maps/<map_name>/image.png`
3. Create `assets/maps/<map_name>/info.json` (see below)
4. Run the generator for your map: `npm run gen-maps -- --maps=<map_name>`

   By default, `npm run gen-maps` will process all defined maps.

   Use `--maps` to process a single map:

   `npm run gen-maps -- --maps=fourislands`

   To process a subset of maps, pass a comma-separated list:

   `npm run gen-maps -- --maps=northamerica,world`

5. Find the output folder at `../resources/maps/<map_name>`

`npm run gen-maps` formats every file it writes with Oxfmt as its last step (running `node_modules/oxfmt` with `--write`), so the output already matches `npm run format` — no separate formatting step needed. Run `npm ci` first: the generator, its runner (tsx) and Oxfmt all come from the repo's dev dependencies.

`npm run gen-maps` also regenerates `info.schema.json` (`npm run gen-map-schema`).

## Output Files

- `../resources/maps/<map_name>/manifest.json` - JSON metadata containing map dimensions and land tile counts for all scales.
- `../resources/maps/<map_name>/map.omap` - The map's terrain, compressed (`../packages/engine-lib/src/mapgen/MapCodec.ts`). Every tile keeps its terrain type (water, plains, highland, mountain or impassable); the elevation within it is smoothed over blocks of 8x8 tiles. The 1/4 and 1/16 scale maps are derived from it on load. Test maps get uncompressed `map.bin`, `map4x.bin` and `map16x.bin` files instead.
- `../resources/maps/<map_name>/map.lossless.omap` - Only for maps that shipped before elevation was smoothed: their terrain as it was, which games saved back then restore onto. The generator doesn't write it; leave it as it is, even when you change the map.
- `../resources/maps/<map_name>/thumbnail.webp` - WebP image thumbnail of the map.
- `../packages/engine-api/src/game/Maps.gen.ts` - Generated TypeScript (the `GameMapType` enum and the `maps` list of `MapInfo` objects) built from every map's info.json. Regenerated on every run, even with `--maps`.
- `../resources/lang/en.json` - The `map` section is rewritten with each map's display name. Regenerated on every run, even with `--maps`.

## Command Line Flags

Pass flags after `--`: `npm run gen-maps -- --maps=world`. `--help` lists them.

- `--maps`: Optional comma-separated list of maps to process.
  - ex: `npm run gen-maps -- --maps=world,eastasia,big_plains`
- `--workers`: Number of maps to process at once (default 4). Lower it to use less memory.
- `--timings`: Prints how long each map took, slowest first.

### Logging

- `--log-level`: Explicitly sets the log level.
  - ex: `npm run gen-maps -- --log-level=debug`
  - values: `ALL`, `DEBUG`, `INFO` (default), `WARN`, `ERROR`.
- `--verbose` or `-v`: Adds additional logging and prefixes logs with the `[mapname]`. Alias of `--log-level=DEBUG`.
- `--log-performance`: Adds additional logging for performance-based recommendations, sets `--log-level=DEBUG`.
- `--log-removal`: Adds additional logging of removed island and lake position/size, sets `--log-level=DEBUG`.

The Generator outputs logs with standard log-levels, and an additional ALL level.

The `--verbose`, `-v`, `--log-performance`, and `--log-removal` flags all set the log level to `DEBUG`.
`log-performance` and `log-removal` are opt-in on top of the debug log level, as they can produce wordy output. You must pass the specific flag to see the corresponding logs if the `log-level` is set to `DEBUG`.

Setting `--log-level=ALL` will output all possible logs, including all `DEBUG` tiers, regardless of whether the specific flags are passed.

## Create image.png

The map-generator will process your input file at `assets/maps/<map_name>/image.png` to generate the map
thumbnail and binary files. To create this `png` input file, you can crop the world map:

1. [Download world map (warning very large file)](https://drive.google.com/file/d/1W2oMPj1L5zWRyPhh8LfmnY3_kve-FBR2/view?usp=sharing)
2. Crop the file (recommend Gimp)

If you are doing work in image editing software or using automated tools, `../packages/engine-lib/src/mapgen/` contains documentation for:

- `Pixel` -> `Terrain Type & Magnitude` mapping in `imageTerrain` (`GenerateMap.ts`)
- `Terrain Type` -> `Thumbnail Color` mapping in `thumbnailPixels` (`Thumbnail.ts`)

### Impassable Terrain

Pure black pixels (`#000000` / `rgb(0, 0, 0)` with alpha ≥ 20) are encoded as **impassable terrain**. This is a solid, static void that:

- Cannot be owned, attacked, or nuked.
- Nuke trajectories cannot pass over it (just as they cannot leave the map border).
- Renders as the map background colour, making the map appear non-rectangular.

Use impassable terrain to carve out non-rectangular map shapes or to create barriers that divide regions without water.

In-Game, the color of a tile is determined dynamically based on its **Terrain Type** and **Magnitude**.

- Ocean default color definition: `../src/client/render/gl/render-settings.json` (user changeable via settings)
- Terrain color calculations: `../src/client/render/gl/utils/ColorUtils.ts#L50`

## Create info.json

The map-generator reads `assets/maps/<map_name>/info.json` to determine nation positions, starting coordinates, flags, and other map metadata.

`info.schema.json` in this folder is the JSON Schema for the file. Keep the `"$schema"` line from the example so your editor validates and autocompletes as you type. Unknown keys are errors. The schema is generated from `MapInfoSchema` in `../packages/engine-api/src/game/MapManifest.ts` (`npm run gen-map-schema`, also part of `npm run gen-maps`); change the Zod schema, not the JSON file.

### Example

```json
{
  "$schema": "../../../info.schema.json",
  "id": "MySampleMap",
  "name": "My Sample Map",
  "translation_key": "map.mysamplemap",
  "categories": ["europe", "featured"],
  "featured_rank": 5,
  "layers": [
    {
      "id": "roads",
      "placement": "land",
      "nukeable": true
    }
  ],
  "nations": [
    {
      "coordinates": [396, 364],
      "name": "United States",
      "flag": "us"
    },
    {
      "coordinates": [512, 280],
      "name": "Canada",
      "flag": "ca"
    }
  ]
}
```

### Fields

Public-lobby rotation weights are not set here: the API computes them from how fast each map's lobbies fill, and admins override them in the admin panel. A new map rotates at the default weight (`DEFAULT_MAP_WEIGHT` in `../src/server/MapPlaylist.ts`) until the API has a weight for it.

| Field                | Required | Description                                                                                                                                                                                                                      |
| -------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                 | ✅       | `CamelCaseName` of the map. Must match the `assets/maps/<map_name>` folder name (case-insensitive). Becomes the `GameMapType` enum key.                                                                                          |
| `name`               | ✅       | Canonical name — the `GameMapType` enum value. **Must never change** once the map ships (it is part of the wire format and stored in game records).                                                                              |
| `translation_key`    | ✅       | Key in `../resources/lang/en.json`. Must be `map.<foldername>`.                                                                                                                                                                  |
| `categories`         | ✅       | One or more category strings (see below). No duplicates. Must have at least one entry. Groups the map in the map picker.                                                                                                         |
| `disabled_modifiers` |          | Array of modifier keys that should never be rolled for this map in special games (e.g. `["isRandomSpawn"]`).                                                                                                                     |
| `forced_modifiers`   |          | Array of modifiers always forced on in special games. Plain key (e.g. `"startingGold5M"`) or `"key:percentage"` (e.g. `"goldMultiplier:75"` = 75% chance). Counts toward the 3-modifier cap.                                     |
| `display_name`       |          | English display name written to `../resources/lang/en.json`. Defaults to `name`. Set only when the display name differs from the canonical name (e.g. `"MENA"`, `"Europe (Classic)"`).                                           |
| `featured_rank`      |          | Position in the featured grid (`1` = first). Requires `"featured"` in `categories`. Unranked featured maps sort after ranked ones, alphabetically.                                                                               |
| `hidden`             |          | `true` keeps the map out of the map pickers, random map picks and public lobbies. Only code that names the map can start it (the tutorial map).                                                                                  |
| `special_team_count` |          | Preferred team count for team/special games — see `SPECIAL_TEAM_MAPS` in `../src/server/MapPlaylist.ts`. Must be `0` or `≥ 2` (1 is not allowed).                                                                                |
| `custom_tribes`      |          | Array of tribe names or `{ "name": "...", "coordinates": [x, y] }` objects. Coordinates are optional (omit for random spawn). Tribe names must be unique and must not collide with `nations[].name`. Empty strings are rejected. |
| `themes`             |          | Array of theme strings for tribe name generation.                                                                                                                                                                                |
| `layers`             |          | Array of map layer definitions rendered between terrain and territory (see below).                                                                                                                                               |
| `author`             |          | Map creator, shown in the map picker's info tooltip, the Atlas tab and the lobby.                                                                                                                                                |
| `description`        |          | Short English description shown alongside `author`. Written to the `map_description` section of `../resources/lang/en.json`, so Crowdin translates it.                                                                           |
| `location`           |          | `{ "lat": 48.5, "lon": -62 }`: where the map lies on Earth. Places a pin for it on the map picker's Atlas tab; maps without one (fictional, world, arcade) are left off.                                                         |
| `nations`            | ✅       | Array of nation objects (see below). May be empty.                                                                                                                                                                               |
| `additionalNations`  |          | Nation objects drawn at random when a game asks for more nations than `nations` lists.                                                                                                                                           |
| `teamGameSpawnAreas` |          | Spawn rectangles per team count: `{ "2": [{ "x", "y", "width", "height" }, ...] }`. Must lie inside the map.                                                                                                                     |

### Categories

Each entry in `categories` must be one of:

`featured`, `new`, `world`, `continental`, `europe`, `asia`, `north_america`, `africa`, `south_america`, `oceania`, `antarctica`, `countries`, `cosmic`, `fictional`, `arcade`, `tournament`

Maps that straddle regions (e.g. Black Sea, Bering Strait) can list more than one. Add `featured` to show the map in the featured section of the map picker.

### Nations

Each nation object has:

| Field         | Required | Description                                                                                                                                                                                                                                       |
| ------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`        | ✅       | Display name of the nation.                                                                                                                                                                                                                       |
| `coordinates` |          | `[x, y]` position of the nation spawn. Origin is top-left, x extends right, y extends down. Omit for random spawn.                                                                                                                                |
| `flag`        |          | ISO 3166 country code (e.g. `"us"`, `"ca"`, `"de"`). The full list of supported codes is in `../src/client/data/countries.json`. For quick reference, see [ISO 3166 country codes](https://en.wikipedia.org/wiki/List_of_ISO_3166_country_codes). |

### Layers

Layers are image overlays rendered between terrain and territory, useful for decorations. Each layer is authored as a separate PNG file in `assets/maps/<map_name>/` named `<id>.png`, with the same dimensions as `image.png` (the generator crops it to a multiple of 4 along with the map).

The generator does not ship the PNG. It writes two lossy WebP files (quality 90) to `../resources/maps/<map_name>/`: `<id>.webp` at full map size and `<id>.4x.webp` at `map4x` size (half width and height, box-filtered), which Compact games load instead of downscaling the full image on the device. Lossy WebP is roughly 9x smaller than PNG on photographic layers and indistinguishable at the game's nearest-neighbour rendering, but it is lossy: don't rely on exact colour values surviving the encode. Which tiles a layer covers is decided by the terrain type and the `placement` field, not by the image, so that is unaffected. The encoder is libwebp built to wasm (`../scripts/gen-maps/vendor/webp.wasm`), so the output is byte-identical on every machine.

| Field       | Required | Description                                                                                                                                           |
| ----------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`        | ✅       | Unique identifier for the layer. Also the PNG filename (without extension). Must be alphanumeric (hyphens allowed). Must not be `"image"` (reserved). |
| `placement` | ✅       | `"land"` or `"water"` — whether the layer sits on land (and impassable terrain) or water tiles.                                                       |
| `nukeable`  |          | If `true`, the layer is permanently destroyed in nuke impact radii. Defaults to `false`.                                                              |
| `alpha`     |          | Initial opacity (`0`–`1`) for the player's layer-alpha slider. Defaults to `1`.                                                                       |

Layer display names are stored in the `map_layers` section of `../resources/lang/en.json` (keyed by layer id). Players can disable layers in the graphics settings.

## Update CREDITS.md

Add License & Attribution information to `../CREDITS.md`. If you are unsure if
a map's license can be used, open an issue or ask in Discord before beginning work.

## Adding Flags

Flags can be added to `../resources/flags/<iso_code>.svg`

The country will need to be added to `../src/client/data/countries.json`

## To Enable In-Game

Everything is generated from the info.json files when the map-generator runs —
there are no manual steps:

- The `GameMapType` enum and the `maps` list (one `MapInfo` per map) are
  written to `../packages/engine-api/src/game/Maps.gen.ts`. Do not edit that file by hand.
- The `map` section of `../resources/lang/en.json` is rewritten with each
  map's `display_name` (or `name`), and the `map_description` section with
  each map's `description`. Translations to other languages are
  managed via Crowdin.

## Notes

- Islands smaller than 30 tiles (pixels) are automatically removed by the script.
- Bodies of water smaller than 200 tiles (pixels) are also removed.
- The map generator normalizes dimensions to multiples of 4. Any pixels beyond `Width - (Width % 4)` or `Height - (Height % 4)` are cropped.

For Performance Reasons:

- Maps should be between 2 - 3 million pixels square (area).
- Maps with over 3 million land tiles are not recommended.
- Average land tile count is around 1 - 2 million.

## 🛠️ Development Tools

- **Format the generator's code**: `npm run format` from the root directory.
- **Test it**: `npx vitest tests/core/mapgen --run`. The parity test generates a few small maps and compares them with the shipped files byte for byte; `MAPGEN_PARITY=all` runs every map. CI also runs `npm run gen-maps` and fails if anything changes.
