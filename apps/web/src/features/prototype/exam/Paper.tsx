import { count as describeCount } from "../documents";
import { useState, type ReactNode } from "react";
import { Minus, Plus, Trash2 } from "lucide-react";
import { answerLines } from "../data";
import { Figure } from "../figures";
import { Button, IconButton, toast } from "../ui";
import { sectionMarks, type useDraftEditor } from "../store";
import type {
  ExamPaper,
  ExamPart,
  ExamQuestion,
  ExamSection,
  AnswerSpace,
  PaperFormat,
} from "../types";
import { Words, Plain, NumberInText } from "./Fields";
import { notation } from "./words";
import { tree, scored, pointSum, type Branch } from "./tree";
import { restoreAt } from "./restore";
import { Table } from "./Table";
import { Objective, Scenario } from "./Objective";
import { PartTools } from "./PartTools";
import { SectionTools } from "./Sections";
import { uid } from "./marks";
import "./paper.css";
export type Update = ReturnType<typeof useDraftEditor<ExamPaper>>["update"];
export type Change<T> = (edit: (draft: T) => void, key?: string) => void;
export function SectionHeading({
  section,
  index,
  change,
  remove,
}: {
  section: ExamSection;
  remove?: () => void;
  index: number;
  change?: Change<ExamSection>;
}) {
  return (
    <div className="ex-section">
      <div>
        <Plain
          value={section.title}
          label={"Section " + (index + 1) + " title"}
          change={
            change &&
            ((v) =>
              change((s) => {
                s.title = v;
              }, "title"))
          }
        />
        <span>({describeCount(sectionMarks(section), "mark")})</span>
        {change && <SectionTools section={section} index={index} change={change} remove={remove} />}
      </div>
      <Words
        value={section.instructions}
        label={"Section " + (index + 1) + " instructions"}
        change={
          change &&
          ((v) =>
            change((s) => {
              s.instructions = v;
            }, "instructions"))
        }
      />
    </div>
  );
}

interface PartProps {
  part: ExamPart;
  label: string;
  change?: Change<ExamPart>;
  field: string;
  shared: boolean;
  objective: boolean;
}

function Marking({ part, change, label, field, shared, objective }: PartProps) {
  const total = pointSum(part);
  return (
    <div className="ex-marking">
      {part.marking.map((point, i) => {
        const name = label + " marking point " + (i + 1);
        return (
          <div key={point.id} className="ex-point" data-field={field + "-" + i}>
            <Words
              value={point.text}
              label={name}
              hint="Describe what earns the mark"
              change={
                change &&
                ((v) =>
                  change((p) => {
                    p.marking[i]!.text = v;
                  }, point.id + "text"))
              }
            />
            <label>
              [
              <NumberInText
                label={name + " marks"}
                value={point.marks}
                change={
                  change &&
                  ((v) =>
                    change((p) => {
                      p.marking[i]!.marks = v;
                    }, point.id + "marks"))
                }
              />
              ]
            </label>
            {change && (
              <IconButton
                compact
                className="ex-remove"
                label={"Remove " + name}
                onClick={() => {
                  change((p) => {
                    p.marking.splice(i, 1);
                  });
                  toast("Point removed", () =>
                    change((p) => {
                      restoreAt(p.marking, i, point);
                    }),
                  );
                }}
              >
                <Minus />
              </IconButton>
            )}
          </div>
        );
      })}
      {change && (
        <div
          className="ex-point-controls"
          data-field={!part.marking.length ? field + "-0" : undefined}
        >
          {!shared && (!objective || part.marking.length > 0) && total !== part.marks && (
            <span role="status">
              Points add up to {total} of {part.marks} {part.marks === 1 ? "mark" : "marks"}.
            </span>
          )}
          <Button
            compact
            variant="ghost"
            onClick={() =>
              change((p) => {
                p.marking.push({ id: uid(), text: "", marks: Math.max(1, p.marks - total) });
              })
            }
          >
            <Plus />
            Add point
          </Button>
        </div>
      )}
    </div>
  );
}

interface Props {
  q: ExamQuestion;
  n: number;
  scheme: boolean;
  format: PaperFormat;
  total: number;
  space?: AnswerSpace;
  change?: Change<ExamQuestion>;
  citations?: ReactNode;
  showScheme?: () => void;
}
const factors = { none: 0, compact: 0.5, medium: 1, generous: 1.6 };
export function Question({
  q,
  n,
  scheme,
  format,
  total,
  space = format.answerSpace,
  change,
  citations,
  showScheme,
}: Props) {
  const [prompt, setPrompt] = useState<string>();
  function render(
    branch: Branch,
    edit?: Change<ExamPart>,
    remove?: (restore: boolean) => void,
  ): ReactNode {
    const { node, path, children, shared } = branch;
    const root = !path.length;
    const key = path.join("-") || "0";
    const label = branch.name
      .replace(/ \((\w+)\)/, " part $1")
      .replace(/\((\w+)\)/, " sub-part $1");
    const leaf = !children.length;
    const given = node.tables?.filter((t) => t.kind === "given") ?? [];
    const answers = node.tables?.filter((t) => t.kind === "answer") ?? [];
    const compact =
      !leaf &&
      !node.stem &&
      prompt !== node.id &&
      !given.length &&
      !(root && (q.figureId || q.scenario?.length));
    const [prefix, suffix] = notation(format.markStyle, total, node.marks);
    const mark = scored(branch) && (
      <label className="ex-marks" data-field={"score-" + node.id}>
        {prefix}
        <NumberInText
          value={node.marks}
          label={label + " marks"}
          change={
            edit &&
            ((v) =>
              edit((p) => {
                p.marks = v;
                p.answerLines = answerLines(v);
              }, node.id + "marks"))
          }
        />
        {suffix}
      </label>
    );
    const separate = answers.length > 0 || !leaf;
    const table = (t: (typeof given)[number]) => (
      <Table
        key={t.id}
        table={t}
        tableIndex={node.tables!.indexOf(t)}
        scheme={scheme}
        showScheme={showScheme}
        change={edit}
        label={label}
        split={!leaf && t.kind === "answer"}
        objective={!!q.objective}
      />
    );
    return (
      <div
        key={node.id}
        className={root ? "ex-node" : "ex-node ex-part"}
        data-break={(path.at(-1) ?? 0) > 0 ? "" : undefined}
      >
        <div className="ex-label">
          {branch.label}
          {edit && remove && <PartTools branch={branch} change={edit} remove={remove} />}
        </div>
        <div className="min-w-0">
          {root && <Scenario q={q} change={change} label={label} />}
          {!compact && (node.stem || leaf || edit) && (
            <div className="ex-row">
              <div
                data-field={root ? "stem" : "part-" + key}
                onFocus={() => setPrompt(node.id)}
                onBlur={() => setPrompt(undefined)}
              >
                <Words
                  value={node.stem}
                  label={label}
                  hint="Write a question"
                  change={
                    edit &&
                    ((v) =>
                      edit((p) => {
                        p.stem = v;
                      }, node.id + "stem"))
                  }
                />
              </div>
              {!separate && mark}
              {root && citations}
            </div>
          )}
          {root && q.figureId && (
            <Figure id={q.figureId} className="ex-figure" question={!scheme} />
          )}
          {given.map(table)}
          {root && q.objective && <Objective q={q} label={label} scheme={scheme} change={change} />}
          <div className={compact ? "ex-compact" : undefined}>
            {children.map((child, i) => {
              const mutate = (fn: (list: ExamPart[], parent: ExamPart) => void, k?: string) =>
                edit?.((p) => {
                  const list = root ? (p as ExamQuestion).parts : p.subparts;
                  if (list) fn(list, p);
                }, k);
              return render(
                child,
                edit &&
                  ((recipe, k) =>
                    mutate((list) => {
                      const p = list.find((item) => item.id === child.node.id);
                      if (p) recipe(p);
                    }, k)),
                (restore) =>
                  mutate((list, p) => {
                    if (restore) {
                      if (restoreAt(list, i, child.node) && list.length === 1) {
                        if (p.marks === (node.marks || 1)) p.marks = node.marks;
                        p.sharedMarks = node.sharedMarks;
                      }
                    } else {
                      const index = list.findIndex((item) => item.id === child.node.id);
                      if (index < 0) return;
                      list.splice(index, 1);
                      if (!list.length) {
                        p.marks = p.marks || 1;
                        p.sharedMarks = false;
                        p.answerLines = 3;
                      }
                    }
                  }),
              );
            })}
          </div>
          {answers.map(table)}
          {separate && mark}
          {leaf && scheme && (edit || node.marking.length > 0) && (
            <Marking
              field={"marking-" + key}
              shared={shared}
              objective={!!q.objective}
              part={node}
              change={edit}
              label={label}
            />
          )}
          {leaf && !scheme && !q.objective && !answers.length && space !== "none" && (
            <div
              className="ex-space"
              style={{ height: node.answerLines * factors[space] + "lh" }}
            />
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="ex-body">
      {q.group !== undefined && (
        <div className="ex-group">
          <Plain
            value={q.group}
            label={"Heading above question " + n}
            change={
              change &&
              ((v) =>
                change((p) => {
                  p.group = v;
                }, q.id + "group"))
            }
          />
          {change && (
            <IconButton
              label="Remove part heading"
              compact
              className="ex-remove"
              onClick={() => {
                change((p) => {
                  delete p.group;
                });
                toast("Heading removed", () =>
                  change((p) => {
                    p.group ??= q.group;
                  }),
                );
              }}
            >
              <Trash2 />
            </IconButton>
          )}
        </div>
      )}
      {render(tree(q, n), change)}
    </div>
  );
}
