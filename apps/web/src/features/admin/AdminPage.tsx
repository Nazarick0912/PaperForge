import { ArrowLeft } from "lucide-react";
import { useEffect } from "react";
import { Link } from "react-router";

import { PageHeader } from "../../components/studio";
import { AccountMenu, useAuth } from "../auth";
import { SystemDiagnosticsPanel } from "./SystemDiagnosticsPanel";
import { UserDirectoryTable } from "./UserDirectoryTable";
import { useAdminConsole } from "./useAdminConsole";

export function AdminPage() {
  const { user } = useAuth();
  const consoleState = useAdminConsole();

  useEffect(() => {
    const previous = document.title;
    document.title = "Admin · PaperForge";
    return () => {
      document.title = previous;
    };
  }, []);

  return (
    <main className="ed-root mx-auto w-full max-w-6xl space-y-6 px-4 py-6 sm:px-6 sm:py-8">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-3">
        <Link
          to="/"
          className="inline-flex w-fit items-center gap-2 rounded-lg text-sm font-medium text-ed-ink-3 underline-offset-4 hover:text-ed-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ed-accent"
        >
          <ArrowLeft aria-hidden="true" className="size-4 shrink-0" />
          Back to educator workspace
        </Link>
        <div className="col-start-2 row-span-2">
          <AccountMenu placement="topbar" />
        </div>
        <PageHeader title="Admin" />
      </div>
      <UserDirectoryTable
        users={consoleState.users}
        currentUserId={user?.id}
        reloadUsers={consoleState.reloadUsers}
        pendingUserIds={consoleState.pendingUserIds}
        rowErrors={consoleState.rowErrors}
        updateUser={consoleState.updateUser}
        deleteUser={consoleState.deleteUser}
      />
      <SystemDiagnosticsPanel
        diagnostics={consoleState.diagnostics}
        refreshDiagnostics={consoleState.refreshDiagnostics}
      />
    </main>
  );
}
