"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Copy, KeyRound, ShieldOff, UserPlus } from "lucide-react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ACTION_FAILED } from "@/lib/action-failed";
import type { Role } from "@/modules/auth/permissions";
import {
  changeRoleAction,
  clearTwoFactorAction,
  generateResetLinkAction,
  inviteUserAction,
  revokeInviteAction,
  setTwoFactorRequiredAction,
  setUsersGrantAction,
  setUserStatusAction,
} from "@/modules/users/actions";
import type { InviteRow, UserRow } from "@/modules/users/service";

const ROLE_NAME: Record<Role, string> = { OWNER: "Owner", DEVELOPER: "Developer", STAFF: "Staff" };
const ROLES: Role[] = ["OWNER", "DEVELOPER", "STAFF"];
const when = (d: Date | null) =>
  d
    ? new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Singapore" }).format(new Date(d))
    : "Never";

type Link = { title: string; url: string; expiresAt: Date };
type Confirm = { title: string; body: string; action: string; run: () => Promise<{ ok: boolean; error?: string }>; done: string };

export function UsersScreen({ users, invites, actor }: { users: UserRow[]; invites: InviteRow[]; actor: { id: string; role: Role } }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [status, setStatus] = useState<string>();
  const [error, setError] = useState<string>();
  const [link, setLink] = useState<Link>();
  const [confirm, setConfirm] = useState<Confirm>();
  const [inviteOpen, setInviteOpen] = useState(false);
  /** The invite form and the reset-link buttons aren't in a transition, so they track their own busy state. */
  const [working, setWorking] = useState(false);
  const inviteRoles: Role[] = actor.role === "OWNER" ? ROLES : ["STAFF"];

  /** Runs a server action; the server re-checks every rule, so a refusal shows its plain reason. */
  function run(fn: () => Promise<{ ok: boolean; error?: string }>, done: string) {
    setError(undefined);
    setStatus(undefined);
    startTransition(async () => {
      try {
        const r = await fn();
        if (!r.ok) setError(r.error ?? "That didn't work. Try again.");
        else setStatus(done);
      } catch {
        setError(ACTION_FAILED);
      }
      router.refresh();
    });
  }

  async function invite(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setError(undefined);
    setWorking(true);
    try {
      const email = String(form.get("email"));
      const r = await inviteUserAction({ email, role: String(form.get("role")) });
      if (!r.ok) return setError(r.error);
      setInviteOpen(false);
      setLink({ title: `Invite link for ${email.trim().toLowerCase()}`, url: r.url, expiresAt: r.expiresAt });
      router.refresh();
    } catch {
      setError(ACTION_FAILED);
    } finally {
      setWorking(false);
    }
  }

  async function resetLink(u: UserRow) {
    setError(undefined);
    setWorking(true);
    try {
      const r = await generateResetLinkAction({ userId: u.id });
      if (!r.ok) return setError(r.error);
      setLink({ title: `Password reset link for ${u.name}`, url: r.url, expiresAt: r.expiresAt });
    } catch {
      setError(ACTION_FAILED);
    } finally {
      setWorking(false);
    }
  }

  return (
    <div className="mx-auto max-w-[1280px]">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-heading text-[30px] leading-tight font-medium">Users & roles</h1>
          <p className="mt-1 max-w-[60ch] text-fg-2">
            Who can sign in to the admin and what they can do. Links are shown once: copy them and send them yourself (email sending comes later).
          </p>
        </div>
        <Button onClick={() => (setError(undefined), setInviteOpen(true))}>
          <UserPlus aria-hidden />
          Invite someone
        </Button>
      </div>

      <div className="mt-5 space-y-3" aria-live="polite">
        {error && <Alert>{error}</Alert>}
        {status && (
          <Alert tone="success" role="status">
            {status}
          </Alert>
        )}
      </div>

      <Card className="mt-5 overflow-x-auto">
        <table className="w-full min-w-[920px] text-left">
          <caption className="sr-only">Admin users</caption>
          <thead className="text-xs text-fg-2">
            <tr className="border-b border-line">
              {["Person", "Role", "Status", "Two-factor login", "Last sign-in", ""].map((h, i) => (
                <th key={i} scope="col" className="px-4 py-2.5 font-medium">
                  {h || <span className="sr-only">Actions</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {users.map((u) => (
              <tr key={u.id} className="align-top">
                <td className="px-4 py-3">
                  <p className="font-semibold">
                    {u.name}
                    {u.id === actor.id && <span className="ml-1.5 text-[12px] font-normal text-fg-2">(you)</span>}
                  </p>
                  <p className="text-[13px] text-fg-2">{u.email}</p>
                  {u.allowed.grant && (
                    <label className="mt-2 flex items-center gap-2 text-[13px]">
                      <input
                        type="checkbox"
                        className="size-4 accent-[var(--color-accent)]"
                        key={`grant-${u.grantedPermissions.includes("users.manage")}`}
                        defaultChecked={u.grantedPermissions.includes("users.manage")}
                        disabled={pending}
                        onChange={(e) => run(() => setUsersGrantAction({ userId: u.id, granted: e.target.checked }), "Saved.")}
                      />
                      Can manage Staff accounts
                    </label>
                  )}
                </td>
                <td className="px-4 py-3">
                  {u.allowed.changeRole && actor.role === "OWNER" ? (
                    <select
                      aria-label={`Role for ${u.name}`}
                      className="h-9 rounded-[6px] border border-field bg-surface-2 px-2 text-fg focus:border-focus focus:outline-none"
                      value={u.role}
                      disabled={pending}
                      onChange={(e) =>
                        run(
                          () => changeRoleAction({ userId: u.id, role: e.target.value }),
                          `Role changed: ${u.name} is now ${ROLE_NAME[e.target.value as Role]}.`,
                        )
                      }
                    >
                      {ROLES.map((r) => (
                        <option key={r} value={r}>
                          {ROLE_NAME[r]}
                        </option>
                      ))}
                    </select>
                  ) : (
                    ROLE_NAME[u.role]
                  )}
                </td>
                <td className="px-4 py-3">
                  <span className={u.status === "ACTIVE" ? "text-[#8fe0b4]" : "text-[#f5a090]"}>{u.status === "ACTIVE" ? "Active" : "Disabled"}</span>
                </td>
                <td className="px-4 py-3">
                  <p>{u.twoFactorEnabled ? "On" : u.role !== "STAFF" || u.twoFactorRequired ? "Required, not set up" : "Off"}</p>
                  {u.allowed.requireTwoFactor && u.role === "STAFF" && (
                    <label className="mt-1.5 flex items-center gap-2 text-[13px] text-fg-2">
                      <input
                        type="checkbox"
                        className="size-4 accent-[var(--color-accent)]"
                        key={`require-${u.twoFactorRequired}`}
                        defaultChecked={u.twoFactorRequired}
                        disabled={pending}
                        onChange={(e) => run(() => setTwoFactorRequiredAction({ userId: u.id, required: e.target.checked }), "Saved.")}
                      />
                      Require it
                    </label>
                  )}
                </td>
                <td className="px-4 py-3 text-fg-2">{when(u.lastLoginAt)}</td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap justify-end gap-2">
                    {u.allowed.resetLink && (
                      <Button variant="outline" size="sm" disabled={pending || working} onClick={() => resetLink(u)}>
                        <KeyRound aria-hidden />
                        Reset link
                      </Button>
                    )}
                    {u.allowed.clearTwoFactor && u.twoFactorEnabled && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={pending}
                        onClick={() =>
                          setConfirm({
                            title: `Clear two-factor login for ${u.name}?`,
                            body: "Use this if they lost their phone and their backup codes. They'll be signed out and must set it up again at their next sign-in.",
                            action: "Clear two-factor",
                            run: () => clearTwoFactorAction({ userId: u.id }),
                            done: `Two-factor login cleared for ${u.name}.`,
                          })
                        }
                      >
                        <ShieldOff aria-hidden />
                        Clear two-factor
                      </Button>
                    )}
                    {u.status === "ACTIVE" && u.allowed.disable && (
                      <Button
                        variant="danger"
                        size="sm"
                        disabled={pending}
                        onClick={() =>
                          setConfirm({
                            title: `Disable ${u.name}?`,
                            body: "They'll be signed out straight away and can't sign in until you enable them again. Their history stays.",
                            action: "Disable",
                            run: () => setUserStatusAction({ userId: u.id, status: "DISABLED" }),
                            done: `${u.name} is disabled.`,
                          })
                        }
                      >
                        Disable
                      </Button>
                    )}
                    {u.status === "DISABLED" && u.allowed.enable && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={pending}
                        onClick={() => run(() => setUserStatusAction({ userId: u.id, status: "ACTIVE" }), `${u.name} can sign in again.`)}
                      >
                        Enable
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle>Open invites</CardTitle>
        </CardHeader>
        {invites.length === 0 ? (
          <p className="px-5 py-4 text-fg-2">No open invites.</p>
        ) : (
          <ul className="divide-y divide-line">
            {invites.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3">
                <span className="font-semibold">{i.email}</span>
                <span className="text-fg-2">{i.role ? ROLE_NAME[i.role] : "Staff"}</span>
                <span className="text-[13px] text-fg-2">Expires {when(i.expiresAt)}</span>
                {i.allowedRevoke && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="ml-auto"
                    disabled={pending}
                    onClick={() => run(() => revokeInviteAction({ inviteId: i.id }), `Invite for ${i.email} revoked.`)}
                  >
                    Revoke
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Dialog open={inviteOpen} onOpenChange={setInviteOpen}>
        <DialogContent title="Invite someone" description="You'll get a one-time link, valid for 72 hours, to send them yourself.">
          <form onSubmit={invite} className="space-y-4">
            {error && inviteOpen && <Alert>{error}</Alert>}
            <div>
              <Label htmlFor="invite-email">Email</Label>
              <Input id="invite-email" name="email" type="email" required autoComplete="off" />
            </div>
            <div>
              <Label htmlFor="invite-role">Role</Label>
              <select
                id="invite-role"
                name="role"
                defaultValue="STAFF"
                className="h-11 w-full rounded-[6px] border border-field bg-surface-2 px-3 text-fg focus:border-focus focus:outline-none"
              >
                {inviteRoles.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_NAME[r]}
                  </option>
                ))}
              </select>
              <p className="mt-1.5 text-[13px] text-fg-2">Owners and Developers must set up two-factor login before they can use the admin.</p>
            </div>
            <Button type="submit" className="w-full" disabled={working}>
              Create invite link
            </Button>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={!!link} onOpenChange={(o) => !o && setLink(undefined)}>
        {link && (
          <DialogContent title={link.title} description={`Works once, until ${when(link.expiresAt)}. It won't be shown again.`}>
            <Label htmlFor="one-time-link">One-time link</Label>
            <div className="flex gap-2">
              <Input id="one-time-link" readOnly value={link.url} onFocus={(e) => e.currentTarget.select()} className="t-id text-[12px]" />
              <Button
                variant="outline"
                onClick={() =>
                  navigator.clipboard?.writeText(link.url).then(
                    () => setStatus("Link copied."),
                    () => undefined,
                  )
                }
              >
                <Copy aria-hidden />
                Copy link
              </Button>
            </div>
            <DialogClose asChild>
              <Button className="mt-5 w-full">Done</Button>
            </DialogClose>
          </DialogContent>
        )}
      </Dialog>

      <Dialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(undefined)}>
        {confirm && (
          <DialogContent title={confirm.title} description={confirm.body}>
            <div className="flex justify-end gap-2">
              <DialogClose asChild>
                <Button variant="outline">Cancel</Button>
              </DialogClose>
              <Button
                variant={confirm.action === "Disable" ? "danger" : "primary"}
                onClick={() => {
                  const c = confirm;
                  setConfirm(undefined);
                  run(c.run, c.done);
                }}
              >
                {confirm.action}
              </Button>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
