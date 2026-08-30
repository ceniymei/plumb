/**
 * The contract.
 *
 * A catalog of what a semantic model contains, a specification of a report over
 * it, and the rules that decide whether a specification is allowed to run.
 *
 * This package deliberately has no I/O and no dependency beyond zod. Everything
 * that talks to a data source, renders a page, or calls a language model depends
 * on this; nothing here depends on any of them. That is the whole architecture,
 * and keeping the dependency arrow pointing this way is what makes the renderer
 * and the data adapter replaceable rather than merely described as replaceable.
 */

export * from "./types/catalog.js";
export * from "./types/spec.js";
export * from "./types/report.js";
export * from "./validate/validate.js";
export * from "./validate/validate-report.js";
export * from "./plan.js";
export * from "./adapter.js";
export * from "./store.js";
export * from "./result.js";
export * from "./execute.js";
export * from "./quality.js";
export * from "./quality.js";
export * from "./binding.js";
export * from "./diff.js";
