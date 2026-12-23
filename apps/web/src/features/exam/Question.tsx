import { useState } from "react";
import { ArrowDown, ArrowUp, Copy, Ellipsis, Plus, Trash2, GitBranch } from "lucide-react";
import { parseMarkUnits, type ExamLeafQuestion } from "@paperforge/shared";
import {
  Button,
  IconButton,
  Menu,
  RichTextField,
  RichTextView,
  Select,
  RewriteButton,
  useProposal,
} from "../../components/studio";
import {
  formatMarks,
  questionMarks,
  contentToRichText,
  newLeaf,
  newGroup,
  withFreshIds,
  newExam,
  newExamSection,
  getWorkspace,
  draftDoc,
  type ExamNode,
  type ExamDoc,
  type ExamLeaf,
  type useDraftEditor,
} from "../../lib/workspace";
import { tree, walk, type Branch } from "./tree";
import { rewriteExamQuestion } from "../../lib/api/rewrites";
import { Levels } from "./Plan";

export const markLabel = (marks: number) => marks + (marks === 1 ? " mark" : " marks");
export type Editor = ReturnType<typeof useDraftEditor<ExamDoc>>;
export function Operations({
  label,
  index,
  length,
  move,
  remove,
  copy,
  split,
}: {
  label: string;
  index: number;
  length: number;
  move: (by: number) => void;
  remove: () => void;
  copy: () => void;
  split?: () => void;
}) {
  return (
    <Menu
      label={label + " actions"}
      align="end"
      trigger={
        <IconButton compact label={label + " actions"}>
          <Ellipsis />
        </IconButton>
      }
      items={[
        { label: "Move up", disabled: index === 0, icon: <ArrowUp />, onSelect: () => move(-1) },
        {
          label: "Move down",
          disabled: index === length - 1,
          icon: <ArrowDown />,
          onSelect: () => move(1),
        },
        { label: "Duplicate", icon: <Copy />, onSelect: copy },
        ...(split ? [{ label: "Convert to parts", icon: <GitBranch />, onSelect: split }] : []),
        { label: "Delete", danger: true, icon: <Trash2 />, onSelect: remove },
      ]}
    />
  );
}
export function move<T>(items: T[], index: number, by: number) {
  const [item] = items.splice(index, 1);
  if (item) items.splice(index + by, 0, item);
}
function Marks({
  label,
  value,
  change,
}: {
  label: string;
  value: number | "";
  change: (value: number | "") => void;
}) {
  const [input, setInput] = useState<{ text: string; value: number | "" }>();
  return (
    <input
      aria-label={label}
      className="ed-inline w-16 text-right tabular-nums"
      inputMode="decimal"
      placeholder="0"
      value={input?.value === value ? input.text : value === "" ? "" : formatMarks(value)}
      onChange={(e) => {
        const text = e.target.value;
        const value = parseMarkUnits(text) ?? "";
        setInput({ text, value });
        change(value);
      }}
      onBlur={() => {
        if (value !== "") setInput(undefined);
      }}
    />
  );
}
function find(doc: ExamDoc, id: string) {
  for (const s of doc.sections) {
    for (const q of s.items) {
      const item = walk(tree(q)).find((x) => x.node.id === id);
      if (item) return item.node;
    }
  }
}
function convert(leaf: ExamLeafQuestion): ExamLeaf {
  const m = leaf.marking;
  const modelAnswer = contentToRichText(m.modelAnswer);
  return {
    ...leaf,
    prompt: contentToRichText(leaf.prompt),
    marking:
      m.mode === "descriptive"
        ? { mode: m.mode, modelAnswer, guidance: contentToRichText(m.guidance) }
        : {
            mode: m.mode,
            modelAnswer,
            criteria: m.criteria.map((c) => ({
              ...c,
              description: contentToRichText(c.description),
            })),
            ...(m.notes ? { notes: contentToRichText(m.notes) } : {}),
          },
  };
}
type Edit = (recipe: (q: ExamLeaf) => void, key?: string) => void;
function Marking({ name, leaf, edit }: { name: string; leaf: ExamLeaf; edit: Edit }) {
  const m = leaf.marking;
  function criteria(
    recipe: (m: Extract<ExamLeaf["marking"], { mode: "criteria" }>) => void,
    key?: string,
  ) {
    edit((q) => {
      if (q.marking.mode === "criteria") recipe(q.marking);
    }, key);
  }
  return (
    <div className="mt-3 grid min-w-0 gap-2 rounded-ed-control bg-ed-canvas p-3 text-[15px]">
      <b className="font-sans text-xs text-ed-ink-2">Model answer</b>
      <div data-field="model">
        <RichTextField
          label={name + " model answer"}
          starterField="modelAnswer"
          placeholder="Write a model answer"
          value={m.modelAnswer}
          onChange={(v) =>
            edit((q) => {
              q.marking.modelAnswer = v;
            }, "model")
          }
        />
      </div>
      <div className="font-sans">
        <Select
          aria-label={name + " marking method"}
          value={m.mode}
          onChange={() =>
            edit((q) => {
              const old = q.marking;
              q.marking =
                old.mode === "descriptive"
                  ? {
                      mode: "criteria",
                      modelAnswer: old.modelAnswer,
                      criteria: [
                        {
                          id: crypto.randomUUID(),
                          description: old.guidance,
                          marksHundredths: q.marksHundredths,
                        },
                      ],
                    }
                  : {
                      mode: "descriptive",
                      modelAnswer: old.modelAnswer,
                      guidance: [
                        ...old.criteria.map(
                          (c) => c.description + " (" + formatMarks(c.marksHundredths) + " marks)",
                        ),
                        old.notes,
                      ]
                        .filter(Boolean)
                        .join("\n"),
                    };
            })
          }
        >
          <option value="descriptive">Descriptive guidance</option>
          <option value="criteria">Criteria with marks</option>
        </Select>
      </div>
      {m.mode === "descriptive" ? (
        <div data-field="guidance">
          <RichTextField
            label={name + " marking guidance"}
            starterField="guidance"
            value={m.guidance}
            placeholder="Describe how to award marks"
            onChange={(v) =>
              edit((q) => {
                if (q.marking.mode === "descriptive") q.marking.guidance = v;
              }, "guidance")
            }
          />
        </div>
      ) : (
        <>
          {m.criteria.map((point, i) => (
            <div
              key={point.id}
              data-field={"marking-" + i}
              className="grid grid-cols-[1fr_auto_auto] items-start gap-1"
            >
              <div className="col-span-full min-w-0 sm:col-span-1">
                <RichTextField
                  label={name + " criterion " + (i + 1)}
                  placeholder="Marking point"
                  value={point.description}
                  onChange={(v) =>
                    criteria((c) => {
                      c.criteria[i]!.description = v;
                    }, point.id)
                  }
                />
              </div>
              <div className="max-sm:col-start-2">
                <Marks
                  label={name + " criterion " + (i + 1) + " marks"}
                  value={point.marksHundredths}
                  change={(v) =>
                    criteria((c) => {
                      c.criteria[i]!.marksHundredths = v;
                    }, point.id + "-marks")
                  }
                />
              </div>
              <IconButton
                compact
                disabled={m.criteria.length === 1}
                label={"Remove criterion " + (i + 1)}
                onClick={() => criteria((c) => c.criteria.splice(i, 1))}
              >
                <Trash2 />
              </IconButton>
            </div>
          ))}
          <div className="flex flex-wrap items-center justify-between font-sans text-sm">
            <Button
              compact
              onClick={() =>
                criteria((c) =>
                  c.criteria.push({
                    id: crypto.randomUUID(),
                    description: "",
                    marksHundredths: "",
                  }),
                )
              }
            >
              <Plus />
              Add criterion
            </Button>
            <span>
              {formatMarks(m.criteria.reduce((n, p) => n + (p.marksHundredths || 0), 0))} of{" "}
              {formatMarks(leaf.marksHundredths)} marks
            </span>
          </div>
          <div data-field="notes">
            <RichTextField
              label={name + " marking notes"}
              placeholder="Add notes (optional)"
              value={m.notes ?? ""}
              onChange={(v) =>
                criteria((c) => {
                  if (v) c.notes = v;
                  else delete c.notes;
                }, "notes")
              }
            />
          </div>
        </>
      )}
    </div>
  );
}
function Version({ leaf, title }: { leaf: ExamLeaf; title: string }) {
  const m = leaf.marking;
  return (
    <div className="grid min-w-0 content-start gap-2 rounded-ed-control border border-ed-line p-3 text-base">
      <b className="font-sans text-sm">
        {title} · {formatMarks(leaf.marksHundredths)} marks {leaf.difficulty} {leaf.cognitiveLevel}
      </b>
      <RichTextView value={leaf.prompt} />
      <b className="font-sans text-xs">Model answer</b>
      <RichTextView value={m.modelAnswer} />
      <b className="font-sans text-xs">Marking scheme</b>
      {m.mode === "descriptive" ? (
        <RichTextView value={m.guidance} />
      ) : (
        <>
          {m.criteria.map((c) => (
            <div key={c.id}>
              <RichTextView value={c.description} /> ({formatMarks(c.marksHundredths)})
            </div>
          ))}
          {m.notes && <RichTextView value={m.notes} />}
        </>
      )}
    </div>
  );
}
function Leaf({
  leaf,
  name,
  scheme,
  editor,
}: {
  leaf: ExamLeaf;
  name: string;
  scheme: boolean;
  editor: Editor;
}) {
  const id = editor.doc!.id;
  const edit: Edit = (recipe, key) =>
    editor.update(
      (d) => {
        const q = find(d, leaf.id);
        if (q?.kind === "question") recipe(q);
      },
      { coalesceKey: key && leaf.id + key },
    );
  const proposal = useProposal(id, leaf, (next) =>
    edit((q) => {
      delete q.cognitiveLevel;
      delete q.difficulty;
      delete q.blueprintSlotId;
      Object.assign(q, next);
    }),
  );
  return (
    <>
      <div data-field="rewrite">{proposal.bar("question")}</div>
      {proposal.value ? (
        <div className="grid gap-3 lg:grid-cols-2">
          <Version title="Original" leaf={leaf} />
          <Version title="Suggestion" leaf={proposal.value} />
        </div>
      ) : (
        <>
          <div className="flex items-start gap-2">
            <div data-field="stem" className="min-w-0 flex-1">
              <RichTextField
                label={name}
                starterField="prompt"
                placeholder="Write a question"
                value={leaf.prompt}
                onChange={(v) =>
                  edit((q) => {
                    q.prompt = v;
                  }, "prompt")
                }
              />
            </div>
            <div data-field="score" className="text-sm">
              <Marks
                label={name + " marks"}
                value={leaf.marksHundredths}
                change={(v) =>
                  edit((q) => {
                    q.marksHundredths = v;
                  }, "marks")
                }
              />{" "}
              {leaf.marksHundredths === 100 ? "mark" : "marks"}
            </div>
          </div>
          <div className="ex-meta mt-2 flex flex-wrap items-end gap-2 font-sans text-[13px] text-ed-ink-2">
            <Levels
              name={name}
              level={leaf.cognitiveLevel}
              difficulty={leaf.difficulty}
              change={(level, difficulty) =>
                edit((q) => {
                  if (level) q.cognitiveLevel = level;
                  else delete q.cognitiveLevel;
                  if (difficulty && difficulty !== "balanced") q.difficulty = difficulty;
                  else delete q.difficulty;
                })
              }
            />
            <RewriteButton
              busy={proposal.busy || editor.saving}
              run={(action, hint) => {
                const instruction = hint || action;
                if (instruction.length > 2000) return "Use up to 2,000 characters.";
                void proposal.suggest(async (signal) => {
                  if (editor.dirty && !(await editor.save()))
                    throw new Error(getWorkspace().errors[id] ?? "Save the exam before rewriting.");
                  if (signal.aborted || getWorkspace().workingCopies[id])
                    throw new Error("Save your latest changes and try again.");
                  const saved = getWorkspace().docs[id];
                  const result = await rewriteExamQuestion(id, leaf.id, { instruction }, signal);
                  const current = draftDoc(getWorkspace(), id);
                  if (
                    current?.kind !== "exam" ||
                    saved?.kind !== "exam" ||
                    JSON.stringify(find(current, leaf.id)) !== JSON.stringify(find(saved, leaf.id))
                  )
                    throw new Error("This question changed. Try rewriting it again.");
                  return convert(result.proposedQuestion);
                }, action);
              }}
            />
          </div>
          {scheme && <Marking name={name} leaf={leaf} edit={edit} />}
        </>
      )}
    </>
  );
}
export function Question({
  branch,
  index,
  length,
  editor,
  scheme,
  siblings,
}: {
  branch: Branch;
  index: number;
  length: number;
  editor: Editor;
  scheme: boolean;
  siblings: (d: ExamDoc) => ExamNode[];
}) {
  const { node, name, children } = branch;
  const change = (recipe: (items: ExamNode[]) => void) => editor.update((d) => recipe(siblings(d)));
  return (
    <article id={"ex-" + node.id} className="my-5 min-w-0 scroll-mt-6">
      <div className="grid grid-cols-[1fr_auto] items-start gap-x-2 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
        <b className="col-start-1 row-start-1 pt-0.5">{branch.label}</b>
        <div className="col-span-full row-start-2 min-w-0 sm:col-span-1 sm:col-start-2 sm:row-start-1">
          {node.kind === "question" ? (
            <Leaf leaf={node} name={name} scheme={scheme} editor={editor} />
          ) : (
            <>
              <div data-field="stem">
                <RichTextField
                  label={name + " introduction"}
                  value={node.prompt ?? ""}
                  placeholder="Add an introduction (optional)"
                  onChange={(v) =>
                    editor.update(
                      (d) => {
                        const q = siblings(d)[index]!;
                        if (v) q.prompt = v;
                        else delete q.prompt;
                      },
                      { coalesceKey: node.id + "intro" },
                    )
                  }
                />
              </div>
              <p className="text-right text-sm">{markLabel(questionMarks(node))}</p>
            </>
          )}
        </div>
        <div className="col-start-2 row-start-1 font-sans sm:col-start-3">
          <Operations
            label={name}
            index={index}
            length={length}
            move={(by) => change((list) => move(list, index, by))}
            remove={() =>
              change((list) => {
                list.splice(index, 1);
              })
            }
            copy={() =>
              change((list) => {
                const copy = withFreshIds({
                  ...newExam(),
                  sections: [{ ...newExamSection(), items: [node] }],
                });
                list.splice(index + 1, 0, copy.sections[0]!.items[0]!);
              })
            }
            split={
              node.kind === "question" && branch.path.length < 2
                ? () =>
                    change((list) => {
                      list[index] = { ...newGroup(), children: [node, newLeaf()] };
                    })
                : undefined
            }
          />
        </div>
      </div>
      {node.kind === "group" && (
        <div className="border-l border-ed-line pl-2 sm:ml-6 sm:pl-4">
          {children.map((child, i) => (
            <Question
              key={child.node.id}
              branch={child}
              index={i}
              length={children.length}
              editor={editor}
              scheme={scheme}
              siblings={(d) => {
                const parent = siblings(d)[index]!;
                return parent.kind === "group" ? parent.children : [];
              }}
            />
          ))}
          <div data-field="add" className="font-sans">
            <Button
              compact
              onClick={() =>
                change((list) => {
                  const q = list[index]!;
                  if (q.kind === "group") q.children.push(newLeaf());
                })
              }
            >
              <Plus />
              Add part
            </Button>
          </div>
        </div>
      )}
    </article>
  );
}
