#!/usr/bin/env python3
"""Aggregate current-tree, release and installed-product closure evidence.

This command is deliberately read-mostly. It may invoke the existing Windows
packaging entry point when requested, but it never installs a candidate,
changes services, claims an owner, configures a provider or upgrades a weak
component receipt into a product PASS.
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
from typing import Any
from uuid import uuid4


REPO = Path(__file__).resolve().parents[1]
SCHEMA_VERSION = 1
TOOL_VERSION = "forme-product-closure/1"
STATUS_PASS = "PASS"
STATUS_BLOCKED = "BLOCKED"
STATUS_NOT_RUN = "NOT_RUN"


@dataclass(frozen=True)
class CommandResult:
    returncode: int
    stdout: str
    stderr: str


def _canonical(value: object) -> bytes:
    return json.dumps(value, ensure_ascii=True, sort_keys=True, separators=(",", ":")).encode("utf-8")


def _digest(value: object) -> str:
    return "sha256:" + hashlib.sha256(_canonical(value)).hexdigest()


def _read_json(path: Path) -> object:
    def pairs(items: list[tuple[str, Any]]) -> dict[str, Any]:
        result = dict(items)
        if len(result) != len(items):
            raise ValueError("duplicate JSON field")
        return result

    return json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=pairs)


def _run(command: list[str], root: Path = REPO) -> CommandResult:
    completed = subprocess.run(
        command,
        cwd=root,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    return CommandResult(completed.returncode, completed.stdout, completed.stderr)


def _write_log(log_dir: Path, name: str, result: CommandResult) -> str:
    path = log_dir / f"{name}.log"
    path.write_text(result.stdout + result.stderr, encoding="utf-8")
    return path.relative_to(log_dir.parent).as_posix()


def _git_state() -> dict[str, Any]:
    head = _run(["git", "rev-parse", "HEAD"]).stdout.strip()
    branch = _run(["git", "branch", "--show-current"]).stdout.strip()
    status = _run(["git", "status", "--porcelain=v1", "--untracked-files=all"])
    paths = [line[3:] for line in status.stdout.splitlines() if len(line) >= 4]
    return {
        "head": head,
        "branch": branch,
        "clean": status.returncode == 0 and not paths,
        "changed_paths": paths,
    }


def _short_command(command: list[str]) -> str:
    redacted: list[str] = []
    hide_next = False
    for item in command:
        if hide_next:
            redacted.append("<external>")
            hide_next = False
        elif item == "--release-config":
            redacted.append(item)
            hide_next = True
        else:
            redacted.append(item)
    return " ".join(redacted)


def _check(
    check_id: str,
    command: list[str],
    log_dir: Path,
    *,
    success_detail: str,
    failure_detail: str,
) -> dict[str, Any]:
    result = _run(command)
    log = _write_log(log_dir, check_id, result)
    passed = result.returncode == 0
    return {
        "check_id": check_id,
        "outcome": STATUS_PASS if passed else STATUS_BLOCKED,
        "blocking": not passed,
        "command": _short_command(command),
        "log": log,
        "detail": success_detail if passed else failure_detail,
        "returncode": result.returncode,
    }


def _source_matches(source: object, head: str) -> bool:
    return isinstance(source, str) and bool(re.fullmatch(r"[0-9a-f]{7,64}", source)) and (
        head == source or head.startswith(source)
    )


def inspect_candidate(path: Path, head: str) -> dict[str, Any]:
    result: dict[str, Any] = {
        "path": path.relative_to(REPO).as_posix() if path.is_relative_to(REPO) else str(path),
        "status": STATUS_BLOCKED,
        "source_matches_head": False,
        "native_installation": "unknown",
        "product_acceptance": "unknown",
    }
    try:
        value = _read_json(path)
        if not isinstance(value, dict):
            raise ValueError("receipt is not an object")
        source = value.get("source_commit")
        result.update(
            {
                "pipeline_status": value.get("status"),
                "source_commit": source,
                "dirty_before": value.get("dirty_before"),
                "dirty_after": value.get("dirty_after"),
                "source_matches_head": _source_matches(source, head),
                "native_installation": value.get("native_installation", "unknown"),
                "product_acceptance": value.get("product_acceptance", "unknown"),
            }
        )
        steps = value.get("steps")
        artifacts = value.get("artifacts")
        if (
            value.get("status") == "pass"
            and value.get("dirty_before") is False
            and value.get("dirty_after") is False
            and result["source_matches_head"]
        ):
            result["status"] = STATUS_PASS
            result["detail"] = "candidate pipeline passed from a clean tree and is bound to the current HEAD"
        else:
            result["detail"] = "candidate is missing, failed, dirty, or bound to a different source commit"
        if (
            value.get("status") == "pass"
            and value.get("profile") == "release"
            and source == head == value.get("source_commit_after")
            and value.get("dirty_before") is False and value.get("dirty_after") is False
            and isinstance(steps, list)
            and any(isinstance(step, dict) and step.get("id") == "verify-m5" and step.get("status") == "pass"
                    for step in steps)
            and isinstance(artifacts, list)
            and {"kind": "m5-current", "path": "m5-current"} in artifacts
        ):
            result["m5_current"] = "m5-current"
    except (OSError, ValueError, TypeError, json.JSONDecodeError) as error:
        result["detail"] = f"candidate receipt unavailable or invalid: {error}"
    return result


def _stage(status: str, detail: str, required: list[str] | None = None) -> dict[str, Any]:
    return {"status": status, "detail": detail, "required": required or []}


def build_stages(
    *,
    resource_ok: bool,
    m5_ok: bool,
    core_ok: bool,
    candidate: dict[str, Any] | None,
    installed: dict[str, Any] | None,
) -> tuple[dict[str, dict[str, Any]], list[str]]:
    required: list[str] = []
    candidate_ok = bool(candidate and candidate.get("status") == STATUS_PASS)
    p0_ok = resource_ok and m5_ok and core_ok and candidate_ok
    if not resource_ok:
        required.append("available build space")
    if not m5_ok:
        required.append("current-tree M5 release audit")
    if not core_ok:
        required.append("current-tree core/C24 receipt")
    if not candidate_ok:
        required.append("candidate bound to current HEAD")
    stages = {
        "P0": _stage(
            STATUS_PASS if p0_ok else STATUS_BLOCKED,
            "current-tree release evidence is complete" if p0_ok else "current-tree release evidence is incomplete",
            required,
        )
    }

    l3_stages = installed.get("stages", {}) if isinstance(installed, dict) else {}
    for name in ("P1", "P2", "P3"):
        row = l3_stages.get(name)
        if isinstance(row, dict) and row.get("status") == STATUS_PASS and row.get("evidence_level") == "L3":
            stages[name] = _stage(STATUS_PASS, "installed-product L3 evidence supplied")
        else:
            stages[name] = _stage(
                STATUS_BLOCKED,
                "installed-product L3 evidence is missing or does not pass the required level",
                [f"{name} L3 receipt"],
            )

    if all(stages[name]["status"] == STATUS_PASS for name in ("P1", "P2", "P3")):
        row = l3_stages.get("P4")
        if isinstance(row, dict) and row.get("status") == STATUS_PASS and row.get("evidence_level") == "L3":
            stages["P4"] = _stage(STATUS_PASS, "IP01-IP24 product receipt supplied")
        else:
            stages["P4"] = _stage(STATUS_NOT_RUN, "IP01-IP24 receipt is missing", ["IP01-IP24 L3 receipt"])
    else:
        stages["P4"] = _stage(STATUS_NOT_RUN, "P1-P3 are not complete", ["P1-P3 L3 receipts"])
    all_required = list(required)
    for stage in stages.values():
        for item in stage["required"]:
            if item not in all_required:
                all_required.append(item)
    return stages, all_required


EXPECTED_IPS = {
    "P1": {f"IP{number:02d}" for number in range(1, 10)},
    "P2": {f"IP{number:02d}" for number in range(10, 17)},
    "P3": {f"IP{number:02d}" for number in range(17, 24)},
    "P4": {"IP24"},
}


def _installed_evidence_digest(value: dict[str, Any]) -> str:
    body = {key: item for key, item in value.items() if key != "receipt_digest"}
    return _digest(body)


def inspect_installed_evidence(
    path: Path,
    head: str,
    candidate: dict[str, Any] | None,
) -> tuple[dict[str, Any] | None, str]:
    try:
        value = _read_json(path)
        if not isinstance(value, dict):
            raise ValueError("receipt is not an object")
        if value.get("artifact_type") != "forme-installed-product-l3":
            raise ValueError("artifact_type must be forme-installed-product-l3")
        if value.get("schema_version") != 1:
            raise ValueError("schema_version must be 1")
        if not _source_matches(value.get("source_commit"), head):
            raise ValueError("source_commit does not match the current HEAD")
        for key in ("release_digest", "receipt_digest"):
            if not isinstance(value.get(key), str) or not re.fullmatch(r"sha256:[0-9a-f]{64}", value[key]):
                raise ValueError(f"{key} is missing or invalid")
        if value["receipt_digest"] != _installed_evidence_digest(value):
            raise ValueError("receipt_digest does not match the canonical evidence body")
        for key in ("installation_id", "owner_id", "provider_profile"):
            if not isinstance(value.get(key), str) or not value[key].strip():
                raise ValueError(f"{key} is missing")
        if candidate and isinstance(candidate.get("source_commit"), str) and not _source_matches(
            value.get("source_commit"), candidate["source_commit"]
        ):
            raise ValueError("installed evidence source does not match the candidate")
        if candidate and candidate.get("release_id") and value.get("release_id") != candidate["release_id"]:
            raise ValueError("installed evidence release_id does not match the candidate")
        stages = value.get("stages")
        if not isinstance(stages, dict):
            raise ValueError("stages must be an object")
        for name, expected in EXPECTED_IPS.items():
            row = stages.get(name)
            if not isinstance(row, dict) or row.get("status") != STATUS_PASS or row.get("evidence_level") != "L3":
                raise ValueError(f"{name} is not an L3 PASS")
            if row.get("source_commit") != value["source_commit"]:
                raise ValueError(f"{name} source_commit is not bound")
            if row.get("release_digest") != value["release_digest"]:
                raise ValueError(f"{name} release_digest is not bound")
            if row.get("installation_id") != value["installation_id"]:
                raise ValueError(f"{name} installation_id is not bound")
            ip_ids = row.get("ip_ids")
            if not isinstance(ip_ids, list) or set(ip_ids) != expected:
                raise ValueError(f"{name} does not enumerate its required IP cases")
        return value, "installed-product L3 evidence passed schema and binding checks"
    except (OSError, ValueError, TypeError, json.JSONDecodeError) as error:
        return None, f"installed-product evidence unavailable or invalid: {error}"


def _latest_candidate(before: set[Path]) -> Path | None:
    candidates = {
        path.resolve()
        for path in (REPO / "target/product-bundles").glob("*/pipeline-receipt.json")
        if path.is_file()
    }
    new = candidates - before
    pool = new or candidates
    return max(pool, key=lambda path: path.stat().st_mtime, default=None)


def _reserve_log_dir(requested: Path, head: str) -> Path:
    """Reserve this attempt before writing any command output."""
    requested.mkdir(parents=True, exist_ok=True)
    if not any(requested.iterdir()):
        log_dir = requested / "logs"
        try:
            log_dir.mkdir()
            return log_dir
        except FileExistsError:
            pass  # A concurrent attempt claimed the empty output directory.
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    attempt = requested / "attempts" / f"{head[:12]}-{stamp}-{uuid4().hex[:8]}"
    log_dir = attempt / "logs"
    log_dir.mkdir(parents=True)
    return log_dir


def run(args: argparse.Namespace) -> Path:
    state = _git_state()
    requested = args.out.resolve()
    log_dir = _reserve_log_dir(requested, state["head"])
    out = log_dir.parent
    if out != requested:
        print(f"Existing closure output preserved; writing a new attempt to {out}")
    checks: list[dict[str, Any]] = []

    resource = _check(
        "build_resources",
        [sys.executable, "tools/build_resources.py", "check", "--json"],
        log_dir,
        success_detail="build resource gate passed",
        failure_detail="build resource gate did not pass",
    )
    checks.append(resource)

    m5 = _check(
        "m5_release_audit",
        [sys.executable, "tools/m5_release_audit.py", "--verify", str(REPO / "docs/acceptance/m5-release-audit-artifacts")],
        log_dir,
        success_detail="current M5 receipt verified",
        failure_detail="M5 receipt is missing or invalid",
    )
    checks.append(m5)
    candidate_path: Path | None = args.candidate.resolve() if args.candidate else None
    package_result: dict[str, Any] | None = None
    if args.package:
        before = {
            path.resolve()
            for path in (REPO / "target/product-bundles").glob("*/pipeline-receipt.json")
            if path.is_file()
        }
        command = [sys.executable, "packaging/package_windows.py"]
        if args.refresh_web:
            command.append("--refresh-web")
        if args.release_config:
            command.extend(["--release-config", str(args.release_config.resolve()), "--version", args.version])
        package_result = _check(
            "windows_package",
            command,
            log_dir,
            success_detail="Windows candidate packaging completed",
            failure_detail="Windows candidate packaging failed",
        )
        checks.append(package_result)
        candidate_path = _latest_candidate(before) or candidate_path

    if candidate_path is None:
        candidate_path = _latest_candidate(set())

    candidate = inspect_candidate(candidate_path, state["head"]) if candidate_path else None
    m5_current_ok = False
    m5_path = args.m5_current
    if m5_path is None and state["clean"] and candidate_path and candidate and candidate.get("m5_current"):
        m5_path = candidate_path.parent / candidate["m5_current"]
    if m5_path:
        m5_current = _check(
            "m5_current_compare",
            [
                sys.executable,
                "tools/m5_release_audit.py",
                "--compare",
                str(m5_path.resolve()),
                str(REPO / "docs/acceptance/m5-release-audit-artifacts"),
            ],
            log_dir,
            success_detail="current-tree M5 artifact comparison passed",
            failure_detail="current-tree M5 artifact comparison failed",
        )
        checks.append(m5_current)
        m5_current_ok = m5_current["outcome"] == STATUS_PASS
    else:
        checks.append(
            {
                "check_id": "m5_current_compare",
                "outcome": STATUS_BLOCKED,
                "blocking": True,
                "command": "--m5-current <fresh-current-tree-artifact-set>",
                "log": None,
                "detail": "a fresh current-tree M5 artifact set is required; receipt self-verification is insufficient",
            }
        )

    core_ok = False
    if args.core_receipt:
        core = _check(
            "core_release_audit",
            [sys.executable, "tools/core_brain_release_audit.py", "--verify", str(args.core_receipt.resolve())],
            log_dir,
            success_detail="core receipt verifier passed",
            failure_detail="core receipt verifier failed",
        )
        checks.append(core)
        core_ok = core["outcome"] == STATUS_PASS and _source_matches(args.core_source_commit, state["head"])
        if not core_ok:
            core["detail"] = "core receipt passed verification but its declared source binding is missing or stale"
    installed = None
    installed_detail = "installed-product L3 evidence was not supplied"
    if args.installed_evidence:
        installed, installed_detail = inspect_installed_evidence(
            args.installed_evidence.resolve(), state["head"], candidate
        )
    checks.append(
        {
            "check_id": "installed_product_l3",
            "outcome": STATUS_PASS if installed is not None else STATUS_BLOCKED,
            "blocking": installed is None,
            "command": str(args.installed_evidence) if args.installed_evidence else "--installed-evidence <L3-receipt>",
            "log": None,
            "detail": installed_detail,
        }
    )

    stages, next_inputs = build_stages(
        resource_ok=resource["outcome"] == STATUS_PASS,
        m5_ok=m5_current_ok,
        core_ok=core_ok,
        candidate=candidate,
        installed=installed,
    )
    body: dict[str, Any] = {
        "schema_version": SCHEMA_VERSION,
        "artifact_type": "forme-product-closure",
        "tool_version": TOOL_VERSION,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "source": state,
        "candidate": candidate,
        "checks": checks,
        "stages": stages,
        "next_required_inputs": next_inputs,
    }
    receipt = {**body, "digest": _digest(body)}
    receipt_path = out / "product-closure-receipt.json"
    receipt_path.write_text(json.dumps(receipt, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Product closure receipt: {receipt_path}")
    for name, stage in stages.items():
        print(f"{name}: {stage['status']} - {stage['detail']}")
    return receipt_path


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=REPO / "target/product-closure-current")
    parser.add_argument("--candidate", type=Path, help="existing pipeline-receipt.json to inspect")
    parser.add_argument("--m5-current", type=Path, help="fresh current-tree M5 artifact set for --compare")
    parser.add_argument("--core-receipt", type=Path, help="core release-audit receipt directory")
    parser.add_argument("--core-source-commit", help="exact source commit attested by the core receipt")
    parser.add_argument("--installed-evidence", type=Path, help="machine-readable installed L3 evidence")
    parser.add_argument("--package", action="store_true", help="run the existing Windows candidate packager")
    parser.add_argument("--refresh-web", action="store_true", help="pass --refresh-web to the package entry point")
    parser.add_argument("--release-config", type=Path, help="external formal release configuration")
    parser.add_argument("--version", help="formal release version")
    args = parser.parse_args(argv)
    if args.refresh_web and not args.package:
        parser.error("--refresh-web requires --package")
    if bool(args.release_config) != bool(args.version):
        parser.error("--release-config and --version must be supplied together")
    if args.core_receipt and not args.core_source_commit:
        parser.error("--core-receipt requires --core-source-commit")
    if args.core_source_commit and not args.core_receipt:
        parser.error("--core-source-commit requires --core-receipt")
    if args.release_config and not args.package:
        parser.error("--release-config requires --package")
    return args


if __name__ == "__main__":
    try:
        run(parse_args())
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(f"Product closure failed: {error}")
