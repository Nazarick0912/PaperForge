import { moduleIcons } from "./documents";
import type { SourceDocument, SourceRetrieval } from "@paperforge/shared";
import { Link, useNavigate } from "react-router";

const actions = [
  { label: "Create exam", path: "/exams/new", Icon: moduleIcons.exam },
  { label: "Create quiz", path: "/quizzes/new", Icon: moduleIcons.quiz },
  { label: "Create slides", path: "/slides/new", Icon: moduleIcons.slides },
];

export function canCreateFrom(source: SourceDocument, readiness?: SourceRetrieval["readiness"]) {
  return (
    source.status !== "unusable" && readiness?.state !== "unusable" && source.segments.length > 0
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
            replace={false}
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
