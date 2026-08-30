import { describe, expect, it } from "vitest";
import { isValidId, loadReport, slugify } from "../src/store.js";

describe("naming a report", () => {
  it("turns what a person types into something a path will accept", () => {
    // The name that produced a stack trace: people write titles, not slugs.
    expect(slugify("2016 product performance")).toBe("2016-product-performance");
  });

  it("strips punctuation and collapses runs", () => {
    expect(slugify("  Q1 — sales / margin!!  ")).toBe("q1-sales-margin");
  });

  it("returns nothing usable rather than something wrong", () => {
    // The caller has to handle this; silently inventing a name would be worse.
    expect(slugify("中文名字")).toBe("");
    expect(slugify("///")).toBe("");
  });

  it("never produces an id the guard would reject", () => {
    for (const name of ["2016 product performance", "a", "Z-9", "  spaced  out  ", "trailing---"]) {
      const id = slugify(name);
      if (id) expect(isValidId(id)).toBe(true);
    }
  });

  it("stays within the length the guard allows", () => {
    expect(isValidId(slugify("x".repeat(200)))).toBe(true);
  });
});

describe("reading by id", () => {
  it("treats an id that could never be written as simply absent", () => {
    // A traversal attempt is a "not found", not a crash: same refusal, without
    // a stack trace where an answer belongs.
    expect(loadReport("../../etc/passwd")).toBeNull();
    expect(loadReport("")).toBeNull();
    expect(loadReport("has spaces")).toBeNull();
  });
});
