# Modding

Status: design, 2026-12-29. Nothing here is built yet. Names and shapes in
the examples are sketches; the PR that builds each part settles them.

## What it is

A mod changes the rules of a game. It can be:

- **Data only**: JSON that adds units or changes existing ones.
- **Scripted**: data plus JavaScript, for behaviour the game doesn't have.

Mods range from one changed number to a total overhaul, such as a roguelike
mode.

## Scope of the first version

In:

- Singleplayer, on web and Steam.
- Mods loaded from local files.
- Adding, changing and removing units.
- Custom components, traits, resources, orders and UI panels.

Out, for now:

- Multiplayer. The design stays deterministic so private lobbies can follow.
- Public and ranked games.
- Finding and sharing mods in the client (see "Order of work").
- The mobile apps.

## The dividing line

**The engine provides general abilities. Mods provide the concepts.**

We never plan to add planes to the main game, but a modder must be able to.
So the engine has no idea what a plane is. It can move a unit in a straight
line, link one unit to another and find targets by trait, and a mod builds a
plane out of those.

An ability goes in the engine only if core units use it, or several unrelated
mods would. It gets a general name.

Core units are built from the same definitions, components and hooks. If a
core unit needs something mods can't reach, that is a gap to fix.

Mods can't override engine code. That is the main limit compared with games
like RimWorld, where mods patch the game's own functions. In return, an engine
refactor doesn't break every mod.

## What a mod looks like

```
naval-air/
  mod.json          manifest
  data/*.json       definitions and patches
  scripts/main.js   optional
  sprites/*.png
  lang/en.json
```

```json
{
  "id": "naval-air",
  "name": "Naval Air",
  "version": "1.2.0",
  "apiVersion": 1,
  "dependencies": { "aircraft-lib": "^2.0.0" },
  "loadAfter": ["bigger-ships"],
  "incompatibleWith": ["other-carriers"]
}
```

Everything a mod defines is named `<mod id>:<name>`, such as
`naval-air:carrier`. Core things keep the names they have today, without a
prefix (`Warship`). Those strings are stored in game records, snapshots and
scenarios, so renaming them would mean migrating all of those.

## Loading

This happens once, before the first tick:

1. **Order** the mods by dependency, then `loadAfter`, then id. The player can
   reorder mods within those rules, and a save records the order used.
2. **Register.** Run each script's top level. It can define traits,
   components, resources, orders and event handlers. There is no game yet.
3. **Collect** the definitions: core first, then each mod.
4. **Patch**, in mod order.
5. **Validate** everything against its schema, including references.
6. **Freeze.** No definition changes after this.

A mod with an error is turned off whole, along with any mod that depends on it,
and loading starts again without them. The player is told which mod, file and
field failed, and chooses whether to start without it. A game never runs with
half a mod.

Factorio separates its data and control stages the same way
([data lifecycle](https://lua-api.factorio.com/latest/auxiliary/data-lifecycle.html)).

## Definitions

```json
{
  "type": "unit",
  "id": "my-mod:neutron-bomb",
  "extends": "Atom Bomb",
  "cost": { "gold": { "base": 2000000 } },
  "components": {
    "blast": { "inner": 20, "outer": 24 }
  },
  "sprite": "neutron.png"
}
```

- `extends` copies another definition and changes the fields given. An
  `abstract` definition exists only to be extended.
- Costs are data: a base, an optional linear or doubling increase per unit
  owned, a cap, and the types counted together (ports and factories share a
  count today).
- Fixed fields cover what every unit has: cost, health, build time, whether
  it can be upgraded, placement, sprite, name, build menu position and nation
  hints.

### Patches

A patch changes part of someone else's definition:

```json
{
  "type": "patch",
  "target": "SAM Launcher",
  "ops": [
    {
      "op": "add",
      "path": "components.interceptor.targets",
      "value": "naval-air:plane"
    },
    { "op": "multiply", "path": "cost.gold.base", "value": 0.5 }
  ]
}
```

Operations are `set`, `multiply`, `add` and `remove`. Two mods can then change
different parts of one unit. Two `set`s on the same path still conflict; the
later one wins and the loader reports it.

`disable` removes a unit from the game. It does what `disabledUnits` in
`GameConfig` does now, which nations already understand.

## Traits

A trait is a label on a unit. Rules ask about traits instead of listing types:
a SAM shoots what is `interceptable`, not
`[AtomBomb, HydrogenBomb, MIRVWarhead]`.

A mod can define its own traits and give core traits to its own units.

When definitions freeze, each trait becomes a fixed list of types, in
registry order. `UnitGrid` already searches by type list, so traits add no
cost per tick.

## Components

A component is a piece of behaviour with settings. A unit is a set of them.
Core components are native TypeScript and replace code that is tied to one
unit type today:

| Component     | Does                                       | Today                                       |
| ------------- | ------------------------------------------ | ------------------------------------------- |
| `troopCap`    | Raises the owner's max troops              | `Config.troopCap` counts cities             |
| `income`      | Pays a resource over time                  | New                                         |
| `launcher`    | Launches units, with tubes and a reload    | `PlayerImpl.nukeSpawn` looks for silos      |
| `ballistic`   | Flies an arc to a tile                     | `NukeExecution`                             |
| `blast`       | Damages an area                            | `Config.nukeMagnitudes`                     |
| `interceptor` | Shoots down units with given traits        | `SAMLauncherExecution`                      |
| `defenceAura` | Makes nearby land harder to take           | `AttackExecution` looks for defense posts   |
| `shipyard`    | Builds, docks and repairs ships            | `WarshipExecution` looks for ports          |
| `patrol`      | Holds an area and fights by trait          | `WarshipExecution`                          |
| `railStation` | Joins the rail network                     | `RailNetworkImpl`, `TrainStation`           |
| `landHeld`    | Captured with its tile, deleted if unowned | `PlayerExecution.tick`, for every structure |

This list is a first cut. The test mods below decide what it needs before the
first components ship.

`landHeld` shows why hard-coded rules become components: a building that
stands on water simply leaves it out.

### Managers

A component on a unit is only data: its settings and its state. The behaviour
lives in one manager per component type, which handles every unit that has it.

Today each building has its own execution, so each SAM searches for nukes and
works out intercepts by itself, and marks its target so that the next SAM skips
it. An `interceptor` manager sees every launcher and every incoming unit at
once, so it can share that work and assign targets in one place.

- **Idle units cost nothing.** A manager runs on events, on a timer or every
  tick, whichever its component needs. City and factory executions still run
  every tick today, only to check that the building exists.
- **Managers never name a unit type.** The `interceptor` manager reads range,
  reload and target traits from the definition, so a mod's launcher or bomb
  works with it.
- **Managers run in a fixed order**, and each goes through its units in a fixed
  order. Both can change the result of a game.
- **State that outlives a tick is saved**, on the unit or in the manager's own
  snapshot record. Caches are rebuilt.

Executions stay for one-off actions, such as an attack or a player's order.

### Custom components

A script can define its own:

```js
defineTrait("plane");

defineComponent("hangar", {
  config: { capacity: int(), rebuildTicks: int(), launches: unitType() },
  state: { ready: int({ synced: true }) },

  onCreated(unit) {
    unit.state.ready = unit.config.capacity;
    unit.every(unit.config.rebuildTicks, "rebuild");
  },
  rebuild(unit) {
    if (unit.state.ready < unit.config.capacity) unit.state.ready++;
  },
  onOrder(unit, order) {
    if (unit.state.ready === 0) return;
    unit.state.ready--;
    const plane = unit.spawn(unit.config.launches, { linkedTo: unit });
    plane.moveTo(order.tile, { by: "air", then: "strike" });
  },
});
```

These handlers get one unit at a time, which is simplest. A component whose
units work together can use a group handler instead, and act as their manager:

```js
defineComponent("radar", {
  config: { range: int() },
  every: 10,
  onInterval(units) {
    // Runs once every 10 ticks, with every unit that has a radar.
  },
});
```

The state is declared, so the engine can save it, include it in the state hash
and send `synced` fields to the client. A definition in any mod can then use
`naval-air:hangar`, so libraries of shared components are possible.

## What scripts can do

| Ability   | Notes                                                                    |
| --------- | ------------------------------------------------------------------------ |
| Move      | To a tile or a unit, by land, water or air, at a speed. Event on arrival |
| Link      | One unit to another. Event when either is destroyed or captured          |
| Target    | Find units by trait, range and relation. Attack with a given damage      |
| Spawn     | Create, remove, damage, upgrade and transfer units                       |
| Players   | Read and change troops, resources, relations and territory               |
| Map       | Read terrain, ownership and distance. Place and find markers             |
| State     | Declared fields on units, players and the game                           |
| Timers    | Run a handler after some ticks, or every so often                        |
| Modifiers | Change a named stat for a player, unit or type                           |

The engine does the work each tick: it moves the plane, and the script hears
about it when the plane arrives.

Scripts get ids and plain data, never engine objects. The engine can then
change how it stores things, and the script language could be replaced.

## Hooks

1. **Events** run after something happens: unit built, tile conquered,
   alliance formed, player eliminated, tick interval passed.
2. **Checks** run before it, and can refuse it or change its values: may this
   be built here, how much damage lands, does this attack start.
3. **Modifiers** add to or multiply a named stat. The engine applies them, so
   a script runs only when a modifier changes.
4. **Replaceable systems.** A mod can take over a whole system: win conditions,
   spawning, income, conquest rewards, nation behaviour.
5. **Formulas as data.** Combat, troop growth and costs can be given as an
   expression, compiled when the game loads:

   ```json
   {
     "type": "formula",
     "target": "troopIncreaseRate",
     "value": "10 + pow(troops, 0.73) / 4"
   }
   ```

   These run far too often for a script; attack resolution runs for every tile
   of every attack. Expressions use `DetMath`.

Handlers run in mod order, then in the order they were registered.

There is no hook per tile or per unit per tick. A component's group handler
runs once for all of its units.

### When mods clash

Two mods that touch the same thing never stop a game from starting.

- **Add instead of replace, where the system allows it.** Win conditions,
  income sources and conquest rewards are lists. A mod adds or removes entries,
  so two mods can each bring their own.
- **Otherwise the later mod wins.** This covers a replaced system, a replaced
  formula and two `set`s on the same path. Everything else in the earlier mod
  still runs.
- **A replacement can call the one before it.** It gets `previous()`, which runs
  the earlier mod's version, or the core one. A mod that only adjusts a result
  should use it, so both mods take effect.
- **The player sees it before starting**: "Spawning: Island Start, replacing
  Random Capitals". Moving a mod in the list changes which one wins.
- **`incompatibleWith` is a warning.** The player can still start the game.

A script can ask whether its replacement is the active one, and adapt.

## Resources, orders and UI

**Resources.** Gold becomes the first entry in a resource registry. A mod can
add others, with a starting amount, an icon, and rules for donation and
conquest. Costs and `income` accept any of them.

**Orders.** One generic intent carries every mod action:

```ts
{ type: "mod_action", mod: "naval-air", action: "launch", unitIds: [812], tile: 40211 }
```

Orders go through the turn queue like any other intent, so saves and replays
work. The script validates them: an intent is untrusted.

**Panels.** A script describes a panel as data: text, icons, buttons, lists and
progress bars. The client draws it with the game's own components, and a click
sends a `mod_action`. Mods never supply HTML or CSS, and all their text is
escaped. Text comes from the mod's `lang/` files.

## Rendering

- The unit and structure atlases are built at load from the core sprites plus
  the mods'. Today the column count is compiled into the shaders, train
  cosmetics apply to every column after the train engine, and structure shapes
  fall back to the silo's triangle. Those become per-type data.
- A definition picks from existing effects: trails, explosions, lights, range
  circles, health bars.
- The client reads blast radii, ranges and type sets from the registry. It has
  its own copies now, and one is already wrong: the tutorial's atom bomb is
  drawn with its normal radius.
- Custom shaders are out of scope.

## Nations

Nations keep their hand-written strategy for core units. For anything else
they read hints from the definition: its role, how many to build per city, and
where to put it. Without hints, a nation ignores the unit.

A mod can also replace nation behaviour through a hook.

## Running scripts safely

Scripts run in QuickJS compiled to WebAssembly, inside the engine's worker.
It is downloaded only for a game with a scripted mod.

**No access.** A script has only the modding API: no network, page, storage or
account.

**Deterministic.** The same mods, seed and turns give the same game:

- `Date` is removed, and `Math.random` draws from the game's seeded PRNG.
- `Math.sin`, `Math.pow` and the rest come from the WebAssembly build, so they
  match on every machine. They don't match the browser's own, so a script must
  never run outside QuickJS.

**Limited.** Each handler has an instruction budget, not a time limit, so it
stops at the same point everywhere. Each mod has a memory cap. Both matter: one
long built-in call can run without checking the budget, and the memory cap is
what stops it.

**Errors.** A handler that throws or runs out of budget may have applied only
half of its changes, so the game stops there. The player sees which mod failed
and can go back to their last save.

### Cost

Measured with `quickjs-emscripten` 0.32 in Node on an M4 Max. Not yet measured
in a browser or on a slower machine.

| Work                                | Time    |
| ----------------------------------- | ------- |
| 1,000 units, four engine calls each | 3.9 ms  |
| 5,000 units, four engine calls each | 19.6 ms |
| One engine call from a script       | ~1.2 µs |
| One call into a script              | ~0.3 µs |
| Download, gzipped                   | ~230 KB |

A tick is 100 ms, and the engine already uses a large part of it on the
biggest maps. That is why the API is built on events.

### Why not Luau

Luau is a good fit too: made for sandboxing, and about twice as fast at
arithmetic (36 ms against 69 ms for a loop of a million steps). It was no
faster at building objects or calling the engine, which is most of what a mod
does. The WebAssembly build tested was 835 KB gzipped, and checking its budget
from JavaScript slowed the loop from 37 to 970 ms, so we would have to maintain
our own. JavaScript also lets modders write TypeScript against types generated
from the engine.

## Saves, records and rewards

- A save lists each mod's id, version and content hash. It loads only with the
  same ones.
- Script state is saved through the declared fields. Script variables are not
  saved, and a test mode saves and restores after every event to catch mods
  that rely on them.
- Modded games are not archived. `LocalServer` already skips games resumed
  from a save for the same reason: archiving is what awards XP and
  achievements. When mods can be shared, records can name their versions, and
  the API must then refuse rewards itself.

## Game updates

- `apiVersion` is a whole number. It goes up only when a mod could break.
- Definition formats are versioned and migrated, as snapshots are
  (`packages/engine/src/snapshot/README.md`), so data mods should survive most
  updates.
- A script made for an older `apiVersion` runs while we still support it.
  After that the mod is disabled, with the reason shown.
- Balance changes to core units aren't breaking changes.

## Example mods

These decide whether the design works.

**Change a unit.** One patch, no script.

**Add a bomb.** One definition extending the atom bomb and a sprite. It is
built from a silo, shot down by SAMs, drawn, listed in the build menu and
counted, with no engine change. Today that takes edits in more than 30 places.

**A roguelike.** A script that:

- keeps the run's cards in game state;
- offers three cards every few minutes in a panel, picked with the seeded PRNG;
- applies the choice as modifiers, or enables a unit;
- removes the core win condition and adds a series of goals.

**Planes, and oil.** These are not planned for the main game, which is what
makes them good tests: they show whether a modder can build something we never
planned for. They pass only if no engine code mentions planes or oil.

- _Planes_: a carrier with a custom `hangar`, planes with a custom `plane`
  trait moving by air, and a patch so SAMs can target them.
- _Oil_: a custom resource, fields placed as map markers from the game's seed,
  and an offshore rig that stands on water, pays oil and is taken by warships.

Planes and oil live in `tests/` as fixtures and never ship. The bomb and the
roguelike are the public examples.

## Order of work

Each step is its own PR or set of PRs.

1. **Registry.** Core units become definitions for static data: cost, health,
   build time, upgrades. `UnitType` stays as named constants, but the type
   becomes an open string.
2. **Component spike.** Build planes and oil on a throwaway branch, to settle
   the component and ability lists, and how managers work, before anything
   depends on them.
3. **Traits and components.** Core units move across, one component and its
   manager at a time.
4. **Client.** Build menu, atlases, previews, stats and nation hints read the
   registry.
5. **Data mods.** The loader, patches and local files. First release.
6. **Scripts.** QuickJS, custom components, hooks, resources, orders and
   panels, proven by the roguelike and the two fixtures.
7. **Sharing.** Publishing, browsing, reporting and takedown, reusing the
   scenario system (`docs/ScenarioEditor.md`): the API holds immutable
   versions, and a Steam Workshop item holds only an id.

Refactors may change simulation results, but only on purpose: a PR says what
changes and why. For a PR meant to change nothing,
`scripts/split-packages/tick-trace.ts` compares every tick before and after.

Land step 3 just before a release cut. Backports to the older release branch
will conflict on the files it touches.

## Limits to know about

- `packA` in `PackedUnitUpdates.ts` stores the unit type in 5 bits, and 16 of the 31 values are
  used. Three more bits are free in the same field, which gives 255.
- `UnitGrid` returns results in type list order, and some callers break ties by
  it. Reordering a trait's types can change a game.
- `ExecutionRegistry` is a fixed list of classes. Custom components need one
  generic entry whose record names the component and holds its state.
- Moving a component from executions to a manager changes the order things
  happen in a tick, so it can change results even when the rules are the same.
- `disabledUnits` and the build intents use `z.enum(UnitType)`. Singleplayer
  can validate against the registry; multiplayer will need a type table in the
  start info.

## Open questions

1. How large should the instruction budget and memory cap be? Needs numbers
   from low-end machines.
2. What licence do shared mods carry?
3. Which systems can mods change in the first scripted release? The examples
   only need win conditions.
