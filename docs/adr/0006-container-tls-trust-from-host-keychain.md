# Container TLS trust comes from the host keychain

Workstations under TLS inspection (Netskope/Goskope here) re-sign HTTPS with a private root. macOS trusts that root from the System keychain, so host requests succeed; the container only ships the public Mozilla roots, so every intercepted host fails with `SELF_SIGNED_CERT_IN_CHAIN`, which Node's `fetch` reports only as `fetch failed`. That looked like a network outage: nine Sources plus the Notion publish failed while GitHub and the un-inspected feeds worked.

`./newsletter` now runs `scripts/export-ca.sh` before any `docker` call. The script copies the inspection roots from the macOS System keychains to `state/ca.pem`, which Compose already mounts into the service, and the service sets `NODE_EXTRA_CA_CERTS=/app/state/ca.pem`.

## Considered Options

- **`NODE_TLS_REJECT_UNAUTHORIZED=0`.** Makes the run work by disabling certificate verification for every host, including Notion token traffic. Rejected.
- **Commit the inspection root to the repo.** Works without a keychain, but puts a corporate certificate in git and goes stale whenever the inspection CA rotates.
- **Bake the root into the image.** Same staleness, plus the PEM must exist at build time, which moves the keychain dependency into `docker compose build`.
- **A separate Compose volume for the PEM.** A missing bind-mount source fails the run on machines without inspection; `state/` is mounted anyway and its absence is harmless.

## Consequences

- The trust store is refreshed on every `./newsletter` invocation and needs no manual step when the corporate CA rotates.
- Non-macOS hosts and machines without inspection roots are a no-op: the file is absent and Node ignores the variable.
- `state/ca.pem` is gitignored and cleared by `./newsletter reset`; the next run re-exports it.
- The pipeline still fails softly on a broken Source, so a future trust regression stays visible in the source-failure warnings rather than aborting the digest.
