# Connect Local AI Agents (Claude, Gemini, Cursor) to Remote RedString MCP

This guide explains how FRM analysts connect their local AI assistant to a remote RedString RelateDB server over MCP.
Analysts ask questions in plain English.
They never write Cypher.

## 1. Security Check Before You Connect

Every MCP query result goes to the AI provider that runs your assistant.
Follow one of these two rules before you connect real FRM data:

1. Hash PII during import with `scripts/parquet_to_rl.py --hash-pii` so customer names, account IDs, and device IDs become opaque tokens (`ACCT-...`, `DEV-...`).
2. Or use an InfoSec-approved Enterprise plan with Zero Data Retention (Claude Enterprise ZDR, Bedrock, or Vertex) before connecting unhashed data.

Never expose `relate serve` directly on a public IP.
Keep `relate serve` bound to `127.0.0.1` and put it behind your company HTTPS reverse proxy (VPN + SSO/Bearer auth) or an SSH tunnel.

---

## 2. Server Admin Setup (Run Once on the Remote Server)

### Step A: Build the `.rl` Case Store from Parquet

```bash
python3 scripts/parquet_to_rl.py \
  --edges /data/frm/txns_30d.parquet \
  --out /data/frm/active_case.rl \
  --hash-pii \
  --pii-map /data/frm/private_pii_map.csv \
  --stamp-exposure
```

If your warehouse exports separate Parquet tables (`Account`, `Device`, `Location`, `SENT`, `USED_DEVICE`, `AT_LOCATION`), pass them directly:

```bash
python3 scripts/parquet_to_rl.py \
  --out /data/frm/active_case.rl \
  --accounts accounts.parquet \
  --sent sent.parquet \
  --devices devices.parquet \
  --used-device used_device.parquet \
  --locations locations.parquet \
  --at-location at_location.parquet \
  --stamp-exposure
```

### Step B: Start the Read-Only HTTP + MCP Server

```bash
./scripts/start_frm_server.sh /data/frm/active_case.rl 7687 8765
```

This starts:
- HTTP Query API v2 on `http://127.0.0.1:7687`
- Streamable HTTP MCP on `http://127.0.0.1:8765/mcp`
- `--read-only` mode so agents cannot alter the shared store
- `--max-traversal-depth 4` so runaway queries cannot stall the server

Expose `http://127.0.0.1:8765/mcp` behind your internal HTTPS reverse proxy (for example `https://redstring-mcp.internal.company.com/mcp`).

### Optional: Local SSH Tunnel (If No Internal HTTPS Proxy Exists Yet)

Each analyst runs this command in a terminal before opening Claude or Gemini:

```bash
ssh -N -L 8765:127.0.0.1:8765 analyst@frm-server.internal
```

Then use `http://127.0.0.1:8765/mcp` as the MCP URL in the configs below.

---

## 3. Connect Claude Code

Run one command in your terminal:

```bash
claude mcp add --transport http redstring https://redstring-mcp.internal.company.com/mcp
```

If your internal proxy requires a Bearer token:

```bash
claude mcp add --transport http redstring https://redstring-mcp.internal.company.com/mcp \
  --header "Authorization: Bearer YOUR_INTERNAL_TOKEN"
```

Verify the connection:

```bash
claude mcp list
```

Install the RedString FRM investigator skill so Claude knows the schema and citation rules:

```bash
mkdir -p ~/.claude/skills/redstring-investigator
cp skills/redstring-investigator/SKILL.md ~/.claude/skills/redstring-investigator/SKILL.md
```

---

## 4. Connect Claude Desktop

Open your Claude Desktop config file:
- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`

Add the `redstring` server block (using `mcp-remote` if your Claude Desktop version needs a stdio bridge for HTTP MCP):

```json
{
  "mcpServers": {
    "redstring": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://redstring-mcp.internal.company.com/mcp",
        "--header",
        "Authorization: Bearer YOUR_INTERNAL_TOKEN"
      ]
    }
  }
}
```

Restart Claude Desktop.
Confirm that `get_schema` and `read_cypher` appear under the MCP tools icon.

---

## 5. Connect Gemini CLI / Antigravity

Open `~/.gemini/settings.json` (or your workspace `.gemini/settings.json`) and add the `mcpServers` entry:

```json
{
  "mcpServers": {
    "redstring": {
      "httpUrl": "https://redstring-mcp.internal.company.com/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_INTERNAL_TOKEN"
      }
    }
  }
}
```

Restart Gemini CLI or reload Antigravity.
Copy the investigator skill so Gemini uses the same FRM rules:

```bash
mkdir -p ~/.agents/skills/redstring-investigator
cp skills/redstring-investigator/SKILL.md ~/.agents/skills/redstring-investigator/SKILL.md
```

---

## 6. Connect Cursor, Windsurf, or Other MCP Clients

Add this entry to `.cursor/mcp.json` (or your client's MCP settings file):

```json
{
  "mcpServers": {
    "redstring": {
      "url": "https://redstring-mcp.internal.company.com/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_INTERNAL_TOKEN"
      }
    }
  }
}
```

---

## 7. Plain-English Starter Prompts for FRM Analysts

Paste any of these prompts into Claude or Gemini once connected:

- `List the top 10 accounts linked to at least 2 confirmed fraud accounts, and explain how much money moved.`
- `Starting from account ACCT-123456, trace 1-hop, 2-hop, and 3-hop outgoing transfers within 24 hours. Summarize what happens at each hop in plain English.`
- `Find unflagged accounts that share a Device or Location with any confirmed fraud account.`
- `Follow the money out of ACCT-123456 hop by hop. At each hop, explain why that branch is the most suspicious and list any skipped gateways.`
- `If we freeze ACCT-123456 right now, how many downstream accounts and how much transfer volume are affected?`
