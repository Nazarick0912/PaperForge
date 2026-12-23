import { Fragment, useId, useRef, useState } from "react";

import { Button, Chip } from "../../components/studio";
import type { AdminUserSummary, AdminUserUpdate } from "@paperforge/shared";
import type { useAdminConsole } from "./useAdminConsole";

type UserDirectoryProps = Pick<
  ReturnType<typeof useAdminConsole>,
  "users" | "reloadUsers" | "pendingUserIds" | "rowErrors" | "updateUser" | "deleteUser"
> & { currentUserId: string | undefined };

type AccountAction = {
  label: string;
  title: string;
  consequence: string;
  success: string;
  patch: AdminUserUpdate | null;
};

function accountActions({ displayName: name, role, disabled, counts }: AdminUserSummary) {
  const roleAction: AccountAction =
    role === "admin"
      ? {
          label: "Make educator",
          title: `Make ${name} an educator`,
          consequence: `${name} will lose access to account management and system status.`,
          success: `${name} is now an educator.`,
          patch: { role: "educator" },
        }
      : {
          label: "Make admin",
          title: `Make ${name} an admin`,
          consequence: `${name} will be able to manage accounts and see system status.`,
          success: `${name} is now an admin.`,
          patch: { role: "admin" },
        };
  const statusAction: AccountAction = disabled
    ? {
        label: "Enable",
        title: `Enable ${name}`,
        consequence: `${name} will be able to sign in again.`,
        success: `${name} can now sign in.`,
        patch: { disabled: false },
      }
    : {
        label: "Disable",
        title: `Disable ${name}`,
        consequence: `${name} will be signed out and cannot sign in until you enable the account.`,
        success: `${name}’s account is disabled.`,
        patch: { disabled: true },
      };
  const content = describeContent(counts);
  return {
    role: roleAction,
    status: statusAction,
    delete: {
      label: "Delete",
      title: `Delete ${name}`,
      consequence: `${content ? `This account has ${content}. ` : ""}This can't be undone.`,
      success: `${name}’s account was deleted.`,
      patch: null,
    },
  } satisfies Record<string, AccountAction>;
}

type ActionKind = keyof ReturnType<typeof accountActions>;
type Confirmation = { id: string; kind: ActionKind; patch: AdminUserUpdate | null };

function describeContent({
  courses,
  sources,
  assessments,
  slideDecks,
}: AdminUserSummary["counts"]) {
  const counts: ReadonlyArray<readonly [number, string]> = [
    [courses, "course"],
    [sources, "source"],
    [assessments, "assessment"],
    [slideDecks, "slide deck"],
  ];
  return counts
    .filter(([count]) => count > 0)
    .map(([count, label]) => `${count} ${label}${count === 1 ? "" : "s"}`)
    .join(", ");
}

export function UserDirectoryTable({
  users,
  currentUserId,
  reloadUsers,
  pendingUserIds,
  rowErrors,
  updateUser,
  deleteUser,
}: UserDirectoryProps) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const restoreFocus = useRef<Confirmation | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [actionNotice, setActionNotice] = useState("");
  const [refreshRequested, setRefreshRequested] = useState(false);

  const target = users.data?.find((user) => user.id === confirmation?.id);
  if (
    confirmation &&
    (!target ||
      target.id === currentUserId ||
      (confirmation.patch?.role !== undefined && confirmation.patch.role === target.role) ||
      (confirmation.patch?.disabled !== undefined &&
        confirmation.patch.disabled === target.disabled))
  )
    setConfirmation(null);

  function cancel(confirmation: Confirmation) {
    restoreFocus.current = confirmation;
    setConfirmation(null);
  }

  async function confirm(confirmation: Confirmation, action: AccountAction) {
    const { id } = confirmation;
    setActionNotice("");
    const saved = action.patch === null ? await deleteUser(id) : await updateUser(id, action.patch);
    if (!saved) return;
    if (action.patch === null) heading.current?.focus();
    else restoreFocus.current = confirmation;
    setConfirmation((current) => (current === confirmation ? null : current));
    setActionNotice(action.success);
  }

  return (
    <section
      aria-labelledby={`${id}-heading`}
      className="min-w-0 rounded-xl border border-ed-line bg-ed-surface"
    >
      <div className="flex items-center justify-between gap-3 px-4 py-4 sm:px-5">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2
            ref={heading}
            id={`${id}-heading`}
            tabIndex={-1}
            className="rounded text-lg font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ed-accent"
          >
            Users and roles
          </h2>
          {users.data && <Chip>{users.data.length}</Chip>}
        </div>
        <Button
          compact
          variant="secondary"
          disabled={users.loading}
          onClick={() => {
            setRefreshRequested(true);
            reloadUsers();
          }}
          aria-label={users.error ? undefined : "Refresh users"}
        >
          {users.error ? "Retry users" : users.loading && users.data ? "Refreshing…" : "Refresh"}
        </Button>
      </div>
      <p role="status" className="sr-only">
        {refreshRequested && !users.loading && !users.error ? "User directory refreshed." : ""}
      </p>
      <p role="status" className="sr-only">
        {actionNotice}
      </p>
      {users.loading && (
        <p role="status" className="px-4 pb-4 text-sm text-ed-ink-3 sm:px-5">
          {users.data ? "Refreshing users…" : "Loading users…"}
        </p>
      )}
      {users.error && (
        <p role="alert" className="px-4 pb-4 text-sm text-ed-danger sm:px-5">
          {users.error} {users.data && "Showing the last loaded users."}
        </p>
      )}
      {users.data?.length === 0 && (
        <p className="px-4 pb-4 text-sm text-ed-ink-3 sm:px-5">No users yet.</p>
      )}
      {users.data && users.data.length > 0 && (
        <div
          role="region"
          aria-labelledby={`${id}-heading`}
          tabIndex={0}
          className="max-w-full md:overflow-x-auto rounded-b-xl focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ed-accent"
        >
          <table
            role="table"
            className="w-full text-left text-sm max-md:block md:min-w-[856px] md:table-fixed"
          >
            <caption className="sr-only">User accounts, roles, status and content</caption>
            <thead role="rowgroup" className="border-y border-ed-line bg-ed-canvas max-md:sr-only">
              <tr role="row">
                <th
                  role="columnheader"
                  scope="col"
                  className="w-44 px-4 py-2.5 font-semibold sm:px-5 lg:w-[24%]"
                >
                  User
                </th>
                <th role="columnheader" scope="col" className="w-24 px-2 py-2.5 font-semibold">
                  Role
                </th>
                <th role="columnheader" scope="col" className="w-24 px-2 py-2.5 font-semibold">
                  Status
                </th>
                <th role="columnheader" scope="col" className="px-2 py-2.5 font-semibold">
                  Content
                </th>
                <th
                  role="columnheader"
                  scope="col"
                  className="w-80 px-4 py-2.5 font-semibold sm:px-5"
                >
                  Actions
                </th>
              </tr>
            </thead>
            <tbody
              role="rowgroup"
              className="divide-y divide-ed-line max-md:block max-md:border-t max-md:border-ed-line"
            >
              {users.data.map((user) => {
                const { id: userId, displayName, email, role, disabled, counts } = user;
                const ownRow = userId === currentUserId;
                const pending = pendingUserIds.has(userId);
                const confirming = confirmation?.id === userId ? confirmation : null;
                const content = describeContent(counts);
                const actions = accountActions(user);
                const ownHintId = ownRow ? `${id}-self-hint` : undefined;
                return (
                  <Fragment key={userId}>
                    <tr
                      role="row"
                      className="max-md:flex max-md:flex-wrap max-md:items-start max-md:gap-x-2 max-md:gap-y-2 max-md:px-4 max-md:py-3 sm:max-md:px-5"
                    >
                      <th
                        role="rowheader"
                        scope="row"
                        className="text-left align-top font-normal [overflow-wrap:anywhere] max-md:basis-full md:px-5 md:py-3"
                      >
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                          <span
                            className={`min-w-0 font-semibold ${disabled ? "text-ed-ink-3" : ""}`}
                          >
                            {displayName}
                          </span>
                          {ownRow && <Chip>You</Chip>}
                        </div>
                        <div className="mt-0.5 text-[13px] text-ed-ink-3">{email}</div>
                      </th>
                      <td role="cell" className="align-top md:px-2 md:py-3">
                        <Chip
                          className={role === "admin" ? "bg-ed-accent-soft text-ed-accent" : ""}
                        >
                          {role === "admin" ? "Admin" : "Educator"}
                        </Chip>
                      </td>
                      <td role="cell" className="align-top md:px-2 md:py-3">
                        <Chip className={disabled ? "" : "bg-ed-ok-soft text-ed-ok"}>
                          {disabled ? "Disabled" : "Active"}
                        </Chip>
                      </td>
                      <td
                        role="cell"
                        className="align-top text-ed-ink-3 max-md:basis-full md:px-2 md:py-3"
                      >
                        {content || "None yet"}
                      </td>
                      <td
                        role="cell"
                        className="min-w-0 align-top max-md:basis-full md:px-5 md:py-3"
                      >
                        {!confirming && (
                          <div className="flex flex-wrap gap-1.5">
                            {(["role", "status", "delete"] as const).map((kind) => {
                              const action = actions[kind];
                              return (
                                <Button
                                  key={kind}
                                  ref={(element) => {
                                    if (
                                      element &&
                                      restoreFocus.current?.id === userId &&
                                      restoreFocus.current.kind === kind
                                    ) {
                                      restoreFocus.current = null;
                                      element.focus();
                                    }
                                  }}
                                  variant="secondary"
                                  compact
                                  className={kind === "delete" ? "text-ed-danger!" : undefined}
                                  disabled={
                                    ownRow ||
                                    pending ||
                                    Boolean(confirmation && pendingUserIds.has(confirmation.id))
                                  }
                                  aria-describedby={ownHintId}
                                  aria-label={action.title}
                                  onClick={() =>
                                    setConfirmation({ id: userId, kind, patch: action.patch })
                                  }
                                >
                                  {action.label}
                                </Button>
                              );
                            })}
                          </div>
                        )}
                        {ownRow && (
                          <p id={ownHintId} className="mt-2 text-[13px] text-ed-ink-3">
                            You can't change your own account here.
                          </p>
                        )}
                      </td>
                    </tr>
                    {confirming && (
                      <tr role="row" className="max-md:block">
                        <td
                          role="cell"
                          colSpan={5}
                          className="bg-ed-canvas max-md:block px-4 py-3 sm:px-5"
                        >
                          <div
                            className="flex max-w-[calc(100vw-4.5rem)] flex-wrap items-center justify-between gap-3 lg:max-w-none"
                            onKeyDown={(event) => {
                              if (event.key === "Escape" && !pending) cancel(confirming);
                            }}
                          >
                            <p className="min-w-0 [overflow-wrap:anywhere]">
                              <strong className="font-semibold">
                                {actions[confirming.kind].title}?
                              </strong>{" "}
                              {actions[confirming.kind].consequence}
                            </p>
                            <div className="flex flex-wrap gap-2">
                              <Button
                                autoFocus
                                variant="secondary"
                                compact
                                disabled={pending}
                                onClick={() => cancel(confirming)}
                              >
                                Cancel
                              </Button>
                              <Button
                                variant={
                                  confirming.kind === "delete" ||
                                  actions[confirming.kind].patch?.disabled === true
                                    ? "danger"
                                    : "primary"
                                }
                                compact
                                disabled={pending}
                                onClick={() => void confirm(confirming, actions[confirming.kind])}
                              >
                                {pending
                                  ? confirming.kind === "delete"
                                    ? "Deleting…"
                                    : "Saving…"
                                  : confirming.kind === "delete"
                                    ? "Delete account"
                                    : actions[confirming.kind].label}
                              </Button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                    {rowErrors[userId] && (
                      <tr role="row" className="max-md:block">
                        <td role="cell" colSpan={5} className="max-md:block px-4 py-2 sm:px-5">
                          <p
                            role="alert"
                            className="sticky left-4 max-w-[calc(100vw-4.5rem)] text-sm text-ed-danger sm:left-5 lg:max-w-none"
                          >
                            {rowErrors[userId]}
                          </p>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
