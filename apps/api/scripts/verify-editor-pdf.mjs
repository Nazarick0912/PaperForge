import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { dirname } from "node:path";
import { ASSESSMENT_INTENT_HEADER, ASSESSMENT_INTENT_VALUE } from "@paperforge/shared";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createApp } from "../dist/app.js";
import { parseEnv } from "../dist/config/env.js";
import { migrate } from "../dist/infrastructure/database/migrations.js";
import { createRepositories } from "../dist/infrastructure/database/repositories.js";
import { openPrivateStorage } from "../dist/infrastructure/storage/index.js";
import { resolveRepoRoot } from "../dist/middleware/frontend.js";
import { browserPath } from "../dist/modules/editor/pdf.js";
import { sampleExam, sampleQuiz } from "../dist/modules/editor/samples.js";

const db = new DatabaseSync(":memory:");
try {
  migrate(db);
  const repository = createRepositories(db, () => false).assessments;
  const privateDir = dirname(openPrivateStorage(resolveRepoRoot()).databasePath);
  const env = parseEnv({ NODE_ENV: "test" });
  const app = createApp(env, { assessments: { repository, privateDir } });
  console.log(browserPath());
  for (const draft of [sampleExam(), sampleQuiz()]) {
    repository.create(draft);
    for (const view of ["questionPaper", "markingScheme"]) {
      const response = await app.request(
        "http://" + env.HOST + ":" + env.PORT + "/api/v1/assessments/" + draft.id + "/export/pdf",
        {
          method: "POST",
          headers: {
            Host: env.HOST + ":" + env.PORT,
            "Content-Type": "application/json",
            [ASSESSMENT_INTENT_HEADER]: ASSESSMENT_INTENT_VALUE,
          },
          body: JSON.stringify({ view }),
        },
      );
      assert.equal(response.status, 200);
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.toString("ascii", 0, 5), "%PDF-");
      const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: true });
      try {
        const pdf = await task.promise;
        let text = "";
        for (let i = 1; i <= pdf.numPages; i++) {
          const page = await pdf.getPage(i);
          const [, , width, height] = page.view;
          assert.ok(Math.abs(width - 595) < 1 && Math.abs(height - 842) < 1);
          text += (await page.getTextContent()).items.map((x) => x.str).join(" ");
        }
        assert.ok(text.includes(draft.title));
        assert.equal(
          text.includes(draft.kind === "exam" ? "Model answer" : "Zero squared"),
          view === "markingScheme",
        );
        assert.doesNotMatch(text, /Invalid LaTeX|undefined/);
        console.log(draft.kind, view, "%PDF-", bytes.length, "bytes", pdf.numPages, "A4 pages");
      } finally {
        await task.destroy();
      }
    }
  }
} finally {
  db.close();
}
