# First setup on one page: from an empty droplet to the pre-launch site

Every step, in order, to put the shop on the droplet as the pre-launch site at `https://staging.coralfanatics.com.sg`. Nothing here needs another runbook. Follow it top to bottom; don't skip ahead.

The starting point: the droplet exists (Ubuntu 24.04, SGP1, 2 GB). The shop's Cloudflare account has the `coralfanatics.com.sg` zone active. The shop has HitPay (with a sandbox account). Nothing has been installed on the droplet yet.

**Not today:** anything from the launch switch (live HitPay, `SITE_INDEXABLE=true`, the apex and `www` records, `launch:clear-test-orders`). Those happen once, on launch day. Today the site stays on the HitPay **sandbox**, behind Cloudflare Access and out of search engines.

## Before you start

### Where each command runs

Each block says where it runs:

- **On your computer:** your own Mac or PC, in a terminal.
- **On the server (as root):** after `ssh root@<DROPLET_IP>` (steps 3 to 9 only), or after `sudo -i` as the deploy user.
- **On the server (as deploy):** after `ssh deploy@<DROPLET_IP>`. This is the normal way in once step 6 is done.
- **In the Cloudflare dashboard**, **In the DigitalOcean dashboard**, **In the HitPay sandbox dashboard**, **On GitHub**.

### On Windows

Run every **On your computer** block in **Git Bash** (installed with Git for Windows), never in Command Prompt or PowerShell: they don't understand the single quotes and `$(…)` used here.

- Paths look like `/c/Users/<you>/CoralFanatics`, not `C:\Users\…`.
- `ssh-copy-id` doesn't exist there. Step 3 gives the line to use instead.
- Step 11 needs **Docker Desktop** installed **and running** (the whale icon in the taskbar). After installing it, close and reopen Git Bash; `docker version` must then show a **Server** part.
- To type the key passphrase only once per Git Bash window, not at every `ssh`, start the key agent first:

  ```bash
  eval "$(ssh-agent -s)"; ssh-add ~/.ssh/id_ed25519
  ```

### The values you need

Collect these first and keep them in the shop's password manager. Never put any of them in this repository, in chat or in email.

**Replace every `<…>` placeholder, including the `<` and `>`, before you run a line.** Left in, a placeholder either stops the line with a bash error (`<` means "read from a file") or, worse, does the wrong thing quietly: step 7 with `<YOUR_HOME_IP>` left in adds no SSH rule, and the next line then locks SSH out.

| Placeholder | What it is | Where it comes from |
|---|---|---|
| `<DROPLET_IP>` | The droplet's public IPv4 address | DigitalOcean dashboard, **Droplets** > the droplet |
| `<YOUR_HOME_IP>` | Your own public IPv4 address, the only place SSH is allowed from | On your computer: `curl -4 https://ifconfig.me` |
| `<OWNER_EMAIL>` | The owner's email: the first Owner account, and allowed through Cloudflare Access | The owner |
| `<DEVELOPER_EMAIL>` | Your email, allowed through Cloudflare Access | You |
| `<LOCAL_REPO>` | The full path of your own checkout, for example `/Users/you/CoralFanatics` on a Mac, or `/c/Users/you/CoralFanatics` in Git Bash on Windows | Your computer: in the checkout, `pwd` |
| `<TAG>` | The image tag: the short commit the images are built from | Step 11 prints it |
| `<CLOUDFLARE_ACCOUNT_ID>` | The shop's Cloudflare account ID (letters and digits) | Cloudflare, **R2 Object Storage > Overview** (step 13) |
| `<R2_PHOTOS_ACCESS_KEY_ID>`, `<R2_PHOTOS_SECRET_ACCESS_KEY>` | The photo bucket's token | Step 13, shown once |
| `<R2_BACKUPS_ACCESS_KEY_ID>`, `<R2_BACKUPS_SECRET_ACCESS_KEY>` | The backup bucket's separate token | Step 13, shown once |
| `<HITPAY_SANDBOX_API_KEY>` | The **sandbox** API key | Step 14 |
| `<HITPAY_SANDBOX_WEBHOOK_SALT>` | The salt on the sandbox **webhook endpoint's** own page, **not** the one on the API Keys page | Step 21b |
| `<AGE_PUBLIC_KEY>` | The owner's backup public key, `age1…` | Step 15, made by the owner |

### The `dc` shortcut

Most server commands use Docker Compose with the production file. Set this once each time you sign in to the server (as deploy, and again after `sudo -i`):

```bash
alias dc='docker compose -f /opt/coralfanatics/deploy/docker-compose.prod.yml'
```

So `dc ps` means `docker compose -f /opt/coralfanatics/deploy/docker-compose.prod.yml ps`. No `--env-file` is needed: compose reads `/opt/coralfanatics/deploy/.env` by itself, because it sits next to the compose file. Each container reads its own settings file from the same folder (`.env.production` for the app and worker, `db.env` for the database).

The repository lives at **`/opt/coralfanatics`** on the server (the folder every runbook and the backup cron line use).

---

## 1. Find your own IP address

On your computer:

```bash
curl -4 https://ifconfig.me; echo
```

You should see: one IPv4 address, such as `203.0.113.25`. That is `<YOUR_HOME_IP>`. If your home address changes (many home connections do), steps 2 and 7 must be updated or SSH stops working; the DigitalOcean **Recovery Console** still works (step 7 says how).

## 2. DigitalOcean Cloud Firewall, first part

Why now: `ufw` on the droplet can't protect the website, because Docker's published ports bypass its rules. This firewall sits outside the droplet. 80 and 443 stay open to everyone **for now**, so Let's Encrypt can reach Caddy for the first certificate (step 21). They close to Cloudflare only in step 22.

In the DigitalOcean dashboard: **Networking > Firewalls > Create Firewall**. Name: `coralfanatics-web`.

| Inbound rule | Protocol | Port | Sources |
|---|---|---|---|
| SSH | TCP | 22 | `<YOUR_HOME_IP>` only |
| HTTP | TCP | 80 | All IPv4, All IPv6 |
| HTTPS | TCP | 443 | All IPv4, All IPv6 |

Outbound rules: leave the defaults (all allowed; the app needs HitPay and R2). **Apply to Droplets:** the shop's droplet. **Create Firewall.**

You should see: the firewall listed with 1 droplet.

## 3. First sign-in and system updates

On your computer. If you have no SSH key yet, make one (press Enter for the default file; set a passphrase):

```bash
ssh-keygen -t ed25519 -C "<DEVELOPER_EMAIL>"
```

**Put the passphrase in the password manager before going on.** Every SSH sign-in asks for it ("Enter passphrase for key"). Forget it and the key is useless: you would need the Recovery Console (step 7) to put a new key on the server.

If the droplet was created with a root **password** instead of your SSH key, copy your key to it once (it asks for the root password):

```bash
ssh-copy-id -i ~/.ssh/id_ed25519.pub root@<DROPLET_IP>
```

On Windows (Git Bash has no `ssh-copy-id`):

```bash
cat ~/.ssh/id_ed25519.pub | ssh root@<DROPLET_IP> 'mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys'
```

Then sign in:

```bash
ssh root@<DROPLET_IP>
```

On the server (as root):

```bash
apt update && apt -y upgrade
cat /etc/apt/apt.conf.d/20auto-upgrades
```

You should see: the second command prints `APT::Periodic::Update-Package-Lists "1";` and `APT::Periodic::Unattended-Upgrade "1";` (Ubuntu's automatic security updates, on by default). If the file is missing: `apt install -y unattended-upgrades && dpkg-reconfigure -f noninteractive unattended-upgrades`.

If `ls /var/run/reboot-required` shows the file, run `reboot`, wait a minute and sign in again.

## 4. Create the deploy user

On the server (as root). `adduser` asks for a password: make a long one and save it in the password manager as "droplet deploy user". It is used for `sudo` and for the DigitalOcean Recovery Console, never for SSH.

```bash
adduser --gecos '' deploy
usermod -aG sudo deploy
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
install -m 600 -o deploy -g deploy /root/.ssh/authorized_keys /home/deploy/.ssh/authorized_keys
```

You should see: no error. `ls -l /home/deploy/.ssh/authorized_keys` shows `-rw------- 1 deploy deploy`.

## 5. Test the deploy user's key login (second terminal)

**Keep the root session from step 3 open.** Open a second terminal.

On your computer (second terminal):

```bash
ssh -t deploy@<DROPLET_IP> 'sudo -v && echo key login and sudo work'
```

You should see: perhaps `Enter passphrase for key …` (your key's passphrase from step 3: that is fine), then `[sudo] password for deploy:` (type the step 4 password), then `key login and sudo work`.

If it asks `deploy@<DROPLET_IP>'s password:` **before** connecting, the key didn't copy: fix step 4 in the root session before going on. Check the folder name in step 4 was typed exactly `/home/deploy/.ssh` (a missing `/`, as in `/home/deploy.ssh`, is an easy slip).

## 6. SSH: keys only

Only after step 5 worked. On the server (as root, in the session still open from step 3):

```bash
cat > /etc/ssh/sshd_config.d/00-coralfanatics.conf <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
EOF
sshd -t && systemctl reload ssh
sshd -T | grep -Ei '^(passwordauthentication|kbdinteractiveauthentication|permitrootlogin)'
```

The file name starts with `00-` on purpose: SSH keeps the first value it reads, and DigitalOcean's own `50-cloud-init.conf` can say `PasswordAuthentication yes`.

You should see:

```
permitrootlogin without-password
passwordauthentication no
kbdinteractiveauthentication no
```

(`without-password` is how SSH prints `prohibit-password`.)

Test it **before closing the root session**. On your computer, in a new terminal:

```bash
ssh deploy@<DROPLET_IP> 'echo still in'
ssh -o PubkeyAuthentication=no -o PreferredAuthentications=password deploy@<DROPLET_IP>
```

You should see: `still in` from the first line, and `deploy@<DROPLET_IP>: Permission denied (publickey).` from the second.

## 7. ufw: SSH from your address only

On the server (as root). **Put your step 1 address in place of `<YOUR_HOME_IP>` first**, and run the lines one at a time:

```bash
ufw allow from <YOUR_HOME_IP> to any port 22 proto tcp
ufw default deny incoming
ufw default allow outgoing
ufw --force enable
ufw status verbose
```

You should see: `Status: active` and one rule, `22/tcp ALLOW IN <YOUR_HOME_IP>`.

This guards SSH only. It does nothing for 80 and 443 (Docker's ports bypass it); the Cloud Firewall does that.

Check `ufw status verbose` shows your address **before** you close any session.

If your home address changes and SSH stops answering (`Connection timed out`): in the DigitalOcean dashboard, open the droplet, then the **Actions** menu (or **Access**) > **Recovery Console**. Sign in as `deploy` with the step 4 password and run, one line at a time:

```bash
sudo ufw allow from <NEW_HOME_IP> to any port 22 proto tcp
sudo ufw status verbose
```

Update the Cloud Firewall's SSH rule (step 2) to the new address too. Use the **Recovery Console**, not the plain web **Console**: the plain one connects over SSH from DigitalOcean's own addresses, which these firewalls block, so it times out.

## 8. Swap file (2 GB)

On the server (as root):

```bash
swapon --show
fallocate -l 2G /swapfile
chmod 600 /swapfile
mkswap /swapfile
swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
free -m
```

If the first line already lists a swap file, skip the rest.

You should see: the `Swap:` line of `free -m` shows about `2047` total.

## 9. Install Docker, git, age and rclone

On the server (as root):

```bash
apt install -y ca-certificates curl
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
tee /etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
apt update
apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin git age rclone
usermod -aG docker deploy
docker --version
docker compose version
rclone version | head -n 1
age --version
```

You should see: a Docker version, `Docker Compose version v2…`, `rclone v1.60` or later (it must be **v1.59 or later**, the first that knows Cloudflare R2; if older, install a current one from rclone.org), and an `age` version (1.0 or later).

Now leave root for good: type `exit` in every root session. From here on, sign in as deploy:

On your computer:

```bash
ssh deploy@<DROPLET_IP>
```

On the server (as deploy):

```bash
docker ps
```

You should see: an empty table with the heading `CONTAINER ID   IMAGE …`, not "permission denied". (If denied, sign out and in again: the `docker` group applies from the next sign-in.)

## 10. Get the repository onto the server (read-only deploy key)

The repository is private. The server reads it with its own key, which can only read this one repository.

On the server (as deploy):

```bash
ssh-keygen -t ed25519 -N '' -C 'coralfanatics server, read-only' -f /home/deploy/.ssh/coralfanatics_deploy
cat /home/deploy/.ssh/coralfanatics_deploy.pub
```

On GitHub: the repository > **Settings > Deploy keys > Add deploy key**. Title `coralfanatics droplet`. Paste the line printed above. Leave **Allow write access off**. **Add key.**

On the server (as deploy):

```bash
sudo install -d -o deploy -g deploy /opt/coralfanatics
GIT_SSH_COMMAND='ssh -i /home/deploy/.ssh/coralfanatics_deploy -o IdentitiesOnly=yes' git clone git@github.com:ReezuanRabuHome/CoralFanatics.git /opt/coralfanatics
git -C /opt/coralfanatics config core.sshCommand 'ssh -i /home/deploy/.ssh/coralfanatics_deploy -o IdentitiesOnly=yes'
```

The first connection asks whether to trust `github.com`. Type `yes` only if the fingerprint shown is `SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU` (GitHub's ED25519 key).

You should see: `Cloning into '/opt/coralfanatics'...` and no error. `ls /opt/coralfanatics/deploy` lists `Caddyfile`, `docker-compose.prod.yml`, `backup.sh` and the `*.example` files.

The third line matters: it makes every later `git fetch` use the deploy key. Without it, step 12's `fetch` stops with `Permission denied (publickey)`; run the line then.

## 11. Build the images on your computer and send them to the server

Why on your computer: the droplet must never build (a Next.js build can need more memory than it has), and CI builds the images but doesn't publish them. So you build them and copy them straight to the server. Docker must be running on your computer.

On your computer:

```bash
cd <LOCAL_REPO>
git status --short
git push
TAG=$(git -C <LOCAL_REPO> rev-parse --short HEAD); echo "$TAG"
docker build --platform linux/amd64 --target app    -t coralfanatics-app:$TAG    <LOCAL_REPO>
docker build --platform linux/amd64 --target worker -t coralfanatics-worker:$TAG <LOCAL_REPO>
docker image inspect -f '{{.Architecture}}' coralfanatics-app:$TAG coralfanatics-worker:$TAG
docker save coralfanatics-app:$TAG coralfanatics-worker:$TAG | gzip | ssh deploy@<DROPLET_IP> docker load
```

- `git status --short` must print **nothing** (build only committed code). `git push` makes the commit reachable on GitHub, because the server checks out the same commit in step 12.
- The `echo` prints the tag, for example `3f9c2ab`. Write it down: it is `<TAG>` from now on.
- Never add `--build-arg SITE_INDEXABLE=true` before launch day.
- Building takes several minutes, longer on a Mac.

You should see: `amd64` printed **twice** by the inspect line, then `Loaded image: coralfanatics-app:<TAG>` and `Loaded image: coralfanatics-worker:<TAG>` from the server.

- `docker: command not found`, or an error about the Docker daemon or `dockerDesktopLinuxEngine`: Docker Desktop isn't installed or isn't running (see "On Windows" above).
- `unrecognized image format` from the server: the build or the save on your computer failed and sent nothing usable. Scroll up to the first error.
- The last line asks for the key passphrase more than once: start the key agent first ("On Windows" above; the same line works on a Mac).

If the inspect line prints `arm64`: the `--platform linux/amd64` part was left out (Apple Silicon Macs build arm64 by default, and those images stop on the droplet with "exec format error"). Build again with it.

> **Alternative: images from GitHub's container registry (GHCR).** Only if the shop later publishes the images to GHCR (CI doesn't do this today). On the server: `docker pull ghcr.io/<org>/coralfanatics-app:<TAG>` and the same for `coralfanatics-worker`, then rename them, or compose looks on Docker Hub and stops with "pull access denied":
> ```bash
> docker tag ghcr.io/<org>/coralfanatics-app:<TAG>    coralfanatics-app:<TAG>
> docker tag ghcr.io/<org>/coralfanatics-worker:<TAG> coralfanatics-worker:<TAG>
> ```

## 12. Check out the images' commit on the server

On the server (as deploy):

```bash
git -C /opt/coralfanatics fetch
git -C /opt/coralfanatics checkout <TAG>
docker image inspect -f '{{.Architecture}}' coralfanatics-app:<TAG> coralfanatics-worker:<TAG>
```

You should see: `HEAD is now at <TAG> …` (a "detached HEAD" note is normal), then `amd64` twice.

## 13. Cloudflare R2: two private buckets and two tokens

In the Cloudflare dashboard. Menu names move often; if one doesn't match, use the dashboard's search box.

**The photo bucket.**

1. **R2 Object Storage > Overview.** Accept R2's terms the first time (it may ask for a card; nothing is charged within the free tier). Note the **Account ID** shown there: `<CLOUDFLARE_ACCOUNT_ID>`.
2. **Create bucket:** name `cf-photos`, location **Automatic** with the hint **Asia-Pacific (APAC)**, storage class **Standard**. **Create bucket.**
3. In the bucket, **Settings:** **Public access > R2.dev subdomain: Disabled** (leave it), **Custom Domains:** none, **CORS:** none. The bucket must stay private: the shop serves photos itself, and only those of items on sale.

**The photo token.**

1. **R2 Object Storage > Overview > Manage API tokens > Create Account API token.**
2. Name `coralfanatics-photos`, permission **Object Read & Write**, **Apply to specific buckets only** > `cf-photos`, TTL **Forever**, no IP filtering.
3. **Create API Token.** The next page shows the values **once**. Copy the **Access Key ID** (`<R2_PHOTOS_ACCESS_KEY_ID>`) and the **Secret Access Key** (`<R2_PHOTOS_SECRET_ACCESS_KEY>`) into the password manager. The "Token value" and the endpoint aren't used.

**The backup bucket.**

1. **Create bucket:** `cf-backups`, hint **APAC**, **Standard**. Public access off, no custom domain.
2. Bucket **Settings > Object lifecycle rules > Add rule:** prefix `daily/`, delete objects after **31 days**. A second rule: prefix `monthly/`, delete after **366 days**.
3. Bucket **Settings > Bucket lock rules > Add rule:** prefix `daily/`, retention **30 days**. A second rule: prefix `monthly/`, retention **365 days**. (Each lock must be at or under its lifecycle age, or the lifecycle rule can't delete anything.)

**The backup token** (a separate one; never reuse the photo token):

1. **Manage API tokens > Create Account API token:** name `coralfanatics-backups`, **Object Read & Write**, **Apply to specific buckets only** > `cf-backups`, TTL **Forever**.
2. Copy the **Access Key ID** (`<R2_BACKUPS_ACCESS_KEY_ID>`) and **Secret Access Key** (`<R2_BACKUPS_SECRET_ACCESS_KEY>`) into the password manager.

You should see: two buckets, each with "Public access: Disabled", and two tokens, each limited to its own bucket.

## 14. HitPay sandbox: key and webhook

In the HitPay **sandbox** dashboard (never the live one before launch day):

1. **Developers > API Keys:** copy the **API key**. That is `<HITPAY_SANDBOX_API_KEY>`. Save it in the password manager; it is typed into the server's settings file only (step 16). Leave the **salt** on this page alone, and never press **Rotate** (it changes the key and that salt).

The webhook endpoint comes later, in step 21b: HitPay checks that its address exists, and `staging.coralfanatics.com.sg` only exists from step 20.

## 15. The backup key (the owner, on their own computer)

The owner does this, **never on the server**. On the owner's computer (with `age` installed: `brew install age` on a Mac, or from https://github.com/FiloSottile/age/releases):

```bash
age-keygen -o ~/coralfanatics-backup-key.txt
```

You should see: `Public key: age1…` (about 62 characters). That line, from `age1` to the end, is `<AGE_PUBLIC_KEY>`: the owner sends you only that.

The owner keeps the key file on a USB stick in the shop and in the password manager. Without it no backup can ever be read. You need the file once, for the restore test in step 25.

## 16. The settings files

Four files, one per container, made from the templates. The real files are never committed (git ignores them).

On the server (as deploy). Make the files and lock them down:

```bash
for f in .env.production db.env backup.env .env; do cp "/opt/coralfanatics/deploy/$f.example" "/opt/coralfanatics/deploy/$f"; done
chmod 600 /opt/coralfanatics/deploy/.env.production /opt/coralfanatics/deploy/db.env /opt/coralfanatics/deploy/backup.env
```

**Fresh secrets, made on this server now** (not at launch: they stay for the live shop). The database password goes into `db.env` and again inside `DATABASE_URL`; the sign-in secret into `BETTER_AUTH_SECRET`. These lines put them in without showing them on screen:

```bash
PGPW=$(openssl rand -hex 24)
sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=${PGPW}|" /opt/coralfanatics/deploy/db.env
sed -i "s|^DATABASE_URL=.*|DATABASE_URL=postgresql://coralfanatics:${PGPW}@db:5432/coralfanatics|" /opt/coralfanatics/deploy/.env.production
unset PGPW
sed -i "s|^BETTER_AUTH_SECRET=.*|BETTER_AUTH_SECRET=$(openssl rand -base64 48 | tr -d '\n')|" /opt/coralfanatics/deploy/.env.production
```

**The pre-launch values.** The template's defaults are the live ones, so these lines change them:

```bash
sed -i 's|^HITPAY_API_BASE=.*|HITPAY_API_BASE=https://api.sandbox.hit-pay.com|' /opt/coralfanatics/deploy/.env.production
sed -i 's|^EMAIL_TRANSPORT=.*|EMAIL_TRANSPORT=log|'                              /opt/coralfanatics/deploy/.env.production
sed -i 's|^R2_BUCKET=.*|R2_BUCKET=cf-photos|'                                     /opt/coralfanatics/deploy/.env.production
sed -i 's|^CF_IMAGE_TAG=.*|CF_IMAGE_TAG=<TAG>|'                                   /opt/coralfanatics/deploy/.env
sed -i 's|^CF_SITE_HOST=.*|CF_SITE_HOST=staging.coralfanatics.com.sg|'            /opt/coralfanatics/deploy/.env
sed -i 's|^BACKUP_R2_BUCKET=.*|BACKUP_R2_BUCKET=cf-backups|'                       /opt/coralfanatics/deploy/backup.env
```

Why `EMAIL_TRANSPORT=log`: the template says `resend`, and with `resend` the app and worker refuse to start until `RESEND_API_KEY` and a real `EMAIL_FROM` are set. `log` is allowed in production: emails are written to the worker's log and no customer gets one. Switch to `resend` once Resend is verified (the "Later" section at the end). A blank `EMAIL_TRANSPORT=` is refused.

**The values from the dashboards.** Type them in with the editor (never on the command line, so they stay out of the shell history):

```bash
nano /opt/coralfanatics/deploy/.env.production
```

Fill these lines (save with Ctrl+O, Enter, then Ctrl+X):

```
R2_ACCOUNT_ID=<CLOUDFLARE_ACCOUNT_ID>
R2_ACCESS_KEY_ID=<R2_PHOTOS_ACCESS_KEY_ID>
R2_SECRET_ACCESS_KEY=<R2_PHOTOS_SECRET_ACCESS_KEY>
HITPAY_API_KEY=<HITPAY_SANDBOX_API_KEY>
```

Leave `HITPAY_WEBHOOK_SALT=` empty for now: step 21b fills it.

```bash
nano /opt/coralfanatics/deploy/backup.env
```

```
BACKUP_AGE_RECIPIENT=<AGE_PUBLIC_KEY>
BACKUP_R2_ACCOUNT_ID=<CLOUDFLARE_ACCOUNT_ID>
BACKUP_R2_ACCESS_KEY_ID=<R2_BACKUPS_ACCESS_KEY_ID>
BACKUP_R2_SECRET_ACCESS_KEY=<R2_BACKUPS_SECRET_ACCESS_KEY>
```

Leave alone: `NODE_ENV=production`, `SITE_INDEXABLE=false`, `MEDIA_DRIVER=r2`, `HOLD_MINUTES=15`, `BACKUP_DIR=/var/backups/coralfanatics`, and every line starting `# ` (in particular `# BETTER_AUTH_URL=` and `# TRUSTED_IP_HEADER=` stay commented out; compose sets `BETTER_AUTH_URL=https://staging.coralfanatics.com.sg` from `CF_SITE_HOST`). Leave `CF_REDIRECT_HOSTS=` empty. Don't set `CF_ANALYTICS_TOKEN`.

**Check nothing is left blank** that shouldn't be:

```bash
grep -nE '^[A-Z0-9_]+=$' /opt/coralfanatics/deploy/.env.production /opt/coralfanatics/deploy/db.env /opt/coralfanatics/deploy/backup.env /opt/coralfanatics/deploy/.env
grep -E '^(HITPAY_API_BASE|EMAIL_TRANSPORT|MEDIA_DRIVER|R2_BUCKET|SITE_INDEXABLE)=' /opt/coralfanatics/deploy/.env.production
cat /opt/coralfanatics/deploy/.env
dc config --quiet && echo "compose settings OK"
```

You should see:

- The first command lists exactly five lines: `HITPAY_WEBHOOK_SALT=` (filled in step 21b), `RESEND_API_KEY=` and `EMAIL_FROM=` (both fine while `EMAIL_TRANSPORT=log`) in `.env.production`, and `CF_REDIRECT_HOSTS=` and `CF_ORIGIN_PULL=` in `.env` (the second stays empty until [origin pulls](origin-pull.md)). Anything else listed is a value still to fill.
- `HITPAY_API_BASE=https://api.sandbox.hit-pay.com`, `EMAIL_TRANSPORT=log`, `MEDIA_DRIVER=r2`, `R2_BUCKET=cf-photos`, `SITE_INDEXABLE=false`.
- `.env` shows `CF_IMAGE_TAG=<TAG>`, `CF_SITE_HOST=staging.coralfanatics.com.sg` (no `https://`, no `/`), `CF_REDIRECT_HOSTS=`, `CF_ORIGIN_PULL=`.
- `compose settings OK`.

**Save a copy of each of the four files** in the password manager (`cat /opt/coralfanatics/deploy/.env.production` and so on; copy from the terminal straight into the password manager, nowhere else).

## 17. Start the database, create the tables and the product groups

On the server (as deploy):

```bash
dc up -d db
dc ps
dc run --rm worker npx prisma migrate deploy
dc run --rm worker npm run catalogue:base
```

You should see:

- `dc ps`: `db` with status `Up … (healthy)` (run it again after 10 seconds if it says `starting`).
- The migration: a list of migrations applied, ending `All migrations have been successfully applied.`
- `catalogue:base`: one `Added …` line per category (Corals with SPS, LPS and Soft corals; Marine life with Fish and Invertebrates; Equipment; Additives), then `Base catalogue: added N categories, 0 already there.` Running it again is harmless (`nothing to add`).

**Never run `npm run db:seed` on this server.** It loads TEST products and orders, which would mix with the owner's real catalogue.

If `catalogue:base` stops with `Invalid environment variables:` and a list, each line names a setting in `/opt/coralfanatics/deploy/.env.production` to fix (step 16).

## 18. Cloudflare SSL/TLS (before Caddy's first start)

In the Cloudflare dashboard, zone `coralfanatics.com.sg`:

1. **SSL/TLS > Overview > Configure > Custom SSL/TLS > Full (strict).** Save. Not Automatic, not Flexible, not plain Full.
2. **SSL/TLS > Edge Certificates:**
   - **Always Use HTTPS: Off.** Caddy redirects to HTTPS itself. Cloudflare's redirect would block Let's Encrypt's plain-HTTP check, so the first certificate fails and later renewals fail silently.
   - **Minimum TLS Version:** TLS 1.2. **TLS 1.3:** On.
   - **HSTS:** leave it **off**. The shop sends its own HSTS header, deliberately without subdomains (the mail names stay on Vodien).

You should see: "Full (strict)" on the SSL/TLS overview, and Always Use HTTPS off.

## 19. Cloudflare Access on the staging site (before the site answers)

Why now: Access must be on before the site has any data, and before the DNS record exists, so the site is never open to the world. Only listed emails get in, by a one-time PIN.

In the Cloudflare dashboard: **Zero Trust > Access > Applications**. Four self-hosted applications. Access uses the most specific path, so the three Bypass ones win for their paths.

1. **Add an application > Self-hosted.**
   - Name `Coral Fanatics staging`. Session duration **24 hours**.
   - Public hostname: subdomain `staging`, domain `coralfanatics.com.sg`, path empty.
   - Policy: name `Allowed people`, action **Allow**, Include > **Emails**: `<OWNER_EMAIL>`, `<DEVELOPER_EMAIL>` (add staff who train on staging later).
   - Login methods: **One-time PIN** (turn on "Instant Auth" if offered). Save.
2. **Add an application > Self-hosted:** name `Staging health check (open)`, hostname `staging.coralfanatics.com.sg`, path `api/health`. Policy name `Everyone`, action **Bypass**, Include > **Everyone**. (For the uptime monitor and the `curl` checks.)
3. **Add an application > Self-hosted:** name `Staging HitPay webhook (open)`, hostname `staging.coralfanatics.com.sg`, path `api/webhooks/hitpay`. Policy action **Bypass**, Include > **Everyone**. (HitPay can't sign in; the webhook's signature is the lock. Without this, sandbox payments are never marked paid.)
4. **Add an application > Self-hosted:** name `Staging certificate check (open)`, hostname `staging.coralfanatics.com.sg`, path `.well-known/acme-challenge/*`. Policy action **Bypass**, Include > **Everyone**. (Let's Encrypt's plain-HTTP check must reach Caddy for the first certificate and each renewal; it can't sign in either. Caddy answers on that path only for a check it started.)

You should see: four applications listed for `staging.coralfanatics.com.sg`.

## 20. Cloudflare DNS: the staging record

In the Cloudflare dashboard: **DNS > Records**.

1. First, **Import and Export > Export**. Save the file in the password manager: it is the DNS rollback.
2. **Add record:**

| Type | Name | IPv4 address | Proxy status | TTL |
|---|---|---|---|---|
| A | `staging` | `<DROPLET_IP>` | **Proxied** (orange cloud) | Auto |

**An A record only, no AAAA.** Don't touch any other record: the mail records (`MX`, `mail`, `webmail`, `cpanel` and the rest, SPF, DKIM, `_dmarc`) stay exactly as they are, **DNS only**. The apex and `www` stay on the preview until launch day.

On your computer, after a minute:

```bash
dig +short staging.coralfanatics.com.sg
```

You should see: one or two Cloudflare addresses (they start `104.` or `172.6`/`172.7`), **not** `<DROPLET_IP>`.

## 21. Start everything and check the certificate

**Check first that Caddy can write its certificate folder.** Caddy runs as an ordinary user (uid 1000), and Docker creates its folders owned by root. From 8 Dec 2026 the compose file fixes this itself on every start (the short-lived `caddy-volumes` service), so with a newer version the check below only confirms it; older versions needed the `chown` line once. On the server (as deploy):

```bash
dc run --rm --no-deps --entrypoint sh caddy -c 'touch /data/.w /config/.w && echo caddy folders writable'
```

You should see: `caddy folders writable`. If it says `Permission denied` instead, hand the folders to uid 1000 once, then run the check again:

```bash
dc run --rm --no-deps --user 0:0 --entrypoint chown caddy -R 1000:1000 /data /config
```

**Start the rest:**

```bash
dc up -d
dc ps
```

You should see: `app` `Up … (healthy)` after about 30 seconds (run `dc ps` again if it says `starting`), `worker` `Up`, `db` `Up … (healthy)`, `caddy` `Up`. (`dc ps -a` also lists `caddy-volumes` as `Exited (0)`: that is right, it only runs for a moment.)

**The certificate** (it takes a minute or so):

```bash
dc logs caddy 2>&1 | grep -i certificate
```

You should see: a line with `certificate obtained successfully` for `staging.coralfanatics.com.sg`.

On your computer:

```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://staging.coralfanatics.com.sg/api/health
curl -sS https://staging.coralfanatics.com.sg/api/health; echo
```

You should see: `200`, then `{"db":"ok","outbox":0,"worker":"ok"}`. In the first minute `"worker":"unknown"` is normal (the worker hasn't recorded its first run yet).

If it goes wrong:

- **`526`:** Caddy has no certificate yet. Wait a minute and try again. If it stays, `dc logs caddy` says why: "challenge failed" means Always Use HTTPS is on (step 18), the certificate-check Bypass application is missing (step 19, item 4), or ports 80 and 443 were closed to Cloudflare too early (step 22 comes later).
- **`301` or `308`**, or "too many redirects" in a browser: the SSL mode isn't Full (strict) (step 18). With Flexible or Automatic, Cloudflare talks to Caddy over plain HTTP and Caddy redirects it to HTTPS for ever.
- **`521` or `522`:** Cloudflare can't reach the droplet. Check the Cloud Firewall (step 2) and `dc ps`.
- **`app` unhealthy:** `dc logs app` names the setting it can't run with. Fix it in `/opt/coralfanatics/deploy/.env.production`, then `dc up -d app worker`.

## 21b. HitPay sandbox: the webhook endpoint and its salt

Only now: HitPay refuses an address it can't find ("hostname for url could not be resolved").

In the HitPay **sandbox** dashboard:

1. **Developers > Webhook Endpoints > Add:** URL `https://staging.coralfanatics.com.sg/api/webhooks/hitpay`. Subscribe it to **both** `payment_request.completed` **and** `payment_request.failed`. With only "completed", "Payment didn't go through" and **Try again** never show to shoppers.
2. Click the new endpoint to open its own page, and copy its **salt** with the copy button (don't retype it: a capital `I` and a small `l` look the same there). That is `<HITPAY_SANDBOX_WEBHOOK_SALT>`. Save it in the password manager.

**Which salt:** the one on the webhook endpoint's own page (**Developers > Webhook Endpoints** > click the endpoint), **not** the salt on the **API Keys** page. The API Keys salt is for HitPay's older webhooks, and the dashboard's wording there ("the salt to verify webhook signatures") makes it easy to pick by mistake. With the wrong one, every payment stays unpaid and `dc logs app` shows `refused a webhook with a bad signature`.

On the server (as deploy):

```bash
nano /opt/coralfanatics/deploy/.env.production
```

Set `HITPAY_WEBHOOK_SALT=<HITPAY_SANDBOX_WEBHOOK_SALT>` (no quotes, no spaces). Then:

```bash
dc up -d --force-recreate app worker
dc exec app sh -c 'printf %s "$HITPAY_WEBHOOK_SALT" | wc -c'
```

You should see: the number of characters in the salt (HitPay's are 64), never `0`. (`dc restart` would **not** pick up the change; `up -d` does.) Step 28 proves the salt is right.

## 22. DigitalOcean Cloud Firewall, second part: the website from Cloudflare only

Only now, with the record proxied, the certificate in place and the health check at `200`. Closed earlier, Caddy gets no certificate.

On your computer, print Cloudflare's current IPv4 ranges (copy them from Cloudflare on the day, never from this repository):

```bash
curl -fsS https://www.cloudflare.com/ips-v4; echo
```

In the DigitalOcean dashboard: **Networking > Firewalls > `coralfanatics-web` > Rules.** Edit the **HTTP (80)** and **HTTPS (443)** inbound rules: remove "All IPv4" and "All IPv6", and add each range printed above (about 15). Leave SSH as it is. Save.

**Check Caddy's list of Cloudflare addresses** (the login and checkout limits rely on it). On the server (as deploy):

```bash
for r in $(curl -fsS https://www.cloudflare.com/ips-v4) $(curl -fsS https://www.cloudflare.com/ips-v6); do grep -q " $r" /opt/coralfanatics/deploy/Caddyfile || echo "missing from Caddyfile: $r"; done; echo checked
```

You should see: only `checked`. A `missing from Caddyfile` line means Cloudflare changed its ranges: update `trusted_proxies` in `deploy/Caddyfile` in the repository on your computer, commit, and deploy that commit (build, step 11; check out, step 12; set the new tag, step 16; then `dc up -d`).

On your computer:

```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://staging.coralfanatics.com.sg/api/health
curl -sS -m 10 -o /dev/null -w '%{http_code}\n' --resolve staging.coralfanatics.com.sg:443:<DROPLET_IP> https://staging.coralfanatics.com.sg/api/health
```

You should see: `200` from the first line (through Cloudflare), and from the second (straight to the droplet) a timeout after 10 seconds: `curl: (28) …` and `000`. If the second prints `200`, the firewall still lets everyone in: check the rules.

## 23. Create the first Owner

On the server (as deploy). Once only; it refuses if an active Owner exists:

```bash
dc run --rm worker npm run admin:create-owner -- --email <OWNER_EMAIL>
```

You should see: `Owner invite for <OWNER_EMAIL> (valid 72 hours, one use):` and a link on `https://staging.coralfanatics.com.sg/`.

Send the link to the owner yourself (it is a one-time link). They pass Cloudflare Access with the PIN emailed to them, set a password and two-factor login, then invite you and the staff from **Users & roles**. Each person must also be listed in the Access policy (step 19, item 1).

**Check the app sees visitors' own addresses** (the sign-in and checkout limits count per visitor). After the owner, or you, has signed in. On the server (as deploy):

```bash
dc exec db psql -U coralfanatics -d coralfanatics -c 'SELECT "ipAddress", "createdAt" FROM "Session" ORDER BY "createdAt" DESC LIMIT 3'
```

You should see: the signer's own address (yours is `<YOUR_HOME_IP>`), never a Cloudflare one (Cloudflare's start `172.64.`–`172.71.`, `104.16.`–`104.27.`, `162.158.`–`162.159.` or `2606:4700:`). A Cloudflare address means Caddy's `trusted_proxies` list is out of date (step 22).

## 24. Backups: nightly, encrypted, with an off-site copy

The backup runs as root from root's crontab. It reads `/opt/coralfanatics/deploy/backup.env` (filled in step 16), which no container sees.

On the server (as deploy):

```bash
sudo install -d -m 700 -o root -g root /var/backups/coralfanatics
sudo install -m 600 -o root -g root /dev/null /var/log/coralfanatics-backup.log
sudo /opt/coralfanatics/deploy/backup.sh
```

You should see: lines starting `backup:`, among them `wrote /var/backups/coralfanatics/daily/coralfanatics-…Z.dump.age`, `copied to R2 bucket cf-backups`, and last `done`.

Add the nightly run. The droplet's clock is UTC, so 19:15 UTC is 03:15 in Singapore:

```bash
( sudo crontab -l 2>/dev/null; echo '15 19 * * * cd /opt/coralfanatics && /opt/coralfanatics/deploy/backup.sh >> /var/log/coralfanatics-backup.log 2>&1' ) | sudo crontab -
sudo crontab -l
```

You should see: the `15 19 * * * …` line, once. (If it shows twice, run `sudo crontab -e` and delete one.)

In the Cloudflare dashboard, **R2 > cf-backups > Objects** shows `daily/` and `monthly/` with one file each.

If it stops with `BACKUP_AGE_RECIPIENT must be an age public key (age1…), never the private key`: the line in `backup.env` holds the wrong thing. Only the `age1…` line goes there.

## 25. The first restore test

Proves a backup can be read and is complete. It restores into a scratch database and never touches the shop's own. You need the owner's key file from step 15, on the server for this run only.

On your computer (with the key file the owner gave you):

```bash
scp /path/to/coralfanatics-backup-key.txt deploy@<DROPLET_IP>:/home/deploy/coralfanatics-backup-key.txt
```

On the server (as deploy):

```bash
chmod 600 /home/deploy/coralfanatics-backup-key.txt
sudo ls -1 /var/backups/coralfanatics/daily | tail -n 3
sudo /opt/coralfanatics/deploy/restore.sh --key /home/deploy/coralfanatics-backup-key.txt \
  --file /var/backups/coralfanatics/daily/<NEWEST_BACKUP_NAME>.dump.age \
  --db coralfanatics_restore_test --compare coralfanatics
```

`<NEWEST_BACKUP_NAME>.dump.age` is the last name the `ls` line printed, for example `coralfanatics-20261207-101500Z.dump.age`.

You should see: `restore: created the scratch database coralfanatics_restore_test`, a table of every table with its row count beside the shop's, no `MISSING`, then `restore: all N tables restored into coralfanatics_restore_test`.

Then remove the scratch database and the key:

```bash
docker compose -f /opt/coralfanatics/deploy/docker-compose.prod.yml exec db dropdb -U coralfanatics coralfanatics_restore_test
shred -u /home/deploy/coralfanatics-backup-key.txt
ls /home/deploy/coralfanatics-backup-key.txt
```

You should see: `ls: cannot access …: No such file or directory`. The key must not stay on the server. Write the date of this test down (the launch checklist needs a restore tested within the 7 days before launch).

## 26. Uptime monitor and DigitalOcean alerts

**UptimeRobot** (free), signed in with the shop's account:

1. **Add New Monitor**, type **Keyword**.
2. URL `https://staging.coralfanatics.com.sg/api/health`, interval **5 minutes**.
3. Keyword `"worker":"ok"`, alert when the keyword is **not** found. (This also catches a `503`, `"db":"down"`, a late worker and no answer at all.)
4. Alert contacts: the owner **and** you.

**DigitalOcean** dashboard: **Monitoring > Create Alert Policy**, for the droplet: **Memory utilisation above 75%** for 5 minutes, and **Disk utilisation above 75%**, both emailing the owner and you.

You should see: the monitor "Up" within 5 minutes. Use UptimeRobot's test notification and check that both of you get it.

## 27. Check it all works

On your computer:

```bash
curl -sS https://staging.coralfanatics.com.sg/api/health; echo
curl -sSI https://staging.coralfanatics.com.sg/api/health | grep -iE '^(HTTP|server|strict-transport-security|x-robots-tag|x-frame-options|x-content-type-options)'
curl -sSI http://staging.coralfanatics.com.sg/api/health | grep -iE '^(HTTP|location)'
curl -sSI https://staging.coralfanatics.com.sg/ | grep -iE '^(HTTP|location)'
curl -sS -o /dev/null -w '%{http_code}\n' https://staging.coralfanatics.com.sg/e2e-error
dig +short MX coralfanatics.com.sg
```

You should see, line by line:

1. `{"db":"ok","outbox":0,"worker":"ok"}`.
2. `HTTP/2 200`, `server: cloudflare`, **exactly one** `strict-transport-security: max-age=15552000` (two lines mean Cloudflare's HSTS is on: turn it off, step 18), `x-robots-tag: noindex, nofollow`, `x-frame-options: DENY`, `x-content-type-options: nosniff`.
3. A `308` (or `301`) with `location: https://staging.coralfanatics.com.sg/api/health`: one hop, no loop.
4. `HTTP/2 302` with a `location:` on `cloudflareaccess.com`: the shop's pages need the Access sign-in.
5. `302` too (Access stops it), never `500`. Signed in, `/e2e-error` is a "not found" page.
6. `0 mail.coralfanatics.com.sg.`: shop email untouched.

On the server (as deploy):

```bash
dc ps
dc exec app printenv BETTER_AUTH_URL
dc logs --tail 5 worker
dc logs worker 2>&1 | grep '\[worker\] started' | tail -n 1
```

You should see: `app` healthy and the others up; `https://staging.coralfanatics.com.sg`; `[worker] run done` lines every 30 seconds; the `started` line ending `email transport log` (with the `EMAIL_TRANSPORT is log in production` warning: expected until Resend is on).

In a private browser window: `https://staging.coralfanatics.com.sg` shows Cloudflare's email sign-in, not the shop. With `<DEVELOPER_EMAIL>` you get a PIN and the shop loads. In the admin (once the owner has invited you):

- **System:** the database "Healthy", the worker's "Last run: less than a minute ago".
- **Settings > Payments:** "Sandbox", the key and salt both "Set ✓".
- **Categories:** the groups from step 17.

## 28. A sandbox payment, end to end

This checks the HitPay sandbox key, the webhook, its signature and the return page in one go. Test orders are cleared on launch day; the product you make here stays, so you archive it at the end.

In the admin:

1. **Products > New product:** name `TEST payment – archive after test`, in **Equipment**, price **S$10.00**, one size. Status **Published**.
2. **Inventory:** receive **1** of it at one outlet.

As a shopper (a private window, through the Access PIN):

3. Find the product (search `TEST payment`), add it to the bag, checkout, choose **Collect from** an outlet (no delivery fee), your own email, and pay.
4. On HitPay's sandbox page, pay with what the sandbox offers: PayNow (scan the QR code with your phone camera to fake a payment), or, if the sandbox shows cards, the test card `4242 4242 4242 4242` with any future expiry and any CVC. The shop's sandbox account showed **PayNow only** on 7 Dec 2026, while the live account offers cards and Atome; that's fine, because every method comes back through the same webhook. Cards and Atome are checked on launch day instead (launch switch, step 10).

You should see: you come back to `https://staging.coralfanatics.com.sg/checkout/return…` and the confirmation shows the order as **paid** within a few seconds. In the admin, **Orders** lists it as paid; **System** lists the webhook as processed, with **no** "Refused (signature didn't match)". The order email is in the worker's log (`dc logs worker 2>&1 | grep -i email | tail -n 5` on the server), not in your inbox, while `EMAIL_TRANSPORT=log`.

Then try a failure: buy again (receive 1 more first), and on HitPay's page cancel (or use the declined test card `4000 0000 0000 0002` if cards are shown). You should see "Payment didn't go through" and **Try again**.

Finally set the product's status to **Archived**.

If it goes wrong:

- **HitPay shows the payment as succeeded, but the order stays unpaid** ("Checking your payment" never changes). On the server:

  ```bash
  dc logs --since 15m app 2>&1 | grep -i '\[webhook\]'
  ```

  - **Nothing printed:** the webhook never arrived. The endpoint is missing in HitPay (step 21b), or Cloudflare blocked it: the Bypass application (step 19, item 3); **Security > Events** shows blocked calls.
  - **`refused a webhook with a bad signature`:** the salt is wrong. Almost always it's the API Keys page's salt instead of the endpoint's own (step 21b). The shop's signature check itself was confirmed against the real HitPay sandbox on 7 Dec 2026.
  - **`webhook salt not configured`:** `HITPAY_WEBHOOK_SALT` is empty (step 21b).

  Once fixed, HitPay retries the missed webhook. If the hold had already ended, that order turns paid with "Paid after the hold expired" in **Needs review**: expected, and test orders are cleared at launch. Place a new order to test.
- **The return page says "No order to show":** look at the address HitPay sent you back to. If it has a second `?` (`?order=CF-…?reference=…`), the return address needs a code fix.

## 29. Photo inbox: an upload to R2

Checks the photo bucket and its token.

In the admin: **Photo inbox** in the menu, under Products (`/admin/inbox`). Upload two photos from your computer or phone.

You should see: both appear in the inbox as thumbnails. In the Cloudflare dashboard, **R2 > cf-photos > Objects** now lists new files.

Then tick both and **Delete**. You should see: the inbox empty, and the files gone from **R2 > cf-photos > Objects** (refresh it).

If it goes wrong: `dc logs app 2>&1 | tail -n 30` on the server. `NoSuchBucket` means `R2_BUCKET` is wrong; `InvalidAccessKeyId` or `SignatureDoesNotMatch` means the token values are wrong (step 16). A `[media] couldn't delete …` line means the files stayed in the bucket: nothing serves them, and they can be removed in the R2 dashboard.

---

## Later: switch on email (once Resend is verified)

Not needed for the pre-launch site to work. When the shop's domain is verified in Resend (its DKIM, `send` MX and `send` SPF records added in Cloudflare DNS, **DNS only**, the apex SPF, MX and `_dmarc` left exactly as they are), on the server (as deploy):

```bash
nano /opt/coralfanatics/deploy/.env.production
```

```
EMAIL_TRANSPORT=resend
RESEND_API_KEY=<RESEND_API_KEY>
EMAIL_FROM=Coral Fanatics <orders@coralfanatics.com.sg>
```

```bash
dc up -d app worker
dc logs worker 2>&1 | grep '\[worker\] started' | tail -n 1
```

You should see: the line ends `email transport resend`. Place a sandbox order and check the confirmation arrives in the inbox, not spam. Save the new file in the password manager. The sending address is the owner's choice (`docs/planning/placeholders.md`, Q14).

## Each new version, briefly

Back up (`sudo /opt/coralfanatics/deploy/backup.sh`), build and send the new images (step 11), check out the new tag (step 12), set `CF_IMAGE_TAG=<new tag>` in `/opt/coralfanatics/deploy/.env`, run `dc run --rm worker npx prisma migrate deploy`, then `dc up -d app worker`, and check (step 27). The deploy runbook's "Routine deploy" has the settings-name comparison and the Caddyfile check.

## More detail (optional)

- [`docs/runbooks/deploy.md`](deploy.md): the same first deploy in the original form, the routine deploy, and why each step is there.
- [`docs/runbooks/cloudflare-setup.md`](cloudflare-setup.md): every Cloudflare setting with its reason, and what changes at launch.
- [`deploy/README.md`](../../deploy/README.md): the files in `deploy/`, health, backups and visitors' addresses.
- [`docs/runbooks/restore.md`](restore.md): the monthly restore test and putting data back for real.
- [`docs/runbooks/launch-switch.md`](launch-switch.md): launch day only, not now.
- [`docs/launch-checklist.md`](../launch-checklist.md): everything that must be true before real orders.
