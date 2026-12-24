# ADR-0014. Code blocks in assessments

## Status

The project owner approved the shared format on 24 December 2026 for [issue #64](https://github.com/Nazarick0912/PaperForge/issues/64). Review by the other module owners is pending.

## Context

Students need to see line boundaries, indentation and punctuation in programs and markup. Paragraph layout and the inline backtick convention in ADR-0013 cannot express a literal block.

## Decision

Add `{ type: "codeBlock", text: string }` to assessment `PortableContent`. Store plain text without a language or formatting marks. Normalize CRLF and lone CR to LF on input. Keep all other whitespace, including tabs and blank first and last lines. Require nonblank content and limit each block to 8,192 UTF-16 code units after normalization. This leaves room for longer examples while bounding a single block well below the quiz generation budget of 256 KiB.

Display escaped text in monospace with four-column tab stops. Print wrapped lines with a hanging indent. Keep short blocks together and prefer at least two lines on each page of longer blocks. Treat backticks, markup and maths inside code literally.

## Consequences

Existing records need no migration. Opening a document never infers a code block from prose. Only explicit editor actions and new model output can create blocks. Models can delimit code with fenced lines in existing string fields. This leaves the Gemini exam pilot's wire schema and authorization checks intact.

The schema is exported separately for future reuse. Slide content still rejects code blocks pending [issue #59](https://github.com/Nazarick0912/PaperForge/issues/59). Inline-only blanks and exact answers retain their existing types.
