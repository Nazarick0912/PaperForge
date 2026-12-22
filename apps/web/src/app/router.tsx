import { lazy, Suspense } from "react";
import { Route, Routes } from "react-router";

import { AppShell } from "../components/layout/AppShell";
import { DashboardPage } from "../features/dashboard/DashboardPage";
import { EditorPage } from "../features/editor/EditorPage";
import { ExamPage } from "../features/exam/ExamPage";
import { IngestionPage } from "../features/ingestion/IngestionPage";
import { QuizPage } from "../features/quiz/QuizPage";
import { SlidesPage } from "../features/slides/SlidesPage";
import { NotFoundPage } from "../pages/NotFoundPage";

const PrototypeApp = lazy(() => import("../features/prototype/PrototypeApp"));

export function AppRouter() {
  return (
    <Routes>
      <Route
        path="prototype/*"
        element={
          <Suspense fallback={<p role="status">Opening PaperForge…</p>}>
            <PrototypeApp />
          </Suspense>
        }
      />
      <Route element={<AppShell />}>
        <Route index element={<DashboardPage />} />
        <Route path="exam" element={<ExamPage />} />
        <Route path="quiz" element={<QuizPage />} />
        <Route path="editor" element={<EditorPage />} />
        <Route path="editor/:assessmentId" element={<EditorPage />} />
        <Route path="slides" element={<SlidesPage />} />
        <Route path="ingestion" element={<IngestionPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
