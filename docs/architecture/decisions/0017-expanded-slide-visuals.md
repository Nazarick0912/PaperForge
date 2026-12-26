# ADR-0017. Charts, more diagram structures and callout slides

**Implemented, review pending.** Requested in [#102](https://github.com/Nazarick0912/PaperForge/issues/102). Review by the Module 4 owner is pending, as for [ADR-0015](0015-slide-visuals.md). This record extends ADR-0015. Its rules on private images, visible citations and the 12 pt minimum still apply. See the [shared format](../../contracts/slide-domain.md#31-slide-visuals).

## Decision

- **Charts.** `chart` is a new visual kind for a bar chart, a line chart or a smooth curve. It stores the source's numbers. There are no pie or scatter charts.
- **Diagrams.** `network`, `timeline` and `comparison` join `process`, `hierarchy` and `cycle`. A link can carry a short label, such as a weight. `directed: false` draws lines without arrows.
- **Callout.** This new layout gives one definition, theorem or finding the whole slide. It holds a `statement` and an optional `explanation`.
- **Visual slots.** Callout and two-column slides can hold one visual, like content slides. The planner suggests visuals only for content and callout slides, because two columns already compare. Title and section slides have none.

`chartLayout`, `diagramLayout` and `visualArea` place everything in points. The preview and the export read the same result.

## Evidence

Lecturers can enter any values. A generated or refined visual must pass these checks against the slide's cited passages.

- **Chart values.** One table, one source chart or the running text must state every value for exactly that category and series. Two different readings of one point reject the chart. Nothing is estimated, interpolated, rounded or converted.
- **Formulas.** In `P(beta | alpha) = 0.01` the value belongs to the outcome `beta` under the condition `alpha`. It never counts for `alpha`. This holds for prose and for equations stored as structured evidence. A formula inside a sum, a product or a negated statement supports nothing. Neither does a condition in a notation the check cannot read. A series that names a condition must match the formulas, and a probability never takes a unit other than `%`.
- **Matrices.** If a table marks no header cells, its first row can name the columns when it holds only labels. So can its last row, below a blank or empty-prefix corner. Single letters that start at an empty prefix such as `#` also stand for the word spelled so far. The series must name one row or column, and the chart title cannot name it instead. A measurement is never a label. A limit such as `<2` is never an exact value.
- **Units and precision.** The chart must show the unit that the source gives. A series that contains an estimate must be marked `approximate`. The legend then says so. All series on one axis share a unit. If a source table holds a value in another unit, its running text cannot support the value instead. A series the source calls unavailable is refused.
- **Names.** Category and series names use words from the passages. Axis labels may also use words from the approved outline. A chart title with other words is dropped, since the slide has its own title.
- **Links.** A network link needs a statement, a table row or a listing that connects those two labels, with the same weight and direction. Weights come from the clause that names the target. A link through something the diagram leaves out does not count. A timeline keeps each event on its own date, in date order, and any month, quarter or day in a label must match too. A comparison keeps each property on the side the source gives it. A link the source denies is refused in every structure except a comparison, which refuses denied properties.

Refine uses the same checks to turn text or a table into a chart and to change a diagram's structure.

## When a visual fails

The writer first corrects failed visuals in one request, as ADR-0015 describes. That request now also asks for an alternative, such as a table instead of a chart. PaperForge then tries plainer forms of the same draft:

- a chart that does not fit or breaks the chart rules becomes a table, after the same check of every value
- a timeline that does not fit becomes a process, and a comparison becomes a table
- a diagram whose links break the rules of its structure is tried as a process, a hierarchy or a network

A draft that fails a source check is never reshaped, because its facts are in doubt. Text without a visual remains the last resort. Funded Gemini still sends one request. Only the local forms apply there.

The speaker notes were written for the planned visual, so they are checked once the final visual is known. Sentences that need a missing visual, or a value that is no longer on the slide, are removed. If a corrected visual pairs its labels and values differently, the notes also lose every value, position, comparison or trend that it does not bear out. If a table replaces a chart, or a line chart replaces a bar chart, the notes name the new one. Links and code names such as `chart_id` are never rewritten. If nothing is left, the approved summary or the slide's points take their place. Refine does the same for a visual it replaces or removes, but keeps every other note and never writes new ones. The names of visuals are recognised in English. A visual that passes at once leaves its notes unchanged.

The server log records the slide number, the planned and used kinds, and a reason code for each rejected draft, including the first one when its correction is used. Refine writes a similar line without a slide number. Neither contains source text, and the studio never shows the codes.

## PowerPoint

- Charts are native, with an embedded workbook. Bar charts become clustered columns. Curves are smoothed lines. PowerPoint places its own axes, so spacing can differ slightly from the preview.
- Diagram labels are shapes joined by connectors. Link labels are text boxes above the lines. Everything stays editable.
- Callout slides have their own layout with placeholders. The file includes that layout only if the deck uses it.

## Compatibility

All new fields are optional and have no defaults. A saved deck keeps its JSON, its preview and its exported file. A test compares exports in all four themes with hashes recorded before this change. SQLite stores the deck as JSON, so there is no migration. Older strict readers reject decks that use the new kinds, so upgrade readers first.
