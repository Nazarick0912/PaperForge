import { Ellipsis, ListPlus } from "lucide-react";
import { IconButton, Menu, toast } from "../ui";
import type { ExamPart, ExamQuestion } from "../types";
import type { Change } from "./Paper";
import { newTable } from "./Table";
import { addChild, toggleShared, type Branch } from "./tree";
function tables(node: ExamPart, change: Change<ExamPart>, objective = false) {
  return (["given", "answer"] as const)
    .filter(
      (kind) => !(objective && kind === "answer") && !node.tables?.some((t) => t.kind === kind),
    )
    .map((kind) => ({
      label: kind === "given" ? "Data table" : "Answer table",
      onSelect: () => change((p) => newTable(p, kind)),
    }));
}
export function AddContent({
  q,
  change,
  busy,
}: {
  q: ExamQuestion;
  change: Change<ExamQuestion>;
  busy: boolean;
}) {
  const items = [
    ...(!q.objective
      ? [
          {
            label: "Part",
            disabled: q.parts.length >= 26,
            onSelect: () => {
              change((p) => {
                if (p.stem === "Answer both parts.") p.stem = "Answer all parts.";
                addChild(p, p.parts);
              });
              requestAnimationFrame(() =>
                document
                  .getElementById("ex-" + q.id)
                  ?.querySelector<HTMLElement>(
                    '[data-field="part-' +
                      Math.max(1, q.parts.length) +
                      '"] [contenteditable=true]',
                  )
                  ?.focus(),
              );
            },
          },
          ...(!q.scenario?.length
            ? [
                {
                  label: "Scenario",
                  onSelect: () =>
                    change((p) => {
                      p.scenario = [{ id: crypto.randomUUID(), kind: "text", text: "" }];
                    }),
                },
              ]
            : []),
        ]
      : []),
    ...tables(q, change, !!q.objective),
    ...(q.group === undefined
      ? [
          {
            label: "Part heading above",
            onSelect: () =>
              change((p) => {
                p.group = "";
              }),
          },
        ]
      : []),
    ...(q.parts.length && !q.stem
      ? [
          {
            label: "Question prompt",
            onSelect: () =>
              change((p) => {
                p.stem = "Answer all parts.";
              }),
          },
        ]
      : []),
  ];
  return (
    <Menu
      label="Add"
      trigger={
        <IconButton compact label="Add" disabled={busy || !items.length}>
          <ListPlus />
          <span className="ex-tool-label">Add</span>
        </IconButton>
      }
      items={items}
    />
  );
}
export function PartTools({
  branch,
  change,
  remove,
}: {
  branch: Branch;
  change: Change<ExamPart>;
  remove: (restore: boolean) => void;
}) {
  const { node, path, children, name } = branch;
  return (
    <Menu
      label={name + " options"}
      trigger={
        <IconButton compact label={name + " options"} className="ex-part-options">
          <Ellipsis />
        </IconButton>
      }
      items={[
        ...(path.length === 1
          ? [
              {
                label: "Add sub-part",
                onSelect: () => change((p) => addChild(p, (p.subparts ??= []))),
              },
            ]
          : []),
        ...tables(node, change).map((t) => ({ ...t, label: "Add " + t.label.toLowerCase() })),
        ...(children.length
          ? [
              {
                label: node.sharedMarks ? "Mark each sub-part" : "One mark for all sub-parts",
                onSelect: () => {
                  if (node.sharedMarks && node.marks < children.length) {
                    toast(
                      "Give this part at least " +
                        children.length +
                        " marks to mark each sub-part separately.",
                    );
                    return;
                  }
                  change(toggleShared);
                },
              },
              ...(!node.stem
                ? [
                    {
                      label: "Add prompt",
                      onSelect: () =>
                        change((p) => {
                          p.stem = "Answer all sub-parts.";
                        }),
                    },
                  ]
                : []),
            ]
          : []),
        {
          label: "Remove",
          danger: true,
          onSelect: () => {
            remove(false);
            toast("Part removed", () => remove(true));
          },
        },
      ]}
    />
  );
}
