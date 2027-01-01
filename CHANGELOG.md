# Changelog

## 0.2.2

> **Upgrading from 0.2.0 to 0.2.2** (2027-01-01)
>
> Since 0.2.1, `ACME_ACCEPT_DNS_REPLACEMENT` accepts only lowercase `true` or `false`.
> Replace `yes` with `true` for inspected, dedicated names and `no` with `false`.
> With matching saved approval, you can omit the variable entirely. Empty values fail.
> Recreate the container after editing `.env`. Restarting keeps the old environment.
> Preserve `state`, `output` and any explicit UID/GID settings.
> See [CONFIG_DNS_CONSENT in Russian](docs/ru/OPERATIONS.md#config_dns_consent) or
> [in English](docs/en/OPERATIONS.md#config_dns_consent).

- Report Beget authentication failures as `BEGET_AUTH_ERROR` with setup guidance and keep provider error text out of logs.
- Require a matching private key and parse every certificate in the PEM chain before publication, recovery and health checks.
- Resume pending publication safely when a backup restored `current` as an empty directory.
- Restore a saved successful check interval only when the current certificate is valid for the configured domains.
- Keep health checks scoped to the selected environment and report damaged certificates in the other environment as warnings.
- Honor ACME rate limits and Retry-After even when the HTTP error body is malformed.
- Reject ambiguous Beget zone responses and detect foreign authoritative records regardless of nameserver order.
- Distinguish interrupted Beget responses and DNS-01 NXDOMAIN failures in diagnostics.
- Avoid echoing unknown CLI arguments and exclude local deployment files from Git, Docker builds and npm packages.

## 0.2.1

- Default new containers to root for simple startup; allow explicit non-root UID/GID overrides without automatic ownership changes.
- Automatically create missing Compose state/output directories and document non-root preparation and migration separately.
- Require strict `true`/`false` DNS consent values; reject legacy `yes`/`no` and invalid values.
- Migration: preserve explicit UID/GID settings for non-root deployments and replace consent `yes` with `true`; saved approvals remain valid.
- Include disabled DNS replacement consent (`false`) in env templates; explicit `true` or the CLI flag remains required for initial approval.
- Add an optional Nginx Compose overlay, shared-group configuration and in-container certificate watcher.
- Document setup in English and Russian; test actual TLS reload, retry and process shutdown behavior with disposable containers.

## 0.2.0

- Publish the first release without a prerelease suffix, including the beta recovery and DNS fixes below.
- Expire successful TLS 1.2 fallback preferences after seven days, configurable with `ACME_TLS_FALLBACK_TTL_MS`.
- Reattempt normal TLS negotiation on the next request after expiry, without extending the TTL on routine requests.
- Treat old preferences without timestamps as expired and preserve separate preferences per CA host.

## 0.2.0-beta.3

- Retry stale recursive DNS answers until the propagation deadline while retaining strict authoritative checks.
- Repeat DNS preflight immediately before each name's mutation and explain ambiguous recovery with actionable diagnostics.
- Allow read-only diagnostics with invalid setup approval without granting write access.
- Restore broken certificate pointers from validated local versions; preserve damaged markers and refuse replacement on access errors.
- Preserve a Windows pointer backup during replacement and roll it back on failed rename.
- Bound Beget response bodies and validate existing account-key files, permissions and RSA strength.
- Reject overlong computed challenge names, check NAPTR/PTR during preflight, and expose structured JSON error codes/hints.
- Expand recovery, boundary and process-death tests; document DNS scope, shared certificate access and recovery limits.

## 0.2.0-beta.2

- Fix the Linux certificate-permission test to inspect application-created files before replacing them.
- Include the license and repository metadata in the container image.
- Clarify container user overrides, bind-mount permissions and file-secret access.
- Group routine dependency updates separately from major npm upgrades.

## 0.2.0-beta.1

Initial public beta.

- Issue and renew certificates for explicit domain, subdomain and wildcard SAN lists across Beget-managed zones.
- Discover managed zones or use an explicit list; group DNS-01 challenges by DNS name.
- Start with one command and explicit DNS replacement consent; optional interactive setup saves scope approval.
- Use one renewal loop with configurable success/error intervals, persisted CA backoff and automatic recovery.
- Default renewal to one third of certificate lifetime; support an explicit remaining-days threshold.
- Validate DNS before contacting the CA; confirm cleanup on authoritative servers with a stability interval.
- Preserve DNS journals, reject foreign records and recover interrupted certificate publication.
- Use OS-backed operation locks, atomic state writes and versioned certificate/key pairs.
- Provide separate staging/production certificates, account management, diagnostics and one-shot operation.
- Support non-root Docker deployments, custom UID/GID, file-based secrets and local Node.js execution.
- Include Compose, systemd, Nginx and external reload examples, with English and Russian documentation.
- Use strict TypeScript, ESLint, Prettier and isolated protocol, filesystem and recovery tests.
