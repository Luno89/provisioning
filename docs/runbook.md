# Running Koala's root

What to do, in order, for each job an operator has on the root node. Root's checkout lives at `/opt/nowrinkles`; every
command below runs there, as root, unless it says otherwise. Where something is not built yet, this says so.

Domains: root itself is `app.nowrinkles.dev` (and `mesh.nowrinkles.dev` for the mesh), DNS at Cloudflare; people's
instances and apps live under `nowrinkles.app`, DNS at Porkbun. Mail goes out as `alerts@nowrinkles.dev`.

## 1. Buying and bootstrapping root

Root is bought from Koala itself, on the dev box (plan `project-to-vps.md`, Step 1; the purchase and the Porkbun DNS
provider are on branches being merged):

1. Settings → Cloud providers: add the OVHcloud keys (application key, secret, consumer key, the subsidiary) and the DNS
   credentials for each zone (a Cloudflare token for `nowrinkles.dev`; Porkbun's API key and secret for
   `nowrinkles.app`, with API Access switched on for that domain in Porkbun's dashboard).
2. Before paying anything, `npm run ovh:quote -- --plan <plan code> --datacenter <dc>` prices a cart and deletes it.
   Prove issuance too: `npm run dns:issue-check -- nowrinkles.app nowrinkles.dev` gets a wildcard certificate for
   `*.koala-check.<zone>` from Let's Encrypt's staging service through root's own Caddy and each zone's stored DNS
   credentials, then checks the temporary `_acme-challenge` records are gone and nothing else in the zone changed. Every
   zone must say ✓ issued; a refusal names what to change (Porkbun's API Access on the domain, the Cloudflare token's zones).
3. Infrastructure → Clusters → **Host Koala on a server**: pick the plan and datacenter, the two domains and an email,
   optionally the sign-in providers root offers (below), **Price it**, read the card, tick the box, **Buy**. Nothing is
   charged before Buy.
4. Koala follows the order. A first order on a new OVHcloud account can wait 24–48 hours for OVHcloud's identity check;
   the page says so. Then it reinstalls the server with its own SSH key, makes the DNS records, waits for a signed
   release, runs `scripts/root-node/bootstrap.sh`, starts root and shows the setup code **once**. Then it sets the
   reverse DNS (PTR) of the server's IPv4 to `mail.nowrinkles.dev` through OVHcloud's IP API (the consumer key needs
   `POST /ip/*`), waiting until OVHcloud sees that name point at the server, and runs root's mail check on the server:
   forward and reverse DNS, outbound port 25, and Spamhaus ZEN, Barracuda and UCEPROTECT level 1 asked through root's
   own resolver. The order page shows both. If OVHcloud refuses the PTR, the page says why and what to set by hand.
   IPv6 gets no PTR: root's mail server sends over IPv4 only.
5. Sign up at `https://app.nowrinkles.dev` with the setup code in the invite field. That account is the operator.
6. Run the smoke test from the dev box: `npm run test:root-smoke -- nowrinkles.dev nowrinkles.app` (add `--ssh-public`
   while SSH is still open to the internet). Every line must be ✓. It scans every port Kubernetes hands out as a
   NodePort (30000–32767) besides the common ones, over IPv6 too when `app.` has an AAAA record, and checks the PTR and
   the blocklists from where you run it.
7. Before relying on root's email, open root's admin page at `https://app.nowrinkles.dev/#/mail` and **Check now**:
   every line should be ✓. A `?` means a list could not be asked from root (Spamhaus refuses public resolvers); a `!`
   on a blocklist names where to ask for removal.
8. Close SSH to the internet: on your own computer join the mesh as an admin machine
   (`sudo bash scripts/root-node/admin-machine.sh` on root prints the command), then on root
   `sudo bash scripts/root-node/ssh-over-mesh.sh`. From then on SSH answers only over the mesh; the OVHcloud KVM console is
   the way in when the mesh is down (`ssh-over-mesh.sh --public` opens 22 again).
9. Once root works, let it follow releases: `systemctl start koala-release-watch.timer`.

Bootstrapping by hand instead (a VPS bought another way): see the header of `scripts/root-node/bootstrap.sh`; it prints
the same next steps when it ends.

### Sign-in providers

People can always sign in to root with a password. Root can also offer Google, GitHub and an organisation's own OpenID
provider, each once its variables are in `/opt/nowrinkles/apps/backend/.env` (`accounts/lib/sign-in-providers.ts` lists
them: `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET`, `OIDC_ISSUER`/`OIDC_CLIENT_ID`/
`OIDC_CLIENT_SECRET` with `OIDC_LABEL` for its button). Register root at each with the redirect URI
`https://app.<DOMAIN>/api/auth/provider/<google|github|oidc>/callback`.

- **Bought through Host Koala**: give them on the page. Each provider shows its fields, its redirect URI for the domain
  typed and where it is made. The keys are sealed on the order with `DATA_KEY`, never shown again, and handed to
  `bootstrap.sh` on the SSH session's stdin with the DNS credentials; the order's log hides them and says once root is
  running whether they reached its `.env`.
- **Bootstrapping by hand**: export the same variables before `bootstrap.sh`, as the DNS credentials are given; it checks
  them (a provider half given, or an issuer that is not https, stops it there, writing none of them), writes them into
  `apps/backend/.env` (mode 600), and lists every provider with its redirect URI, on or off.
- **Changing them later**: edit the lines in `apps/backend/.env` by hand (a value with spaces or `#` goes in single
  quotes; one holding a single quote cannot be kept there), then `systemctl restart nowrinkles`, which restarts the
  workers with it. Root's sign-in page shows a button for each provider it reads at start; one half set is left out and
  named in `journalctl -u nowrinkles`. Running `bootstrap.sh` again keeps what is there and changes only what it is given.
  `update.sh`, the release watch and a rollback never touch them, and a restore brings back the old root's, since both
  env files are in every backup.

### What to keep offline

Losing these loses data that no backup can bring back. Copy each into a password manager the day root is made, and again
whenever it changes. They live in `/opt/nowrinkles/apps/backend/.env` unless noted.

| Secret | Why it matters |
|---|---|
| `SESSION_KEY` | signs every session; losing it signs everyone out |
| `DATA_KEY` | encrypts every stored credential and sealed field; **losing it loses all of them** |
| `PAYLOAD_KEY` | encrypts Temporal's payloads; losing it strands running workflows |
| `EGRESS_KEY` | derives the egress proxy's passwords |
| `TEMPORAL_KEY` | derives the key every process signs its Temporal token with |
| `ROOT_IDENTITY_KEY` | root's Ed25519 identity; every instance trusts its public half |
| `ROOT_APP_SIGNING_KEY` | root's RSA-3072 key for app OIDC `id_token`s (optional `ROOT_APP_SIGNING_PREVIOUS` keeps old keys in JWKS while rotating) |
| `BACKUP_PASSWORD` | restic's encryption password, in `/etc/koala/backup.env`; **without it no backup can be read** |
| The release signing keys | `~/.ssh/koala-release` and `~/.ssh/koala-release-2`, never on root; root trusts only `/etc/koala/release-signers`. `koala-release-2` was made with no passphrase: give it one with `ssh-keygen -p -f ~/.ssh/koala-release-2` and copy it off the dev box |

Putting one back: write the line into `apps/backend/.env` as it was, `systemctl restart nowrinkles nowrinkles-workers`.

### On a server you already have

Any server running AlmaLinux 10 with SELinux enforcing, from any provider, that you can reach as root (the scripts refuse any other system):

1. Copy the one script over from a checkout of a signed release: `scp scripts/root-node/install-root.sh <user>@<server>:`. Its
   `TRUSTED_SIGNERS` line names the release keys it trusts by fingerprint; check it against `ssh-keygen -lf
   ~/.ssh/koala-release.pub` and `ssh-keygen -lf ~/.ssh/koala-release-2.pub`. It installs only a release one of them signed, writes those keys alone into
   `/etc/koala/release-signers`, and never reads who may sign from a branch.
2. On the server, `sudo -i`, then `bash /home/<user>/install-root.sh`. It asks for both domains, your email for Let's Encrypt,
   each DNS provider's key and, if you want Google sign-in, its client; secrets are typed hidden and never written to a file
   you keep. It installs the newest signed release, which makes `app.`, `mesh.` and the wildcard under the people's domain
   point at the server, refusing a record it did not make, then sets up certificates, root and its mail.
3. The log is in `/root/koala-bootstrap.log`; if it stops, fix what it says and run it again.

## 2. What runs on its own

- **Backups**: `koala-backup.timer`, nightly at 03:30, runs `scripts/root-node/backup.sh` (restic, encrypted, to
  `BACKUP_REPOSITORY`). The first backup makes the repository, and the bucket too when it does not exist yet; restic
  never makes one where one already is. A repository it cannot open stops the backup with restic's reasons and makes
  nothing. `koala-backup-check.timer` runs `backup.sh check` every Sunday. Both are on only once
  `BACKUP_REPOSITORY` is set. The four backup settings (`BACKUP_REPOSITORY`, `BACKUP_PASSWORD`, `AWS_ACCESS_KEY_ID`,
  `AWS_SECRET_ACCESS_KEY`) live in `/etc/koala/backup.env`, root's alone (`install -m 600 /dev/null
  /etc/koala/backup.env`, then one `NAME=value` per line, then `bash scripts/root-node/units.sh`). That file is never
  backed up, so the password is not inside what it encrypts; `backup.sh` and `units.sh` refuse to run while
  `apps/backend/.env`, which every backup holds, still names any of the four. See them: `systemctl list-timers 'koala-*'`, `journalctl -u koala-backup -n 50`.
- **Root's Headscale API key** lives 90 days. Every `update.sh` renews it once fewer than 30 days are left (or when it
  was made to live longer), restarts the backend onto the new one and then expires the old one; the backend reads the
  key only at start, so the renewal rides on the restart an update makes anyway. Root updates with each release, so the
  key is renewed long before it ends; if root has not updated in 60 days, run `bash scripts/root-node/update.sh <the tag
  it runs>`, which renews the key and restarts even when there is nothing else to do. Run out, the backend's calls to
  Headscale are refused until that command renews it.
- **Releases**: `koala-release-watch.timer`, hourly once started, runs `scripts/root-node/release-watch.sh`: it finds
  GitHub's newest published release and, when newer than root's, runs `update.sh` with it.
- **Root's watch** mails the operator (`ACME_EMAIL` in `/opt/nowrinkles/.env`), through root's own mail server and whether
  or not root's backend runs:
  - each SSH sign-in and each use of sudo, as it happens; refused sign-ins as one mail when a burst starts (20 within 10
    minutes) and one when it has been quiet for an hour;
  - every five minutes, once each, whatever changed: users, groups, SSH keys, sudo rules, sshd's settings, scheduled jobs,
    services and timers that start by themselves, programs in `/usr/local`, what listens, the firewall, SELinux, the
    installed release's files and routes in Caddy that Koala did not write. Names and paths only.

  Several things at once are one mail. What cannot be mailed yet waits in `/var/lib/koala-watch/queue`. Root's admin page,
  Health, shows that something happened for an hour, and an alert when the watch has gone silent or its mail does not go.
  It runs as the user `koala-watch` (`units.sh` installs it; `koala-watch.service`, `koala-watch-check.timer`,
  `koala-watch-mail.path`). `update.sh` records root as it leaves it, so an update is not reported, but a new user, key or
  sudo rule during one still is. After a change of your own: `sudo bash /usr/local/libexec/koala-watch/root-watch.sh accept`.
  To mail someone else, change `ACME_EMAIL` and run `bash scripts/root-node/units.sh`.
- **Who asked root for what**: `/var/log/koala-caddy/access.log`, one JSON line per request to any of root's addresses
  (time, address, method, host, path, status, size, duration, browser), kept 30 days (`roll_keep_for` in the `Caddyfile`),
  root's alone to read. It never holds a query, a header or a cookie, and what a path carries as a credential is `REDACTED`.
- **What sandboxes asked the internet for** (on each Koala's own machine): `kubectl logs -n koala-egress deployment/egress-proxy`,
  one JSON line per request (time, the sandbox's address, host, port, verdict), kept as long as any pod's log. Ten refusals in
  one sandbox tell that Koala's owner, naming the run and the places (`REFUSED_OFTEN` in `engine/lib/egress-refusals.ts`).
- **Root's services**: `nowrinkles.service` (the backend) and `nowrinkles-workers.service` (the host worker, which runs root's work: removals at root, the dependency watch).
  `journalctl -u nowrinkles -n 200`, `journalctl -u nowrinkles-workers -n 200`.
- **Watching instances**: root probes every instance and emails its owner after 10 minutes unreachable (on the branch
  being merged; see section 6).

## 3. Releasing and moving root onto a release

On the dev box: `npm run ship`, push `main`; the soak (`npm run soak`, installed to run each night at 01:00 by
`npm run soak:schedule`) runs every live and VM suite on the head of main. `npm run release` cuts a release only from a commit
that shipped and soaked, naming the newest one when the head has not (`npm run release -- --commit <sha>`). It signs the tag,
pushes it, waits for GitHub's Release workflow and checks the published image.
The soak puts itself in a memory group of its own, so a memory shortage ends the soak and not the terminal it was started from.
It names the group as it starts, `koala-soak-<number>.scope`, and says when the memory watchdog (`systemd-oomd`) is not running.
A small process outside the group starts the soak and records on the commit how it ended, also when the terminal is gone:
finished, failed, stopped, or ended for memory by the watchdog or the kernel. The next soak of that commit says so when it was cut
short, with the suites that had not finished. Only a restart, signing out where nothing lingers, or the end of that small process
itself leaves no record, and the next soak says that too.
Where the computer cannot make the group (no systemd, no systemd session such as a plain `su` shell, or a systemd too old), the
soak says why at its start and runs in the terminal's own group. A soak that finishes, fails or is stopped is still recorded there,
but a memory shortage may end the terminal, the soak and what records it together; the next soak then says that nothing recorded
the end. It refuses to start only when a systemd that is there fails to make the group, with systemd's reason.
Ship and the soak first rerun alone what failed last time on the branch, and start nothing long while one still fails. A failure
is said the moment it happens; the summary they end on names what took much longer than usual above every pass and failure.
Ship, the rehearsal and the soak each end by removing what Koala made on this computer and no longer uses, and say the free disk
before and after. `npm run images:sweep` does the same by hand; with `-- --dry-run` it only lists what it would remove and why
the rest stays.
The OVHcloud contract (`npm run test:ovh-live`) is no release step: run it by hand when an instance's backups into OVHcloud
change. It reads `OVH_CONTRACT_APPLICATION_KEY`, `OVH_CONTRACT_APPLICATION_SECRET`, `OVH_CONTRACT_CONSUMER_KEY` and
`OVH_CONTRACT_SUBSIDIARY` from the environment it runs in, and refuses naming those missing.

Root then moves at its next hourly look, or now: `bash scripts/root-node/release-watch.sh <tag>` on root, or
`ROOT_SSH=<user@host> npm run release` from the dev box. Root refuses a tag not signed by a key in
`/etc/koala/release-signers`; once it moves onto a release, that file becomes the signers the release names. GitHub's
workflows check a tag against the keys `verify-release.sh` pins (`koala-release` and `koala-release-2`) and the signers the
release before it names, never only the tag's own `release-signers`. Root refuses while a workflow is working, an activity or a workflow task in flight (wait, or add `--force`, which costs each one a retry); one waiting on a timer or a person, such as the daily dependency check, does not hold it up.
`update.sh` builds and checks everything before restarting, and goes back to the previous commit by itself if the
backend does not come back.

### Signing with koala-release-2

`npm run release` signs with `~/.ssh/koala-release` unless `KOALA_RELEASE_KEY` names another key:
`KOALA_RELEASE_KEY=~/.ssh/koala-release-2 npm run release`. A dependency image is published by pushing a signed tag
`image-<folder under docker/>-<upstream version>-<first 12 of the folder's tree hash>` on a commit of main that pins
`koala-release-2` in `verify-release.sh`, for Odoo:

```bash
folder="$(git rev-parse HEAD:docker/odoo | cut -c1-12)"
git -c gpg.format=ssh -c user.signingkey=~/.ssh/koala-release-2 tag -s "image-odoo-20.0-${folder}" -m "Koala's Odoo 20 with the koala_oidc addon"
bash scripts/root-node/verify-release.sh after . "image-odoo-20.0-${folder}"
git push origin "image-odoo-20.0-${folder}"
```

The check before the push is the one the Dependency image workflow makes. A root installed with an `install-root.sh` that
pinned only `koala-release` trusts `koala-release` alone, from `/etc/koala/release-signers`: it refuses a release
`koala-release-2` signed until it is installed again with this installer, or takes an update `koala-release` signed whose
`release-signers` names `koala-release-2`.

## 4. Rolling root back

`bash scripts/root-node/update.sh <the tag it ran before>` (add `--force` if a workflow is working). It is a full update in
reverse, through the same checks. What a rollback does to people's instances: the release root left is **withdrawn**.
Instances on automatic updates move back to root's release at their next check-in; nobody is offered the withdrawn
one again; an owner who picked it by hand keeps it and is emailed once. Disk snapshots are **not** a rollback: they
take Mongo, Temporal and Headscale back too.

A rollback puts code back, never data: Mongo keeps what the newer release wrote. Before anything changes, `update.sh`
asks the release root runs whether the one named can run root's data, and refuses with the reason when it cannot (for
example, once two accounts have no current email because someone else took the address each had, a release from before
that could happen does not start). A failed update asks the same before it rolls itself back, and when the answer is no
it stops and says what root holds. From there root goes forward, onto a release that fixes what is wrong; the only way
back is section 5, which takes back everything root recorded since that backup.

## 5. Restoring root from backup

On a freshly bootstrapped root (bootstrap first, then restore):

1. Put `BACKUP_REPOSITORY`, `BACKUP_PASSWORD`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` in `/etc/koala/backup.env`
   (root's alone, as in section 2), and the platform keys, `ROOT_IDENTITY_KEY` and `ROOT_APP_SIGNING_KEY` from your
   offline copy in the backend's env as section 1 says.
2. `restic snapshots` to see what there is (with the same four values exported), then
   `bash scripts/root-node/restore.sh latest` (or a snapshot id).
3. It restores Mongo, Temporal's databases, Headscale (with its noise key, so the mesh keeps every machine), Caddy's
   data, the mail key and the data folder, and starts everything. Point DNS at the new address if it changed.
4. `npm run test:root-smoke -- nowrinkles.dev nowrinkles.app` from the dev box.

The drill: `npm run test:restore-live` proves this on two VMs before every release (about 12 minutes). Run it by hand
against the real bucket once before the first person, and once a quarter. Not backed up by root: each instance's own
data (it lives on the person's machine).

## 6. Root or an instance cannot be reached

- **Root down**: you hear nothing from root itself. Instances notice: each one probes root every minute and, after 10
  minutes, shows "Root not answering" under Needs attention and pushes to its owner's devices (on the branch being
  merged). First checks: `ping app.nowrinkles.dev`; the OVHcloud control panel (is the VPS running?); SSH over the mesh;
  if that fails, the OVHcloud KVM console. On the box: `systemctl status nowrinkles nowrinkles-workers`,
  `docker ps -a`, `df -h`, then the sections below.
- **An instance down**: root emails its owner after 10 minutes, and once when it is back; root's People list says "not
  answering since …". The instance is on the person's own machine: it is theirs; the email tells them.

## 7. A secret leaked

- **A person's session or password**: they use Settings → Signed in elsewhere → sign out everywhere, and change the
  password; both end every other session at once, on their instance too.
- **`SESSION_KEY`**: put a new value in `apps/backend/.env` and restart. Every session signed with the old one is
  refused: everyone signs in again.
- **`DATA_KEY`**: a keyring holds only the current key, so the old one is used once, by the re-seal. Wait until no workflow
  runs, `systemctl stop nowrinkles nowrinkles-workers`, put the leaked value in `apps/backend/.env` as `JWT_SECRET=<old value>`
  and a new key (`openssl rand -hex 32`) as `DATA_KEY`, run `npm run keys -w apps/backend -- --database provisioning` (a dry
  run: it reports what would move) and then the same with `--apply`, start root again, and remove `JWT_SECRET` once `--apply`
  reported nothing unreadable.
- **`PAYLOAD_KEY`**: wait until no workflow runs (a payload sealed with the old key can no longer be opened), put a new key in
  `apps/backend/.env` and restart.
- **The Cloudflare or Porkbun credentials, OVHcloud keys**: revoke them at the provider, make new ones, put them back in
  root's `.env` (DNS) or Cloud providers (OVHcloud), restart Caddy: `docker compose -f docker-compose.caddy.yml up -d`.
- **The release signing key**: who may sign changes only through a release signed by a key already trusted. Make a new key,
  add its line to `scripts/root-node/release-signers` beside the old one and its fingerprint to `TRUSTED_SIGNERS` in
  `scripts/root-node/install-root.sh` (a unit test holds the two equal), ship, and release signed with the old key; root
  then trusts both. Release again signed with the new key with the old line removed;
  root then trusts only the new one. A leaked key that signs a release removing yours is the one case this cannot undo:
  then reinstall root with an install-root.sh that names your new key.
- **`METRICS_TOKEN`**: change it in `.env`, restart.
- **A sign-in provider's client secret**: make a new secret at the provider (Google Cloud console, GitHub's OAuth app, the
  organisation's provider), revoke the old one there, replace the line in `apps/backend/.env`, `systemctl restart nowrinkles`.

### Someone got in

A mail from root's watch says someone signed in, used sudo or changed something, and it was not you:

1. Cut them off from outside: in OVHcloud's control panel, limit the server's firewall to your own address, or start it in
   rescue mode. Do not only close their session; they may have left another way in.
2. Keep what there is before it is gone: copy `/var/lib/koala-watch`, `/var/log/koala-caddy`, `/var/log/audit` and
   `journalctl -o export` off the server.
3. Read what they did: `journalctl -t sudo -t sshd -t sshd-session`, the mails in order, and `access.log` for the address
   they came from.
4. Someone who had root may have changed anything, the watch included. Set up root anew from the newest signed release
   (section 1), restore from a backup made before the first mail (section 5), then change every secret as section 7 says.

**What the watch cannot tell you.** Whoever has root can stop it, empty its queue before a mail goes, change what it knows,
and edit the journal and `access.log`. A sign-in is mailed within seconds, before most of that can be done, and a watch that
goes silent is an alert in root's admin page and by email, but that alert comes from the same server. Nothing is copied off
the server yet. It also does not see sign-ins at the server's console, `su`, services a user starts for themselves, rules put
straight into nftables, a Caddy setting loaded without a file, or changes to the installed `node_modules`.

## 8. When something breaks on the box

- **Disk full**: `df -h`; `docker system df`; `journalctl --vacuum-size=500M`; old images `docker image prune -a` (the
  registry keeps what instances pull). A full disk stops Mongo first.
- **Temporal unhealthy**: `docker compose -f docker-compose.temporal.yml ps`, then `… logs --tail 200 temporal`. Its
  operator CLI only works from inside: `docker exec <temporal container> temporal operator cluster health --address 127.0.0.1:7236`.
  `npx tsx apps/backend/src/scripts/root-services.ts --compose "docker compose" temporal` checks Temporal's certificate,
  its key and its containers, starts what is not as its compose file says, and waits until it answers or says why it
  cannot.
- **Caddy not getting a certificate**: `tail -200 /var/log/koala-caddy/caddy.log`. Let's Encrypt allows 5 certificates
  per exact name per week; a loop of failed issues hits it and the log names the time it lifts. Wildcards are proved
  through the zone's DNS provider: check its credential is in root's `.env` and still valid.
- **Mail not arriving**: root's admin page, `#/mail`, **Check now**, then the smoke test's mail, reverse DNS and
  blocklist lines. The PTR of the server's IPv4 must be `mail.nowrinkles.dev` (the order sets it; by hand it is the
  address's "Modify the reverse path" in OVHcloud's control panel, which OVHcloud accepts only once that name resolves
  to the address). Send yourself a test from Settings → Notifications and read the received headers for `spf=pass` and
  `dkim=pass`; once real mail passes both, DMARC can go from `p=none` to `p=quarantine`. If OVHcloud blocks port 25, set
  `MAIL_RELAYHOST` (see `docker-compose.mail.yml`).
- **A node port answering from outside**: kube-proxy's rules run before firewalld's, so root's k3s must keep
  `/etc/rancher/k3s/config.yaml.d/koala-node-ports.yaml` (node ports only on 127.0.0.1 and the mesh).
  `scripts/root-node/harden-host.sh` writes it back and restarts k3s; `update.sh` runs it on every release.
- **SELinux denied something**: `ausearch --input-logs -m AVC,USER_AVC,SELINUX_ERR -ts boot` should say `<no matches>`. Find what
  asked for it and stop it asking, or give it what it needs; never set SELinux permissive. `sys_admin` denied to `firewalld`
  on `pipe2` means root's processes hold more pipe memory than `fs.pipe-user-pages-soft` allows: Docker relays each
  connection to a container's published port through 512 pages of it, so the kernel's own 16384 is 32 connections, and
  `harden-host.sh` sets 262144, which is 512. See the connections with `ss -tnp | grep docker-proxy`.
- **A deploy or a setup step sits still**: `ps -eo pid,etimes,args | grep -E 'cdktf|terraform'` on the computer it runs on, then
  `ss -tnp | grep pid=<that pid>` for whom it is waiting on. A run of Koala's contacts only the cluster, and the hosts of the
  charts its stack installs; its providers come from `bin/terraform-providers`. An address of HashiCorp's
  (`checkpoint-api.hashicorp.com`), Sentry's or npm's there means the command was started without
  `CHECKPOINT_DISABLE=1 DISABLE_VERSION_CHECK=true npm_config_update_notifier=false`, which Koala gives every one it starts;
  give the same to one you run by hand, or it waits for as long as HashiCorp's service holds the connection. Only
  generating provider bindings asks Terraform's registry: `cdktf-bindings.sh`, for a checkout that has none yet, and `npm run setup`.
- **Logs**: `journalctl -u nowrinkles -f`, `journalctl -u nowrinkles-workers -f`, `docker logs nowrinkles-caddy`,
  `docker logs provisioning-headscale`.

## 9. People

Remove an account: Settings → People on root (the operator), or the person themselves from Settings. Invites: Settings
→ Invites. An account being removed is signed out at once, everywhere.
