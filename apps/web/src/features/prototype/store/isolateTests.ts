import { beforeEach } from "vitest";
import { restoreWorkspace } from "./workspace";
import { clearNotices } from "./notifications";

beforeEach(() => {
  sessionStorage.clear();
  restoreWorkspace();
  clearNotices();
});
