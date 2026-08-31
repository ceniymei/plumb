# plumb

A validated report specification over an existing semantic model, and a render
engine for it.

A language model turns a question into a **spec** — which measures, which
dimensions, which filters, which chart types, how they are arranged. Code, not
the model, decides whether that spec is allowed to run. A render engine turns the
spec and its rows into HTML.

The point is the middle step. Generating a chart from a sentence is not hard any
more; being able to state, and test, what the generated thing is *not permitted*
to do is where the work is.

![A conversation: a report built from a question, a change applied and listed as a diff, and a request declined because the measure does not exist](screenshots/conversation.png)

Three turns, in order. A question builds a five-view report. "Only Europe."
changes one filter — and the change is listed by **comparing the two
specifications**, not described by the model. Then "Add net profit to the detail
table." is **declined**: the model has `Total Sales` and `Total Cost`, and
subtracting them to invent a definition of profit is precisely what a spec has no
field to express. The previous report is still standing underneath.

Every screenshot here is a real run against a Power BI semantic model holding
Microsoft's AdventureWorks sample data — nothing is mocked up.

```bash
git clone https://github.com/ceniymei/plumb && cd plumb && npm install && npm test
```

Nothing is published to npm yet. To depend on it from another project, install
from git — `npm i github:ceniymei/plumb` — or work in the repository directly. The
packages are named `@ceniy/plumb-*` for when that changes.

```bash
npm run report -- --spec examples/report.json --out out/report.html
```

That runs entirely offline against a built-in fixture model. No credentials, no
network, no data source.

---

## What it will not do

**Only reference what exists.** A spec names measures and dimensions by id. It
has no field that can hold an expression, so a generated spec cannot define a
calculation — not in DAX, not in SQL, not as arithmetic hidden in a string.

**Refuse rather than approximate.** Asked for profit against a model that has
revenue and cost but no profit measure, the answer is a refusal with a reason
code, not a subtraction. A definition invented at query time is authoritative-
looking and unowned, which is worse than no answer.

**Validate the thing that will actually run.** Every rule is applied to the
merged shape a block executes with, filters inherited and all — not to a
lookalike. Each failure names the rule and the path that tripped it.

**Refuse to draw the misleading picture.** A line drawn across something with no
order — including the case where an orderable dimension is present but second, so
the chart would be drawn across the wrong one. A time axis whose values sort
alphabetically, a percentage sharing an axis with a currency, a thousand bars, a
donut of averages, a chart title naming a measure the chart does not read: all
rejected. None of these produce an error anywhere else. They render, and they
look finished.

**Say when there is nothing to say.** An empty result is explained, never drawn
as a blank chart. A truncated one says so before anyone reads a total off it.

---

## Layout

```
packages/spec       the contract: catalog, spec, validation rules   deps: zod
packages/render     spec + rows -> HTML                             deps: spec
packages/generate   question -> candidate spec (OpenAI / Azure)      deps: spec
packages/powerbi    catalog retrieval, DAX, query execution         deps: spec
apps/cli            the commands                                   deps: all
apps/server         conversation, and reports re-queried per view   deps: all
```

The dependency arrow only ever points at `spec`. `render` and `powerbi` cannot
see each other, and `spec` imports nothing but zod. That is not a convention —
it is the import graph, and breaking it fails the build.

`spec` also ships a fixture: a small star schema with simulated row-level
security, a ratio measure and a period comparison. It exists so the rules can be
tested without a data source, and as a reference for anyone writing an adapter.

---

## The spec

Two versions, both validated by the same rules.

**v0.1** is one question, one chart:

```json
{
  "specVersion": "0.1",
  "chart": "line",
  "measures": ["Total Sales"],
  "groupBy": ["Date.Month"],
  "filters": [{ "field": "Date.Year", "op": "eq", "value": 2025 }],
  "sourceQuestion": "Show me total sales by month for 2025"
}
```

**v0.2** is a page: a row of headline numbers, a breakdown, a ranking, a detail
table — blocks that share a filter context.

Inheritance is the design. Report-level `filters` apply to every block; a block's
own filters are added on top. A block can narrow the page's scope and can never
widen it, so the scope printed at the top stays true of everything below it.

A report may also declare one `parameter`: a dimension whose value the *reader*
chooses. It is a report filter with the value left open, so it inherits
identically. The page is built once per value and every variant is pre-rendered,
which makes switching instant and offline — a trade that only holds for small
domains, so a parameter needs a dimension whose values are **completely known**
(not sampled) and between 2 and 12 of them. A control listing four of two hundred
values does not look partial to a reader. It looks like the answer.

### Saving a spec

A spec names things; a model renames them. `bindSpec` stores a spec together
with the **stable id** of everything it references — Power BI's lineage tag, or
whatever identity another source supplies — and `rebind` resolves by that id
first when the spec is reopened, rewriting names to match the model as it now is.

It separates three outcomes rather than two: *renamed* (followed, and reported),
*weak* (the identity is gone but a name matched — possibly a different object,
so never accepted silently), and *broken* (the spec does not run). Following the
name instead of the identity is the failure worth avoiding: rename a measure,
create a new one under the old name, and a name-matched report changes meaning
while continuing to look correct.

A save that cannot promise durability says so at save time (`fullyBound: false`)
rather than failing obscurely months later.

---

## Catalog quality

Most of what goes wrong is the semantic model, not the question. `packages/spec`
carries the checks for it, because they belong to no particular warehouse:

| Finding | Why it matters |
|---|---|
| No measures | Every question is refused. Loading tables creates none |
| No relationships | Grouping does not filter. Every group shows the grand total, and nothing errors |
| Sampled values treated as complete | Valid filters get rejected, or a control claims a partial list is the whole set |
| Text dates like `1/24/2017` | Sorts `1/10/2016` before `1/1/2017`. The line still goes somewhere |
| Missing format strings | A margin of 0.411 renders as `0.41` rather than `41.1%` |

Not one of these raises an error in any tool. That is exactly why they are
written down.

---

## Using a real semantic model

`packages/powerbi` connects to a Power BI / Fabric semantic model, queried as the
signed-in user, so row-level security applies exactly as it does elsewhere.

```bash
cp .env.example .env      # DATA_MODE=live plus tenant, client, workspace, dataset
npm run verify:access     # prove the token, the ids and the permissions
npm run catalog           # build the catalog and report what the model is missing
npm run report -- "how is each product category performing"
```

Metadata comes from DAX `INFO.VIEW.*` through `executeQueries`, which needs only
`Dataset.Read.All` — the same scope as the data itself. The raw `INFO.*`
functions are rejected by that API; the `INFO.VIEW.*` family is not. Format
strings are the one thing that view does not expose, and are read from the model
definition when a Fabric-scoped token is available.

`npm run model pull | diff | push` edits the model as TMDL without the Fabric web
UI, and verifies afterwards that the running model really has what the definition
declares — a successful import is not the same thing.

---

## Serving reports live

A rendered file is a snapshot. `apps/server` serves a saved report by
**re-querying on every request**, so opening it tomorrow shows tomorrow's
numbers.

```bash
npm run serve
```

`/` asks for a report, `/saved` lists what has been kept, and every page links
to both. A saved report lives at `/report/<name>` and is re-queried each time it
is opened; `/report/<name>.json` is the specification behind it.

![A served report: the question it came from, a reader-chosen category, the filter that applies to every view, the identity the query ran as, and each view labelled with the measures and grouping behind it](screenshots/report.png)

The same report, served. Four things on that page are there on purpose: the
question it was generated from, the choice the reader is allowed to make, the
filter that applies to every view below, and **the identity the query actually
ran as** — because someone with different permissions will correctly see
different numbers for this same report. Each view states its own measures and
grouping, so a title is never the only account of what is being shown.

A saved report opens for editing: **Continue editing** puts it back in a
conversation, rebound against the model as it now is, and saving back to the same
name is an update rather than a collision. Saving was otherwise a one-way door —
the report could be read forever and never changed except by describing the whole
thing again.

Opening a report saved against a *different* semantic model is refused outright.
Its stable ids belong to the model that issued them, so rebinding elsewhere
reports every reference as lost, which names the symptom and hides the cause.
Names that happen to match across two models are not the same measures.

Saving takes a name, not an identifier — "2016 product performance" becomes
`2016-product-performance`, because inventing a slug is the program's job.
Saving over an existing report takes a second, deliberate click; there is no
undo, and a name collision is not consent.

Saving stores the spec together with the stable ids it was bound against, so the
server rebinds before it validates: a report saved in March is not a report about
the model in September. A rename is followed and announced in a banner; a
reference the model has lost returns 409 with an explanation, and the report is
not run at all. Showing numbers from a report whose definitions have moved is
worse than showing none.

Three properties worth keeping:

- **The parameter becomes links.** The server runs only the value that was asked
  for — six queries rather than twenty-four — and the page needs no JavaScript at
  all.
- **The footer states the model's last refresh, not the render time.** A live
  query still returns whatever the model last loaded; printing the render time
  next to the numbers implies a freshness nothing here promises. When the model
  will not say, the page says that instead.
- **Nothing is cached, and `Cache-Control: no-store, private` says so.** Row-level
  security makes every result specific to the viewer, so a shared cache is a data
  leak. A per-viewer cache would have to key on identity.

Throttling is a normal condition for a design that re-queries per view, not an
error: the adapter waits out a 429 (honouring `Retry-After`) and a view that is
still throttled says the model is busy while the rest of the page stands.

One identity for now — the token belongs to whoever started the process. Serving
several people means exchanging each viewer's session for a delegated token, and
that is deliberately not bolted on here: the entire security story rests on which
token ran the query.

### Asking, then changing your mind

`npm run serve` opens on a message box. Ask for a report; then change it —
"by month instead", "add margin", "only Europe", "drop the returns chart".

A refinement **edits the specification** rather than regenerating from the new
sentence. Regenerating would throw away every earlier decision and re-derive it
from a message that never mentioned most of them, and the reader would watch
their report change in ways they did not ask for.

Each turn lists what changed, **computed by comparing the two specifications**
rather than described by the model. A model narrating its own edits can be
confidently wrong about them in exactly the way a chart title can; a diff cannot.
Blocks are paired by what they show, not by position, so removing one block reads
as one change rather than a cascade of retitles.

That is also what makes an ambiguous first question workable. Generation may
guess; the reader sees precisely what was guessed and says the one sentence that
corrects it. A turn that fails validation leaves the previous report standing — a
rejected edit is not a reason to lose the report.

A form post and a full reload, so a message cannot arrive as anything but text.
One hand-written script rides along and does exactly one thing: say that a turn
is in progress, because ten seconds of a bare browser spinner is not something to
ship on principle. It disables the button and marks the text read-only — never `disabled`, because
a disabled control is not submitted and the form would post empty. It is
progressive — with scripting off, every form still submits and the page still
reloads with the answer. Served report pages carry no
script at all.

The invariant was never "no JavaScript". It is that nothing generated becomes
markup or code, and a spec has no field that could carry either.

---

## Commands

| | |
|---|---|
| `npm run report -- "<question>"` | question → report page |
| `npm run report -- --spec <file>` | render a hand-written spec |
| `npm run ask -- "<question>"` | question → single chart |
| `npm run catalog` | build the catalog, report model quality |
| `npm run eval` | score a question set against three gates |
| `npm run query -- '<DAX>'` | run one query against the model |
| `npm run model <pull\|diff\|push\|refresh>` | edit the semantic model as TMDL |
| `npm run report -- "..." --save <id>` | keep a report, to be served live |
| `npm run serve` | ask for a report, refine it, serve saved ones |
| `npm run verify:access` | prove access, and diagnose it when it fails |

Generation needs an API key — OpenAI or Azure OpenAI, picked from whichever is
present. Everything else runs without one.

---

## Evaluation

`npm run eval` runs a question set and scores three gates: whether different
identities see different data, whether unanswerable questions are refused, and
whether answerable ones produce a correct spec. Only accuracy is a percentage;
the other two are stop conditions.

The set is deliberately shaped: straightforward questions, ambiguous ones that
need a human read, and questions the model genuinely cannot answer. That last
group is the important one — it is the only way to find out whether the system
invents definitions under pressure.

Questions blocked by a gap in the *model* rather than the generator are parked
explicitly rather than deleted. A coverage gap nobody mentions reads as full
coverage.

---

## Notes

`npm audit` reports advisories against `vega` (expression-based XSS) and
`vitest`/`vite` (dev only). The Vega advisories require attacker-controlled Vega
expressions; the chart spec is built from an already-validated report spec, which
has no field capable of carrying one, and rendering happens server-side to SVG.
Re-check this if rendering ever moves to client-side embedding.

A page carries no external asset and makes no network request. A parameterised
report carries one small hand-written script that shows and hides pre-rendered
variants. The invariant is not "no JavaScript" — it is that nothing generated
becomes markup or code.

---

## License

Apache-2.0. See [LICENSE](LICENSE).
