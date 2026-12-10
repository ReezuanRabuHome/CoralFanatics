# Staff on- and offboarding

## When to use this

- Someone new needs to use the admin (a staff member, another Owner, a developer).
- Someone forgot their password, or lost the phone with their two-factor app.
- Someone leaves, or no longer needs the admin.

## Before you start

- These are done on the admin's **Users & roles** page by an **Owner**. A Developer can manage Staff accounts only when an Owner has ticked "Can manage Staff accounts" for them. Only an Owner manages Owner and Developer accounts.
- Every change is recorded in the audit log.
- Links are shown once, on screen. Copy them and send them yourself (WhatsApp or email to the person only).
- What each role can do: Staff add corals and products, adjust stock and prepare orders; they don't see revenue or change prices unless the Owner turns that on (**Settings > Staff permissions**). Owners do everything, including refunds, settings and users. Developers do the technical work and see reports, the audit log and System, but not refunds or settings.

## Steps: a new person

1. **Users & roles > Invite someone.**
2. Enter their email and choose the role (Staff for shop staff).
3. Copy the **one-time link** it shows. It works once and lasts 72 hours. Send it to them.
4. They open it, choose a password and sign in. Owners and Developers must set up two-factor login (an authenticator app and 10 backup codes) before they can use the admin. For Staff it is optional (the owner's decision, 2 Dec); tick **Require it** on their row to make it compulsory for one person.
5. The invite is listed under **Open invites** until it is used. **Revoke** it if it went to the wrong address, then invite again.

## Steps: forgotten password

1. **Users & roles**, their row, **Reset link**.
2. Copy the link and send it to them. It works once and lasts 2 hours.
3. They choose a new password.

**If the person who forgot is the only Owner** (nobody can send them a link), whoever runs the server prints one, after checking with the Owner directly:

```bash
cd /opt/coralfanatics
docker compose -f deploy/docker-compose.prod.yml run --rm worker npm run admin:reset-password                          # lists the active accounts, if the email is forgotten too
docker compose -f deploy/docker-compose.prod.yml run --rm worker npm run admin:reset-password -- --email <their email>  # prints the link
```

The link works once, for 2 hours, and is recorded in the audit log. Send it to the Owner privately (not in a group chat). Two-factor login stays as it was.

## Steps: lost two-factor (phone lost, no backup codes)

- **A Staff member:** their row, **Clear two-factor**. They are signed out and set it up again at their next sign-in.
- **An Owner or a Developer:** this is cleared on the server only, on purpose. Whoever runs the server does it, after checking with the person directly (a call, not just a message):
  ```bash
  cd /opt/coralfanatics
  docker compose -f deploy/docker-compose.prod.yml run --rm worker npm run admin:reset-two-factor -- --email <their email>
  ```
  It signs them out everywhere and is recorded in the audit log. They set up two-factor again at their next sign-in.

## Steps: someone leaves

1. **Users & roles**, their row, **Disable.** They are signed out straight away and can't sign in again. Their history stays (orders they handled, stock changes, the audit log), so don't try to delete the account.
2. **Revoke** any open invite or reset link for them.
3. If they had a shared shop login anywhere else (the shop's email, HitPay, Cloudflare, the password manager), change those passwords.
4. **A developer leaving:** remove them from the shop's GitHub organisation, Cloudflare, DigitalOcean, HitPay and Resend accounts and the password manager, remove their SSH key from the server (`~/.ssh/authorized_keys`), and rotate the keys they could see ([key rotation](key-rotation.md)).
5. **An Owner leaving:** there must always be one active Owner. Make the new Owner first (invite with the Owner role), then disable or change the old one.

## Steps: changing someone's role

**Users & roles**, the role list on their row. Only an Owner can make or change Owners and Developers. Nobody can change their own role or disable themselves.

## How to check it worked

- The person's row shows the right role and status ("Active" or "Disabled"), and "Two-factor login" shows "On" once they've set it up.
- **Audit log** shows the change, with who made it.
- A disabled person who tries to use the admin is sent back to sign-in.

## If it goes wrong

- **"There must always be at least one active Owner":** add or enable another Owner first.
- **"Only an Owner can manage Owner or Developer accounts":** ask an Owner to do it.
- **The invite link says it has expired or was used:** send a new invite (revoke the old one).
- **Nobody can sign in as Owner** (the only Owner lost their phone and backup codes): the server command above, run by the developer.
- **No Owner exists at all** (a new server): `npm run admin:create-owner` makes the first Owner's invite ([deploy](deploy.md), first deploy step 8).
