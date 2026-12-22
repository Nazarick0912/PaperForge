import { useLayoutEffect, useRef, useState } from "react";
import { RichTextField } from "../ui";
import { spliceCopy } from "./deck";

type Slot = { index: number; id: number; value: string };
type Rows = { items: string[]; ids: number[]; nextId: number; slot?: Slot };

export function SlideList({
  name,
  items,
  wordGroups,
  update,
}: {
  name: "bullets" | "left" | "right" | "points";
  items: string[];
  wordGroups: RegExp;
  update: (items: string[], key?: string) => void;
}) {
  const [rows, setRows] = useState<Rows>(() => ({
    items,
    ids: items.map((_, index) => index),
    nextId: items.length,
  }));
  // Undo, redo and proposals can replace the list from outside this editor.
  if (items.length !== rows.items.length || items.some((item, i) => item !== rows.items[i])) {
    let nextId = rows.nextId;
    const ids = items.map((_, i) => rows.ids[i] ?? nextId++);
    setRows({ items, ids, nextId });
  }

  const list = useRef<HTMLUListElement>(null);
  const pendingFocus = useRef<number>(null);
  useLayoutEffect(() => {
    const index = pendingFocus.current;
    if (index === null) return;
    pendingFocus.current = null;
    const field = list.current?.querySelectorAll<HTMLElement>("[contenteditable=true]").item(index);
    if (field) {
      field.focus({ preventScroll: true });
      window.getSelection()?.collapse(field, field.childNodes.length);
    }
  });

  const committed = rows.items.map((value, index) => ({ value, id: rows.ids[index]! }));
  const slot =
    rows.slot ?? (!committed.length ? { index: 0, id: rows.nextId, value: "" } : undefined);
  const visible = slot ? spliceCopy(committed, slot.index, 0, slot) : committed;
  function commit(next: Rows, key?: number) {
    setRows(next);
    update(next.items, key === undefined ? undefined : name + ":" + key);
  }
  function remove(index: number, slot?: Slot) {
    commit({
      items: spliceCopy(items, index, 1),
      ids: spliceCopy(rows.ids, index, 1),
      nextId: rows.nextId,
      slot,
    });
  }

  return (
    <ul
      ref={list}
      data-list={name}
      style={{ fontSize: visible.length >= 5 ? "0.84em" : undefined }}
    >
      {visible.map(({ id, value }, i) => {
        const transient = slot?.id === id;
        const index = slot && i > slot.index ? i - 1 : i;
        return (
          <li key={id}>
            <RichTextField
              label={
                (name === "left" ? "Left " : name === "right" ? "Right " : "") + "Bullet " + (i + 1)
              }
              value={value}
              wordGroups={wordGroups}
              placeholder="Add a point"
              multiline={false}
              onChange={(value) => {
                if (transient) {
                  if (!value.trim()) {
                    setRows({ ...rows, slot: { index: i, id, value } });
                    return;
                  }
                  commit(
                    {
                      items: spliceCopy(items, i, 0, value),
                      ids: spliceCopy(rows.ids, i, 0, id),
                      nextId: Math.max(rows.nextId, id + 1),
                    },
                    id,
                  );
                } else if (items.length > 1 && !value.trim()) {
                  // Persist the deletion now. Keep its field in place until focus leaves.
                  remove(index, { index, id, value });
                } else {
                  commit({ ...rows, items: spliceCopy(items, index, 1, value) }, id);
                }
              }}
              onLeave={() => {
                if (rows.slot?.id === id) {
                  // Let the browser place the caret before removing the empty field.
                  setTimeout(() => {
                    setRows((current) =>
                      current.slot?.id === id ? { ...current, slot: undefined } : current,
                    );
                  }, 0);
                } else if (!transient && items.length > 1 && !value.trim()) {
                  remove(index);
                }
              }}
              onEnter={() => {
                if (!value.trim()) return;
                pendingFocus.current = index + 1;
                setRows({
                  ...rows,
                  nextId: rows.nextId + 1,
                  slot: { index: index + 1, id: rows.nextId, value: "" },
                });
              }}
              onEmptyBackspace={() => {
                if (rows.slot?.id === id && items.length) {
                  pendingFocus.current = Math.max(i - 1, 0);
                  setRows({ ...rows, slot: undefined });
                } else if (!transient && items.length > 1) {
                  pendingFocus.current = Math.max(i - 1, 0);
                  remove(index);
                }
              }}
            />
          </li>
        );
      })}
    </ul>
  );
}
