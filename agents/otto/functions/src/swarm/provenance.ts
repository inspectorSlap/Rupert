// runMode → provenance mapping (C-12)
//
// Per holonograph.ai/guide/run-modes: `production` is the ONLY production-state
// run mode; `test`/`eval`/`replay`/`local_dev` are exploratory-state, and the
// lens's default query filters to production-state. The PROVENANCE enum value
// the lens classifies as production-state is `scheduled_production_eval` — NOT
// `manual_production_run`. This is VERIFIED against the live lens server
// (2026-10-07), not inferred by elimination:
//   GET /lens/events?provenance=production-state   → scheduled_production_eval events
//   GET /lens/events?provenance=exploratory-state  → manual_production_run events
// The names are counterintuitive: a *scheduled* eval is automated/representative
// → production-state (default-visible); a *manual* run is ad-hoc/human
// → exploratory-state (hidden from the default view).
//
// #77 (2026-10-07) guessed `manual_production_run` "by elimination" and INVERTED
// this: it stamped real production traffic as manual_production_run (exploratory),
// hiding every pm.*/life.* surface from the operator's default lens view, and handed the
// production-state slot to `eval`. #78 reverted that. DO NOT move `production` off
// `scheduled_production_eval` without re-running the two live queries above.
// Extracted to its own module so the mapping is unit-testable (CI locks it against
// a future re-inversion) without swarm-llm.ts's SDK side-effects.
export function provenanceForRunMode(runMode: string): string {
  switch (runMode) {
    case 'production': return 'scheduled_production_eval';  // production-state (default-visible)
    case 'eval':       return 'manual_production_run';      // exploratory-state
    case 'test':       return 'pre_deploy_gate';            // exploratory-state
    case 'local_dev':  return 'local_dev';                  // exploratory-state
    case 'replay':     return 'replay';                     // exploratory-state
    default:           return 'manual_production_run';      // exploratory-state (safe default)
  }
}
