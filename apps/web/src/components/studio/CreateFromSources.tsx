import { ClipboardList, FileText, Presentation } from "lucide-react";
import type { SourceDocument } from "@paperforge/shared";
import { Link, useNavigate } from "react-router";
import { maxCharacters, nativeExcerpts } from "./excerpts";

const actions = [
  { label: "Create exam", path: "/exams/new", Icon: FileText },
  { label: "Create quiz", path: "/quizzes/new", Icon: ClipboardList },
  { label: "Create slides", path: "/slides/new", Icon: Presentation },
];

export function canCreateFrom(source: SourceDocument) {
  return (
    source.status !== "unusable" &&
    nativeExcerpts(source).some(({ text }) => text.length <= maxCharacters)
  );
}

export function CreateFromSources({
  ids,
  confirmNavigation,
  onCreate,
}: {
  ids: string[];
  onCreate?: () => void;
  confirmNavigation?: (navigate: () => void) => boolean;
}) {
  const navigate = useNavigate();
  const query = new URLSearchParams(ids.map((id) => ["source", id]));
  const state = { fromStudio: true };
  return (
    <div className="flex flex-wrap gap-2">
      {actions.map(({ label, path, Icon }) => {
        const to = path + "?" + query;
        return (
          <Link
            key={path}
            to={to}
            state={state}
            className="ed-button ed-secondary"
            onClick={(event) => {
              if (confirmNavigation?.(() => void navigate(to, { state }))) event.preventDefault();
              else if (
                !event.metaKey &&
                !event.ctrlKey &&
                !event.shiftKey &&
                !event.altKey &&
                event.button === 0
              )
                onCreate?.();
            }}
          >
            <Icon /> {label}
          </Link>
        );
      })}
    </div>
  );
}
