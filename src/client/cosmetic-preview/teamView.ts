// The two teams that setTeamView shows, in the colours of the game's own theme.

import type { Colord } from "colord";
import { createThemeSettings } from "../render/gl/RenderSettings";
import type {
  PreviewTeams,
  TeamColors,
} from "../render/preview/CosmeticPreviewRenderer";
import { SettingsTheme } from "../theme/ThemeProvider";
import type { PreviewTeam } from "./api";
import { PREVIEW_TEAMS } from "./checks";

// The game's usual palette, whatever settings this browser has stored.
const theme = new SettingsTheme(createThemeSettings());

const rgb01 = (color: Colord): TeamColors["fill"] => {
  const { r, g, b } = color.toRgb();
  return [r / 255, g / 255, b / 255];
};

/**
 * In a match each player has a shade of the team's colour, picked by their id.
 * This is the first of those shades: the team's colour itself.
 */
function teamColors(team: PreviewTeam): TeamColors {
  const fill = theme.teamColor(team);
  return { fill: rgb01(fill), border: rgb01(theme.borderColor(fill)) };
}

/** `team` for the cosmetic's owner, and the next in the list for the neighbour. */
export function teamView(team: PreviewTeam): PreviewTeams {
  const next = (PREVIEW_TEAMS.indexOf(team) + 1) % PREVIEW_TEAMS.length;
  return {
    owner: teamColors(team),
    neighbour: teamColors(PREVIEW_TEAMS[next]),
  };
}
