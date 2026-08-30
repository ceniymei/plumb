# @ceniy/plumb-spec

The contract: what a semantic model contains, what a report over it looks like,
and the rules that decide whether a report is allowed to run.

No I/O, no dependency beyond zod. Everything that fetches data, draws a page or
calls a language model depends on this; nothing here depends on any of them.

- `types/` — catalog, spec v0.1, report v0.2
- `validate/` — rules 4.1–4.5, applied identically to a single chart and to every
  block of a report
- `quality.ts` — what makes a *catalog* usable, and what to say when it is not
- `plan.ts` — the language-neutral query plan an adapter receives
- `adapter.ts` — the data source interface. Adapters compile their own queries
- `execute.ts` — runs a report: one plan per block, concurrent, identical plans shared
- `fixture/` — a worked catalog and in-memory adapter, small enough to read
