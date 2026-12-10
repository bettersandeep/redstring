#!/usr/bin/env python3
"""Render a `claude -p --output-format stream-json --verbose` transcript as Markdown.

Content is kept as-is: the prompt, every assistant message, every tool call with its full input
(Cypher in a code block) and every tool result. Only formatting changes, and local absolute paths
are redacted (`<case-dir>` for the session folder, `~` for the home folder).

Usage: python3 scripts/stream_to_md.py session.jsonl "prompt text" > transcript.md
"""

import json
import re
import sys
from pathlib import Path


def redact(text: str, case_dir: str) -> str:
    text = text.replace(case_dir, "<case-dir>")
    text = re.sub(r"/private/tmp/[^\s\"'`)]*", "<tmp>", text)
    return re.sub(r"/Users/[^/\s\"'`]+", "~", text)


def fence(text: str, lang: str = "") -> str:
    ticks = "````" if "```" in text else "```"
    return f"{ticks}{lang}\n{text.rstrip()}\n{ticks}"


def result_text(content) -> str:
    if isinstance(content, str):
        return content
    parts = [c.get("text", "") for c in content if c.get("type") == "text"]
    out = []
    for p in parts:
        try:
            out.append(json.dumps(json.loads(p), indent=1, ensure_ascii=False))
        except ValueError:
            out.append(p)
    return "\n".join(out)


def render(jsonl: Path, prompt: str) -> str:
    events = [json.loads(line) for line in jsonl.read_text(encoding="utf-8").splitlines() if line.strip()]
    init = next(e for e in events if e.get("type") == "system" and e.get("subtype") == "init")
    case_dir = init["cwd"]
    final = next((e for e in events if e.get("type") == "result"), {})
    tools = ", ".join("`%s`" % t for t in init.get("tools", []))
    servers = ", ".join("`%s` (%s)" % (s["name"], s["status"]) for s in init.get("mcp_servers", []))
    out = [f"- Model: `{init.get('model')}` (Claude Code {init.get('claude_code_version')})",
           f"- Tools: {tools}",
           f"- MCP servers: {servers}",
           f"- Turns: {final.get('num_turns')}, duration: {round(final.get('duration_ms', 0) / 1000)} s", "",
           "**Prompt**", "", "> " + prompt.replace("\n", "\n> "), ""]
    calls = 0
    for e in events:
        if e.get("type") not in ("assistant", "user"):
            continue
        content = e["message"]["content"]
        for c in content if isinstance(content, list) else [{"type": "text", "text": content}]:
            kind = c.get("type")
            if e["type"] == "assistant" and kind == "text" and c["text"].strip():
                # Blockquoted so the agent's own headings stay inside its message.
                out += ["**Agent**", "", "\n".join(("> " + ln).rstrip() for ln in c["text"].strip().splitlines()), ""]
            elif kind == "tool_use":
                calls += 1
                args = dict(c.get("input") or {})
                stmt = args.pop("statement", None)
                out.append(f"**Tool call {calls}: `{c['name']}`**")
                out.append("")
                if stmt:
                    out += [fence(stmt, "cypher"), ""]
                if args:
                    out += [fence(json.dumps(args, indent=1, ensure_ascii=False), "json"), ""]
            elif kind == "tool_result":
                text = result_text(c.get("content", ""))
                n = text.count("\n") + 1
                out += [f"<details><summary>Result ({n} lines)</summary>", "", fence(text, "json"), "", "</details>", ""]
            elif e["type"] == "user" and kind == "text" and c["text"].startswith("Base directory for this skill"):
                out += ["<details><summary>Skill loaded: redstring-investigator (SKILL.md)</summary>", "",
                        fence(c["text"], "markdown"), "", "</details>", ""]
    return redact("\n".join(out), case_dir)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit('usage: stream_to_md.py session.jsonl "prompt" > transcript.md')
    print(render(Path(sys.argv[1]), sys.argv[2]))
