// The app's frame (sidebar, top bar, log console) and its routes, one page per
// route.
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { AppStatus } from './components/AppStatus.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { LogConsole } from './components/LogConsole.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { TopBar } from './components/TopBar.tsx';
import { RunPathView } from './views/path/RunPathView.tsx';
import { RunDetailView } from './views/RunsView.tsx';
import { RoutineEditorView } from './views/routines/RoutineEditorView.tsx';
import { RoutinesView } from './views/routines/RoutinesView.tsx';
import { AccessibilityView } from './views/AccessibilityView.tsx';
import { AndroidView } from './views/AndroidView.tsx';
import { HistoryView } from './views/HistoryView.tsx';
import { ProjectView } from './views/ProjectView.tsx';
import { ResultsView } from './views/ResultsView.tsx';
import { PlanEditorView } from './views/plans/PlanEditorView.tsx';
import { PlansView } from './views/plans/PlansView.tsx';

export function App() {
  const { pathname } = useLocation();
  return (
    <div className="shell">
      <Sidebar />
      <TopBar />
      <main className="shell__main">
        {/* Keyed by route: a page that crashed recovers when you navigate away. */}
        <ErrorBoundary key={pathname}>
        <Routes>
          <Route path="/" element={<Navigate to="/project" replace />} />
          <Route path="/project" element={<ProjectView />} />
          <Route path="/routines" element={<RoutinesView />} />
          <Route path="/routines/new" element={<RoutineEditorView />} />
          <Route path="/routines/flow/:flowId" element={<RoutineEditorView />} />
          <Route path="/plans" element={<PlansView />} />
          <Route path="/plans/new" element={<PlanEditorView key="new" />} />
          <Route path="/plans/:planId" element={<PlanEditorView />} />
          <Route path="/history" element={<HistoryView />} />
          <Route path="/accessibility" element={<AccessibilityView />} />
          <Route path="/android" element={<AndroidView />} />
          <Route path="/results/:id" element={<ResultsView />} />
          <Route path="/runs/:id" element={<RunDetailView />} />
          <Route path="/runs/:id/path/:deviceId" element={<RunPathView />} />
          <Route path="*" element={<Navigate to="/project" replace />} />
        </Routes>
        </ErrorBoundary>
      </main>
      <LogConsole />
      <AppStatus />
    </div>
  );
}
