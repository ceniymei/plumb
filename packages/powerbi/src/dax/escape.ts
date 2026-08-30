/**
 * DAX literal and identifier escaping.
 *
 * Identifiers only ever come from the catalog, so they are already allow-listed;
 * escaping them is defence in depth against odd names, not against injection.
 * Filter *values* are the one place user-influenced text reaches the query, and
 * they are always emitted as quoted literals.
 */

export function daxTable(name: string): string {
  return `'${name.replace(/'/g, "''")}'`;
}

export function daxColumn(table: string, column: string): string {
  return `${daxTable(table)}[${column.replace(/]/g, "]]")}]`;
}

export function daxMeasure(name: string): string {
  return `[${name.replace(/]/g, "]]")}]`;
}

/** A name used as a SUMMARIZECOLUMNS output column, e.g. "Total Sales". */
export function daxNameLiteral(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export function daxString(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

export function daxNumber(value: number): string {
  if (!Number.isFinite(value)) throw new Error(`Refusing to emit a non-finite number into DAX: ${value}`);
  return String(value);
}

export function daxBoolean(value: boolean): string {
  return value ? "TRUE()" : "FALSE()";
}

/** DAX date literals use the DATE(y, m, d) function rather than a quoted string. */
export function daxDate(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!m) throw new Error(`Not an ISO date: ${value}`);
  return `DATE(${Number(m[1])}, ${Number(m[2])}, ${Number(m[3])})`;
}
