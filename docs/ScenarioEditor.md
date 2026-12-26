# Scenario editor

Status: design, 2026-11-19. The engine's editor mode, the document model
(with undo and local drafts), the editor page, the terrain, territory and
units tools, the nations lists, the settings panel, bundle export and
loading, test play and PNG import and export are built.

## What it is

A scenario is a custom map plus a starting position: terrain, nations, who
owns which land, structures, warships, troops, gold and game settings. A player with
the editor builds one, publishes it, and anyone it is shared with can play
it, alone or in a private lobby where the host decides which human plays
which nation.

The same editor also publishes plain **maps**: terrain and spawn points
with no starting position, played as a normal game (see "Maps").

The editor is part of this repo and open source like the rest of the client.
What a purchase buys is the service around it: storing and publishing
scenarios on the API, and with that, playing them on the official servers.
The API enforces this (see "Entitlement"). Someone who builds the client
themselves can run the editor locally, but cannot publish.

## v1 scope

In:

- Custom terrain: paint it, import a heightmap PNG, or start from a stock map.
- Nations: add, remove, name, flag, starting troops and gold.
- Team games: the scenario's nations on 2 to 7 of the game's colored teams.
- Territory painting and structure placement.
- Starting warships: a nation's warship on a water tile, patrolling there.
- Game settings (the existing `GameConfig` options).
- Test play from the editor.
- Save drafts and publish to the API. Play published scenarios in
  singleplayer and in private multiplayer lobbies with host nation assignment.
- Creating or publishing needs the entitlement: owning the Deluxe DLC on
  Steam, or the `scenario_editor` flare (see "Entitlement").

Out, for now:

- Mobile units other than warships (trade ships, transports in flight,
  missiles).
- Compact map size. Scenarios always run at normal size.
- Triggers, scripted events, victory conditions other than the normal one.
- Public matchmaking, ranked, XP and achievements for scenario games.
- Steam Workshop listing and a web purchase (see "Later").

## Where the code lives

| Piece                                                               | Where                  |
| ------------------------------------------------------------------- | ---------------------- |
| Editor UI, tools, document model, PNG import, export, upload        | `src/client/scenario/` |
| Engine editor mode: commands, terrain editing, flush without a tick | `packages/engine`      |
| Custom map support, bundle loading, scenario game start             | engine and client      |
| Lobby support: pick a scenario, assign nations                      | client and server      |
| Scenario storage, entitlement, moderation                           | the API and R2         |

The editor is a lazily loaded chunk, so players who never open it do not
download it. It uses `MapRenderer`, `GameView`, `WorkerClient` and the HUD
layers directly.

## The three artifacts

### 1. Scenario document (the editable source)

The editor's own format and the only thing the editor edits. It does not
depend on engine internals, so a document written today opens in a later
build.

```
ScenarioDocument
  format            version of this schema
  meta              name, description
  terrain
    width, height   multiples of 4
    tiles           one byte per tile, authored values only:
                    water, land with elevation 0-30, or impassable
  nations[]         id (stable), name, flag, troops, gold, playable, team
  mapNations[]      id (stable), name, flag, spawn
  ownership         nation index per tile, run-length encoded
  structures[]      type, tile, nation, level
  alliances[]       pairs of nation ids allied at the start (optional)
  warships[]        nation, tile (optional)
  config            GameConfig fields the author chose
```

`playable` marks nations a human may be assigned to. Nations nobody takes
are run by the nation AI.

A nation's `team` is one of the game's colored teams (Red, Blue, Yellow,
Green, Purple, Orange, Teal: `SCENARIO_TEAMS`, the order a team game hands
them out in), or null. With `config.playerTeams` set to n, the scenario is
a team game of the first n of them and every nation is on one; without it,
the scenario is free-for-all and no nation is.

The stored form is JSON (`src/client/scenario/ScenarioDocument.ts`):

- `format` is 2.
- `terrain.tiles` is the bytes in base64: 0 is water, `0x80` plus 0-30 is
  land, `0x9f` is impassable.
- A nation's `id` is the engine's nation id, the one `add_nation` takes.
- `mapNations` are the nations of the document published as a map (see
  "Maps"), at most `MAX_NATIONS`. They are a list of their own, with no
  link to `nations`: editing one list never changes the other. A map
  nation's `spawn` is a land tile, or null until the author places it; in a
  game on the map it starts on land within 25 tiles of it.
  Parsing rejects one that isn't land and two with the same id. When a
  spawn's tile stops being land, or resizing crops it, the nation stays and
  its spawn goes back to null; resizing otherwise moves a spawn with its
  tile.
- `ownership` is flat `[owner, count]` pairs that cover every tile in order.
  Owner 0 is nobody and owner `i` is `nations[i - 1]`. Only land can be
  owned.
- `structures` is kept in tile order, one per tile. A structure stands on its
  nation's land, a port on a shore, and none is a type the config disables.
- `alliances` is optional: `[a, b]` pairs of nation ids, the lesser id first
  (plain string order), kept in order of the pairs, each pair once and never
  a nation with itself. It is left out when there are none, and a document
  without it has none. Parsing puts pairs and the list in order, and
  rejects an id no nation has and alliances when `customAllianceDuration`
  is 0 (alliances off). Removing a nation removes its pairs.
- `warships` is optional: `{ nation, tile }` objects, kept in tile order, at
  most one per tile and at most 1000 (`MAX_WARSHIPS`: each runs a warship's
  execution every tick of the game). It is left out when there are none,
  and a document without it has none. A warship's tile is any water, ocean
  or lake: in play a warship may sail on any water its port reaches, and
  the document has no ocean (the engine derives it, see "Terrain"). Parsing
  rejects an id no nation has, a tile that isn't water, and any warship
  when `disabledUnits` has Warship. Removing a nation removes its warships,
  and a tile that stops being water loses its warship.
- `config` is `difficulty`, `donateGold`, `donateTroops`, `infiniteGold`,
  `infiniteTroops`, `instantBuild`, and optionally `disabledUnits`,
  `maxTimerValue`, `goldMultiplier`, `customAllianceDuration`, `waterNukes`,
  `doomsdayClock`, `overtime` and `playerTeams` (2 to 7). The rest of
  `GameConfig` is fixed for a scenario (free-for-all, or the Team mode
  `playerTeams` makes it, normal size, its own map and nations, no bots) or
  set per nation.
- A nation's `team` is left out when it is null, so a free-for-all document
  is stored as it was before teams. Parsing rejects a team the settings
  don't have, a nation with no team in a team scenario, and an alliance
  between teammates: teammates fight together, and the game doesn't let
  them ally.

Parsing checks all of this and gives the editor its working form, with the
terrain and owners as typed arrays.

`alliances` and `warships` came after the first documents and did not
change `format`: they are optional, so every older document still parses,
unchanged. A new `format` is for a change an older document or build would
read wrongly. The cost is that a build from before them drops them, as zod
drops a key it doesn't know, if it saves a document that has them.

Format 2 split the map's nations from the scenario's. In format 1 a nation
had an optional `spawn`, and a map took the document's nations: each at its
spawn, failing that at its land tile nearest the centre of its land,
failing that at a random place. Parsing a format 1 document converts it:
its nations lose `spawn`, and each one that had a spawn or land becomes a
map nation with its id, name and flag at that tile. A nation with neither
gets no map nation. Saving writes format 2. The conversion is
`fromFormat1` in `ScenarioDocument.ts`. Only the document's `format`
changed: bundles and what is already published are as before.

The document stores only what the author decided. Shoreline flags, ocean
versus lake, water depth and the downscaled maps are all derived by the
engine (see "Terrain").

### 2. Map files (derived)

The same `MapFiles` the engine already takes in its init message: a manifest
plus `map.bin`, `map4x.bin` and `map16x.bin`, in the existing byte layout
(land bit, shoreline bit, ocean bit, 5-bit magnitude). The engine's terrain
arrays are already in that layout, so export writes them out as they are. The
engine never fetches maps itself, so a custom map needs no engine loader
changes, only a map identity (see "Custom map identity").

### 3. Snapshot (derived, the playable start)

An ordinary game snapshot from `GameRunner.snapshot()`, taken after the
document has been applied to a fresh engine and finalised. A snapshot does
not contain its map. It records a hash of the map files it was taken on, plus
a diff of every terrain byte changed since, and refuses to restore onto
different files. So a published scenario is always a **bundle**:

```
ScenarioBundle
  header     format, scenario id and version, engine commit, nations
             (id, name, flag, playable, team), team count (a team
             scenario's), content hash
  manifest   MapManifest
  map.bin, map4x.bin, map16x.bin
  snapshot
  thumbnail  webp, rendered from the terrain
```

The bundle is gzipped as a whole. For scale: a late-game World snapshot is
about 2.7 MB raw, and terrain is one byte per tile and compresses well.

Before gzip, each section is a frame: a little-endian u32 length, then the
bytes (`ScenarioBundle.ts`). The header and the manifest are JSON. The header
comes first in every format, so any build can read its `format` and refuse
one it doesn't know. The thumbnail is drawn from the 4x map as the map
generator draws a stock map's, except that water is opaque: impassable
terrain stays transparent, so a wall the author drew shows as the gap the
game draws instead of looking like water. Safari can't encode webp, so it
can't export.
The hash is SHA-256 over every frame after the header, so the header can
carry it. The header's nations are for showing before play; the snapshot's
own nations are what play. The API screens the header's names, not the
snapshot's, so before play the client checks the snapshot against the header
(`checkSnapshotNations`, on the header read it already makes for the config)
and refuses the bundle as malformed unless:

- its players are exactly the header's nations, in order, by id and name,
  each a nation with no clan tag;
- the game's nation list is the same;
- the game lists no humans;
- every Nation and Spawn execution record names one of those players. These
  executions add their player when the game has none by its id, the only way
  a restored game gains players (`tests/core/snapshot/PlayerAdders.test.ts`
  fails when another execution starts adding them).

An exported bundle always passes: its snapshot's players and nations are the
document's nations, added in its order with its names, it has no humans, and
each nation's execution names it by index.
zbin is not used: it has no version and is tied to the build.

The map files in the bundle are the finished terrain, so the snapshot's
terrain diff is empty. Shipping a blank map and letting the diff carry the
terrain would also work, but the diff costs about 6 bytes per changed tile
against 1 byte per tile in a map file.

### Why the document and the snapshot are separate

- A snapshot holds engine internals (executions, PRNG state). Later builds
  can read it through migrations, but it is not something to edit.
- The playable snapshot is finalised: AI attached, spawn phase over. The
  editor needs the state before that.
- Rebuilding from the document is the one code path for opening a draft,
  resizing the map, test play and publishing.

Both are uploaded. The document is private to its author. The bundle is what
players download.

## Editor runtime

`<scenario-editor>` owns a canvas with a `MapRenderer`, the tool and panel
UI, the document, and the editing engine's worker. It follows the
`<replay-viewer>` precedent: a full-page element that drives the renderer
itself and borrows HUD layers by setting their properties, calling `init()`
and calling `tick()` by hand.

The account menu's entry opens `<scenario-editor-modal>`
(`#modal=scenario-editor`), a standard homepage modal. It lists the
account's drafts and published scenarios as cards, then the drafts kept in
this browser. New scenario, which is where someone with none starts, makes one
from a stock map (picked in the Solo modal's `<map-picker>`), a blank map, a
heightmap or a file. The API has pictures of published versions only, so the
editor keeps one of each draft in this browser as it saves
(`DraftThumbnails`), by account and with the API's time of that save; a draft
saved since elsewhere shows an icon, and listing the drafts removes the
account's pictures of any others. Opening or
creating a draft moves the URL to `#scenario-editor=<draftID>`, and Main loads the element
with `import()`. A new draft's first document is handed to the editor in
memory (`ScenarioEditorStart`), which saves it. The old `#scenario-editor`
link opens the modal.

### One engine, never ticking

Opening a scenario builds an engine from the document:

1. Start a `WorkerClient` in editor mode on a blank all-water map of the
   document's width and height.
2. Replay the document (`replayDocument`): write the terrain and end the
   stroke, then add each nation with its troops, gold and land, then place
   the structures, then the warships, then make the alliances.

Replay takes a function that sends one command, so the same code drives a
worker or, in tests, a `GameRunner`. For export's second engine it skips
the terrain, which the map files already hold.

The engine then holds the whole scenario, terrain included. Every edit goes
two places: into the document, and to the worker as an editor command. The
worker applies it and flushes the resulting updates to `GameView` without
advancing a tick, so the renderer and borrowed HUD layers show it the normal
way. Terrain edits arrive as ordinary tile updates, which already carry the
terrain byte; this is how water-nuke craters reach the screen today.

The bar names the draft. Its pencil turns the name into a text field:
Enter or leaving the field renames it, as one undo step, and Escape keeps
the old name. The new name must be one a map can have (`isMapName`, as a
new draft's must), so the draft can still publish as a map; Enter on one
that isn't says so and leaves the field open, and leaving the field drops
it. The next save takes the name to the API. Once a version is published
the scenario keeps its name, so the pencil is gone. The document takes
back the API's name if a save was refused for a rename, and undo stops
renaming; other edits stay, and undo still takes them back.

The editor has two tabs over the same view and engine, split by what a
published map keeps (see "Maps"); switching throws nothing away. One
panel on the right holds the tab's tools, as labelled buttons with their
keys (Paint B, Select M, Nations N, Units U), and the picked tool's options
under them. It is as tall as what it holds, so the map shows below it, and
the map opens centred in the room it leaves. Picking the picked tool again
hides its options. On a narrow screen, which the panel covers the width of, it
is at most half as tall as the screen and scrolls. A line at the bottom of the map says what a click or drag
does (`HintBar`). Undo and redo are in the top bar, and beside them the map
menu, a map icon: Change size, Import PNG and Export PNG (`MapMenu`). The panels are functions
in `src/client/scenario/editor/panels/`, not elements: the document changes
in place, so an element given the same one wouldn't render again. A new tool
is one more button and one more case in `ToolPanel`. A
tool the new tab doesn't have falls back to its first, except that Nations
stays Nations. The right and middle buttons, and two fingers, move the camera
with any tool, and a drag with the units tool, a brush set to Fill or on
the Terrain tab's Nations moves it too.

- **Terrain**: Paint, which paints water, land at the picked elevation
  or impassable terrain, Select
  (see "Select and copy"), and Nations, which lists the map's nations (`mapNations`) and edits the picked
  one's name and flag or removes it. Add nation adds one named "Nation n"
  with no flag and no spawn, picks it and sets its spawn next. The picked
  one's Set spawn
  button makes its marker follow the pointer until a click on land puts its
  spawn there (Escape cancels); that is the only way to place or move a
  spawn. The list marks the nations with no spawn and counts them above it. Each map nation with a spawn has a marker there, labelled with its
  name, the picked one highlighted, and a click on a marker picks it.
  Territory, structures and warships are hidden (the renderer's
  `passEnabled` switches, which it reads each frame), so the view looks
  like the published map.
- **Scenario**: Nations and the units tool. Nations lists the scenario's
  nations and edits their name, flag, team, troops, gold, playable and
  allies, under the picked one's row. Each row has the colour the map draws
  the nation in, its flag and its share of the land (`nationLand`). The
  brush paints the picked one's territory, and nothing with none picked. Erase
  clears anyone's land, and Shift+click there clears a whole area as a fill
  would. Alt+click picks the nation that owns the land. Names are drawn on the
  map, on the widest part of each nation's land, in the page rather than by
  the renderer: the game works out where they go as it ticks. The
  Settings button is on this tab.

Both brushes, Paint and the Scenario tab's Nations, can be set to Fill
instead (one switch for both). A click then paints the connected area under
it as one undo step, through tiles that share an edge
(`terrainFill`, `territoryFill` in `TerrainBrush.ts`):

- Paint fills the water, land or impassable area the click is on with
  the picked terrain. Land of every elevation is one area, so a fill sets a
  whole island to one elevation, and a lake is an area apart from the
  ocean.
- Nations gives the picked nation the land the click is on that has the
  clicked tile's owner, up to the coast, impassable land and other owners'
  borders: a click on unowned land takes the unowned land around it, a click
  on a nation's land takes that nation's land there. A click on water or
  impassable land fills nothing.

The units tool places a unit of the picked type, a structure or a warship;
a click on a unit of any type, anywhere on the icon drawn for it
(`structureReach`), removes the nearest, and a drag pans. Shift+click removes
only what is on the very tile, so a unit can go closer to another than their
icons allow.
A structure goes, at the picked level, to the nation that owns the clicked
tile. It keeps the document's rules (one per tile, on its nation's
land, a port on a shore, no type the config disables, a defense post at
level 1) and nothing more: the in-game spacing between structures
(`structureMinDist`) is a build rule for players, not a scenario rule, so an
author may place structures closer than a player could build them.

A warship goes on the clicked water tile, for the nation picked in the
units tool, which is the one Nations has picked. With no nation picked, on land, with warships disabled or at
`MAX_WARSHIPS` it places nothing and says why. Warships
render as in game, from the engine's unit updates.

The Scenario tab's Nations lists, under the picked nation, every other nation with a
checkbox for an alliance between the two at the start; each change is one
undo step. The list is hidden when the settings turn alliances off, and
leaves out the nation's teammates. The team select is there in a team
scenario only; a nation that joins an ally's team stops being its ally in
the same edit. A new nation joins the team with the fewest nations.

The Settings button in the bar (Scenario tab) opens a panel with the document's game
settings: difficulty, teams (free-for-all or 2 to 7), instant build,
infinite gold and troops, donating
gold and troops, water nukes, the doomsday clock and its speed, the max
timer, the gold multiplier, the alliance duration (0 turns alliances off),
overtime and the disabled units. Each change is one `set_config` edit and
one undo step. The editing engine keeps its own settings, which disable
nothing, so the settings only reach a game through export. A change that
disables something the scenario uses removes it in the same edit:
structures of a disabled type, every warship if warships are disabled, and
every alliance if alliances are turned off. The panel then says how many
structures, warships and alliances went. Turning teams on, or to fewer,
puts each nation without a team the settings have on the team with the
fewest nations, in list order, and ends the alliances between nations it
makes teammates. Turning teams off takes every nation off its team.

Changing the map's width or height, from the map menu's Change size, is the
one edit the engine cannot take live. It rebuilds the engine from the
document, so undo can't go back past it.

A terrain edit that takes structures, warships or spawns with it says how many
above the tool's options, until the next edit or undo: the Terrain tab hides
the first two. Test play warns in its menu about a nation with no land.

### Undo

Undo works on the document (`DocumentEditor`). Each edit records its
inverse; undoing applies the inverse to the document and sends the matching
command to the engine.

- An undo step is every edit since the last commit. A stroke commits once,
  at its end, so it undoes as one step, and a step with terrain in it ends
  with one `end_terrain_edit`.
- A new edit clears redo.
- An edit is checked before it changes anything, so a bad one changes
  neither the document nor the engine.
- The document makes the engine's side effects itself and records them in
  the inverse. A tile that changes between water, land and impassable loses
  its owner, its structure and its warship. A port that loses its shore
  goes. Land given
  to another nation loses the old owner's structure.
- Undoing `add_nation` is `remove_nation`. Undoing `remove_nation` adds the
  nation back at its place in the list and gives back its land, structures,
  warships and alliances. The engine keeps a removed nation's player, so adding the
  id again brings back that player, with its small id, as a new nation
  starts. `set_nation` then restores its troops, gold and playable.
- Undoing `add_alliance` is `remove_alliance`, and the other way round,
  and the same for `place_warship` and `remove_warship`.
- `add_map_nation`, `remove_map_nation` and `set_map_nation` (name, flag,
  spawn) edit the map's nations. Undoing one puts back what was before, a
  removed map nation at its place in the list. They are the document's
  alone and send the engine nothing. A tile that stops being land clears
  the spawn of a map nation on it (the nation stays), and undoing that puts
  the spawn back after the terrain.
- Undoing `set_name` or `set_description` puts the old one back. They are the
  document's alone and send the engine nothing.
- Undoing `set_config` restores the old settings first, then each nation's
  old team (the edit carries them, so the automatic assignment doesn't run
  again), then puts back the structures, warships and alliances the change
  removed.

Undo history is not saved with a draft.

## Terrain

Terrain is edited in the engine. The author's brush decides three things per
tile: water, land at an elevation, or impassable. Everything else in the
terrain byte, and the downscaled map, is derived by the engine.

The engine already does most of this for water nukes.
`WaterManager.finalizeWaterChanges` takes a set of tiles that just became
water and repairs the shoreline bits, water depth, ocean bit and 2x minimap
around them, then marks the water graph for a rebuild. The shoreline and
depth passes recompute from the current terrain, so they are correct for any
edit. Three parts assume land only ever becomes water and need generalising:

- the ocean bit is only ever added,
- the minimap only ever turns land into water,
- water components only grow and merge, never split.

Terrain edits therefore run in two steps:

1. **During a stroke**, each batch of tiles is written and the local repair
   runs on its surroundings: shoreline, depth, and the minimap tiles under
   it. This is enough for the screen.
2. **When the stroke ends**, one full pass redoes what cannot be patched
   locally: it downscales the minimap from the full map again, then runs
   the ocean flood fill and sets the depth of water with no coast. The
   water component labels and the water graph wait for test play (below).

The full pass also runs before export, so the ocean bit, the depths and
the minimap in the exported files never depend on the order of the strokes
that made them.

The full pass was to stay at stroke end if it cost about as much as game
load, and otherwise the graph rebuild would move to "before test play and
export". Measured with `tests/perf/TerrainEditFullPassPerf.ts` on World
10000 (10000x5000): loading takes 0.5 s, the terrain pass 0.65-1.25 s and
the graph rebuild 0.45-0.55 s. So the graph rebuild moved. `end_terrain_edit`
runs the terrain pass: the ocean bit, and the depth of water with no coast.
`Game.rebuildWaterGraph()` relabels the water components and rebuilds the
graph, and runs before test play. Export doesn't need it: the map files
hold no water graph, and the engine that loads them builds its own. On a
2212x2212 map the terrain pass takes about 0.1 s.

Two rules:

- The minimap rule must be the generator's (`createMiniMap`), not the
  simpler one the nuke path uses. A scenario started from a stock map would
  otherwise drift from its own minimap as it is edited. The generator also
  removed tiny islands and lakes from most stock minimaps, which needs the
  whole map; until that is a tool, the first stroke on a stock map brings
  them back.
- A terrain edit under existing content clears it first. Painting water over
  owned land removes the ownership and any structure there, and the document
  is updated to match.

Starting from a stock map loads that map's files instead of a blank one and
copies its authored bytes into the document (`stockMapStart`). The files
are relabelled as a `Custom` map with no nations, so the engine
starts on them as it would on a blank map. Only the terrain is taken. A
draft started this way reopens like any other, from a blank map.

The modal lists the stock maps and reads the picked one's manifest
for its size; a map over the limits below is shown as too large and cannot
be started from.

PNG import is editor code and is small: decode the image, apply the
generator's pixel rules (blue channel for elevation, black for impassable,
transparent for water; `imageTerrain` in `engine-lib/mapgen`), and start a
new draft with that terrain, from the modal as a stock map is. The
generator's optional removal of tiny islands and lakes is a later tool, not
part of import. The image is cropped from the top left to the limits below,
as the generator crops it, and the draft takes the cropped size; an image
with a side under 100 is refused.

The map menu has Import PNG and Export PNG, on both tabs. Export PNG downloads the terrain as `<name>.png` (`HeightmapExport.ts`). It
has one pixel per tile: water transparent, impassable black, land grey at
140 + 2 x its elevation. Import reads that back to the same terrain, tile
for tile, so an author can edit it in an image editor or give it to the map
generator. Nations, territory and units are not in it.

Import PNG replaces the open scenario's terrain (`TerrainFile.ts`). It is
one terrain edit over the tiles that differ, so it is undone in one step and
takes territory and units with it as any terrain edit does, with the same
note (see "Editor runtime"). An image of another size, once cropped, asks
first: the map is resized to it, which starts a new engine that undo can't go
back past, and the terrain is then replaced.

Limits: width and height are multiples of 4, each from 100 to 5000, so a
map is at most 25 million tiles. The engine, renderer and snapshot all
scale with area, and the largest stock maps in play are 8-11 million
tiles. The generator's lower bound of 2 million tiles does not hold, as a
scenario may be a small duel. A side of 100 still gives a 16x map 25 tiles
across. Stock maps with a side over 5000 cannot be a scenario's starting
map.

### Select and copy

The Terrain tab's Select tool copies, moves or turns part of the map's terrain, so
an author can duplicate or shift a coastline or an island without painting
it again (`SelectionCopy.ts`). A drag draws a box of tiles, clipped to the
map. The tool's options pick the shape, the whole box or the oval that fits
in it (the tiles whose centre is in the oval), and whether a drag moves or
copies; a change applies to the current selection. A drag that starts
inside the shape copies its terrain (land, water, impassable and elevation)
by whole tiles. A copy leaves the original; a move leaves water where the
shape was and the copy didn't land. The shape is outlined at the new place
while dragging, nothing changes until the release, and the selection then
follows the copy, past the map's edge if the copy goes there, so an oval
keeps its shape; only the part on the map is copied again. A click,
Escape, another tool, the other tab, undo or redo clears it.

A copy or move is one undo step, a single `set_terrain` of the tiles whose
byte changes (`copySelection`). The source is read before anything is
written, so a copy that overlaps its source is right. Territory,
structures, warships and spawns are not copied and stay where they are: a
tile that turns from land to water or back loses them, as under the
terrain brush. What lands off the map is lost.

The third shape, Circle, is drawn from its centre: a drag from a tile
selects the circle around it reaching the tile under the pointer, a square
box with an odd side (`circleAround`), unclipped so it stays a circle past
the map's edge. Picking Circle clears a box. A circle can turn, since
turning doesn't change its outline: a handle above it, labelled with how
far it has turned, turns its terrain about the centre tile as it's
dragged, in whole degrees, snapping to a quarter turn within 5°
(`snapTurn`). Each tile takes the nearest tile it turned from
(`turnCircle`), so a quarter turn is exact and other angles roughen
coastlines a little. Every turn reads the terrain the circle held when it
was drawn or moved, so turning in steps is as sharp as one turn; that
snapshot is dropped once the selection changes or anything else edits.
What turns past the map's edge is lost, and what turns in from past it is
water. The frame loop applies the turn at most once a frame; the release
makes the whole drag one undo step, and undo is ignored mid-drag.

## Engine changes

### Custom map identity

`GameConfig.gameMap` is an enum generated from the stock maps, and both the
runner and the snapshot header check the passed files against it. Add one
value, `Custom`, that means "the files came with the game start". The
snapshot's terrain hash still guarantees the files match.

The client's `GameMapLoader` gets a way to answer for `Custom` from a loaded
bundle instead of from `resources/maps`: `FetchGameMapLoader.setCustomMap`,
which `useScenarioMap` calls with the bundle's files and its thumbnail.

### Editor mode in the worker

Editor edits are not intents. Intents are the multiplayer wire format,
validated per player and executed on a turn; an editor edit is none of
those. Instead:

- `InitMessage` gains an `editor` flag. A worker started without it rejects
  every editor message, so a normal game cannot be edited through this path.
- A new `editor_command` message carries one command.
- `GameRunner` gains a method that applies a command and then sends the
  pending updates. The payload-building half of `executeNextTick`
  (everything after `game.executeNextTick()` returns) is extracted so both
  paths share it, and `Game` gains a way to hand over pending updates
  without advancing the tick.

Commands:

| Command                               | Effect                                                             |
| ------------------------------------- | ------------------------------------------------------------------ |
| `add_nation`, `remove_nation`         | Create or delete a nation player                                   |
| `set_nation`                          | Name, flag, troops, gold, playable, team                           |
| `set_terrain`                         | Write authored terrain for a batch of tiles and repair around them |
| `end_terrain_edit`                    | Run the full terrain pass (see "Terrain")                          |
| `set_owner`                           | Give a batch of tiles to a nation, or to nobody                    |
| `place_structure`, `remove_structure` | Structure of a type and level at a tile                            |
| `place_warship`, `remove_warship`     | A nation's warship at a water tile                                 |
| `add_alliance`, `remove_alliance`     | Two nations allied from the start, or not                          |
| `export_terrain`                      | Run the full terrain pass and write out the map files (below)      |
| `finalize`                            | Prepare for export (below)                                         |

`add_alliance` makes the alliance an accepted request makes
(`Game.createAlliance`, which `acceptAllianceRequest` also uses), at tick
0, with the pair's first nation as the requestor. So in play it is an
ordinary alliance: it lasts the config's alliance duration from the start,
and can be renewed or broken. It refuses teammates, and `set_nation`
refuses a team the nation has an ally on: the document ends that alliance
first. `remove_alliance` takes one back with no
update or stat, as if it had never been made; only the editor needs it.
`remove_nation` ends the nation's alliances the same way.

`place_warship` builds the warship a player's port would, free (the
nation's gold is left as it was, as for structures) and on its tile rather
than at a port, with that tile as its patrol tile. It refuses a tile that
isn't water, a tile with a warship, and warships the config disables.
`remove_warship` deletes it with no message, and not as a loss. A `set_terrain` that
turns a warship's water into land or impassable deletes it, and
`remove_nation` deletes the nation's warships with its structures.

### Finalising for export

Export does not snapshot the engine being edited, because finalising cannot
be undone. Instead:

1. Copy the document and, in the same step, send the editing worker one
   `export_terrain` message. It runs the full terrain pass and writes the
   terrain out as the map files. The worker handles each message to the end
   before it starts the next, and in the order sent. So the write sees
   exactly the edits sent before it, which are the edits in the copy, and
   any edit sent after it waits until the files are written. Writing only
   reads the terrain, so editing carries on afterwards and goes only into
   the live document. The 16x map is downscaled from the 4x one with the
   same minimap rule and derived as the generator derives it, which removes
   no small islands at that size. So it is exact wherever the 4x map is:
   from a stock map's shipped 4x map it gives that map's shipped 16x map,
   on every stock map. The files come back in the command's result, as a
   `Custom` map whose manifest is the one the engine started on with the
   three sizes' tile counts redone.
2. Start a second engine on those map files, replay everything except
   terrain from the copy, send `finalize`, snapshot, and discard it. In the
   browser that engine is a second worker (`exportScenario`). It starts on
   the editor's start info with the document's settings, which the snapshot
   keeps, and the snapshot records the build's commit, as the header does.

The second engine is what makes the snapshot's terrain diff empty.

Because the map files come from the editing engine, they are whatever the
stroke-by-stroke repairs left behind. The repairs must therefore be exact:
the same authored bytes give the same files whatever order they were painted
in. The terrain test checks this (see "Order of work").
`finalize`:

- gives every nation a nation AI execution, whatever the config's nations
  setting (a nation with no land is dead and stops on its first tick),
- gives every nation with land what spawning gives it: a spawn tile (its
  lowest tile) and its player execution (troop and gold growth, structure
  capture, death), and ends the alliances and deletes the warships of a
  nation with none, as death does in play (an author who wants a landless
  nation's fleet must give it land),
- gives every structure the execution it would have had if built in play,
  and every warship its warship execution, patrolling around its tile,
- adds what `GameRunner.init()` adds for a running game (win check, rail
  clusters, doomsday clock if enabled),
- checks each nation's team: one of the game's teams in a team game (the
  export engine runs in Team mode with the document's `playerTeams`), none
  otherwise,
- ends the spawn phase.

The result is a game where every nation is AI-run and play is ready to
start. That is the same shape `extractSnapshot` already produces before it
hands a player to a human.

### Starting a game from a bundle

`GameStartInfo` gains an optional scenario block:

```
scenario: { id, version, hash, assignments: [{ clientID, nationID }] }
```

`createGameRunnerFromSnapshot` restores the snapshot, then calls the
existing `takeoverPlayer` once per assignment, in list order. `takeoverPlayer`
already removes the nation's AI execution and rebinds the player to a client.
The player takes the client's name, clan tag and lobby-creator flag from the
start info, so others see who plays it; the nation keeps its id, flag, team
and everything it owns. Because the start state is "snapshot plus
assignments" and both are in the start info, every client and every replay
reaches the same state.

`playable` is a field on the nation player, set by `set_nation`, so the
snapshot stores it with the rest of the player. Before any takeover, the
restore checks every assignment against the restored game and the start
info: the nation exists, is playable, and is assigned only once, and the
client is one of the start info's players. If any check fails, the restore
fails. Every client runs the same restore, so a bad start fails the
same way everywhere.

Singleplayer is the same path with one assignment, through the existing
`LobbyConfig.snapshot` route that saved games use.

Every human must be assigned a nation. The spawn phase is over, so there is
nowhere for an unassigned player to spawn.

## Playing

### Singleplayer

Needs the entitlement, checked only by the client (see "Entitlement").
Pick a scenario, pick a playable nation, download the bundle, check its
hash, start. As with saved games today, a game started from a snapshot is
not archived and awards nothing.

### Test play from the editor

Export in memory, start a singleplayer game from the bundle, and return to
the editor when it ends. No upload. Play on the Scenario tab exports a
scenario and plays the picked nation. Play on the Terrain tab exports a map
and starts a normal singleplayer game on it, as the Solo modal does for a
published map (`mapGameStart`): `customMap` names the draft at version 0,
and the game has the Solo modal's default settings.

### Multiplayer

- Only the host needs the entitlement. The game server reads
  `player.scenarioEditor` from the `/users/@me` lookup it already makes when
  a player joins, and checks it when the host sets a scenario. Joining a
  scenario lobby does not need it. A guest can't host one.
- The host picks a scenario in a private lobby with the
  `set_lobby_scenario` intent: `{id, version, hash}` and the playable
  nation ids, which the host's client reads from the bundle. A team
  scenario's also has `playerTeams` and each nation's team, from the
  bundle's header. Setting null clears it, and the lobby gets back its map
  and player cap.
- In the client, the host modal offers the picker (`<scenario-picker-panel
  lobby>`) to hosts with the entitlement while the lobby isn't listed. The
  server sends no reply to an intent it refuses, so the client checks the
  two refusals itself before it sends one: a team lobby, and more seated
  players than playable nations. Either shows a toast instead.
- While a scenario is set, the host's map and settings are hidden. The host
  and joiners see a card instead (`LobbyScenarioCard`) with the scenario's
  name, thumbnail and playable nation count, or why this client can't play
  it, with a retry. The host's card has a button that clears it.
- The lobby seats exactly the number of playable nations; the host can't
  change the cap. While a scenario is set, the map is Custom, map changes
  are ignored, and the lobby can't be a team game.
- A host can list a scenario lobby publicly once its scenario is set.
  Players join a listed lobby under its scenario, so after that the server
  refuses `set_lobby_scenario`, and the client stops offering the picker.
- At start, the server gives each player a random playable nation. Every
  player gets exactly one, spectators get none, and nations nobody took
  stay AI. If there are more players than nations, it refuses the start.
- A team scenario plays as a team game in a lobby too: the game's config
  and the nations' teams come from the snapshot, not the lobby, so "can't
  be a team game" is about the lobby's own teams. The lobby's settings stay
  a free-for-all's, so clan seating and the team preview stay out of it.
  At start the server puts each player on a team with the fewest players
  so far that has a nation left, at random among those, and gives them one
  of its nations. The start info's config, and so the game record, says
  Team mode with the scenario's team count.
- The server never fetches the bundle and does not simulate. It puts the
  scenario block in the start info and runs the game as usual, so starting
  a scenario game adds no API dependency to the game servers.
- Each client downloads the bundle by id and version as soon as lobby_info
  names it, so the start doesn't wait on the download, and verifies it
  against the lobby's hash (`LobbyScenario.ts`). It keeps one bundle, the
  lobby's current one, and downloads again only when the id, version or
  hash changes. A failed download isn't repeated on every lobby_info; the
  card's retry and the start try it again. Clients don't load the Custom map
  at prestart: it comes with the bundle.
- At start, the client waits for that bundle, checks it against the start
  info's hash, loads its map and hands its snapshot to the worker. If any of
  that fails, it shows an error saying why instead of starting. The worker
  checks the assignments against the playable nations in the snapshot
  itself, not the header's copy of that list (the restore check in
  "Starting a game from a bundle"), and a client that finds a mismatch
  refuses to start. The nation list comes from the host's client, so only a
  modified host can send a bad start, and it breaks only that host's own
  private game.
- Each client then restores the snapshot and applies the assignments. The
  game type comes from the start info, not the snapshot: a bundle's
  snapshot is singleplayer, and a lobby's game is private. The client's own
  config is the snapshot's with the lobby's game type too, so its rules
  match the worker's.
- The server can't replay a scenario game to settle a disputed winner,
  since it has no bundle. The record keeps the vote.
- Rejoining works unchanged: the server replays turns from the start, and the
  start state is reproducible.
- Published versions are immutable, so a game record that names
  `{id, version, hash}` stays replayable.

## Maps

A published map is terrain plus nations as spawn points, with no starting
position. It plays as a normal game: a spawn phase, any number of players,
bots, teams, compact size and all the usual settings. Maps are part of the
scenario editor: the same drafts, the same publish flow and the same
entitlement.

### Publishing as a map

- The Publish dialog has two boxes, "Scenario" and "Map", and at least one
  must be ticked. "Scenario" is ticked by default and "Map" isn't, so an
  author decides whether their terrain is shared as a map. The choice is
  per version.
- The dialog also takes the description, says that publishing fixes the name
  for good, and lists what to fix (`publishChecks`). No playable nation, a map
  nation with no spawn, a map with no land or with a name no map can have, and
  nations that differ between the two kinds block publishing. Nations with no
  land and a missing description only warn.
- A map keeps the terrain and the map's nations (`mapNations`), each with
  its name, flag and spawn. While one has no spawn, the editor names it and
  publishes nothing as a map; a test play leaves it out. It drops the
  scenario's nations, territory, structures, warships, troops, gold,
  alliances and the config.
- The client writes the manifest from the export's: its nations are the
  map's nations at their spawns, and its name is the draft's. No
  `additionalNations` and no `teamGameSpawnAreas` in v1, so team games
  spawn anywhere.
- A map-only bundle's header lists the map's nations, none playable. A
  bundle that is both lists the scenario's, and `checkMapNations` wants the
  manifest's to be the header's. So publishing both needs the two lists
  alike, in order, by name and flag; otherwise the editor says so and
  publishes nothing (`mapNationsMatch`).

### Map bundles

- The bundle keeps its frames, and the header gains `kinds`: `scenario`,
  `map` or both, in that order. The snapshot frame is there exactly when
  `kinds` has `scenario`. This is bundle `format` 2, so an older build says
  it needs a newer one rather than calling a map-only bundle malformed. A
  build reads formats 1 and 2, and a format 1 bundle is a scenario.
- A scenario-only export still writes format 1, byte for byte as before, so
  an API that takes only format 1 keeps taking it. Only an export with
  "Map" ticked writes format 2.
- A map-only export skips the second engine and `finalize`: it is
  `export_terrain` plus the thumbnail. A version that is both is one bundle,
  and a client playing it as a map ignores the snapshot.
- The API checks `kinds` against the frames, and screens the header's
  nation names and the map name as it does for scenarios. Map play reads
  the manifest's nations, not the header's, so before play the client
  refuses a map bundle as malformed unless the manifest's nations are the
  header's, in order, by name and flag, and it adds none (no
  `additionalNations` or `custom_tribes`), as `checkSnapshotNations` does
  for a snapshot. `loadMapBundle` makes this check (`checkMapNations`).

### Playing a map

- **Singleplayer**: the map picker has a "Custom" tab of published maps,
  the player's own first. Picking one sets the map to `Custom` and the
  config's `customMap` to `{id, version, hash}`. At start, the client
  downloads the bundle, checks the hash, loads its map with
  `setCustomMap`, and starts a normal game. Only the client checks the
  entitlement, as for a scenario solo.
- **Compact size** works as for stock maps: the bundle has all three map
  files, and compact plays on the 4x map.
- **Lobbies**: the host sets one with the `set_lobby_map` intent,
  `{customMap: {id, version, hash} | null}`. Like `set_lobby_scenario`, it
  is host only, private only, lobby only and never reaches a turn. The
  server checks the host's entitlement, then sets the map to `Custom` and
  the config's `customMap`. The lobby keeps its size, player cap, teams and
  settings. Null gives back the stock map the lobby had before the first
  custom map.
- `update_game_config` can't set either: its `gameMap` takes stock maps
  only, and the patch never copies `customMap`. A patch that names a stock
  map clears the custom map. A lobby has a custom map or a scenario, never
  both: setting one clears the other.
- In the client, the host modal's map picker has a "Custom" tab
  (`CustomMapList`) for hosts with the entitlement while the lobby isn't
  listed. Picking a map downloads it, sends the intent and sets the nation
  count from its manifest. The map shows on a `LobbyScenarioCard` (`map`)
  with its name and thumbnail, and a button that clears it. The other
  settings stay editable. A host can't save a preset while a custom map is
  set, since a preset names only a stock map.
- A custom-map lobby can be listed publicly, as a scenario lobby can, and
  its map is then fixed: the server refuses `set_lobby_map` and the client
  hides the tab. lobby_info carries the map in `gameConfig.customMap`; the
  lobby list, the join modal and the game mode cards show its name and
  thumbnail from the API, both already screened. Joining needs no
  entitlement. Custom maps are not in public matchmaking or ranked.
- Each client downloads the bundle as soon as lobby_info names it and
  checks it against the hash (`loadLobbyMap` in `LobbyScenario.ts`). It
  keeps one map bundle, apart from the scenario one, and a failure stands
  until the start retries it. Joiners count the map's nations from it. At
  start, the client loads its map (`useScenarioMap`) before the worker's
  init. If that fails, it shows an error saying why instead of starting.
- The server never fetches the bundle. It can't replay a custom-map game to
  settle a disputed winner, so the record keeps the vote, as for scenarios.
- The game record's config names the map's `{id, version, hash}`, so a
  replay downloads the same immutable version at its start. The replay
  viewer can't play a Custom map yet; it fails and offers the classic
  replay, which can.

## Storage and API

The API is the source of truth. Bytes live in R2. Steam is only one way the
entitlement is granted.

```
POST   /scenarios                          create a draft        (entitled)
PUT    /scenarios/:id/document             save the document     (owner)
GET    /scenarios/:id/document             load it               (owner)
POST   /scenarios/:id/versions             publish a bundle      (owner, entitled)
GET    /scenarios/:id                      metadata and versions
GET    /scenarios/:id/versions/:v/bundle   download
PUT    /scenarios/:id/versions/:v/document store its document   (owner, once)
GET    /scenarios/:id/versions/:v/document download it to remix
GET    /scenarios?mine | ?public           list
DELETE /scenarios/:id                      delete                (owner while a draft, moderator)
```

- A draft is a scenario with no published version. Its owner can rename
  it (a document save with a new name) or delete it, from the editor's
  start modal. Once any version is published, even one a moderator took
  down, both are a 403 `scenario_published`.

- Publishing creates a new immutable version. It never overwrites one.
- A bundle can't be turned back into a document, so after publishing the
  editor also stores the document it exported, once per version. The
  version's `hasDocument` says whether it did; one without (published
  before remixing, or the upload failed) can't be remixed. The API doesn't
  read the document: the remixing client parses it, with size caps.
- A version records its bundle's `kinds`. `GET /scenarios?kind=map` lists
  those whose latest version plays as a map, and the default lists
  scenarios, so older clients never see a map-only entry.
- The API cannot run the engine, so it validates only the envelope: size
  caps, header schema, manifest schema, bin lengths against the manifest.
- Names and descriptions go through the existing name filter, as do a
  published bundle's nation names and map name. A refusal is a 400 with
  `code: "SCENARIO_TEXT_NOT_ALLOWED"`, the `field` refused (`name`,
  `description`, `nation` or `map_name`) and the `text` refused, and the
  editor says which: for a nation, its name.
- There is a report and takedown path. Publishing a scenario a moderator
  took down is a 403 `scenario_unpublished`, which the editor says.
  Thumbnails are rendered from terrain, so terrain itself can be offensive;
  moderation has to cover that.

### Entitlement

Owning the **Deluxe DLC** on Steam, or the admin-granted `scenario_editor`
flare (testers, comps, later a web purchase).

- Family Sharing counts. Timed trials, free weekends and the base game alone
  don't. About a month after Deluxe, owning the base game on Steam will
  count too (not built yet).
- The API derives it live from Steam ownership and stores nothing, so a
  refund or lost ownership ends it. Existing drafts still save and
  published scenarios stay playable.
- It is on the account: it follows the Steam account linked to it, so a
  player who bought on Steam and logs in on web already has it.
- `/users/@me` reports it as `player.scenarioEditor`, by the same rule the
  API gates on.

Who needs it:

- Creating and publishing. The API checks on create and publish. This is
  the real gate.
- Hosting a scenario lobby. The game server checks the host's
  `/users/@me` from when they joined.
- Playing a scenario solo. Only the client checks; acceptable given the
  price.

Joining a friend's scenario lobby does not need it. Bundles and thumbnails
stay publicly downloadable, since joiners and replays need them, so a
determined player could play solo with a modified client. That is accepted.

The client offers the editor only in the Steam app: its menu entry, its
links (`#modal=scenario-editor`, `#scenario-editor=<draft>`) and Remix in
the scenario browser, and only when `/users/@me` reports the entitlement. On
the web it stays hidden even for an entitled account, who can still browse
and play scenarios there. To test it on the web, open the site with
`?scenario-editor=1` (remembered; `?scenario-editor=0` turns it off). That
is a convenience, not a gate: the client is open source, so anyone can open
the editor in their own build. What they cannot do is create or publish on
the API.

The editor has no way to export a scenario to a file, only its terrain as a
heightmap PNG (see "Terrain"). It can import one: a
document in its stored form (a `scenario.json` built outside the editor)
becomes a new draft on the account, so importing needs the entitlement too.
Drafts and published versions go through the API, so the entitlement covers
every way of saving or sharing one.

### Untrusted bundles

A bundle is another player's upload that the client decodes and restores.
Clients cap its inflated size (as `SavedGamesApi` does for shared saves),
validate every section against its schema, and verify the hash. The cap is
21/16 bytes a tile for the map files plus 5 for the snapshot, about 166 MB on
a 25M-tile map; export refuses a bundle over it. Measured on exported maps, a
snapshot's tile lists take one byte a tile owned in one block and four with
every tile a random one of 400 nations'. Snapshot restore already validates
each record with zod; that path gets a hostile input review before scenarios
are shareable.

## Order of work

1. **Engine editor mode**: `Custom` map, editor commands
   including terrain, flush without a tick, `finalize`. Testable without any
   UI: build a document in a test, export, restore, tick. Terrain has its own
   test: replay a stock map's authored bytes onto a blank map and compare the
   result with that map's shipped files, both as one edit and as many
   overlapping strokes in shuffled order.
2. **Editor core**: document model, tools, PNG import, test play. Until the
   API exists, the draft is kept in browser storage: IndexedDB, as the
   stored form the API will take (`ScenarioDrafts`). localStorage is too
   small, as a 25M-tile document is about 33 MB of base64.
3. **Scenario start**: bundle loading, scenario block in the
   start info, singleplayer play.
4. **API**: storage, entitlement, publish, list. Then the editor's save and
   publish, the menu entry, and a scenario picker in the client.
5. **Multiplayer** (client and server): scenario lobbies and nation
   assignment.
6. **Maps**: spawn points and publishing as a map (bundle format 2), then
   `kinds` in the API, then custom maps in singleplayer, then in lobbies.

## Later

- **Steam Workshop** as an index, once multiplayer works. A Workshop item
  holds only a scenario id; subscribing makes the client fetch the bundle
  from the API as usual. What the item's latest version plays as decides
  where it shows: a map in the Custom maps tab, a scenario in the Solo
  scenario list.
- **Web purchase**: grants the same `scenario_editor` flare. The editor is
  already in every build.
- Units, team scenarios, triggers.

## Decided questions

1. **A browser for every player.** Web players see the scenario and map
   browser too, so they can see what the DLC gives before buying it.
   Playing one solo or hosting a lobby with one needs the entitlement, and
   the browser offers the DLC instead. Joining a friend's lobby stays free.
   Not built yet.
2. **Old scenarios on newer builds.** Accepted. Snapshots stay backwards
   compatible, so an old scenario restores and runs the current build's
   rules. Authors aren't asked to re-publish.
3. **Remixing.** A published version's document can be downloaded by other
   players. Opening it makes a new draft on their account, which needs the
   entitlement, as importing does. The new draft records the version it
   came from (`remixedFrom`), and the browser credits it ("Remixed from
   …") while that version is still published. Authors can't opt out in v1.
