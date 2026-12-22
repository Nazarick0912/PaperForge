import { useEffect, type ReactNode } from "react";
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  FilePenLine,
  FileText,
  LayoutDashboard,
  LibraryBig,
  LoaderCircle,
  Plus,
  Presentation,
  Upload,
} from "lucide-react";
import { useEntryScroll } from "../ui/entry";
import { Link, NavLink, useLocation, useNavigate } from "react-router";
import { Menu, Popover, Toaster } from "../ui";
import { currentDoc, useWorkspace } from "../store";

const navigation = [
  { path: "", label: "Dashboard", icon: LayoutDashboard },
  { path: "sources", label: "Source Library", icon: LibraryBig },
  { path: "exams", label: "Exams", icon: FileText },
  { path: "quizzes", label: "Quizzes", icon: ClipboardList },
  { path: "slides", label: "Slides", icon: Presentation },
];
function NewMenu() {
  const navigate = useNavigate();
  return (
    <Menu
      label="New"
      trigger={
        <button className="ed-new" type="button" title="New" aria-label="New">
          <Plus size={19} />
          <span className="ed-wide">New</span>
          <ChevronDown className="ed-wide ml-auto" size={16} />
        </button>
      }
      items={[
        {
          label: "Exam",
          icon: <FilePenLine />,
          onSelect: () => navigate("/prototype/exams/new", { state: { fromStudio: true } }),
        },
        {
          label: "Quiz",
          icon: <ClipboardList />,
          onSelect: () => navigate("/prototype/quizzes/new", { state: { fromStudio: true } }),
        },
        {
          label: "Slide deck",
          icon: <Presentation />,
          onSelect: () => navigate("/prototype/slides/new", { state: { fromStudio: true } }),
        },
        {
          label: "Upload source",
          icon: <Upload />,
          onSelect: () => navigate("/prototype/sources?upload=1"),
        },
      ]}
    />
  );
}
function Status() {
  return (
    <Popover
      label="Service status"
      className="w-80"
      trigger={
        <button
          type="button"
          className="ed-account"
          title="Dr Aina Rahman · Ready"
          aria-label="Dr Aina Rahman, Ready"
        >
          <span className="relative grid size-8 shrink-0 place-items-center rounded-full bg-ed-board-2 text-xs font-semibold">
            AR
            <span className="ed-dot absolute right-0 bottom-0 ring-2 ring-ed-board" />
          </span>
          <span className="ed-wide text-left font-medium">
            Dr Aina Rahman
            <span className="flex items-center gap-1.5 text-xs font-normal text-ed-board-ink-2">
              Ready
            </span>
          </span>
          <ChevronUp className="ed-wide ml-auto" size={16} />
        </button>
      }
    >
      <StatusDetails />
    </Popover>
  );
}
function StatusDetails() {
  return (
    <>
      <h2 className="mb-3 text-base font-semibold">Service status</h2>
      <dl className="grid gap-2 text-[13px]">
        {["Question writing", "Document reading", "Saving"].map((s) => (
          <div className="flex items-center justify-between gap-2" key={s}>
            <dt>{s}</dt>
            <dd className="flex items-center gap-1 text-ed-accent">
              <span className="size-1.5 rounded-full bg-ed-ok" />
              Working normally
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 border-t border-ed-line pt-3 text-xs text-ed-ink-3">
        Last checked at{" "}
        {new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}
      </p>
    </>
  );
}
export function Shell({ children }: { children: ReactNode }) {
  const { pathname, search } = useLocation();
  const [section = "", id, extra] = pathname.replace(/\/+$/, "").split("/").slice(2);
  const workspace = useWorkspace();
  const reading =
    section === "sources" && new URLSearchParams(search).has("upload")
      ? []
      : workspace.sources.filter((source) => source.status === "processing");
  const studio = !!id && !extra && ["exams", "quizzes", "slides"].includes(section);
  const hub = navigation.find((item) => item.path === section);
  const title = studio
    ? id === "new"
      ? (
          { exams: "New exam", quizzes: "New quiz", slides: "New slide deck" } as Record<
            string,
            string
          >
        )[section]
      : currentDoc(workspace, id)?.title || hub?.label
    : id
      ? "Page not found"
      : hub?.label;
  useEffect(() => {
    const previous = document.title;
    document.title = (title ?? "Page not found") + " · PaperForge";
    return () => {
      document.title = previous;
    };
  }, [title]);
  const restore = useEntryScroll("page");
  const remember = !studio || id === "new";
  useEffect(() => {
    document.documentElement.scrollTop = 0;
  }, [pathname]);
  useEffect(() => {
    if (remember) return restore(document.documentElement);
  }, [restore, remember]);
  return (
    <div className={"ed-root ed-shell " + (studio ? "ed-studio" : "")}>
      <a
        className="fixed -top-20 left-3 z-50 rounded bg-ed-surface px-4 py-2 focus:top-2"
        href="#ed-main"
      >
        Skip to content
      </a>
      <aside className="ed-board print:hidden">
        <div className="ed-brand">
          <Link to="/prototype" aria-label="PaperForge" title="PaperForge" className="ed-wordmark">
            <span className="ed-brand-icon">
              <BookOpen aria-hidden="true" size={16} strokeWidth={1.8} />
            </span>
            <span className="ed-wide">PaperForge</span>
          </Link>
        </div>
        <NewMenu />
        <nav aria-label="Main" className="ed-navigation">
          {navigation.map(({ path, label, icon: Icon }) => (
            <NavLink
              key={path}
              to={path ? "/prototype/" + path : "/prototype"}
              end={!path}
              title={label}
              aria-label={label}
            >
              <Icon size={19} strokeWidth={1.8} />
              <span className="ed-wide">
                {path === "sources" ? (
                  <>
                    <span className="sm:hidden">Sources</span>
                    <span className="hidden sm:inline">{label}</span>
                  </>
                ) : (
                  label
                )}
              </span>
            </NavLink>
          ))}
        </nav>
        <Status />
      </aside>
      <main tabIndex={-1} id="ed-main" className="min-w-0 flex-1">
        {children}
      </main>
      <Toaster>
        {reading.length > 0 && (
          <div
            role="status"
            className="flex min-w-0 items-center gap-2 rounded-ed-control border border-ed-line bg-ed-surface px-3 py-2 text-[13px] shadow-ed-paper"
          >
            <LoaderCircle
              aria-hidden="true"
              size={16}
              className="shrink-0 motion-safe:animate-spin"
            />
            <span className="truncate">
              {reading.length === 1
                ? reading[0]!.statusNote + " · " + reading[0]!.title
                : "Reading " + reading.length + " documents"}
            </span>
          </div>
        )}
      </Toaster>
    </div>
  );
}
