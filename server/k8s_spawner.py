"""Kubernetes Pod-per-Session spawner for RedString FRM (Design B, ARM64).

Spawns one isolated, non-root, read-only-rootfs ARM64 Pod + ClusterIP Service per
active (analyst, case_id) pair, and reaps idle Pods automatically.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
import hashlib
import logging
import os
from pathlib import Path
import re
import time
from typing import Any

from fastapi import HTTPException
import httpx

logger = logging.getLogger("redstring.k8s_spawner")

SESSION_HTTP_PORT = 7687
SESSION_MCP_PORT = 8765


@dataclass
class K8sConfig:
    namespace: str = "redstring-frm"
    relate_image: str = "ghcr.io/bettersandeep/redstring-relate-arm64:1.7.1"
    pvc_name: str = "redstring-frm-data"
    cpu_request: str = "250m"
    mem_request: str = "256Mi"
    cpu_limit: str = "1000m"
    mem_limit: str = "2Gi"
    idle_timeout_sec: int = 1200
    max_traversal_depth: int = 4
    startup_timeout_sec: float = 30.0

    @classmethod
    def from_env(cls) -> "K8sConfig":
        return cls(
            namespace=os.environ.get("REDSTRING_K8S_NAMESPACE", "redstring-frm"),
            relate_image=os.environ.get("REDSTRING_RELATE_IMAGE", "ghcr.io/bettersandeep/redstring-relate-arm64:1.7.1"),
            pvc_name=os.environ.get("REDSTRING_K8S_PVC", "redstring-frm-data"),
            cpu_request=os.environ.get("REDSTRING_SESSION_CPU_REQ", "250m"),
            mem_request=os.environ.get("REDSTRING_SESSION_MEM_REQ", "256Mi"),
            cpu_limit=os.environ.get("REDSTRING_SESSION_CPU_LIM", "1000m"),
            mem_limit=os.environ.get("REDSTRING_SESSION_MEM_LIM", "2Gi"),
            idle_timeout_sec=int(os.environ.get("REDSTRING_IDLE_TIMEOUT_SEC", "1200")),
            max_traversal_depth=int(os.environ.get("REDSTRING_MAX_TRAVERSAL_DEPTH", "4")),
            startup_timeout_sec=float(os.environ.get("REDSTRING_K8S_STARTUP_TIMEOUT_SEC", "30")),
        )


@dataclass
class K8sSessionHandle:
    owner_key: str
    case_id: str
    pod_name: str
    service_name: str
    namespace: str
    read_only: bool
    http_url: str
    mcp_url: str
    last_used_at: float


def session_resource_name(owner_key: str, case_id: str) -> str:
    """Build a DNS-1123 safe, deterministic Pod/Service name scoped to (owner, case)."""
    digest = hashlib.sha256(f"{owner_key}:{case_id}".encode("utf-8")).hexdigest()[:12]
    prefix = re.sub(r"[^a-z0-9-]", "-", case_id.lower()).strip("-")[:20] or "case"
    return f"rs-{prefix}-{digest}"


def build_session_pod_spec(
    *,
    pod_name: str,
    owner_key: str,
    case_id: str,
    pvc_subpath: str,
    read_only: bool,
    cfg: K8sConfig,
    now_ts: int,
) -> dict[str, Any]:
    """Return a hardened ARM64 Pod manifest dict for one isolated RelateDB session."""
    args = [
        "serve",
        "--database",
        "/case/active.rl",
        "--host",
        "0.0.0.0",
        "--http",
        str(SESSION_HTTP_PORT),
        "--mcp",
        str(SESSION_MCP_PORT),
        "--max-traversal-depth",
        str(cfg.max_traversal_depth),
    ]
    if read_only:
        args.append("--read-only")

    return {
        "apiVersion": "v1",
        "kind": "Pod",
        "metadata": {
            "name": pod_name,
            "namespace": cfg.namespace,
            "labels": {
                "app": "redstring-session",
                "redstring.io/owner-hash": hashlib.sha256(owner_key.encode("utf-8")).hexdigest()[:16],
                "redstring.io/case": re.sub(r"[^a-zA-Z0-9._-]", "-", case_id)[:63],
            },
            "annotations": {
                "redstring.io/last-used": str(now_ts),
                "redstring.io/read-only": "true" if read_only else "false",
            },
        },
        "spec": {
            "automountServiceAccountToken": False,
            "restartPolicy": "Never",
            "nodeSelector": {
                "kubernetes.io/arch": "arm64",
                "kubernetes.io/os": "linux",
            },
            "securityContext": {
                "runAsNonRoot": True,
                "runAsUser": 10001,
                "runAsGroup": 10001,
                "fsGroup": 10001,
                "seccompProfile": {"type": "RuntimeDefault"},
            },
            "containers": [
                {
                    "name": "relate",
                    "image": cfg.relate_image,
                    "args": args,
                    "ports": [
                        {"name": "http", "containerPort": SESSION_HTTP_PORT},
                        {"name": "mcp", "containerPort": SESSION_MCP_PORT},
                    ],
                    "securityContext": {
                        "allowPrivilegeEscalation": False,
                        "readOnlyRootFilesystem": True,
                        "capabilities": {"drop": ["ALL"]},
                    },
                    "resources": {
                        "requests": {"cpu": cfg.cpu_request, "memory": cfg.mem_request},
                        "limits": {"cpu": cfg.cpu_limit, "memory": cfg.mem_limit},
                    },
                    "readinessProbe": {
                        "httpGet": {"path": "/", "port": SESSION_HTTP_PORT},
                        "initialDelaySeconds": 1,
                        "periodSeconds": 2,
                    },
                    "volumeMounts": [
                        {
                            "name": "frm-data",
                            "mountPath": "/case/active.rl",
                            "subPath": pvc_subpath,
                            "readOnly": read_only,
                        },
                        {
                            "name": "tmp",
                            "mountPath": "/tmp",
                        },
                    ],
                }
            ],
            "volumes": [
                {
                    "name": "frm-data",
                    "persistentVolumeClaim": {"claimName": cfg.pvc_name},
                },
                {
                    "name": "tmp",
                    "emptyDir": {"sizeLimit": "256Mi"},
                },
            ],
        },
    }


def build_session_service_spec(*, name: str, namespace: str) -> dict[str, Any]:
    """Return a ClusterIP Service targeting one isolated RelateDB session Pod."""
    return {
        "apiVersion": "v1",
        "kind": "Service",
        "metadata": {
            "name": name,
            "namespace": namespace,
            "labels": {"app": "redstring-session"},
        },
        "spec": {
            "type": "ClusterIP",
            "selector": {"app": "redstring-session", "redstring.io/pod": name},
            "ports": [
                {"name": "http", "port": SESSION_HTTP_PORT, "targetPort": SESSION_HTTP_PORT},
                {"name": "mcp", "port": SESSION_MCP_PORT, "targetPort": SESSION_MCP_PORT},
            ],
        },
    }


class K8sSessionManager:
    """Manages isolated ARM64 RelateDB Pods on Kubernetes."""

    def __init__(self, data_root: Path, k8s_config: K8sConfig | None = None, core_v1: Any = None) -> None:
        self.data_root = data_root
        self.cfg = k8s_config or K8sConfig.from_env()
        self.shared_dir = self.data_root / "shared"
        self.users_dir = self.data_root / "users"
        self.shared_dir.mkdir(parents=True, exist_ok=True)
        self.users_dir.mkdir(parents=True, exist_ok=True)
        self.sessions: dict[tuple[str, str], K8sSessionHandle] = {}
        self._lock = asyncio.Lock()
        self._core_v1 = core_v1

    def _api(self) -> Any:
        if self._core_v1 is not None:
            return self._core_v1
        from kubernetes import client, config

        try:
            config.load_incluster_config()
        except Exception:
            config.load_kube_config()
        self._core_v1 = client.CoreV1Api()
        return self._core_v1

    def _safe_owner(self, email: str) -> str:
        cleaned = re.sub(r"[^a-zA-Z0-9._-]", "_", email.strip().lower())
        if not cleaned:
            raise HTTPException(status_code=401, detail="Invalid authenticated user email.")
        return cleaned

    def user_cases_dir(self, email: str) -> Path:
        path = self.users_dir / self._safe_owner(email) / "cases"
        path.mkdir(parents=True, exist_ok=True)
        return path

    def resolve_dataset(self, email: str, case_id: str) -> tuple[Path, str, bool]:
        if not re.match(r"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$", case_id):
            raise HTTPException(status_code=400, detail="Invalid case ID.")
        owner = self._safe_owner(email)
        private_path = self.user_cases_dir(email) / f"{case_id}.rl"
        if private_path.exists():
            return private_path, f"users/{owner}/cases/{case_id}.rl", False
        shared_path = self.shared_dir / f"{case_id}.rl"
        if shared_path.exists():
            return shared_path, f"shared/{case_id}.rl", True
        raise HTTPException(status_code=404, detail=f"Dataset '{case_id}' was not found.")

    def list_datasets(self, email: str) -> list[dict[str, Any]]:
        owner = self._safe_owner(email)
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
                items.append(
                    {
                        "case_id": case_id,
                        "scope": scope,
                        "read_only": read_only,
                        "size_bytes": stat.st_size,
                        "updated_at": int(stat.st_mtime),
                        "active": (owner, case_id) in self.sessions,
                    }
                )
        return items

    async def ensure_session(self, email: str, case_id: str) -> K8sSessionHandle:
        owner = self._safe_owner(email)
        _, pvc_subpath, read_only = self.resolve_dataset(email, case_id)
        name = session_resource_name(owner, case_id)
        now_ts = int(time.time())
        api = self._api()

        async with self._lock:
            pod_spec = build_session_pod_spec(
                pod_name=name,
                owner_key=owner,
                case_id=case_id,
                pvc_subpath=pvc_subpath,
                read_only=read_only,
                cfg=self.cfg,
                now_ts=now_ts,
            )
            pod_spec["metadata"]["labels"]["redstring.io/pod"] = name
            svc_spec = build_session_service_spec(name=name, namespace=self.cfg.namespace)

            existing = None
            try:
                existing = api.read_namespaced_pod(name=name, namespace=self.cfg.namespace)
            except Exception:
                existing = None

            if existing is None:
                api.create_namespaced_pod(namespace=self.cfg.namespace, body=pod_spec)
                try:
                    api.create_namespaced_service(namespace=self.cfg.namespace, body=svc_spec)
                except Exception:
                    pass
            else:
                try:
                    api.patch_namespaced_pod(
                        name=name,
                        namespace=self.cfg.namespace,
                        body={"metadata": {"annotations": {"redstring.io/last-used": str(now_ts)}}},
                    )
                except Exception:
                    logger.warning("Could not refresh last-used annotation on pod %s", name)

            host = f"{name}.{self.cfg.namespace}.svc.cluster.local"
            handle = K8sSessionHandle(
                owner_key=owner,
                case_id=case_id,
                pod_name=name,
                service_name=name,
                namespace=self.cfg.namespace,
                read_only=read_only,
                http_url=f"http://{host}:{SESSION_HTTP_PORT}",
                mcp_url=f"http://{host}:{SESSION_MCP_PORT}/mcp",
                last_used_at=float(now_ts),
            )
            self.sessions[(owner, case_id)] = handle

        await self._wait_ready(handle)
        return handle

    async def _wait_ready(self, handle: K8sSessionHandle) -> None:
        deadline = time.time() + self.cfg.startup_timeout_sec
        async with httpx.AsyncClient(timeout=1.5) as client:
            while time.time() < deadline:
                try:
                    res = await client.get(f"{handle.http_url}/")
                    if res.status_code < 500:
                        return
                except httpx.HTTPError:
                    pass
                await asyncio.sleep(0.25)
        raise HTTPException(status_code=504, detail=f"Timed out waiting for session Pod {handle.pod_name}.")

    async def reap_idle_sessions(self) -> int:
        api = self._api()
        now_ts = int(time.time())
        reaped = 0
        pods = api.list_namespaced_pod(namespace=self.cfg.namespace, label_selector="app=redstring-session")
        for pod in getattr(pods, "items", []):
            meta = pod.metadata
            annotations = meta.annotations or {}
            last_used = int(annotations.get("redstring.io/last-used", "0"))
            phase = getattr(pod.status, "phase", "")
            expired = (now_ts - last_used) >= self.cfg.idle_timeout_sec
            if expired or phase in ("Failed", "Succeeded"):
                try:
                    api.delete_namespaced_pod(name=meta.name, namespace=self.cfg.namespace)
                except Exception:
                    logger.warning("Failed deleting idle pod %s", meta.name)
                try:
                    api.delete_namespaced_service(name=meta.name, namespace=self.cfg.namespace)
                except Exception:
                    pass
                reaped += 1
        return reaped

    async def shutdown_all(self) -> None:
        # In K8s Design B, session Pods outlive individual stateless router restarts.
        self.sessions.clear()
