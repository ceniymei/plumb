# @ceniy/plumb-render

A specification and its rows in, HTML out.

Never reaches a data source, never calls a language model. Everything drawn is
built here from a validated spec, which is why generated content has no route to
becoming markup or code. Charts are compiled to Vega-Lite and rendered to SVG
server-side, so a page is self-contained and makes no network request.
