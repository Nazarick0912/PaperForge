import { expect, it } from "vitest";
import { pool } from "../exam/bank";
import { sourceFor } from "../sources/uploads";

it.each(["Maritime trade", "Community radio in Sabah", "Memory and migration"])(
  "uses the document rather than its section names in all exam variants for %s",
  (title) => {
    const source = sourceFor({ name: title + ".pdf", size: 100 }, "", "Reading");
    expect(source.subject).toBe("general");
    const candidates = pool(source);
    expect(candidates).toHaveLength(8);
    expect(new Set(candidates.map(({ section }) => section.id)).size).toBe(4);
    for (const { q } of candidates) {
      for (const form of [q, ...Object.values(q.variants)]) {
        expect(form.topic).toBe(title);
        expect(form.stem).toContain("“" + title + "”");
        expect([form.stem, ...form.parts.map((part) => part.stem)].join(" ")).not.toMatch(
          /[“"](?:Key terms|Evidence|Applications|Limitations)[”"]/,
        );
      }
    }
  },
);
