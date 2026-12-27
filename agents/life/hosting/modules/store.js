// ─── Shared State Store ───────────────────────────────────────────────────────
//
// Mutable singleton shared across all dashboard modules.
// Owned by app.js loadConfig() — only app.js writes here.
// All other modules import and READ this object.
//
// Pattern: mutate in place (store.brands = [...]) so all module references
// stay valid — ES module imports bind to the same object reference.

export const store = {
  brands: [],   // BrandDoc[]  — loaded from Firestore brands collection
  lists:  [],   // ClickUpListDoc[] — loaded from Firestore clickupLists collection
};
