"""Unit tests for the multi-user SSO RedString Case Router."""

from __future__ import annotations

import asyncio
from pathlib import Path
import time

from fastapi.testclient import TestClient

from router import RouterConfig, create_app, issue_user_token, verify_user_token


def make_test_app(tmp_path: Path):
    cfg = RouterConfig(
        data_root=tmp_path / "data",
        scripts_dir=tmp_path / "scripts",
        relate_bin="relate",
        token_secret="test-secret-key-123",
        idle_timeout_sec=1,
        public_base_url="https://redstring.internal.example",
        dev_user_email=None,
    )
    app = create_app(cfg)
    return app, cfg


def test_unauthenticated_requests_are_rejected(tmp_path: Path) -> None:
    app, _ = make_test_app(tmp_path)
    client = TestClient(app)

    assert client.get("/health").status_code == 200
    assert client.get("/api/me").status_code == 401
    assert client.get("/api/datasets").status_code == 401
    assert client.post("/mcp/case1").status_code == 401


def test_user_token_roundtrip_and_tamper_rejection() -> None:
    token = issue_user_token("super-secret", "Alice@Company.com")
    assert verify_user_token("super-secret", token) == "alice@company.com"
    assert verify_user_token("super-secret", token + "x") is None
    assert verify_user_token("wrong-secret", token) is None


def test_per_user_dataset_isolation_and_shared_read_only(tmp_path: Path) -> None:
    app, cfg = make_test_app(tmp_path)
    client = TestClient(app)

    # Create one shared case and two separate private cases.
    shared_rl = cfg.data_root / "shared" / "daily_shared.rl"
    shared_rl.write_bytes(b"shared-rl-bytes")

    alice_dir = cfg.data_root / "users" / "alice_company.com" / "cases"
    alice_dir.mkdir(parents=True, exist_ok=True)
    (alice_dir / "alice_case.rl").write_bytes(b"alice-rl")

    bob_dir = cfg.data_root / "users" / "bob_company.com" / "cases"
    bob_dir.mkdir(parents=True, exist_ok=True)
    (bob_dir / "bob_case.rl").write_bytes(b"bob-rl")

    # Alice sees her private case + shared case, never Bob's case.
    alice_resp = client.get("/api/datasets", headers={"X-Auth-Request-Email": "alice@company.com"})
    assert alice_resp.status_code == 200
    alice_ids = {d["case_id"]: (d["scope"], d["read_only"]) for d in alice_resp.json()["datasets"]}
    assert alice_ids == {
        "alice_case": ("private", False),
        "daily_shared": ("shared", True),
    }

    # Bob authenticates via his personal Bearer token and never sees Alice's case.
    bob_token = issue_user_token(cfg.token_secret, "bob@company.com")
    bob_resp = client.get("/api/datasets", headers={"Authorization": f"Bearer {bob_token}"})
    assert bob_resp.status_code == 200
    bob_ids = {d["case_id"]: (d["scope"], d["read_only"]) for d in bob_resp.json()["datasets"]}
    assert bob_ids == {
        "bob_case": ("private", False),
        "daily_shared": ("shared", True),
    }

    # Alice trying to start Bob's private case gets 404.
    cross = client.post("/api/sessions/bob_case/start", headers={"X-Auth-Request-Email": "alice@company.com"})
    assert cross.status_code == 404


def test_rl_upload_creates_private_dataset_only_for_uploader(tmp_path: Path) -> None:
    app, _ = make_test_app(tmp_path)
    client = TestClient(app)

    upload = client.post(
        "/api/datasets/upload",
        headers={"X-Auth-Request-Email": "analyst1@company.com"},
        data={"case_id": "mumbai_ring_01", "hash_pii": "true"},
        files={"file": ("mumbai_ring_01.rl", b"fake-rl-content", "application/octet-stream")},
    )
    assert upload.status_code == 200
    assert upload.json()["case_id"] == "mumbai_ring_01"

    # Analyst 1 sees it; Analyst 2 does not.
    r1 = client.get("/api/datasets", headers={"X-Auth-Request-Email": "analyst1@company.com"})
    r2 = client.get("/api/datasets", headers={"X-Auth-Request-Email": "analyst2@company.com"})
    assert [d["case_id"] for d in r1.json()["datasets"]] == ["mumbai_ring_01"]
    assert r2.json()["datasets"] == []


def test_invalid_case_id_rejected(tmp_path: Path) -> None:
    app, _ = make_test_app(tmp_path)
    client = TestClient(app)

    bad = client.post(
        "/api/datasets/upload",
        headers={"X-Auth-Request-Email": "analyst1@company.com"},
        data={"case_id": "../escape", "hash_pii": "true"},
        files={"file": ("bad.rl", b"x", "application/octet-stream")},
    )
    assert bad.status_code == 400


def test_idle_session_reaper_cleans_dead_entries(tmp_path: Path) -> None:
    app, _ = make_test_app(tmp_path)
    manager = app.state.manager

    class DummyProc:
        def __init__(self) -> None:
            self.terminated = False

        def poll(self):
            return 0 if self.terminated else None

        def terminate(self) -> None:
            self.terminated = True

        def wait(self, timeout: int = 3) -> int:
            return 0

        def kill(self) -> None:
            self.terminated = True

    from router import RelateSession

    proc = DummyProc()
    manager.sessions[("alice_company.com", "case1")] = RelateSession(
        owner_key="alice_company.com",
        case_id="case1",
        db_path=tmp_path / "case1.rl",
        read_only=False,
        http_port=19001,
        mcp_port=19002,
        process=proc,  # type: ignore[arg-type]
        started_at=time.time() - 10,
        last_used_at=time.time() - 10,
    )
    reaped = asyncio.run(manager.reap_idle_sessions())
    assert reaped == 1
    assert proc.terminated is True
    assert len(manager.sessions) == 0
