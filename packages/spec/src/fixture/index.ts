/**
 * A worked example of a catalog and an adapter.
 *
 * It exists so the rules can be tested without a data source, and so anyone
 * writing a new adapter has a reference implementation that is small enough to
 * read in one sitting. The numbers are invented; the mechanics — row-level
 * security applied before aggregation, a ratio measure, a period comparison —
 * are not.
 */
export * from "./model.js";
export * from "./adapter.js";
