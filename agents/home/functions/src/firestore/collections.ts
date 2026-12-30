// The collection registry. Every Firestore collection RupertHome touches is declared here, and every `.collection()`
// call takes one of these constants: a string literal is a lint error (eslint.config.mjs, DOOR 2). No client ever reads
// Firestore; the house gets what it needs from the house endpoint (entry/house.ts).
export const COL = {
  publications: 'publications',
  houseCredentials: 'houseCredentials',
  houseContact: 'houseContact',
  emitterState: 'emitterState',
  scheduledJobs: 'scheduledJobs',
  judge_jobs: 'judge_jobs',
  shoppingOrders: 'shoppingOrders',
  shoppingList: 'shoppingList',
  groceryFindings: 'groceryFindings',
  groceryPlans: 'groceryPlans',
  groceryDay: 'groceryDay',
  groceryShops: 'groceryShops',
  groceryChanges: 'groceryChanges',
  groceryFeed: 'groceryFeed',
  storeLooks: 'storeLooks',
  storeProducts: 'storeProducts',
  storeShelf: 'storeShelf',
  storeRuns: 'storeRuns',
  groceryCart: 'groceryCart',
  cartChanges: 'cartChanges',
  recipes: 'recipes',
} as const;
