import { useCallback, useEffect, useRef, useState } from "react";

import * as api from "../../lib/api/admin";
import { isApiClientError, outcomeUnknown } from "../../lib/api/errors";
import type { AdminUserUpdate } from "@paperforge/shared";
import { CONNECTION_ERROR, useAuth } from "../auth";

export interface Loadable<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
}

function useAdminResource<T>(load: (signal: AbortSignal) => Promise<T>, failure: string) {
  const { refresh } = useAuth();
  const [state, setState] = useState<Loadable<T>>({ data: null, loading: true, error: null });
  const request = useRef<AbortController | null>(null);

  const start = useCallback(() => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    void load(controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        request.current = null;
        setState({ data, loading: false, error: null });
      },
      (error) => {
        if (controller.signal.aborted) return;
        request.current = null;
        if (isApiClientError(error) && (error.status === 401 || error.status === 403))
          void refresh();
        setState((previous) => ({ ...previous, loading: false, error: failure }));
      },
    );
  }, [load, failure, refresh]);

  useEffect(() => {
    start();
    return () => request.current?.abort();
  }, [start]);

  function reload() {
    setState((previous) => ({ ...previous, loading: true, error: null }));
    start();
  }

  function applyChange(change: (data: T) => T) {
    setState((previous) => ({
      ...previous,
      data: previous.data === null ? null : change(previous.data),
    }));
    // Preserve a pending reload, but fetch a snapshot taken after the mutation.
    if (request.current) start();
  }

  return { state, reload, applyChange };
}

function describeRowError(error: unknown) {
  if (isApiClientError(error)) {
    if (error.status === 409)
      return error.apiCode
        ? error.message
        : "The account couldn't be changed right now. Try again.";
    if (error.status === 404) return "This account no longer exists.";
    if (error.kind === "network" || error.kind === "timeout") return CONNECTION_ERROR;
  }
  return "The change wasn't saved. Try again.";
}

export function useAdminConsole() {
  const { user, refresh } = useAuth();
  const users = useAdminResource(api.listUsers, "Unable to load accounts. Try again.");
  const diagnostics = useAdminResource(
    api.getDiagnostics,
    "Unable to load diagnostics. Try again.",
  );
  const pending = useRef(new Map<string, AbortController>());
  const [pendingUserIds, setPendingUserIds] = useState<ReadonlySet<string>>(new Set());
  const [rowErrors, setRowErrors] = useState<Readonly<Record<string, string>>>({});

  useEffect(() => {
    const requests = pending.current;
    return () => {
      for (const controller of requests.values()) controller.abort();
    };
  }, []);

  async function mutate(id: string, patch: AdminUserUpdate | null): Promise<boolean> {
    if (user?.role !== "admin" || user.id === id || pending.current.has(id)) return false;
    const controller = new AbortController();
    pending.current.set(id, controller);
    setPendingUserIds(new Set(pending.current.keys()));
    setRowErrors((previous) => {
      const next = { ...previous };
      delete next[id];
      return next;
    });

    let updated: Awaited<ReturnType<typeof api.updateUser>> | undefined;
    try {
      if (patch === null) await api.deleteUser(id, controller.signal);
      else updated = await api.updateUser(id, patch, controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return false;
      const status = isApiClientError(error) ? error.status : undefined;
      if (status === 401 || status === 403) void refresh();
      if (status !== 404 || patch !== null) {
        setRowErrors((previous) => ({ ...previous, [id]: describeRowError(error) }));
        if (status === 404 || outcomeUnknown(error)) users.reload();
        return false;
      }
      // A missing account already satisfies the delete request.
    } finally {
      pending.current.delete(id);
      if (!controller.signal.aborted) setPendingUserIds(new Set(pending.current.keys()));
    }

    if (controller.signal.aborted) return false;
    users.applyChange((rows) =>
      updated
        ? rows.map((row) => (row.id === id ? updated : row))
        : rows.filter((row) => row.id !== id),
    );
    diagnostics.reload();
    return true;
  }

  return {
    users: users.state,
    diagnostics: diagnostics.state,
    reloadUsers: users.reload,
    refreshDiagnostics: diagnostics.reload,
    pendingUserIds,
    rowErrors,
    updateUser: (id: string, patch: AdminUserUpdate) => mutate(id, patch),
    deleteUser: (id: string) => mutate(id, null),
  };
}
