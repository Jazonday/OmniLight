// État de l'interface, tel que reçu du hub (/api/events).

export const state = {
  lights: new Map(),
  order: [],
  loaded: false,
  connected: false,
  view: null,
  currentId: null,
  favorites: {white: [], colour: []},
  timezone: undefined, // fuseau du hub (heures des programmes)
  version: '',         // version de l'app (envoyée par le hub)
  editing: {white: false, colour: false},
  programs: [],
};
