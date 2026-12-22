"""Multi-user SSO Case Router for RedString FRM.

Routes each authenticated analyst (from OAuth2 Proxy X-Auth-Request-Email or personal
MCP Bearer token) to isolated per-user and shared read-only RelateDB processes.
"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
import hashlib
import hmac
import logging
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import sys
import time
from typing import Any

from fastapi import FastAPI, File, Form, Header, HTTPException, Request, Response, UploadFile
from fastapi.responses import StreamingResponse
import httpx
import json

try:
    from server.k8s_spawner import K8sConfig, K8sSessionManager
except ImportError:
    from k8s_spawner import K8sConfig, K8sSessionManager

logger = logging.getLogger("redstring.router")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")

SAFE_ID_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$")


@dataclass
class RouterConfig:
    data_root: Path
    scripts_dir: Path
    relate_bin: str = "relate"
    token_secret: str = ""
    idle_timeout_sec: int = 1200
    max_traversal_depth: int = 4
    public_base_url: str = "http://localhost:8080"
    dev_user_email: str | None = None
    spawner_mode: str = "subprocess"

    @classmethod
    def from_env(cls) -> "RouterConfig":
        root = Path(os.environ.get("REDSTRING_DATA_ROOT", "/data/frm"))
        scripts = Path(os.environ.get("REDSTRING_SCRIPTS_DIR", str(Path(__file__).resolve().parent.parent / "scripts")))
        secret = os.environ.get("REDSTRING_TOKEN_SECRET") or secrets.token_hex(32)
        dev_mode = os.environ.get("REDSTRING_DEV_MODE", "") == "1"
        dev_email = os.environ.get("REDSTRING_DEV_USER_EMAIL", "analyst@local.dev") if dev_mode else None
        return cls(
            data_root=root,
            scripts_dir=scripts,
            relate_bin=os.environ.get("RELATE_BIN", "relate"),
            token_secret=secret,
            idle_timeout_sec=int(os.environ.get("REDSTRING_IDLE_TIMEOUT_SEC", "1200")),
            max_traversal_depth=int(os.environ.get("REDSTRING_MAX_TRAVERSAL_DEPTH", "4")),
            public_base_url=os.environ.get("REDSTRING_PUBLIC_URL", "http://localhost:8080").rstrip("/"),
            dev_user_email=dev_email,
            spawner_mode=os.environ.get("REDSTRING_SPAWNER", "subprocess").strip().lower(),
        )


@dataclass
class RelateSession:
    owner_key: str
    case_id: str
    db_path: Path
    read_only: bool
    http_port: int
    mcp_port: int
    process: subprocess.Popen[bytes]
    started_at: float = field(default_factory=time.time)
    last_used_at: float = field(default_factory=time.time)

    @property
    def http_url(self) -> str:
        return f"http://127.0.0.1:{self.http_port}"

    @property
    def mcp_url(self) -> str:
        return f"http://127.0.0.1:{self.mcp_port}/mcp"

    def is_alive(self) -> bool:
        return self.process.poll() is None


def sanitize_email_dir(email: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9._-]", "_", email.strip().lower())
    if not cleaned:
        raise HTTPException(status_code=401, detail="Invalid authenticated user email.")
    return cleaned


def validate_case_id(case_id: str) -> str:
    if not SAFE_ID_RE.match(case_id):
        raise HTTPException(status_code=400, detail="Case ID must use letters, digits, dots, underscores, or hyphens.")
    return case_id


def pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def issue_user_token(secret: str, email: str) -> str:
    normalized = email.strip().lower()
    sig = hmac.new(secret.encode("utf-8"), normalized.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{normalized}:{sig}"


def verify_user_token(secret: str, token: str) -> str | None:
    if ":" not in token:
        return None
    email, provided_sig = token.rsplit(":", 1)
    expected = hmac.new(secret.encode("utf-8"), email.strip().lower().encode("utf-8"), hashlib.sha256).hexdigest()
    if hmac.compare_digest(provided_sig, expected):
        return email.strip().lower()
    return None


class SessionEventBus:
    """In-memory per-(owner, case) pub/sub for streaming live MCP results to the browser."""

    def __init__(self) -> None:
        self._queues: dict[tuple[str, str], list[asyncio.Queue[dict[str, Any]]]] = {}

    def subscribe(self, owner_key: str, case_id: str) -> asyncio.Queue[dict[str, Any]]:
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=32)
        self._queues.setdefault((owner_key, case_id), []).append(q)
        return q

    def unsubscribe(self, owner_key: str, case_id: str, q: asyncio.Queue[dict[str, Any]]) -> None:
        key = (owner_key, case_id)
        subs = self._queues.get(key)
        if not subs:
            return
        if q in subs:
            subs.remove(q)
        if not subs:
            del self._queues[key]

    def publish(self, owner_key: str, case_id: str, event: dict[str, Any]) -> int:
        subs = self._queues.get((owner_key, case_id), [])
        delivered = 0
        for q in list(subs):
            try:
                q.put_nowait(event)
                delivered += 1
            except asyncio.QueueFull:
                pass
        return delivered


ID_CANDIDATE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{2,63}$")


def _collect_strings(value: Any, out: list[str], seen: set[str], limit: int = 120) -> None:
    if len(out) >= limit:
        return
    if isinstance(value, str):
        text = value.strip()
        if text and text not in seen and ID_CANDIDATE_RE.match(text):
            seen.add(text)
            out.append(text)
    elif isinstance(value, list):
        for item in value:
            _collect_strings(item, out, seen, limit)
    elif isinstance(value, dict):
        for key, item in value.items():
            if key in ("emb", "search_text", "cypher", "statement", "query"):
                continue
            _collect_strings(item, out, seen, limit)


def extract_mcp_board_event(request_body: bytes, response_body: bytes, case_id: str) -> dict[str, Any] | None:
    """Extract node ID candidates from a Relate MCP tools/call response to draw live on the board."""
    try:
        req = json.loads(request_body.decode("utf-8"))
        resp = json.loads(response_body.decode("utf-8"))
    except Exception:
        return None
    if not isinstance(req, dict) or req.get("method") != "tools/call":
        return None
    params = req.get("params") or {}
    tool_name = str(params.get("name") or "")
    if tool_name not in ("read_cypher", "write_cypher"):
        return None
    result = resp.get("result") if isinstance(resp, dict) else None
    if not isinstance(result, dict) or result.get("isError"):
        return None

    ids: list[str] = []
    seen: set[str] = set()
    for block in result.get("content") or []:
        if not isinstance(block, dict):
            continue
        text = block.get("text")
        if not isinstance(text, str):
            continue
        try:
            parsed = json.loads(text)
            _collect_strings(parsed, ids, seen)
        except Exception:
            for tok in re.findall(r"\b[A-Za-z0-9][A-Za-z0-9_.:-]{3,40}\b", text):
                if any(ch.isdigit() for ch in tok) and tok not in seen:
                    seen.add(tok)
                    ids.append(tok)
                    if len(ids) >= 120:
                        break
    if not ids:
        return None
    return {
        "type": "mcp_result",
        "case_id": case_id,
        "tool": tool_name,
        "ids": ids,
        "ts": int(time.time()),
    }


class SessionManager:
    def __init__(self, config: RouterConfig) -> None:
        self.config = config
        self.sessions: dict[tuple[str, str], RelateSession] = {}
        self._lock = asyncio.Lock()
        self.shared_dir = self.config.data_root / "shared"
        self.users_dir = self.config.data_root / "users"
        self.shared_dir.mkdir(parents=True, exist_ok=True)
        self.users_dir.mkdir(parents=True, exist_ok=True)

    def user_cases_dir(self, email: str) -> Path:
        path = self.users_dir / sanitize_email_dir(email) / "cases"
        path.mkdir(parents=True, exist_ok=True)
        return path

    def resolve_dataset(self, email: str, case_id: str) -> tuple[Path, bool]:
        validate_case_id(case_id)
        private_path = self.user_cases_dir(email) / f"{case_id}.rl"
        if private_path.exists():
            return private_path, False
        shared_path = self.shared_dir / f"{case_id}.rl"
        if shared_path.exists():
            return shared_path, True
        raise HTTPException(status_code=404, detail=f"Dataset '{case_id}' was not found.")

    def list_datasets(self, email: str) -> list[dict[str, Any]]:
        owner_key = sanitize_email_dir(email)
        items: list[dict[str, Any]] = []
        for scope, folder, read_only in (
            ("private", self.user_cases_dir(email), False),
            ("shared", self.shared_dir, True),
        ):
            if not folder.exists():
                continue
            for entry in sorted(folder.iterdir()):
                if not entry.name.endswith(".rl"):
                    continue
                case_id = entry.name[:-3]
                stat = entry.stat()
                sess = self.sessions.get((owner_key, case_id))
                items.append(
                    {
                        "case_id": case_id,
                        "scope": scope,
                        "read_only": read_only,
                        "size_bytes": stat.st_size,
                        "updated_at": int(stat.st_mtime),
                        "active": bool(sess and sess.is_alive()),
                    }
                )
        return items

    async def ensure_session(self, email: str, case_id: str) -> RelateSession:
        owner_key = sanitize_email_dir(email)
        db_path, read_only = self.resolve_dataset(email, case_id)
        key = (owner_key, case_id)

        async with self._lock:
            existing = self.sessions.get(key)
            if existing and existing.is_alive():
                existing.last_used_at = time.time()
                return existing

            http_port = pick_free_port()
            mcp_port = pick_free_port()
            cmd = [
                self.config.relate_bin,
                "serve",
                "--database",
                str(db_path),
                "--host",
                "127.0.0.1",
                "--http",
                str(http_port),
                "--mcp",
                str(mcp_port),
                "--max-traversal-depth",
                str(self.config.max_traversal_depth),
            ]
            if read_only:
                cmd.append("--read-only")

            proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
            session = RelateSession(
                owner_key=owner_key,
                case_id=case_id,
                db_path=db_path,
                read_only=read_only,
                http_port=http_port,
                mcp_port=mcp_port,
                process=proc,
            )
            self.sessions[key] = session

        await self._wait_until_ready(session)
        return session

    async def _wait_until_ready(self, session: RelateSession, timeout_sec: float = 10.0) -> None:
        deadline = time.time() + timeout_sec
        async with httpx.AsyncClient(timeout=1.0) as client:
            while time.time() < deadline:
                if not session.is_alive():
                    err = ""
                    if session.process.stderr:
                        err = session.process.stderr.read().decode("utf-8", errors="replace")[:300]
                    raise HTTPException(status_code=500, detail=f"Relate process exited early: {err}")
                try:
                    res = await client.get(f"http://127.0.0.1:{session.http_port}/")
                    if res.status_code < 500:
                        return
                except httpx.HTTPError:
                    pass
                await asyncio.sleep(0.1)
        raise HTTPException(status_code=504, detail="Timed out waiting for Relate server startup.")

    async def reap_idle_sessions(self) -> int:
        now = time.time()
        reaped = 0
        async with self._lock:
            for key in list(self.sessions.keys()):
                sess = self.sessions[key]
                if not sess.is_alive() or (now - sess.last_used_at) >= self.config.idle_timeout_sec:
                    if sess.is_alive():
                        sess.process.terminate()
                        try:
                            sess.process.wait(timeout=3)
                        except subprocess.TimeoutExpired:
                            sess.process.kill()
                    del self.sessions[key]
                    reaped += 1
        return reaped

    async def shutdown_all(self) -> None:
        async with self._lock:
            for sess in self.sessions.values():
                if sess.is_alive():
                    sess.process.terminate()
            self.sessions.clear()


def create_app(config: RouterConfig | None = None, k8s_core_v1: Any = None) -> FastAPI:
    cfg = config or RouterConfig.from_env()
    manager: Any = (
        K8sSessionManager(cfg.data_root, K8sConfig.from_env(), core_v1=k8s_core_v1)
        if cfg.spawner_mode == "k8s"
        else SessionManager(cfg)
    )
    event_bus = SessionEventBus()

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        async def reaper_loop() -> None:
            while True:
                await asyncio.sleep(60)
                await manager.reap_idle_sessions()

        reaper_task = asyncio.create_task(reaper_loop())
        try:
            yield
        finally:
            reaper_task.cancel()
            await manager.shutdown_all()

    app = FastAPI(title="RedString FRM Multi-User Router", lifespan=lifespan)

    def require_user(
        x_auth_request_email: str | None = Header(default=None),
        authorization: str | None = Header(default=None),
    ) -> str:
        if authorization and authorization.lower().startswith("bearer "):
            token = authorization[7:].strip()
            verified = verify_user_token(cfg.token_secret, token)
            if verified:
                return verified
            raise HTTPException(status_code=401, detail="Invalid Bearer token.")
        if x_auth_request_email and x_auth_request_email.strip():
            return x_auth_request_email.strip().lower()
        if cfg.dev_user_email:
            return cfg.dev_user_email.strip().lower()
        raise HTTPException(status_code=401, detail="SSO login or personal Bearer token required.")

    @app.get("/health")
    async def health() -> dict[str, Any]:
        return {"ok": True, "active_sessions": len(manager.sessions)}

    @app.get("/api/me")
    async def get_me(
        x_auth_request_email: str | None = Header(default=None),
        authorization: str | None = Header(default=None),
    ) -> dict[str, Any]:
        email = require_user(x_auth_request_email, authorization)
        token = issue_user_token(cfg.token_secret, email)
        return {
            "email": email,
            "mcp_token": token,
            "mcp_base_url": f"{cfg.public_base_url}/mcp",
        }

    @app.get("/api/datasets")
    async def list_datasets(
        x_auth_request_email: str | None = Header(default=None),
        authorization: str | None = Header(default=None),
    ) -> dict[str, Any]:
        email = require_user(x_auth_request_email, authorization)
        return {"email": email, "datasets": manager.list_datasets(email)}

    @app.post("/api/datasets/upload")
    async def upload_dataset(
        case_id: str = Form(...),
        hash_pii: bool = Form(default=True),
        file: UploadFile = File(...),
        x_auth_request_email: str | None = Header(default=None),
        authorization: str | None = Header(default=None),
    ) -> dict[str, Any]:
        email = require_user(x_auth_request_email, authorization)
        validate_case_id(case_id)
        user_dir = manager.user_cases_dir(email)
        dst_rl = user_dir / f"{case_id}.rl"
        filename = (file.filename or "upload.csv").lower()

        if filename.endswith(".rl"):
            with open(dst_rl, "wb") as out_f:
                shutil.copyfileobj(file.file, out_f)
            return {"case_id": case_id, "scope": "private", "size_bytes": dst_rl.stat().st_size}

        suffix = ".parquet" if filename.endswith((".parquet", ".pq")) else ".csv.gz" if filename.endswith(".gz") else ".csv"
        staging = user_dir / f".upload_{case_id}{suffix}"
        try:
            with open(staging, "wb") as out_f:
                shutil.copyfileobj(file.file, out_f)
            script = cfg.scripts_dir / "parquet_to_rl.py"
            cmd = [sys.executable, str(script), "--edges", str(staging), "--out", str(dst_rl)]
            if hash_pii:
                cmd.append("--hash-pii")
            subprocess.run(cmd, check=True, capture_output=True, text=True)
        except subprocess.CalledProcessError as exc:
            logger.exception("Dataset import failed for user=%s case=%s", email, case_id)
            raise HTTPException(status_code=400, detail=f"Import failed: {exc.stderr[:300]}")
        finally:
            if staging.exists():
                staging.unlink()

        return {"case_id": case_id, "scope": "private", "size_bytes": dst_rl.stat().st_size}

    @app.post("/api/sessions/{case_id}/start")
    async def start_session(
        case_id: str,
        x_auth_request_email: str | None = Header(default=None),
        authorization: str | None = Header(default=None),
    ) -> dict[str, Any]:
        email = require_user(x_auth_request_email, authorization)
        sess = await manager.ensure_session(email, case_id)
        token = issue_user_token(cfg.token_secret, email)
        return {
            "case_id": case_id,
            "read_only": sess.read_only,
            "query_url": f"{cfg.public_base_url}/api/sessions/{case_id}/query",
            "mcp_url": f"{cfg.public_base_url}/mcp/{case_id}",
            "claude_cmd": (
                f'claude mcp add --transport http redstring-{case_id} '
                f'{cfg.public_base_url}/mcp/{case_id} '
                f'--header "Authorization: Bearer {token}"'
            ),
        }

    @app.post("/api/sessions/{case_id}/query")
    async def proxy_query(
        case_id: str,
        request: Request,
        x_auth_request_email: str | None = Header(default=None),
        authorization: str | None = Header(default=None),
    ) -> Response:
        email = require_user(x_auth_request_email, authorization)
        sess = await manager.ensure_session(email, case_id)
        body = await request.body()
        async with httpx.AsyncClient(timeout=30.0) as client:
            upstream = await client.post(
                f"{sess.http_url}/db/relate/query/v2",
                content=body,
                headers={"Content-Type": "application/json", "Accept": "application/json"},
            )
        return Response(
            content=upstream.content,
            status_code=upstream.status_code,
            media_type=upstream.headers.get("content-type", "application/json"),
        )

    @app.get("/api/sessions/{case_id}/events")
    async def stream_session_events(
        case_id: str,
        request: Request,
        x_auth_request_email: str | None = Header(default=None),
        authorization: str | None = Header(default=None),
    ) -> StreamingResponse:
        email = require_user(x_auth_request_email, authorization)
        validate_case_id(case_id)
        owner_key = sanitize_email_dir(email)
        queue = event_bus.subscribe(owner_key, case_id)

        async def event_stream():
            try:
                yield f"data: {json.dumps({'type': 'connected', 'case_id': case_id})}\n\n"
                while True:
                    if await request.is_disconnected():
                        break
                    try:
                        event = await asyncio.wait_for(queue.get(), timeout=20.0)
                        yield f"data: {json.dumps(event)}\n\n"
                    except asyncio.TimeoutError:
                        yield ": keepalive\n\n"
            finally:
                event_bus.unsubscribe(owner_key, case_id, queue)

        return StreamingResponse(
            event_stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    @app.api_route("/mcp/{case_id}", methods=["GET", "POST", "DELETE"])
    async def proxy_mcp(
        case_id: str,
        request: Request,
        x_auth_request_email: str | None = Header(default=None),
        authorization: str | None = Header(default=None),
    ) -> Response:
        email = require_user(x_auth_request_email, authorization)
        sess = await manager.ensure_session(email, case_id)
        body = await request.body()
        forward_headers = {}
        for h in ("content-type", "accept", "mcp-session-id"):
            if h in request.headers:
                forward_headers[h] = request.headers[h]
        async with httpx.AsyncClient(timeout=60.0) as client:
            upstream = await client.request(
                method=request.method,
                url=sess.mcp_url,
                content=body,
                headers=forward_headers,
            )
        if request.method == "POST" and upstream.status_code == 200:
            board_event = extract_mcp_board_event(body, upstream.content, case_id)
            if board_event:
                event_bus.publish(sanitize_email_dir(email), case_id, board_event)
        return Response(
            content=upstream.content,
            status_code=upstream.status_code,
            media_type=upstream.headers.get("content-type", "application/json"),
        )

    app.state.manager = manager
    app.state.config = cfg
    app.state.event_bus = event_bus
    return app


app = create_app()
