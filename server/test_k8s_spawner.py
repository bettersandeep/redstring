"""Unit tests for Design B K8s Pod-per-Session spawner and ARM64 manifests."""

from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace
import time

import yaml

from k8s_spawner import (
    K8sConfig,
    K8sSessionManager,
    build_session_pod_spec,
    build_session_service_spec,
    session_resource_name,
)


def test_session_resource_name_is_owner_scoped_and_dns_safe() -> None:
    a = session_resource_name("alice_company.com", "case_1")
    b = session_resource_name("bob_company.com", "case_1")
    assert a != b
    assert a.startswith("rs-case-1-")
    assert len(a) <= 63


def test_pod_spec_enforces_arm64_and_restricted_security_context() -> None:
    cfg = K8sConfig(namespace="redstring-frm", pvc_name="redstring-frm-data", max_traversal_depth=4)
    spec = build_session_pod_spec(
        pod_name="rs-ring-1234567890ab",
        owner_key="alice_company.com",
        case_id="ring",
        pvc_subpath="shared/ring.rl",
        read_only=True,
        cfg=cfg,
        now_ts=1700000000,
    )
    pod_spec = spec["spec"]
    assert pod_spec["nodeSelector"]["kubernetes.io/arch"] == "arm64"
    assert pod_spec["automountServiceAccountToken"] is False
    assert pod_spec["securityContext"]["runAsNonRoot"] is True

    container = pod_spec["containers"][0]
    assert "--read-only" in container["args"]
    assert container["securityContext"]["readOnlyRootFilesystem"] is True
    assert container["securityContext"]["allowPrivilegeEscalation"] is False
    assert container["securityContext"]["capabilities"]["drop"] == ["ALL"]
    assert container["volumeMounts"][0]["subPath"] == "shared/ring.rl"
    assert container["volumeMounts"][0]["readOnly"] is True


def test_k8s_session_manager_creates_and_reaps_idle_pods(tmp_path: Path) -> None:
    created_pods = []
    created_svcs = []
    deleted_pods = []
    deleted_svcs = []

    class FakeCoreV1:
        def read_namespaced_pod(self, name: str, namespace: str):
            raise RuntimeError("NotFound")

        def create_namespaced_pod(self, namespace: str, body: dict):
            created_pods.append((namespace, body))

        def create_namespaced_service(self, namespace: str, body: dict):
            created_svcs.append((namespace, body))

        def list_namespaced_pod(self, namespace: str, label_selector: str):
            old_ts = str(int(time.time()) - 5000)
            pod = SimpleNamespace(
                metadata=SimpleNamespace(
                    name=created_pods[0][1]["metadata"]["name"],
                    annotations={"redstring.io/last-used": old_ts},
                ),
                status=SimpleNamespace(phase="Running"),
            )
            return SimpleNamespace(items=[pod])

        def delete_namespaced_pod(self, name: str, namespace: str):
            deleted_pods.append((namespace, name))

        def delete_namespaced_service(self, name: str, namespace: str):
            deleted_svcs.append((namespace, name))

    cfg = K8sConfig(namespace="redstring-frm", idle_timeout_sec=600)
    mgr = K8sSessionManager(tmp_path, cfg, core_v1=FakeCoreV1())
    (tmp_path / "shared" / "daily.rl").write_bytes(b"rl")

    # Bypass network readiness check in unit test.
    async def noop_wait(_handle):
        return None

    mgr._wait_ready = noop_wait  # type: ignore[method-assign]

    handle = asyncio.run(mgr.ensure_session("alice@company.com", "daily"))
    assert handle.read_only is True
    assert handle.http_url.endswith(".redstring-frm.svc.cluster.local:7687")
    assert handle.mcp_url.endswith(".redstring-frm.svc.cluster.local:8765/mcp")
    assert len(created_pods) == 1
    assert len(created_svcs) == 1

    reaped = asyncio.run(mgr.reap_idle_sessions())
    assert reaped == 1
    assert len(deleted_pods) == 1
    assert len(deleted_svcs) == 1


def test_k8s_manifests_parse_and_enforce_arm64_and_network_isolation() -> None:
    k8s_dir = Path(__file__).resolve().parent.parent / "deploy" / "k8s"
    yaml_files = sorted(k8s_dir.glob("*.yaml"))
    assert len(yaml_files) >= 8

    deployments = []
    network_policies = []
    for path in yaml_files:
        docs = [d for d in yaml.safe_load_all(path.read_text(encoding="utf-8")) if d]
        for doc in docs:
            if doc.get("kind") == "Deployment":
                deployments.append(doc)
            if doc.get("kind") == "NetworkPolicy":
                network_policies.append(doc)

    assert len(deployments) == 3
    for dep in deployments:
        pod_spec = dep["spec"]["template"]["spec"]
        assert pod_spec["nodeSelector"]["kubernetes.io/arch"] == "arm64", dep["metadata"]["name"]
        assert pod_spec["securityContext"]["runAsNonRoot"] is True, dep["metadata"]["name"]

    assert len(network_policies) == 1
    assert network_policies[0]["spec"]["egress"] == []
