# Crowd Control game pack

This folder mirrors the ZIP uploaded to the [Crowd Control developer portal](https://dev.crowdcontrol.live)
for the `x_OpenFront` pack. To publish a change, zip the folder's contents (not the folder itself,
and without this README) and upload it there; every update goes through Crowd Control's review.

- `menu.json`: the effect list. Effect IDs must match `src/client/crowdcontrol/CrowdControlEffects.ts`
  and the `crowd_control` intent in `packages/engine-api/src/Schemas.ts`; `tests/CrowdControlPack.test.ts`
  checks this.
- `assets/icons/`: one 256px PNG per effect, named in its `image` field. The icons reuse the game's
  own art from `resources/images` (CC BY-SA 4.0, attribution "OpenFront") on a badge coloured by category.
- `locales/`: translations of effect names and descriptions (optional, not added yet).

The game's name, platform, connector and Steam ID are set in the portal's form, not in `menu.json`.
