# RedString FRM Multi-User SSO + Per-Dataset MCP Plan (Option 2)

## 1. Goal

Let multiple FRM analysts sign in with JumpCloud or Google Workspace SSO.
Each analyst uploads or selects their own Parquet, CSV, or `.rl` dataset.
Each analyst queries their own dataset in the browser and from local Claude or Gemini over MCP without sharing data or colliding with other analysts.

## 2. Architecture Components

1. **TLS Reverse Proxy (`deploy/Caddyfile`)**
   - Terminates HTTPS for `redstring.internal.company.com`.
   - Routes browser requests through OAuth2 Proxy for SSO login.
   - Routes `/mcp/*` directly to the Case Router, which authenticates per-user Bearer tokens.

2. **SSO Gate (`deploy/oauth2-proxy.jumpcloud.cfg`, `deploy/oauth2-proxy.google.cfg`)**
   - Authenticates analysts via JumpCloud OIDC or Google Workspace OIDC.
   - Restricts access to approved company email domains or FRM groups.
   - Passes `X-Auth-Request-Email` to the Case Router on every browser request.

3. **Per-Dataset Case Router (`server/router.py`)**
   - Isolates storage into `/data/frm/shared/<case_id>.rl` (read-only) and `/data/frm/users/<safe_email>/<case_id>.rl` (private).
   - Accepts `.parquet`, `.csv`, `.csv.gz`, and `.rl` uploads and builds private `.rl` stores via `scripts/parquet_to_rl.py` (optional `--hash-pii`).
   - Spawns one `relate serve --database <path> --host 127.0.0.1 --http <port> --mcp <mcp_port> --max-traversal-depth 4` process on demand per `(user, case_id)`.
   - Reaps idle `relate serve` processes automatically after 20 minutes.
   - Issues per-user Bearer tokens so Analyst A's Claude or Gemini can only reach Analyst A's datasets and shared read-only cases.

4. **RedString Web App (`web/dist`)**
   - Serves the upgraded FRM UI (Natural Language-to-Graph bar, 1/2/3-hop explorer, plain-English filters, Follow-the-Money explanations, Parquet drop).
   - Connects to the Case Router over `/api/*` when deployed behind SSO.

## 3. Sizing and Capacity

- One 700k-edge enriched `.rl` store uses ~80 MB RAM (measured in Docker benchmark).
- One internal VM (4 vCPU, 16 GB RAM, 100 GB SSD) comfortably runs 20 to 40 concurrent analyst `relate serve` sessions.
- Idle sessions free their RAM automatically after 20 minutes.

## 4. Security Boundaries

- Analyst A can never read, list, upload to, or proxy MCP requests against Analyst B's directory.
- `relate serve` binds strictly to `127.0.0.1` inside the container and is never exposed directly to the network.
- Shared cases always open with `--read-only` so analysts cannot overwrite shared data.
- Traversal depth is capped on the server (`--max-traversal-depth 4`) to prevent runaway queries.

## 5. Ownership and Rollout

| Step | Owner | Deliverable |
|---|---|---|
| Register JumpCloud or Google OIDC app | IT / DevOps | Client ID, Client Secret, OIDC issuer URL |
| Deploy `deploy/docker-compose.yml` on internal VM | DevOps | HTTPS endpoint behind VPN |
| Run daily Parquet export to `/data/frm/shared/` | Data Engineering | Daily `.rl` or Parquet slices |
| Pilot with 2-3 FRM analysts on real cases | FRM Team | Feedback on fraud catches and UX |
