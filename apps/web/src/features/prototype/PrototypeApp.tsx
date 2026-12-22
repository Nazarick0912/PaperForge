import { Route, Routes, useLocation } from "react-router";
import "katex/dist/katex.min.css";
import { Shell } from "./shell/Shell";
import { DashboardPage } from "./dashboard";
import { SourcesPage } from "./sources";
import { ExamHub, ExamComposer, ExamEditor } from "./exam";
import { QuizHub, QuizComposer, QuizEditor } from "./quiz";
import { SlidesHub, SlidesComposer, SlidesEditor } from "./slides";

export default function PrototypeApp() {
  const { key } = useLocation();
  return (
    <Shell>
      <Routes>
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

        <Route
          path="*"
          element={
            <div className="p-8">
              <h1 className="text-xl font-semibold">Page not found</h1>
              <p>Choose a section from the navigation to continue.</p>
            </div>
          }
        />
      </Routes>
    </Shell>
  );
}
