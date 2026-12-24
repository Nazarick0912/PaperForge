export const letter = (index: number) =>
  index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
