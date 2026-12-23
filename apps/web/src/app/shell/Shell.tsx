import { useEffect, useState, type ReactNode } from "react";
import { BookOpen, ChevronDown, LayoutDashboard, LibraryBig, Plus, Upload } from "lucide-react";
import { docTitle, moduleIcons } from "../../components/studio/documents";
import { useEntryScroll } from "../../components/studio/entry";
import { Link, NavLink, useLocation, useNavigate } from "react-router";
import { Menu, Toaster } from "../../components/studio";
import { AccountMenu } from "../../features/auth";
import { getHealth } from "../../lib/api/health";
import { useWorkspace, draftDoc } from "../../lib/workspace";

const navigation = [
  { path: "", label: "Dashboard", icon: LayoutDashboard },
  { path: "sources", label: "Source Library", icon: LibraryBig },
  { path: "exams", label: "Exams", icon: moduleIcons.exam },
  { path: "quizzes", label: "Quizzes", icon: moduleIcons.quiz },
  { path: "slides", label: "Slides", icon: moduleIcons.slides },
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
          icon: <moduleIcons.exam />,
          onSelect: () => navigate("/exams/new", { state: { fromStudio: true } }),
        },
        {
          label: "Quiz",
          icon: <moduleIcons.quiz />,
          onSelect: () => navigate("/quizzes/new", { state: { fromStudio: true } }),
        },
        {
          label: "Slide deck",
          icon: <moduleIcons.slides />,
          onSelect: () => navigate("/slides/new", { state: { fromStudio: true } }),
        },
        {
          label: "Upload source",
          icon: <Upload />,
          onSelect: () => navigate("/sources?upload=1"),
        },
      ]}
    />
  );
}
function Status() {
  const [status, setStatus] = useState("Checking");
  useEffect(() => {
    let timer: number | undefined;
    let controller: AbortController | undefined;
    function stop() {
      window.clearTimeout(timer);
      controller?.abort();
    }
    function poll() {
      stop();
      if (document.hidden) return;
      controller = new AbortController();
      const { signal } = controller;
      void getHealth({ signal })
        .then(
          () => {
            if (!signal.aborted) setStatus("Connected");
          },
          () => {
            if (!signal.aborted) setStatus("Can't reach PaperForge");
          },
        )
        .finally(() => {
          if (!signal.aborted) timer = window.setTimeout(poll, 60000);
        });
    }
    poll();
    document.addEventListener("visibilitychange", poll);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", poll);
    };
  }, []);
  return (
    <footer className="ed-footer">
      <span
        role="status"
        title={"Service: " + status}
        className="ed-service relative flex items-center gap-2 text-xs text-ed-board-ink-2"
      >
        <span
          className={
            "size-2 shrink-0 rounded-full " +
            (status === "Connected"
              ? "bg-green-400"
              : status === "Checking"
                ? "bg-slate-400"
                : "bg-amber-400")
          }
        />
        <span className="sr-only">Service: </span>
        <span className="ed-health">{status}</span>
      </span>
      <AccountMenu />
    </footer>
  );
}
export function Shell({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const [section = "", id, extra] = pathname.replace(/\/+$/, "").split("/").slice(1);
  const workspace = useWorkspace();
  const studio = !!id && !extra && ["exams", "quizzes", "slides"].includes(section);
  const hub = navigation.find((item) => item.path === section);
  const current =
    studio &&
    id &&
    (Object.hasOwn(workspace.docs, id) || Object.hasOwn(workspace.workingCopies, id))
      ? draftDoc(workspace, id)
      : undefined;
  const title =
    section === "editor" && id && !extra
      ? "Assessment editor"
      : studio
        ? id === "new"
          ? (
              { exams: "New exam", quizzes: "New quiz", slides: "New slide deck" } as Record<
                string,
                string
              >
            )[section]
          : current
            ? docTitle(current)
            : hub?.label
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
    <div
      className={"ed-root ed-shell " + (studio ? "ed-studio" : "")}
      data-editor={studio && id !== "new" ? section : undefined}
    >
      <a
        className="fixed -top-20 left-3 z-50 rounded bg-ed-surface px-4 py-2 focus:top-2"
        href="#ed-main"
      >
        Skip to content
      </a>
      <aside className="ed-board print:hidden">
        <div className="ed-brand">
          <Link to="/" aria-label="PaperForge" title="PaperForge" className="ed-wordmark">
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
              to={path ? "/" + path : "/"}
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
      <Toaster />
    </div>
  );
}
