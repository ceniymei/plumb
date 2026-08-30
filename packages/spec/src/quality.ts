import type {
  Catalog,
  CatalogDimension,
  CatalogMeasure,
  CatalogRelationship,
  CatalogSource,
} from "./types/catalog.js";

/**
 * What makes a catalog usable, and what to say when it is not.
 *
 * These checks belong to no particular warehouse. They encode the ways a
 * semantic model quietly fails to support reporting: no measures, so every
 * question is refused; no relationships, so every group silently shows the grand
 * total; a column that reads like a date and sorts alphabetically. None of them
 * produce an error anywhere, in any tool. That is exactly why they are written
 * down here rather than learned one incident at a time.
 */

/** Checklist 2.4 — record thin metadata now, because it resurfaces as Phase 6 failures. */
export function finish(input: {
  modelId: string;
  modelName: string;
  retrievedAs: Catalog["retrievedAs"];
  source: CatalogSource;
  measures: CatalogMeasure[];
  dimensions: CatalogDimension[];
  relationships?: CatalogRelationship[];
  relationshipsKnown?: boolean;
}): Catalog {
  const warnings: string[] = [];
  const relationships = input.relationships ?? [];
  const relationshipsKnown = input.relationshipsKnown ?? false;

  // A model with tables but no joins is the worst case this project exists to
  // prevent: grouping by a dimension has no filtering effect, so every group
  // shows the grand total. Nothing errors. The chart just lies.
  if (relationshipsKnown && relationships.length === 0) {
    const tables = new Set(input.dimensions.map((d) => d.table));
    if (tables.size > 1) {
      warnings.push(
        "The model has no relationships. Grouping by a dimension will not filter any measure, so every " +
          "group will show the same grand total - wrong numbers that look entirely plausible. Create the " +
          "relationships in the semantic model before trusting anything this produces.",
      );
    }
  }

  if (input.measures.length === 0) {
    warnings.push(
      "This model has no measures. Every question will be refused, because the spec may only reference measures that already exist. Add them to the semantic model before going further.",
    );
  }

  const undescribed = input.measures.filter((m) => !m.description || m.description.trim().length < 15);
  if (undescribed.length > 0) {
    warnings.push(
      `${undescribed.length}/${input.measures.length} measures have no useful description: ${undescribed
        .slice(0, 10)
        .map((m) => m.id)
        .join(", ")}${undescribed.length > 10 ? ", ..." : ""}. Spec quality depends almost entirely on this.`,
    );
  }

  if (!input.dimensions.some((d) => d.isTime)) {
    warnings.push("No time dimension was detected. Any 'over time' question will fail or be answered on the wrong axis.");
  }

  const dupes = input.measures.map((m) => m.id).filter((id, i, all) => all.indexOf(id) !== i);
  if (dupes.length > 0) {
    warnings.push(`Duplicate measure ids: ${[...new Set(dupes)].join(", ")}. Ids must be unique to be referenceable.`);
  }

  return {
    modelId: input.modelId,
    modelName: input.modelName,
    retrievedAt: new Date().toISOString(),
    source: input.source,
    retrievedAs: input.retrievedAs,
    measures: input.measures,
    dimensions: input.dimensions,
    relationships,
    relationshipsKnown,
    warnings,
  };
}

/**
 * A second pass, run once sample values exist.
 *
 * Orderability is inferred from a column's *name* — anything called OrderDate,
 * Month or Year is assumed to have a meaningful order. That inference is right
 * about intent and says nothing about whether the stored values actually sort.
 * "1/10/2016" sorts before "1/1/2017"; a line chart drawn on it is wrong in
 * exactly the way nobody notices, because the line still goes somewhere.
 *
 * So: a text column may only stay orderable if its values sort as text. In
 * practice that means year-first — "2024-03", "2024 Q1", "2024". Everything else
 * is marked unorderable, rule 4.3 then refuses the line chart, and the report
 * says why. Refusing to draw beats drawing the wrong shape.
 */
const SORTS_AS_TEXT = /^\d{4}([^\d]|$)/;

export function auditSampleValues(catalog: Catalog): Catalog {
  const warnings = [...catalog.warnings];

  const dimensions = catalog.dimensions.map((dim) => {
    if (dim.dataType !== "string" || !dim.orderable || dim.sampleValues.length === 0) return dim;
    // A column the model gives a sort-by column is orderable by construction:
    // the model has said how to sort it, and the compiler orders by that column
    // rather than by the text. "May" not sorting alphabetically is the whole
    // reason MonthNumber exists.
    if (dim.sortByColumn) return dim;
    if (dim.sampleValues.every((v) => SORTS_AS_TEXT.test(v) || /^-?\d+(\.\d+)?$/.test(v))) return dim;

    warnings.push(
      `${dim.id} reads like an ordered column but holds text that does not sort ` +
        `(e.g. "${dim.sampleValues[0]}"). It has been marked unorderable, so charts across it will be refused ` +
        `rather than drawn in the wrong order. Fix it in the model: give the column a date or numeric type, or ` +
        `add a date table with Year/Quarter/Month columns.`,
    );
    return { ...dim, orderable: false };
  });

  return { ...catalog, dimensions, warnings };
}
