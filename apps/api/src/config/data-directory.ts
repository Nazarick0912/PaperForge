import { z } from "zod";

const folderName = /^[a-z0-9_-]+$/i;
const windowsDeviceName = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export const DataDirectorySchema = z.string().refine((value) => {
  const [root, ...segments] = value.split("/");
  return (
    root === ".data" &&
    segments.every((segment) => folderName.test(segment) && !windowsDeviceName.test(segment))
  );
}, "DATA_DIR must be .data or a slash-separated subdirectory of .data.");
