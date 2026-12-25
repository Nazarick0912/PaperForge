# ADR-0015. One teaching visual beside the slide text

**Implemented.** The project owner approved the shared format change on 24 December 2026 for [#59](https://github.com/Nazarick0912/PaperForge/issues/59). Review by the other module owners is pending. See the [shared format](../../contracts/slide-domain.md#31-slide-visuals).

## Decision

Only `titleAndContent` has an optional `visual`. One slot leaves room for the explanation and a visible citation in both preview and PowerPoint. The body stays text-only. An outline row can suggest a figure or describe another visual. The lecturer can replace or remove the suggestion before generation. Removing it keeps the slide text-only. A wording change keeps the visual and its citations. A replaced figure takes the citation it added with it, unless the new content relies on that passage. Only a refinement that names a visual, such as "turn this into a table", replaces it, and it passes the same source checks as a generated visual.

- A figure uses a stored ingestion image, its asset ID, a segment citation with the document ID, and alt text. No generated images, URLs, or bytes enter deck JSON. Export embeds a copy, so the lecturer must check what the image reveals and whether they can share it.
- Plain-text tables have two to five columns and one to eight body rows. Cells allow 80 characters. Cells may be empty if at least one header contains text. Export native PowerPoint tables. Diagrams allow up to eight labels of 40 characters each. PaperForge draws processes, hierarchies, and cycles as editable shapes and connectors.
- Code uses the literal [shared code block](0014-assessment-code-blocks.md). Keep up to 1,800 UTF-16 units that fit on one page at 12 pt. Use Consolas, four-column tab stops and a hanging indent for soft wraps. Keep typed whitespace in the editable PowerPoint text.
- Maths uses one portable LaTeX display block. Export it as an editable Office equation.

Place the visual beside or below its text. If it cannot fit legibly, move it whole to a continuation page with its citation. Never split, clip, or shrink it below 12 pt. Limit generated tables to 1,100 characters across the header and body. Measure the actual rows because the widest cells determine their height. If it still cannot fit, ask the lecturer to shorten it before export.

## Evidence and private images

Lecturers can write their own tables, diagrams, code and maths without citations. Figures always need a citation. Generation requires cited segments for every visual. Use the slide's cited segments from the [issued passages](0012-source-understanding.md). Show their source and location beside the visual in both outputs. Ground table cells, diagram labels and links, and source code in those passages. Run `measurementSupport` on headers, cells, and labels against the cited evidence, including plain text. Reject unsupported values. Keep signs, precision, units, and approximation marks.

Exclude flagged images, copies with the same stored checksum, and derivatives from selection, save, display and export. A general omission warning applies only to the affected page. A handwriting or privacy warning also excludes copies and derivatives of that page’s images. The figure citation must occur in the slide references. The editor records whether adding the figure introduced that reference so removal preserves text citations. Moving, duplicating, deleting or restoring a slide updates section and deck references in the same edit. This keeps the existing save transaction and source deletion guard effective. At save, check the signed-in owner's deck and sources under the write lock. Require the cited segment to identify the asset in the immutable snapshot. Use `createVerifiedSourceVisualReader` for private PNG or JPEG bytes. Repeat the ownership, association, and integrity checks for display and export. Treat another account's records as missing.

Saved references block normal source deletion. A stale draft or missing file must never overwrite a good deck. Return the existing save conflict (409). Let the owner open the deck with the alt text and an unavailable notice. Block export (422) and name the affected slide. Offer replacement or removal and clear obsolete references at every level. Never substitute a different image.

The planner sees numbered candidates drawn from the selected evidence. The writer explains the chosen visual in the same response as the text. If validation or layout fails and the batch has a retry left, request only the failed visuals. Keep the original text and citations. Funded Gemini never retries automatically. If the visual still fails, keep the text and tell the lecturer which slides lost a visual.

## Equation conversion

A bounded converter is practical. Use the editor's KaTeX limits (`trust: false`, `throwOnError: true`, `maxExpand: 500`, `maxSize: 10`) with MathML output. Parse with the installed `@xmldom/xmldom`. Read the presentation tree under `semantics`, excluding the TeX annotation. Map rows, identifiers, numbers, operators, plain text, fractions, roots, and subscript and superscript combinations to OMML. Insert the equation in the existing JSZip packaging step.

Preflight before download and repeat on export. Reject invalid input, empty output, unsupported attributes or nodes, matrices, accents, limits, and excessive depth or size. Identify the slide and unsupported construct and require an edit or removal. Never flatten or omit a formula. PowerPoint 16 opened the test export and retained a native equation after editing and reopening.

## Compatibility

Absent fields add no defaults. Old decks, outlines, and drafts keep the same JSON and presentation path. SQLite already stores the JSON. Older strict readers reject documents with either new field. Upgrade readers before writing visuals.
