/**
 * A deliberately small TMDL reader.
 *
 * We only need names and descriptions — never expressions. TMDL is
 * indentation-structured, and descriptions are written as `/// ` comment lines
 * immediately above the declaration they document.
 */

export interface TmdlMeasure {
  name: string;
  table: string;
  description: string | null;
  formatString: string | null;
  isHidden: boolean;
  /** Survives a rename, which is what makes a saved spec durable. */
  lineageTag: string | null;
}

export interface TmdlColumn {
  name: string;
  table: string;
  description: string | null;
  dataType: string | null;
  isHidden: boolean;
  lineageTag: string | null;
  sortByColumn: string | null;
  /** TMDL `summarizeBy: none` marks a column that is not itself an aggregation. */
  summarizeBy: string | null;
}

export interface TmdlModel {
  tables: string[];
  measures: TmdlMeasure[];
  columns: TmdlColumn[];
}

/** TMDL quotes names containing spaces with single quotes; '' is an escaped quote. */
function unquoteName(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("'")) {
    // Walk past doubled quotes.
    let i = 1;
    let out = "";
    while (i < trimmed.length) {
      if (trimmed[i] === "'") {
        if (trimmed[i + 1] === "'") {
          out += "'";
          i += 2;
          continue;
        }
        break;
      }
      out += trimmed[i];
      i += 1;
    }
    return out;
  }
  if (end0(trimmed) >= 0) return trimmed.slice(0, end0(trimmed)).trim();
  return trimmed;
}

/** Position of the first token terminator for an unquoted name. */
function end0(s: string): number {
  const m = /[\s=]/.exec(s);
  return m ? m.index : -1;
}

function indentOf(line: string): number {
  const m = /^[\t ]*/.exec(line);
  const ws = m ? m[0] : "";
  // A tab counts as one level; TMDL written by Fabric uses tabs.
  return ws.replace(/ {4}/g, "\t").length;
}

export function parseTmdl(files: Array<{ path: string; content: string }>): TmdlModel {
  const model: TmdlModel = { tables: [], measures: [], columns: [] };

  for (const file of files) {
    const lines = file.content.split(/\r?\n/);
    let currentTable: string | null = null;
    let docBuffer: string[] = [];

    // Tracks the declaration whose child properties we are currently reading.
    let openMeasure: TmdlMeasure | null = null;
    let openColumn: TmdlColumn | null = null;
    let openIndent = -1;

    for (const line of lines) {
      const trimmed = line.trim();

      if (trimmed.startsWith("///")) {
        docBuffer.push(trimmed.slice(3).trim());
        continue;
      }
      if (trimmed === "" || trimmed.startsWith("//")) continue;

      const indent = indentOf(line);

      if (openIndent >= 0 && indent <= openIndent) {
        openMeasure = null;
        openColumn = null;
        openIndent = -1;
      }

      const tableMatch = /^table\s+(.+)$/.exec(trimmed);
      if (tableMatch && indent === 0) {
        currentTable = unquoteName(tableMatch[1]!);
        if (!model.tables.includes(currentTable)) model.tables.push(currentTable);
        docBuffer = [];
        continue;
      }

      const measureMatch = /^measure\s+(.+?)(?:\s*=.*)?$/.exec(trimmed);
      if (measureMatch && currentTable) {
        const m: TmdlMeasure = {
          name: unquoteName(measureMatch[1]!),
          table: currentTable,
          description: docBuffer.length ? docBuffer.join(" ") : null,
          formatString: null,
          isHidden: false,
          lineageTag: null,
        };
        model.measures.push(m);
        openMeasure = m;
        openColumn = null;
        openIndent = indent;
        docBuffer = [];
        continue;
      }

      const columnMatch = /^column\s+(.+?)(?:\s*=.*)?$/.exec(trimmed);
      if (columnMatch && currentTable) {
        const c: TmdlColumn = {
          name: unquoteName(columnMatch[1]!),
          table: currentTable,
          description: docBuffer.length ? docBuffer.join(" ") : null,
          dataType: null,
          isHidden: false,
          lineageTag: null,
          sortByColumn: null,
          summarizeBy: null,
        };
        model.columns.push(c);
        openColumn = c;
        openMeasure = null;
        openIndent = indent;
        docBuffer = [];
        continue;
      }

      docBuffer = [];

      const prop = /^([A-Za-z][A-Za-z0-9]*)\s*:\s*(.*)$/.exec(trimmed);
      if (prop) {
        const key = prop[1]!;
        const value = prop[2]!.trim();
        if (openMeasure) {
          if (key === "formatString") openMeasure.formatString = value;
          if (key === "description") openMeasure.description = value;
          if (key === "lineageTag") openMeasure.lineageTag = value;
        } else if (openColumn) {
          if (key === "lineageTag") openColumn.lineageTag = value;
          if (key === "dataType") openColumn.dataType = value;
          if (key === "sortByColumn") openColumn.sortByColumn = unquoteName(value);
          if (key === "summarizeBy") openColumn.summarizeBy = value;
          if (key === "description") openColumn.description = value;
        }
        continue;
      }

      if (trimmed === "isHidden") {
        if (openMeasure) openMeasure.isHidden = true;
        if (openColumn) openColumn.isHidden = true;
      }
    }
  }

  return model;
}
