// Legacy rows, columns and instructions receive stable positions on the first structural edit.
export function positionId(_: unknown, index: number) {
  return String(index);
}

export function restoreAt<T extends string | { id?: string }>(list: T[], index: number, item: T) {
  const id = typeof item === "string" ? item : item.id;
  if (
    list.some(
      (entry, i) => (typeof entry === "string" ? entry : (entry.id ?? positionId(entry, i))) === id,
    )
  )
    return false;
  list.splice(index, 0, item);
  return true;
}
