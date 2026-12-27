import { UploadProvider } from "../components/studio/Upload";
import { lazy as reactLazy, type ComponentType, Suspense, useEffect, useState } from "react";
import { Route, Routes, Navigate, Outlet, useLocation, useParams, Link } from "react-router";
import { AssessmentIdSchema } from "@paperforge/shared";
import { AuthProvider, LoginPage, RegisterPage, RequireAdmin, RequireAuth } from "../features/auth";
import { getAssessment } from "../lib/api/assessments";
import { isApiClientError } from "../lib/api/errors";
import { Shell } from "./shell/Shell";
import { NotFoundPage } from "../pages/NotFoundPage";
import "katex/dist/katex.min.css";
import "../styles/paper-font.css";

// Tag import failures here so recovery does not depend on a browser's error wording.
function lazy(load: () => Promise<{ default: ComponentType }>) {
  return reactLazy(async () => {
    try {
      return await load();
    } catch (cause) {
      const failure = new Error("Route import failed", { cause });
      failure.name = "ChunkLoadError";
      throw failure;
    }
  });
}
const DashboardPage = lazy(async () => ({
  default: (await import("../features/dashboard")).DashboardPage,
}));
const TermsPage = lazy(async () => ({ default: (await import("../pages/PolicyPage")).TermsPage }));
const PrivacyPage = lazy(async () => ({
  default: (await import("../pages/PolicyPage")).PrivacyPage,
}));
const SourcesPage = lazy(async () => ({
  default: (await import("../features/sources")).SourcesPage,
}));
const AdminPage = lazy(async () => ({ default: (await import("../features/admin")).AdminPage }));
const ExamHub = lazy(async () => ({ default: (await import("../features/exam")).ExamHub }));
const ExamComposer = lazy(async () => ({
  default: (await import("../features/exam")).ExamComposer,
}));
const ExamEditor = lazy(async () => ({ default: (await import("../features/exam")).ExamEditor }));
const QuizHub = lazy(async () => ({ default: (await import("../features/quiz")).QuizHub }));
const QuizComposer = lazy(async () => ({
  default: (await import("../features/quiz")).QuizComposer,
}));
const QuizEditor = lazy(async () => ({ default: (await import("../features/quiz")).QuizEditor }));
const SlidesHub = lazy(async () => ({ default: (await import("../features/slides")).SlidesHub }));
const SlidesComposer = lazy(async () => ({
  default: (await import("../features/slides")).SlidesComposer,
}));
const SlidesEditor = lazy(async () => ({
  default: (await import("../features/slides")).SlidesEditor,
}));
function EditorRedirect() {
  const { id = "" } = useParams();
  return <ResolveAssessment key={id} id={id} />;
}
function ResolveAssessment({ id }: { id: string }) {
  const [path, setPath] = useState("");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const valid = AssessmentIdSchema.safeParse(id).success;
  useEffect(() => {
    if (!valid) return;
    const controller = new AbortController();
    void getAssessment(id, controller.signal).then(
      ({ value: a }) => {
        if (!controller.signal.aborted)
          setPath((a.kind === "exam" ? "/exams/" : "/quizzes/") + a.id);
      },
      (e) => {
        if (!controller.signal.aborted)
          setError(isApiClientError(e) && e.status !== 404 ? e.message : "Assessment not found.");
      },
    );
    return () => controller.abort();
  }, [id, valid, attempt]);
  if (path) return <Navigate replace to={path} />;
  if (!valid || error)
    return (
      <section className="p-8">
        <h1 role="alert">{error || "Assessment not found."}</h1>
        {valid && error !== "Assessment not found." && (
          <button
            onClick={() => {
              setError("");
              setAttempt((n) => n + 1);
            }}
          >
            Retry
          </button>
        )}
        <Link className="block underline" to="/">
          Return to Dashboard
        </Link>
      </section>
    );
  return <Loading />;
}
function Loading() {
  return (
    <p className="p-4" role="status">
      Loading…
    </p>
  );
}
export function AppRouter() {
  const { key } = useLocation();
  return (
    <AuthProvider>
      <UploadProvider>
        <Suspense fallback={<Loading />}>
          <Routes>
            <Route path="login" element={<LoginPage />} />
            <Route path="register" element={<RegisterPage />} />
            <Route path="terms" element={<TermsPage />} />
            <Route path="privacy" element={<PrivacyPage />} />
            <Route
              path="admin"
              element={
                <RequireAdmin>
                  <AdminPage />
                </RequireAdmin>
              }
            />
            <Route
              element={
                <RequireAuth>
                  <Shell>
                    <Suspense fallback={<Loading />}>
                      <Outlet />
                    </Suspense>
                  </Shell>
                </RequireAuth>
              }
            >
              <Route index element={<DashboardPage />} />
              <Route path="sources" element={<SourcesPage />} />
              <Route path="exams" element={<ExamHub />} />
              <Route path="exams/new" element={<ExamComposer key={key} />} />
              <Route path="exams/:id" element={<ExamEditor />} />
              <Route path="quizzes" element={<QuizHub />} />
              <Route path="quizzes/new" element={<QuizComposer key={key} />} />
              <Route path="quizzes/:id" element={<QuizEditor />} />
              <Route path="slides" element={<SlidesHub />} />
              <Route path="slides/new" element={<SlidesComposer key={key} />} />
              <Route path="slides/:id" element={<SlidesEditor />} />
              <Route path="editor" element={<Navigate replace to="/" />} />
              <Route path="editor/:id" element={<EditorRedirect />} />
              <Route path="exam" element={<Navigate replace to="/exams" />} />
              <Route path="quiz" element={<Navigate replace to="/quizzes" />} />
              <Route path="ingestion" element={<Navigate replace to="/sources" />} />
              <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Routes>
        </Suspense>
      </UploadProvider>
    </AuthProvider>
  );
}
