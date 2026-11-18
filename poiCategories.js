// poiCategories.js — the eight POI categories, as their own module.
//
// Extracted from state.js in v7. `state.js` is the hub that imports stateful things;
// pure modules (demandProfiles, operatingModel) need the category list but must not
// import the hub, because state.js imports them for its defaults and that would form a
// cycle. This project has already paid for an import cycle once (a deadlocked start
// with every module downloaded and nothing running), so the rule is: a pure module
// never imports state.js.
//
// state.js re-exports this, so every existing `import { POI_CATEGORIES } from
// './state.js'` keeps working unchanged. Add or remove a category HERE only — the
// order is meaningful (it indexes the 8-wide POI and attraction grids).

export const POI_CATEGORIES = ['office', 'retail', 'factory', 'health', 'edu', 'park', 'culture', 'transport'];
