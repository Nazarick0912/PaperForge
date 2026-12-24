import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { type SlideDiagram, type SlideTable } from "@paperforge/shared";
import { Button, IconButton, Select } from "../../components/studio";

export function TableFields({
  value,
  onChange,
}: {
  value: SlideTable;
  onChange: (v: SlideTable) => void;
}) {
  const rows = [value.header, ...value.rows];
  const width = value.header.length;
  function change([header, ...rows]: string[][]) {
    onChange({ kind: "table", header: header!, rows });
  }
  return (
    <>
      <div className="overflow-x-auto pb-1">
        <table className="w-full border-separate border-spacing-1">
          <thead>
            <tr>
              {value.header.map((_, i) => (
                <th key={i} className="text-left text-xs font-medium text-ed-ink-2">
                  <div className="flex items-center justify-between">
                    Col. {i + 1}
                    <IconButton
                      compact
                      label={"Remove column " + (i + 1)}
                      disabled={width <= 2}
                      onClick={() => change(rows.map((r) => r.filter((_, j) => j !== i)))}
                    >
                      <Trash2 />
                    </IconButton>
                  </div>
                </th>
              ))}
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i}>
                {row.map((text, j) => (
                  <td key={j}>
                    <input
                      className={
                        "ed-input w-full min-w-22 " + (i === 0 ? "font-semibold bg-ed-desk" : "")
                      }
                      aria-label={i ? "Row " + i + ", column " + (j + 1) : "Header " + (j + 1)}
                      placeholder={i ? undefined : "Header"}
                      maxLength={80}
                      value={text}
                      onChange={(e) =>
                        change(
                          rows.map((r, n) =>
                            n === i ? r.map((t, k) => (k === j ? e.target.value : t)) : r,
                          ),
                        )
                      }
                    />
                  </td>
                ))}
                <td>
                  {i > 0 && (
                    <IconButton
                      label={"Remove row " + i}
                      disabled={rows.length <= 2}
                      onClick={() => change(rows.filter((_, j) => j !== i))}
                    >
                      <Trash2 />
                    </IconButton>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          compact
          disabled={rows.length >= 9}
          onClick={() => change([...rows, Array<string>(width).fill("")])}
        >
          <Plus />
          Add row
        </Button>
        <Button compact disabled={width >= 5} onClick={() => change(rows.map((r) => [...r, ""]))}>
          <Plus />
          Add column
        </Button>
      </div>
      <p className="text-sm text-ed-ink-2">
        Enter at least one column header. Other cells can be empty.
      </p>
    </>
  );
}

type Structure = SlideDiagram["structure"];
export function linked(structure: Structure, labels: string[]): SlideDiagram {
  const links = labels
    .slice(1)
    .map((_, i) => ({ from: structure === "hierarchy" ? 0 : i, to: i + 1 }));
  if (structure === "cycle") links.push({ from: labels.length - 1, to: 0 });
  return { kind: "diagram", structure, labels, links };
}
// Follow the links, since array order need not be the reading order.
export function ordered(diagram: SlideDiagram) {
  const { structure, labels, links } = diagram;
  if (structure === "hierarchy") return diagram;
  let i = structure === "cycle" ? 0 : labels.findIndex((_, i) => !links.some((l) => l.to === i));
  return linked(
    structure,
    labels.map(() => {
      const text = labels[i]!;
      i = links.find((l) => l.from === i)?.to ?? 0;
      return text;
    }),
  );
}
export function DiagramFields({
  value,
  onChange,
}: {
  value: SlideDiagram;
  onChange: (v: SlideDiagram) => void;
}) {
  const { structure, labels, links } = value;
  const tree = structure === "hierarchy";
  const parent = (i: number) => links.find((l) => l.to === i)?.from;
  const root = labels.findIndex((_, i) => parent(i) === undefined);
  function ancestor(a: number, i: number): boolean {
    const p = parent(i);
    return i === a || (p !== undefined && ancestor(a, p));
  }
  function reorder(i: number, to?: number) {
    const order = labels.map((_, j) => j);
    order.splice(i, 1);
    if (to !== undefined) order.splice(to, 0, i);
    const next = order.map((j) => labels[j]!);
    if (!tree) return onChange(linked(structure, next));
    const index = (j: number) => order.indexOf(j);
    const newRoot = index(root) < 0 ? order[0]! : root;
    const edges = order.flatMap((j) => {
      if (j === newRoot) return [];
      const p = parent(j);
      const from = p === i && to === undefined ? (parent(i) ?? newRoot) : (p ?? newRoot);
      return [{ from: index(from), to: index(j) }];
    });
    onChange({ ...value, labels: next, links: edges });
  }
  return (
    <>
      <Select
        label="Structure"
        value={structure}
        onChange={(e) => onChange(linked(e.target.value as Structure, labels))}
      >
        <option value="process">Process</option>
        <option value="hierarchy">Hierarchy</option>
        <option value="cycle">Cycle</option>
      </Select>
      {labels.map((label, i) => (
        <div key={i} className="flex flex-wrap items-center gap-1">
          <span className="w-5 text-sm text-ed-ink-3">{i + 1}</span>
          <input
            className="ed-input min-w-0 flex-1"
            aria-label={"Label " + (i + 1)}
            placeholder={tree && i === root ? "Root" : "Label"}
            value={label}
            maxLength={40}
            onChange={(e) =>
              onChange({ ...value, labels: labels.map((l, j) => (j === i ? e.target.value : l)) })
            }
          />
          <IconButton
            label={"Move label " + (i + 1) + " up"}
            disabled={!i}
            onClick={() => reorder(i, i - 1)}
          >
            <ArrowUp />
          </IconButton>
          <IconButton
            label={"Move label " + (i + 1) + " down"}
            disabled={i === labels.length - 1}
            onClick={() => reorder(i, i + 1)}
          >
            <ArrowDown />
          </IconButton>
          <IconButton
            label={"Remove label " + (i + 1)}
            disabled={labels.length === 2}
            onClick={() => reorder(i)}
          >
            <Trash2 />
          </IconButton>
          {tree && i !== root && (
            <select
              aria-label={"Parent of label " + (i + 1)}
              className="ed-input ml-6 w-full min-w-0"
              value={parent(i)}
              onChange={(e) =>
                onChange({
                  ...value,
                  links: links.map((link) =>
                    link.to === i ? { from: Number(e.target.value), to: i } : link,
                  ),
                })
              }
            >
              {labels.map(
                (l, j) =>
                  !ancestor(i, j) && (
                    <option key={j} value={j}>
                      Parent · {j + 1} {l}
                    </option>
                  ),
              )}
            </select>
          )}
        </div>
      ))}
      <Button
        compact
        disabled={labels.length >= 8}
        onClick={() =>
          onChange(
            tree
              ? {
                  ...value,
                  labels: [...labels, ""],
                  links: [...links, { from: root, to: labels.length }],
                }
              : linked(structure, [...labels, ""]),
          )
        }
      >
        <Plus />
        Add label
      </Button>
    </>
  );
}
