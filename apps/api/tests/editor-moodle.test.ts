import { DOMParser } from "@xmldom/xmldom";
import { expect, it } from "vitest";
import { moodleWarnings, moodleXml } from "../src/modules/editor/moodle.js";
import { sampleQuiz } from "../src/modules/editor/samples.js";

it("round trips literal code through Moodle XML and escaped question and grader HTML", () => {
  const quiz = sampleQuiz();
  const short = quiz.questions[3]!;
  if (short.kind !== "shortAnswer") throw new Error("Expected short answer");
  const text = "\n\t<script title=\"&\">alert('x')</script>\n\n]]> `$x$`  \n";
  const content = { blocks: [{ type: "codeBlock" as const, text }] };
  short.prompt = content;
  short.answer = { mode: "modelAnswer", modelAnswer: content, guidance: content };
  short.explanation = content;
  quiz.questions = [short];
  expect(moodleWarnings(quiz)).toContainEqual({
    questionId: short.id,
    blocking: false,
    message: expect.stringContaining("manually graded essay"),
  });
  const parser = new DOMParser();
  const xml = parser.parseFromString(moodleXml(quiz), "application/xml");
  expect(xml.getElementsByTagName("question").item(0)!.getAttribute("type")).toBe("essay");
  for (const tag of ["questiontext", "graderinfo", "generalfeedback"]) {
    const html = xml.getElementsByTagName(tag).item(0)!.textContent!;
    const fragment = parser.parseFromString("<div>" + html + "</div>", "application/xml");
    expect(fragment.getElementsByTagName("script").length).toBe(0);
    const codes = Array.from(fragment.getElementsByTagName("code"));
    expect(codes.map((node) => node.textContent)).toEqual(
      tag === "graderinfo" ? [text, text] : [text],
    );
  }
});

it("omits educator labels from Moodle XML", () => {
  const quiz = sampleQuiz();
  const xml = moodleXml(quiz);
  for (const question of quiz.questions) {
    question.difficulty = "hard";
    question.cognitiveLevel = "evaluate";
  }
  expect(moodleXml(quiz)).toBe(xml);
});

it("keeps spaces between adjacent HTML elements in Moodle XML text fields", () => {
  const quiz = sampleQuiz();
  const mcq = quiz.questions[0];
  if (mcq?.kind !== "mcq" || !mcq.options[0]) throw new Error("Missing sample choice");
  const content = {
    blocks: [
      {
        type: "paragraph",
        inlines: [
          { type: "text", text: "Two", marks: ["bold"] },
          { type: "text", text: " " },
          { type: "text", text: "words", marks: ["italic"] },
        ],
      },
    ],
  } satisfies typeof mcq.prompt;
  mcq.prompt = content;
  mcq.options[0].content = content;
  mcq.explanation = content;

  const question = new DOMParser()
    .parseFromString(moodleXml(quiz), "application/xml")
    .getElementsByTagName("question")
    .item(0);
  const html = "<p><strong>Two</strong> <em>words</em></p>";
  for (const field of ["questiontext", "answer", "generalfeedback"]) {
    const value = question?.getElementsByTagName(field).item(0)?.firstChild;
    expect(value?.firstChild?.nodeType).toBe(4);
    expect(value?.textContent).toBe(html);
  }
});

it("preserves literal answer spacing and CDATA terminators in both short answer formats", () => {
  const quiz = sampleQuiz();
  const blank = quiz.questions[2];
  const short = quiz.questions[3];
  if (
    blank?.kind !== "fillInBlank" ||
    short?.kind !== "shortAnswer" ||
    short.answer.mode !== "exact"
  )
    throw new Error("Missing sample text questions");
  const literal = "a*b & <x> ]]> then ]]>";
  blank.marksHundredths = 125;
  blank.acceptedAnswers = [literal];
  short.answer.acceptedAnswers = [literal];

  const questions = new DOMParser()
    .parseFromString(moodleXml(quiz), "application/xml")
    .getElementsByTagName("question");
  for (const index of [2, 3]) {
    const question = questions.item(index);
    expect(question?.getAttribute("type")).toBe("shortanswer");
    const value = question?.getElementsByTagName("answer").item(0)?.firstChild;
    expect(value?.firstChild?.nodeType).toBe(4);
    expect(value?.textContent).toBe("a\\*b & <x> ]]> then ]]>");
  }
});

it("exports text between paired backticks as escaped code, including code around a blank", () => {
  const quiz = sampleQuiz();
  const [choice, , blank] = quiz.questions;
  if (choice?.kind !== "mcq" || blank?.kind !== "fillInBlank") throw new Error("Missing questions");
  const token = "x".repeat(160);
  const content = {
    blocks: [
      {
        type: "paragraph",
        inlines: [
          {
            type: "text",
            text: "Compare `" + token + "`. Use `</button>` & `<b>  <i>` or `   `, not the ` key",
          },
        ],
      },
    ],
  } satisfies typeof choice.prompt;
  choice.prompt = content;
  choice.options[0]!.content = content;
  choice.explanation = content;
  blank.blankSentence = {
    before: [{ type: "text", text: "Complete `<a " }],
    after: [{ type: "text", text: "=x>`." }],
  };
  blank.acceptedAnswers = ["href"];

  const questions = new DOMParser()
    .parseFromString(moodleXml(quiz), "application/xml")
    .getElementsByTagName("question");
  const open =
    '<code style="display:inline-block;max-width:100%;white-space:pre-wrap;overflow-wrap:anywhere">';
  const html = `<p>Compare ${open}${token}</code>. Use ${open}&lt;/button&gt;</code> &amp; ${open}&lt;b&gt;  &lt;i&gt;</code> or ${open}   </code>, not the \` key</p>`;
  for (const field of ["questiontext", "answer", "generalfeedback"])
    expect(questions.item(0)?.getElementsByTagName(field).item(0)?.textContent).toBe(html);
  expect(questions.item(2)?.getAttribute("type")).toBe("cloze");
  expect(questions.item(2)?.getElementsByTagName("questiontext").item(0)?.textContent).toBe(
    `<p>Complete ${open}&lt;a {1:SHORTANSWER:=href}=x&gt;</code>.</p>`,
  );
});
