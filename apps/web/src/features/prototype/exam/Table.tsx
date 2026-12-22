import { useRef, useState } from "react";
import { Trash2, Columns2, Rows2, ListMinus, Minus } from "lucide-react";
import { IconButton, Button, Checkbox, SegmentedControl, toast } from "../ui";
import type { ExamPart, PaperTable } from "../types";
import type { Change } from "./Paper";
import { Words } from "./Fields";
import { restoreAt, positionId } from "./restore";
import { solutionCell, printsLabels } from "./tree";

const removedCells = new Map<string, Map<string, string>>();
const cellKey = (rowId: string, columnId: string) => JSON.stringify([rowId, columnId]);

export function newTable(node: ExamPart, kind: PaperTable["kind"]) {
  const given = kind === "answer" ? node.tables?.find((t) => t.kind === "given") : undefined;
  const table: PaperTable = {
    id: crypto.randomUUID(),
    kind,
    caption: "",
    columns: [given?.columns[0] ?? "", "", ""],
    labels: !!given,
    rows: Array.from({ length: given?.rows.length ?? 3 }, (_, i) => [
      given?.rows[i]?.[0] ?? "",
      "",
      "",
    ]),
  };
  (node.tables ??= []).push(table);
}

export function Table({
  table,
  tableIndex,
  scheme,
  showScheme,
  change,
  label,
  split,
  objective,
}: {
  objective: boolean;
  table: PaperTable;
  tableIndex: number;
  scheme: boolean;
  showScheme?: () => void;
  change?: Change<ExamPart>;
  label: string;
  split: boolean;
}) {
  const { id, caption, columns, rows, kind } = table;
  const root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  function hideTools() {
    const close = () =>
      requestAnimationFrame(() => {
        if (!root.current?.contains(document.activeElement)) setOpen(false);
      });
    // A collapse on pointerdown would move the next field out from under the click.
    if (document.querySelector(":active"))
      window.addEventListener("pointerup", close, { once: true });
    else close();
  }
  const [position, setPosition] = useState([0, 0]);
  const row = Math.min(position[0]!, rows.length - 1),
    col = Math.min(position[1]!, columns.length - 1);
  const edit = (fn: (t: PaperTable) => void, key?: string) =>
    change?.(
      (node) => {
        const t = node.tables?.find((t) => t.id === id);
        if (t) fn(t);
      },
      key && id + key,
    );
  function resize(axis: "row" | "column", add: boolean) {
    const horizontal = axis === "column";
    const i = horizontal ? col : row;
    edit((t) => {
      if (horizontal) {
        t.columnIds ??= t.columns.map(positionId);
        if (add) t.columnIds.push(crypto.randomUUID());
        else {
          t.columnIds.splice(i, 1);
          if (i === 0) t.labels = false;
        }
        for (const r of [t.columns, ...t.rows]) {
          if (add) r.push("");
          else r.splice(i, 1);
        }
      } else {
        t.rowIds ??= t.rows.map(positionId);
        if (add) {
          t.rowIds.push(crypto.randomUUID());
          t.rows.push(t.columns.map(() => ""));
        } else {
          t.rowIds.splice(i, 1);
          t.rows.splice(i, 1);
        }
      }
    });
    if (add) return;
    const rowIds = table.rowIds ?? rows.map(positionId);
    const columnIds = table.columnIds ?? columns.map(positionId);
    const removed = (horizontal ? columnIds : rowIds)[i]!;
    const cells = removedCells.get(id) ?? new Map<string, string>();
    removedCells.set(id, cells);
    if (horizontal) {
      rowIds.forEach((rowId, j) => cells.set(cellKey(rowId, removed), rows[j]![i]!));
    } else {
      columnIds.forEach((columnId, j) => cells.set(cellKey(removed, columnId), rows[i]![j]!));
    }
    toast(horizontal ? "Column removed" : "Row removed", () =>
      edit((t) => {
        const currentRows = t.rowIds ?? t.rows.map(positionId);
        const currentColumns = t.columnIds ?? t.columns.map(positionId);
        if (horizontal) {
          if (t.columns.length >= 8 || !restoreAt(currentColumns, i, removed)) return;
          t.columnIds = currentColumns;
          t.columns.splice(i, 0, columns[i]!);
          t.rows.forEach((r, j) =>
            r.splice(i, 0, cells.get(cellKey(currentRows[j]!, removed)) ?? ""),
          );
          if (i === 0) {
            t.labels = printsLabels(table);
            t.labelColumnId = table.labelColumnId;
          }
        } else {
          if (t.rows.length >= 12 || !restoreAt(currentRows, i, removed)) return;
          t.rowIds = currentRows;
          t.rows.splice(
            i,
            0,
            currentColumns.map((columnId) => cells.get(cellKey(removed, columnId)) ?? ""),
          );
        }
      }),
    );
  }
  const name = label + (kind === "given" ? " data table" : " answer table");
  const writable = kind === "answer" && !scheme;
  return (
    <div
      id={change ? "ex-table-" + id : undefined}
      className="ex-table"
      ref={root}
      data-tools={open}
      onFocus={() => setOpen(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) hideTools();
      }}
      data-break={split ? "" : undefined}
      data-blank={writable}
    >
      <div className="ex-table-scroll">
        <table
          onKeyDown={(e) => {
            if (e.key !== "Tab") return;
            const fields = Array.from(
              e.currentTarget.querySelectorAll<HTMLElement>('[contenteditable="true"]'),
            );
            const index = fields.indexOf(e.target as HTMLElement);
            const next = fields[index + (e.shiftKey ? -1 : 1)];
            if (index !== -1 && next) {
              e.preventDefault();
              next.focus();
            }
          }}
        >
          {(caption || change) && (
            <caption>
              <Words
                label={name + " caption"}
                hint="Caption"
                value={caption}
                change={
                  change &&
                  ((v) =>
                    edit((t) => {
                      t.caption = v;
                    }, "caption"))
                }
              />
            </caption>
          )}
          <thead>
            <tr>
              {columns.map((text, c) => (
                <th key={table.columnIds?.[c] ?? String(c)} onFocus={() => setPosition([0, c])}>
                  <Words
                    label={name + " column " + (c + 1)}
                    hint="Heading"
                    value={text}
                    change={
                      change &&
                      ((v) =>
                        edit((t) => {
                          t.columns[c] = v;
                        }, "h" + c))
                    }
                  />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((cells, r) => (
              <tr key={table.rowIds?.[r] ?? String(r)}>
                {cells.map((text, c) => {
                  const answer = solutionCell(table, c);
                  const hidden = answer && !scheme;
                  return (
                    <td
                      key={table.columnIds?.[c] ?? String(c)}
                      data-field={answer ? "marking-cell-" + id + "-" + r + "-" + c : undefined}
                      className={answer && scheme ? "text-ed-redink" : undefined}
                      style={{
                        textAlign:
                          !hidden && rows.some((values) => values[c]!.length > 18)
                            ? "left"
                            : "center",
                      }}
                      tabIndex={hidden && change ? 0 : undefined}
                      aria-label={
                        hidden && change ? "Blank answer " + (r + 1) + ", " + (c + 1) : undefined
                      }
                      onFocus={() => setPosition([r, c])}
                    >
                      {!hidden && (
                        <Words
                          label={name + " row " + (r + 1) + " column " + (c + 1)}
                          hint={answer ? "Answer" : " "}
                          value={text}
                          change={
                            change &&
                            ((v) =>
                              edit(
                                (t) => {
                                  t.rows[r]![c] = v;
                                },
                                r + "-" + c,
                              ))
                          }
                        />
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {change && (
        <div className="ex-table-tools" role="group" aria-label={name + " tools"}>
          {!objective && (
            <SegmentedControl
              label="Table type"
              value={kind}
              options={[
                { value: "given", label: "Data table" },
                { value: "answer", label: "Answer table" },
              ]}
              onChange={(value) => {
                edit((t) => {
                  t.kind = value;
                });
                requestAnimationFrame(() =>
                  document
                    .getElementById("ex-table-" + id)
                    ?.querySelector<HTMLElement>("th [contenteditable=true]")
                    ?.focus(),
                );
              }}
            />
          )}
          <IconButton
            compact
            label="Add row"
            disabled={rows.length >= 12}
            onClick={() => resize("row", true)}
          >
            <Rows2 />
          </IconButton>
          <IconButton
            compact
            label="Add column"
            disabled={columns.length >= 8}
            onClick={() => resize("column", true)}
          >
            <Columns2 />
          </IconButton>
          <IconButton
            compact
            label="Remove row"
            disabled={rows.length <= 1}
            onClick={() => resize("row", false)}
          >
            <ListMinus />
          </IconButton>
          <IconButton
            compact
            label="Remove column"
            disabled={columns.length <= 1}
            onClick={() => resize("column", false)}
          >
            <Minus />
          </IconButton>
          {kind === "answer" && (
            <Checkbox
              label="Print first column"
              checked={printsLabels(table)}
              onChange={() =>
                edit((t) => {
                  t.labels = !printsLabels(t);
                  t.labelColumnId = t.columnIds?.[0];
                })
              }
            />
          )}
          <IconButton
            compact
            label="Remove table"
            onClick={() => {
              change((p) => {
                p.tables = p.tables?.filter((t) => t.id !== id);
              });
              toast("Table removed", () =>
                change((p) => {
                  restoreAt((p.tables ??= []), tableIndex, table);
                }),
              );
            }}
          >
            <Trash2 />
          </IconButton>
          {writable && showScheme && (
            <Button
              compact
              variant="ghost"
              onClick={() => {
                showScheme();
                requestAnimationFrame(() =>
                  root.current
                    ?.querySelector<HTMLElement>("[data-field] [contenteditable=true]")
                    ?.focus(),
                );
              }}
            >
              Show marking scheme to enter answers
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
