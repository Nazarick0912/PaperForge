import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import type { Slide, Source } from "../types";
import { Button, IconButton, TextField, Select } from "../ui";
import {
  spliceCopy,
  layoutKeys,
  layouts,
  move,
  sourceFigure,
  switchLayout,
  type Layout,
} from "./deck";

export function Outline({
  rows,
  sources,
  change,
  select,
  selected,
  add,
}: {
  rows: Slide[];
  sources: Source[];
  change: (rows: Slide[]) => void;
  select: (id: string) => void;
  selected: string;
  add: () => void;
}) {
  return (
    <div>
      <ol className="divide-y divide-ed-line">
        {rows.map((row, i) => {
          function reorder(to: number) {
            change(move(rows, i, to));
            select(row.id);
          }
          return (
            <li
              key={row.id}
              className="grid grid-cols-[1.4rem_1fr_auto] items-center gap-x-2 gap-y-1.5 py-2"
              onFocus={() => select(row.id)}
            >
              <span
                className={
                  "text-center text-[13px] " +
                  (selected === row.id ? "font-semibold text-ed-accent" : "text-ed-ink-3")
                }
              >
                {i + 1}
              </span>
              <div className="col-span-2 lg:col-auto">
                <TextField
                  aria-label={"Title " + (i + 1)}
                  value={row.title}
                  placeholder="Slide title"
                  className="font-medium text-ellipsis"
                  onChange={(e) =>
                    change(spliceCopy(rows, i, 1, { ...row, title: e.target.value }))
                  }
                />
              </div>
              <div className="col-start-2 flex flex-wrap items-center justify-between gap-1 lg:col-start-auto">
                <Select
                  aria-label={"Layout " + (i + 1)}
                  className="text-[13px]"
                  value={row.layout}
                  onChange={(e) =>
                    change(
                      spliceCopy(
                        rows,
                        i,
                        1,
                        switchLayout(
                          row,
                          e.target.value as Layout,
                          sourceFigure(sources.find((s) => s.id === row.citation?.sourceId)),
                        ),
                      ),
                    )
                  }
                >
                  {layoutKeys.map((k) => (
                    <option key={k} value={k}>
                      {layouts[k]}
                    </option>
                  ))}
                </Select>
                <div className="flex">
                  <IconButton
                    compact
                    label={"Move slide " + (i + 1) + " up"}
                    disabled={i === 0}
                    onClick={() => reorder(i - 1)}
                  >
                    <ArrowUp />
                  </IconButton>
                  <IconButton
                    compact
                    label={"Move slide " + (i + 1) + " down"}
                    disabled={i === rows.length - 1}
                    onClick={() => reorder(i + 1)}
                  >
                    <ArrowDown />
                  </IconButton>
                  <IconButton
                    compact
                    label={"Remove slide " + (i + 1)}
                    disabled={rows.length === 1}
                    onClick={() => change(spliceCopy(rows, i, 1))}
                  >
                    <Trash2 />
                  </IconButton>
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      <Button variant="ghost" onClick={add}>
        <Plus />
        Add slide
      </Button>
    </div>
  );
}
