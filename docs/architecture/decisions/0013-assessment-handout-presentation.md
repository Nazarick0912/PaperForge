# ADR-0013. Assessment handout presentation

## Status

Approved by the project owner on 24 December 2026 for [issue #60](https://github.com/Nazarick0912/PaperForge/issues/60). Other module owners' review is pending.

## Context

Default exam and quiz PDFs omitted the course code stored in document metadata. Exam numbering restarted in each section. Existing assessments also contained backticks that authors and generators used to mark inline code.

## Decision

- Add optional `continuousNumbering` to the shared assessment presentation profile. New exams default to continuous numbering. Saved exams with the field omitted keep section-local numbering. Numbering is derived from question order, and question IDs stay stable.
- Allow `headerMeta.courseCode` to be `null`. An omitted value uses the document's course code, a string overrides it, and `null` records an explicit clear. The preview request accepts an optional document course code for unsaved drafts. PDF export reads the saved, owner-scoped document metadata.
- Render paired backticks with one shared display rule for assessment text. `PortableContent` keeps the original text and its existing schema. Multiline code blocks are tracked in [issue #64](https://github.com/Nazarick0912/PaperForge/issues/64).

## Consequences

Existing records need no migration. Older records could not distinguish an absent header code from an explicit clear. Their document course code now appears by default, and authors can clear it in Paper format.
