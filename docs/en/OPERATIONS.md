# Operations

## Multiple certificates and image-only deployment

Use [two-service Compose](../../examples/compose.multiple.yml) with site-a.env/site-b.env
and independent state-a/output-a/state-b/output-b directories. Prepare ownership first.
Run docker compose --project-directory . -f examples/compose.multiple.yml up -d --build
from the repository root. Do not overlap challenge names; apex and wildcard share one name.
For rootless Docker account for host UID mapping.
[Image-only Compose](../../examples/compose.image.yml) defaults to `zloun/beget-acme:0.2.2`;
BEGET_ACME_IMAGE can override the tag. It runs as root and creates missing directories.
Use --project-directory . -f examples/compose.image.yml consistently. After panel inspection,
set `ACME_ACCEPT_DNS_REPLACEMENT=true` and use `up -d`. A preliminary staging run with
`run --rm beget-acme run --staging --once --accept-dns-replacement` is optional.
unless-stopped restores the service after daemon restart; recovery guards and retry deadlines persist.

## CONFIG_DNS_CONSENT

Since 0.2.1 the application accepts only the exact values `true` and `false`. It checks
them before contacting Beget, even with saved approval. Empty values, `yes`, `no`, `True`,
whitespace and literal quotes in the value trigger the error.

From the Compose project directory on the NAS, compare the existing container with the
current project settings. Use the same project options and Compose files as at startup.
The first command works during a restart loop. The second runs only Node.js in a temporary
container. Both display only this variable.

```sh
docker inspect -f '{{range .Config.Env}}{{if eq (index (split . "=") 0) "ACME_ACCEPT_DNS_REPLACEMENT"}}{{printf "%q" .}}{{end}}{{end}}' "$(docker compose ps -aq beget-acme)"
docker compose run --rm --no-deps --entrypoint node beget-acme -p 'JSON.stringify(process.env.ACME_ACCEPT_DNS_REPLACEMENT)'
```

- If the first prints `"ACME_ACCEPT_DNS_REPLACEMENT=yes"` and the second prints `"true"`,
  the container still has its old environment. Restarting keeps that environment.
- If the second value is also wrong, check the service's `env_file` path. Keep one entry
  in the correct `.env`. Check Compose `environment` and NAS project settings for overrides.
- With matching saved approval you can remove the line entirely or set
  `ACME_ACCEPT_DNS_REPLACEMENT=false`. When unset, the first command prints a blank line
  and the second prints `undefined`. For new approval after inspecting the dedicated DNS
  names, set `ACME_ACCEPT_DNS_REPLACEMENT=true`. In a NAS value field, enter only `true`.
  The quotes in command output delimit the string.

Verify that the same directories are mounted at `/state` and `/output`. Recreate the
service from the updated project and check fresh logs. Keep the existing volumes.

```sh
docker compose up -d --force-recreate beget-acme
docker compose logs --since 2m beget-acme
```

## Timers

The [service](../../examples/beget-acme.service) and [timer](../../examples/beget-acme.timer)
run once hourly. Create the beget-acme user, install the built project in /opt/beget-acme,
and protect /etc/beget-acme.env. Set ACME_STATE_DIR=/var/lib/beget-acme,
ACME_OUTPUT_DIR=/var/lib/beget-certificates and explicit DNS consent after panel inspection.
Prepare writable directories, verify the Node binary path, install units, daemon-reload,
and enable --now beget-acme.timer. Do not also run the continuous service.
--once returns nonzero for RENEW_RETRY_DEFERRED; the next timer invocation checks again.
Hourly scheduling can extend the effective delay. Cron can use the same absolute command;
collect stderr and monitor failures.

## Reload and monitoring

For a watcher inside the Nginx container, use the [Nginx Compose guide](NGINX.md).
It polls the version pointer and reloads only on change. The standalone script below is
for an external timer; choose one approach, not both.

Run [reload-if-changed.sh](../../examples/reload-if-changed.sh) independently on the TLS host:

```sh
sh examples/reload-if-changed.sh /srv/certs/production/current/fullchain.pem /var/lib/beget-reload /usr/sbin/nginx -s reload
```

Schedule it every minute with reload permissions. It hashes the certificate, executes the
provided command without eval, and records success only afterwards. Failed reload is retried
on the next invocation. Keep its marker directory private; inspect abandoned locks after crashes.
Use a reload command with configuration validation appropriate to your server. No Docker
socket is needed inside the ACME container. Independent polling handles publication even if
DNS cleanup has not finished. Monitor status --check, service availability, and the certificate
actually served externally. openssl x509 -checkend 604800 -noout -in CERTIFICATE checks whether
at least a week remains. Connect failures to your monitoring system; no built-in email delivery.
Back up private state/output securely. Old certificate versions are not automatically removed.

## Proxy and trust

The ACME transport uses Node HTTPS directly; HTTP_PROXY/HTTPS_PROXY are not supported proxy
configuration for this transport. Node supports NODE_EXTRA_CA_CERTS for additional trusted CAs;
provide a readable file at process startup, mounted read-only in containers. Never disable
certificate verification. Validate corporate networking separately against staging.

## Recovery after interruption

- Before a DNS request, the journal records intent. Unsent `planned` entries are discarded safely.
- Published journal-owned TXT records are cleaned before the service attempts issuance again.
- Deletion intent is saved before the API call. A restart can confirm sustained absence even if
  the deletion response was lost. Cleanup checks all configured Beget authoritative servers,
  without waiting for recursive caches. The default stability interval is 45 seconds.
- A complete certificate pair and a pending publication marker are saved before switching
  `current`. The next issuance check validates the pair and resumes that switch without ordering
  another certificate. If `current` is missing or broken, recovery also scans complete local
  `cert-*` directories in that environment, checks exact SANs, validity and matching keys,
  and selects the newest valid pair. Incomplete versions are ignored. An invalid marker is
  archived only if an independently validated pair exists; otherwise recovery stops.
  Unexpected nonempty directories at `current` are preserved and require inspection.
  Access-denied errors never authorize replacement or a new order.
- Account keys are flushed to a temporary file and published without replacing an existing key.
  Interrupted temporary files are unused; they are not treated as account keys.
- The operation lock is an open SQLite transaction held through `node:sqlite`. The OS releases
  it on process death, including SIGKILL; no stale-lock timeout or PID guessing is used.
  `operation.sqlite` remains on disk and must never be deleted/replaced while processes run.
  Leftover `operation-owner.json` is diagnostic metadata and cannot prevent restart.
- Recovery runs before persisted scheduling delays; it never creates a new ACME order or
  bypasses a CA retry deadline. Failed recovery retries at the configured error interval.
- An unacknowledged publication followed by empty DNS remains ambiguous: Beget may apply it later.
  Missing/corrupt journals, foreign TXT and invalid certificate pairs are never silently erased.
  The continuous service retries errors, but these cases may need operator intervention.

Keep state and output on persistent storage. Flushing files reduces partial-write risk but does
not guarantee recovery from filesystem corruption or hardware that loses acknowledged writes.

Use local storage for state (for example, a Docker bind mount backed by ext4/XFS or a local
Windows NTFS directory). SMB/NFS state directories and concurrent old/new application versions
are unsupported. If an old `operation.lock` directory remains, stop all old processes, verify
that none are using it, then remove that directory once. Do not delete `operation.sqlite`.
SQLite is bundled with the required Node version; no separate database server is needed.
On POSIX, directory entries are synced after state changes; Windows has weaker power-loss
guarantees because directory fsync is unavailable through this implementation.

## Container user and permissions

Image `0.2.2` and Compose default to `0:0` (root). Set both APP_UID/APP_GID for non-root without rebuilding. For direct
`docker run`, use `--user`; these environment variables are read only by Compose.
Set bind-directory ownership on the host; no automatic chown is performed.
File-based secrets must also be readable by the selected
UID/GID; Compose does not remap ownership for file secrets.
Compose creates missing directories, but non-root startup requires preparing them first.
To switch users, stop the service, back up data and adjust existing ownership. Do not
delete state to change users. See [non-root setup](README.md#non-root-usage).
For a continuous staging service, set ACME_ENVIRONMENT=staging so the service and healthcheck
use the same environment. Healthcheck can fail until the first certificate is issued.

## DNS preflight and delayed caches

The apex `example.com` and `*.example.com` share `_acme-challenge.example.com`.
`api.example.com` and `*.api.example.com` share `_acme-challenge.api.example.com`.
In the Beget DNS panel, inspect each exact name, not the entire parent zone. Do not delete
unrelated records to make preflight pass. Avoid concurrent clients using these names.
`getData inventory unavailable` means the API inventory could not be read, not that it was empty.
Panel inspection is therefore part of explicit replacement consent.

Before CA validation, all configured authoritative servers must expose exactly the owned TXT set.
Unexpected authoritative data blocks the operation. Old recursive answers are treated as cache
propagation and retried until the DNS deadline. Cleanup waits only for stable absence on
configured authoritative servers. These checks cannot prove which cached answer the CA will receive.

## Read-only diagnosis and ambiguous recovery

`status`, `doctor` and `probe` work with missing, changed or corrupt setup approval. They warn
about the problem and do not grant write permission. `status --check` returns nonzero for invalid
approval. JSON error events expose `code` and optional `hint` fields.
Use the original approved configuration for `cleanup`; inspecting a changed configuration does
not authorize cleanup of the old scope.

`BEGET_AUTH_ERROR` means Beget rejected API authentication (`AUTH_ERROR`). In the Beget
control panel, check that API authentication is enabled and the service's IP address is
allowed. Verify the configured login and separate API password. Run `doctor` to check
access without changing DNS or requesting a certificate.

`status --check` checks the selected environment's certificate, matching private key
and the format of every certificate in `fullchain.pem`. A read error in the other
environment produces a warning. Both environments still share the DNS journal and lock.

`ACME_DNS_NXDOMAIN` means the CA could not resolve the TXT record name during DNS-01
validation. Check DNS propagation, negative caching and the recovery journal before retrying.

`DNS_MUTATION_UNCERTAIN` reports the name, phase and timestamp. Empty DNS cannot prove that
an unacknowledged Beget request will not appear later. Preserve state, inspect authoritative DNS
and the panel, and retry cleanup. If uncertainty persists, follow `journal-clear` in
[configuration](CONFIGURATION.md) with the exact journal names and an inspection reason.
This is an explicit operator override, not timeout-based automatic journal deletion.

## Sharing certificates with a TLS container

Use a dedicated shared group. Give the ACME process that primary GID and add it to the TLS
container using `group_add`. Set `ACME_PRIVATE_KEY_MODE=0640`; this affects new keys only.
Existing keys need an explicit permission adjustment. Allow group traversal/read access to
output directories (including future versions) and read access to the certificate/key.
NAS ACLs must permit traversal of the mounted root too. Keep state and account keys private.

Mount the entire output tree read-only into the TLS container, not just `current`, so pointer
switches remain visible. Use `production/current/fullchain.pem` and
`production/current/privkey.pem` relative to that mount. Test reads using the actual container
UID/groups without printing keys. Copy backups preserving symlinks, ownership and permissions;
graphical file managers can turn `current` into an empty directory.
Reload remains the TLS server's responsibility. A successful reload signal alone does not prove
which certificate is served: verify the live endpoint after replacement.
