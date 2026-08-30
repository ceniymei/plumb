/**
 * The render engine: a specification and its rows in, HTML out.
 *
 * It never reaches a data source and never calls a language model. Everything it
 * draws is built here from a validated spec, which is why generated content has
 * no route to becoming markup or code.
 */
export * from "./report.js";
export * from "./html.js";
export * from "./format.js";
export * from "./vega.js";
export * from "./shell.js";
