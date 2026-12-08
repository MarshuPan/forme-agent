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
import stat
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


def _receipt_file(root: Path, relative: str) -> Path:
    relative_path = Path(relative) if isinstance(relative, str) else None
    if (
        relative_path is None
        or relative_path.is_absolute()
        or "\\" in relative
        or any(part in ("", ".", "..") for part in relative_path.parts)
    ):
        raise ValueError("candidate artifact path is invalid")
    path = root / relative
    if path.resolve(strict=True) != path or not path.is_file():
        raise ValueError("candidate artifact is missing or linked")
    return path


def _step_pass(steps: object, step_id: str) -> bool:
    return isinstance(steps, list) and any(
        isinstance(step, dict) and step.get("id") == step_id and step.get("status") == "pass"
        for step in steps
    )


def _sha256_file(path: Path) -> str:
    with path.open("rb") as stream:
        return "sha256:" + hashlib.file_digest(stream, "sha256").hexdigest()


def inspect_candidate(path: Path, head: str) -> dict[str, Any]:
    result: dict[str, Any] = {
        "path": path.relative_to(REPO).as_posix() if path.is_relative_to(REPO) else str(path),
        "status": STATUS_BLOCKED,
        "source_matches_head": False,
        "native_installation": "unknown",
        "product_acceptance": "unknown",
    }
    try:
        path = path.resolve(strict=True)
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
                "release_id": value.get("release_id"),
                "release_digest": None,
                "installer_sha256": None,
            }
        )
        steps = value.get("steps")
        artifacts = value.get("artifacts")
        artifact_paths: dict[str, object] = {}
        if isinstance(artifacts, list):
            for item in artifacts:
                if not isinstance(item, dict) or not isinstance(item.get("kind"), str) or item["kind"] in artifact_paths:
                    raise ValueError("candidate artifact list is invalid")
                artifact_paths[item["kind"]] = item.get("path")
        required_steps = ("signed-release", "verify-signed-release", "authenticode")
        release_candidate = (
            value.get("status") == "pass"
            and value.get("schema_version") == 1
            and value.get("product") == "forme"
            and value.get("target") == "windows-x86_64"
            and value.get("profile") == "release"
            and value.get("release_artifact_ready") is True
            and value.get("dirty_before") is False
            and value.get("dirty_after") is False
            and result["source_matches_head"]
            and source == value.get("source_commit_after") == head
            and all(_step_pass(steps, step_id) for step_id in required_steps)
            and artifact_paths.get("signed-release") == "signed-release"
            and isinstance(artifact_paths.get("authenticode-installer"), str)
            and re.fullmatch(r"windows/[A-Za-z0-9][A-Za-z0-9._-]*\.signed\.exe", artifact_paths["authenticode-installer"]) is not None
        )
        if release_candidate:
            signed = _read_json(_receipt_file(path.parent, "signed-release/signing-receipt.json"))
            installer_path = _receipt_file(path.parent, artifact_paths["authenticode-installer"])
            native = _read_json(_receipt_file(path.parent, artifact_paths["authenticode-installer"] + ".signing-receipt.json"))
            if not isinstance(signed, dict) or not isinstance(native, dict):
                raise ValueError("invalid signing receipt")
            release_digest = signed.get("release_digest")
            release_id = signed.get("release_id")
            signed_package = native.get("signed_package")
            if (
                not isinstance(release_id, str) or not release_id
                or release_id != value.get("release_id")
                or not isinstance(release_digest, str) or not re.fullmatch(r"sha256:[0-9a-f]{64}", release_digest)
                or native.get("schema_version") != 1
                or not isinstance(native.get("certificate"), dict)
                or not re.fullmatch(r"[A-Fa-f0-9]{40}", native["certificate"].get("thumbprint") or "")
                or native.get("signature_type") != "Authenticode"
                or native.get("signature_status") != "Valid"
                or native.get("trust_status") != "trusted"
                or not isinstance(signed_package, dict)
                or signed_package.get("name") != installer_path.name
                or type(signed_package.get("bytes")) is not int
                or signed_package["bytes"] != installer_path.stat().st_size
                or signed_package.get("sha256") != _sha256_file(installer_path)
            ):
                raise ValueError("signed release or Authenticode evidence is invalid")
            # Use verifier code from the checkout; downloaded program files are data.
            verified = _run(["node", "tools/sign-product-release.mjs", "--verify-content",
                             str(path.parent / "signed-release"), value["target"], release_id])
            if verified.returncode or json.loads(verified.stdout) != signed:
                raise ValueError("signed release bytes or signature do not verify")
            host = {"schema_version": 1, "verification": "signature_and_closed_content",
                    "native_installation": "not_performed", "release_digest": release_digest}
            _check_release_outputs(steps, _receipt_file(path.parent, "pipeline.log"),
                                   {"signed-release": signed, "verify-signed-release": host,
                                    "authenticode": native})
            result.update(
                {
                    "status": STATUS_PASS,
                    "detail": "formal release candidate passed signed artifact and current-tree binding checks",
                    "release_id": release_id,
                    "release_digest": release_digest,
                    "installer_sha256": signed_package["sha256"],
                    "installer_path": artifact_paths["authenticode-installer"],
                    "authenticode_trust_status": native["trust_status"],
                    "authenticode_trust_scope": "signing_machine",
                    "external_distribution_trust": "unverified",
                    "certificate_thumbprint": native.get("certificate", {}).get("thumbprint"),
                }
            )
        else:
            result["detail"] = "candidate is missing a clean formal release, signed artifacts, or current source binding"
        if release_candidate and _step_pass(steps, "verify-m5") and artifact_paths.get("m5-current") == "m5-current":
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
    tree_clean: bool = True,
) -> tuple[dict[str, dict[str, Any]], list[str]]:
    required: list[str] = []
    candidate_ok = bool(candidate and candidate.get("status") == STATUS_PASS)
    p0_ok = resource_ok and m5_ok and core_ok and candidate_ok and tree_clean
    if not resource_ok:
        required.append("available build space")
    if not m5_ok:
        required.append("current-tree M5 release audit")
    if not core_ok:
        required.append("current-tree core/C24 receipt")
    if not candidate_ok:
        required.append("candidate bound to current HEAD")
    if not tree_clean:
        required.append("clean current tree")
    stages = {
        "P0": _stage(
            STATUS_PASS if p0_ok else STATUS_BLOCKED,
            "current-tree release evidence is complete" if p0_ok else "current-tree release evidence is incomplete",
            required,
        )
    }

    l3_stages = installed.get("stages", {}) if isinstance(installed, dict) else {}
    for name, prerequisite in (("P1", "P0"), ("P2", "P1"), ("P3", "P2")):
        row = l3_stages.get(name)
        missing = []
        if stages[prerequisite]["status"] != STATUS_PASS:
            missing.append(f"{prerequisite} PASS")
        if not (isinstance(row, dict) and row.get("status") == STATUS_PASS and row.get("evidence_level") == "L3"):
            missing.append(f"{name} L3 receipt")
        if missing:
            stages[name] = _stage(STATUS_BLOCKED, "stage prerequisites or installed L3 evidence are incomplete", missing)
        else:
            stages[name] = _stage(STATUS_PASS, "installed-product L3 evidence supplied")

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


try:
    from tools.product_closure_evidence import (
        EXPECTED_IPS,
        _check_release_outputs,
        _installation_binding_digest,
        _installed_evidence_digest,
        inspect_installed_evidence,
    )
except ModuleNotFoundError:
    from product_closure_evidence import (
        EXPECTED_IPS,
        _check_release_outputs,
        _installation_binding_digest,
        _installed_evidence_digest,
        inspect_installed_evidence,
    )


def _packaged_candidate(result_path: Path) -> Path:
    result = _read_json(result_path)
    if (not isinstance(result, dict) or set(result) != {"schema_version", "pipeline_receipt"}
            or type(result["schema_version"]) is not int or result["schema_version"] != 1):
        raise ValueError("invalid package result")
    receipt = result["pipeline_receipt"]
    if not isinstance(receipt, str) or not re.fullmatch(
        r"target/product-bundles/windows-[0-9a-f]{12,64}-[0-9a-f]{12}-pipeline/pipeline-receipt\.json", receipt
    ):
        raise ValueError("invalid package receipt location")
    path = REPO / receipt
    try:
        resolved = path.resolve(strict=True)
    except OSError as error:
        raise ValueError("package receipt is missing or linked") from error
    if resolved != path or not path.is_file():
        raise ValueError("package receipt is missing or linked")
    return path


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
    candidate_path: Path | None = None
    if args.package:
        result_path = out / "windows-package-result.json"
        command = [sys.executable, "packaging/package_windows.py", "--result-file", str(result_path)]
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
        if package_result["outcome"] == STATUS_PASS:
            try:
                candidate_path = _packaged_candidate(result_path)
            except (ValueError, OSError):
                package_result.update(outcome=STATUS_BLOCKED, blocking=True, detail="packager returned no valid receipt path")
    elif args.candidate:
        candidate_path = args.candidate.resolve()
    else:
        existing = (path for path in (REPO / "target/product-bundles").glob("*/pipeline-receipt.json") if path.is_file())
        candidate_path = max(existing, key=lambda path: path.stat().st_mtime, default=None)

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
        m5_current_ok = m5_current["outcome"] == STATUS_PASS and state["clean"]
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
        reference = args.core_receipt.resolve()
        core = _check(
            "core_release_audit",
            [sys.executable, "tools/core_brain_release_audit.py", "--verify", str(reference)],
            log_dir,
            success_detail="core receipt verifier passed",
            failure_detail="core receipt verifier failed",
        )
        checks.append(core)
        if core["outcome"] == STATUS_PASS:
            if not state["clean"] or args.core_source_commit != state["head"]:
                core.update(outcome=STATUS_BLOCKED, blocking=True, detail="core receipt requires the exact clean current HEAD")
            elif resource["outcome"] == STATUS_PASS:
                fresh = out / "core-current"
                current = _check(
                    "core_current_audit",
                    [sys.executable, "tools/core_brain_release_audit.py", "--output", str(fresh)],
                    log_dir,
                    success_detail="current core audit passed",
                    failure_detail="current core audit failed; see this attempt's core-current and log",
                )
                checks.append(current)
                if current["outcome"] == STATUS_PASS:
                    comparison = _check(
                        "core_current_compare",
                        [sys.executable, "tools/core_brain_release_audit.py", "--compare", str(fresh), str(reference)],
                        log_dir,
                        success_detail="supplied core receipt matches the current audit",
                        failure_detail="supplied core receipt differs from the current audit or is invalid",
                    )
                    checks.append(comparison)
                    core_ok = comparison["outcome"] == STATUS_PASS
    installed = None
    installed_detail = "installed-product L3 evidence was not supplied"
    if args.installed_evidence:
        installed, installed_detail = inspect_installed_evidence(
            args.installed_evidence.resolve(), state["head"], candidate
        )
    passed_l3 = [
        name for name in EXPECTED_IPS
        if installed and installed["stages"].get(name, {}).get("status") == STATUS_PASS
    ]
    full_l3 = len(passed_l3) == len(EXPECTED_IPS)
    checks.append(
        {
            "check_id": "installed_product_l3",
            "outcome": STATUS_PASS if full_l3 else STATUS_BLOCKED,
            "blocking": not full_l3,
            "validated_stages": passed_l3,
            "receipt_digest": installed["receipt_digest"] if installed else None,
            "command": str(args.installed_evidence) if args.installed_evidence else "--installed-evidence <L3-receipt>",
            "log": None,
            "detail": installed_detail,
        }
    )

    final_source = _git_state()
    stages, next_inputs = build_stages(
        resource_ok=resource["outcome"] == STATUS_PASS,
        m5_ok=m5_current_ok,
        core_ok=core_ok,
        candidate=candidate,
        installed=installed,
        tree_clean=state["clean"] and final_source["clean"] and state["head"] == final_source["head"],
    )
    body: dict[str, Any] = {
        "schema_version": SCHEMA_VERSION,
        "artifact_type": "forme-product-closure",
        "tool_version": TOOL_VERSION,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "source": state,
        "source_after": final_source,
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
