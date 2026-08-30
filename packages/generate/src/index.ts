/**
 * Question in, candidate specification out.
 *
 * Everything here produces a *candidate*. Nothing in this package decides
 * whether a specification may run — that belongs to `@ceniy/plumb-spec`, and
 * keeping the two apart is what makes the guarantee testable independently of
 * whichever model is doing the generating.
 */
export * from "./client.js";
export * from "./prompt.js";
export * from "./generate.js";
export * from "./report-prompt.js";
export * from "./generate-report.js";
export * from "./wire-schema.js";
export * from "./report-schema.js";
export * from "./config.js";
export * from "./refine.js";
