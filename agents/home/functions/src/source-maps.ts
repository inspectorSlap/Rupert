// Source-mapped stack frames for every module (2026-11-09). The lens names each call's caller from a stack
// frame, and the seam map is keyed on `/workspace/src/<path>.ts:<line>`. Node applies source maps only to
// modules compiled after this is on, so it is index.ts's FIRST import. It used to sit in lens-call.ts: every
// module loaded before lens-call (Life's brain dispatcher, PR's index) reported its compiled `lib/*.js` frame,
// and its calls never joined their seams. test/source-maps.test.ts holds the rule.
process.setSourceMapsEnabled(true);
export {};
