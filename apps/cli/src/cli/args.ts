export interface Args {
  flags: Set<string>;
  values: Map<string, string>;
  positional: string[];
}

export function parseArgs(argv = process.argv.slice(2)): Args {
  const flags = new Set<string>();
  const values = new Map<string, string>();
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const name = arg.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      values.set(name, next);
      i++;
    } else {
      flags.add(name);
    }
  }

  return { flags, values, positional };
}

const CSI = String.fromCharCode(27) + "[";
const wrap = (code: string) => (s: string) => `${CSI}${code}m${s}${CSI}0m`;

export const bold = wrap("1");
export const dim = wrap("2");
export const green = wrap("32");
export const red = wrap("31");
export const yellow = wrap("33");

export function heading(text: string): void {
  console.log("");
  console.log(bold(text));
  console.log(dim("-".repeat(Math.max(text.length, 44))));
}

/**
 * Most failures here are configuration, not bugs, and a stack trace buries the
 * one line that says what to fix. Set DEBUG=1 when you actually want the trace.
 */
export function fail(err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  console.error("");
  console.error(red(message));
  if (process.env["DEBUG"] && err instanceof Error && err.stack) {
    console.error(dim(err.stack));
  }
  process.exitCode = 1;
}
