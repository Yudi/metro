/** Maximum replacement trips requested from MOTIS for each transit leg. */
export const MAX_MOTIS_LEG_ALTERNATIVES = 24;
/** Default time limit for walking before and after transit. */
export const MAX_MOTIS_PRE_POST_TRANSIT_SECONDS = 900;
/** Access limit for the additional low-walking candidate search. */
export const LOW_WALK_DISCOVERY_SECONDS = 300;
/** Timetable window used to discover later departures as backup choices. */
export const BACKUP_DISCOVERY_WINDOW_SECONDS = 1_800;
export type MotisPrePostTransitSeconds =
  | typeof MAX_MOTIS_PRE_POST_TRANSIT_SECONDS
  | typeof LOW_WALK_DISCOVERY_SECONDS;
export const BUS_ALTERNATIVES_INCOMPLETE_WARNING =
  'As opções de ônibus podem não incluir todas as linhas deste trecho.';
