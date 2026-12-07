"""Strict validation for installed-product L3 evidence."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
import re
import stat
from typing import Any


STATUS_PASS = "PASS"
UNFINISHED_STATUSES = {"BLOCKED", "NOT_RUN", "UNVERIFIABLE", "NOT_APPLICABLE", "FAIL"}
BINDING_FIELDS = ("source_commit", "release_id", "release_digest", "installation_id")
EXPECTED_IPS = {
    "P1": {f"IP{number:02d}" for number in range(1, 10)},
    "P2": {f"IP{number:02d}" for number in range(10, 17)},
    "P3": {f"IP{number:02d}" for number in range(17, 24)},
    "P4": {"IP24"},
}


def _canonical(value: object) -> bytes:
    return json.dumps(value, ensure_ascii=True, sort_keys=True, separators=(",", ":")).encode("utf-8")


def _digest(value: object) -> str:
    return "sha256:" + hashlib.sha256(_canonical(value)).hexdigest()


def _decode_json(contents: bytes) -> object:
    def pairs(items: list[tuple[str, Any]]) -> dict[str, Any]:
        result = dict(items)
        if len(result) != len(items):
            raise ValueError("duplicate JSON field")
        return result

    return json.loads(contents, object_pairs_hook=pairs)


def _source_matches(source: object, head: str) -> bool:
    return isinstance(source, str) and bool(re.fullmatch(r"[0-9a-f]{7,64}", source)) and (
        head == source or head.startswith(source)
    )


def _installed_evidence_digest(value: dict[str, Any]) -> str:
    body = {key: item for key, item in value.items() if key != "receipt_digest"}
    return _digest(body)


def _installation_binding_digest(value: dict[str, Any]) -> str:
    body = {key: item for key, item in value.items() if key != "binding_digest"}
    return _digest(body)


def _inspect_json_attachment(payload: object, ip_id: str, receipt: dict[str, Any]) -> None:
    if payload is None or payload in ({}, [], ""):
        raise ValueError(f"{ip_id} JSON attachment has no observation")
    if not isinstance(payload, dict):
        return
    for key in BINDING_FIELDS:
        if key in payload and payload[key] != receipt[key]:
            raise ValueError(f"{ip_id} evidence_file {key} is not bound")
    if "ip_id" in payload:
        if payload["ip_id"] != ip_id or payload.get("status", STATUS_PASS) != STATUS_PASS:
            raise ValueError(f"{ip_id} evidence_file ip_id or status conflicts with the stage")
        for key in ("owner_id", "provider_profile"):
            if key in payload and payload[key] != receipt[key]:
                raise ValueError(f"{ip_id} evidence_file {key} is not bound")
    metadata = {"ip_id", "status", "schema_version", "evidence_level", *BINDING_FIELDS, "owner_id", "provider_profile"}
    if not payload.keys() - metadata:
        raise ValueError(f"{ip_id} JSON attachment contains only a declaration, with no observation")


def _evidence_file(root: Path, value: object, expected_ip: str, receipt: dict[str, Any]) -> str:
    if not isinstance(value, dict):
        raise ValueError(f"{expected_ip} evidence_file must be an object")
    required = {"path", "bytes", "sha256", "ip_id"}
    if not required.issubset(value):
        raise ValueError(f"{expected_ip} evidence_file is incomplete")
    if value.get("ip_id") != expected_ip:
        raise ValueError(f"{expected_ip} evidence_file ip_id is not bound")
    relative = value.get("path")
    if not isinstance(relative, str):
        raise ValueError(f"{expected_ip} evidence_file path is invalid")
    relative_path = Path(relative)
    if (
        relative_path.anchor
        or "\\" in relative
        or any(part in ("", ".", "..") for part in relative_path.parts)
    ):
        raise ValueError(f"{expected_ip} evidence_file path is invalid")
    evidence_path = root / relative_path
    try:
        resolved = evidence_path.resolve(strict=True)
        file_stat = evidence_path.stat()
    except OSError as error:
        raise ValueError(f"{expected_ip} evidence_file is missing or linked") from error
    if (
        resolved != evidence_path
        or evidence_path.is_symlink()
        or not evidence_path.is_file()
        or not stat.S_ISREG(file_stat.st_mode)
    ):
        raise ValueError(f"{expected_ip} evidence_file is missing or linked")
    if file_stat.st_size <= 0:
        raise ValueError(f"{expected_ip} evidence_file is empty")
    if type(value.get("bytes")) is not int or value["bytes"] <= 0:
        raise ValueError(f"{expected_ip} evidence_file bytes is invalid")
    if value["bytes"] != file_stat.st_size:
        raise ValueError(f"{expected_ip} evidence_file bytes does not match")
    digest = value.get("sha256")
    if not isinstance(digest, str) or not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
        raise ValueError(f"{expected_ip} evidence_file sha256 is invalid")
    with evidence_path.open("rb") as stream:
        if evidence_path.suffix.lower() == ".json":
            contents = stream.read()
            actual = hashlib.sha256(contents)
            _inspect_json_attachment(_decode_json(contents), expected_ip, receipt)
        else:
            actual = hashlib.file_digest(stream, "sha256")
    if digest != "sha256:" + actual.hexdigest():
        raise ValueError(f"{expected_ip} evidence_file sha256 does not match")
    return digest


def _stage_evidence_files(
    root: Path,
    row: dict[str, Any],
    expected: set[str],
    seen_digests: set[str],
    receipt: dict[str, Any],
) -> None:
    if "evidence_files" in row:
        raw_files: object = row["evidence_files"]
    elif "evidence_file" in row:
        raw_files = row["evidence_file"]
    elif "ip_rows" in row:
        ip_rows = row["ip_rows"]
        if not isinstance(ip_rows, list):
            raise ValueError("ip_rows must be a list")
        raw_files = []
        for ip_row in ip_rows:
            if not isinstance(ip_row, dict) or "evidence_file" not in ip_row:
                raise ValueError("ip_rows must contain evidence_file objects")
            file_ref = ip_row["evidence_file"]
            if not isinstance(file_ref, dict) or ip_row.get("ip_id", file_ref.get("ip_id")) != file_ref.get("ip_id"):
                raise ValueError("ip_rows ip_id must match its evidence_file")
            if ip_row.get("status", STATUS_PASS) != STATUS_PASS:
                raise ValueError("ip_rows status conflicts with the passing stage")
            raw_files.append(file_ref)
    else:
        raise ValueError("stage evidence_file is missing")
    if isinstance(raw_files, dict):
        raw_files = [raw_files]
    if not isinstance(raw_files, list) or len(raw_files) != len(expected):
        raise ValueError("stage evidence_file count does not match its IP set")
    seen: set[str] = set()
    for raw_file in raw_files:
        if not isinstance(raw_file, dict) or not isinstance(raw_file.get("ip_id"), str):
            raise ValueError("stage evidence_file ip_id is missing")
        ip_id = raw_file["ip_id"]
        if ip_id in seen or ip_id not in expected:
            raise ValueError("stage evidence_file IP set is invalid")
        if raw_file.get("sha256") in seen_digests:
            raise ValueError("evidence_file content is reused across IP cases")
        digest = _evidence_file(root, raw_file, ip_id, receipt)
        seen.add(ip_id)
        seen_digests.add(digest)
    if seen != expected:
        raise ValueError("stage evidence_file IP set is incomplete")


def inspect_installed_evidence(
    path: Path,
    head: str,
    candidate: dict[str, Any] | None,
) -> tuple[dict[str, Any] | None, str]:
    try:
        path = path.resolve(strict=True)
        value = _decode_json(path.read_bytes())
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
        for key in ("installation_id", "owner_id", "provider_profile", "release_id"):
            if not isinstance(value.get(key), str) or not value[key].strip():
                raise ValueError(f"{key} is missing")
        if not isinstance(candidate, dict) or candidate.get("status") != STATUS_PASS:
            raise ValueError("a passing release candidate is required")
        if not _source_matches(candidate.get("source_commit"), head):
            raise ValueError("candidate source does not match the current HEAD")
        if not isinstance(candidate.get("release_id"), str) or not candidate["release_id"].strip():
            raise ValueError("candidate release_id is missing")
        if not isinstance(candidate.get("release_digest"), str) or not re.fullmatch(
            r"sha256:[0-9a-f]{64}", candidate["release_digest"]
        ):
            raise ValueError("candidate release_digest is missing or invalid")
        if value["release_id"] != candidate["release_id"]:
            raise ValueError("installed evidence release_id does not match the candidate")
        if value["release_digest"] != candidate["release_digest"]:
            raise ValueError("installed evidence release_digest does not match the candidate")
        if not _source_matches(value.get("source_commit"), candidate["source_commit"]):
            raise ValueError("installed evidence source does not match the candidate")
        binding = value.get("installation_binding")
        if not isinstance(binding, dict):
            raise ValueError("installation_binding must be an object")
        if binding.get("schema_version") != 1:
            raise ValueError("installation_binding schema_version must be 1")
        for key in ("installation_id", "release_id", "release_digest", "source_commit", "binding_digest"):
            if not isinstance(binding.get(key), str) or not binding[key].strip():
                raise ValueError(f"installation_binding {key} is missing")
        if not re.fullmatch(r"sha256:[0-9a-f]{64}", binding["release_digest"]):
            raise ValueError("installation_binding release_digest is invalid")
        if not re.fullmatch(r"sha256:[0-9a-f]{64}", binding["binding_digest"]):
            raise ValueError("installation_binding binding_digest is invalid")
        if any(binding[key] != value[key] for key in ("installation_id", "release_id", "release_digest", "source_commit")):
            raise ValueError("installation_binding does not match the installed evidence")
        if binding["binding_digest"] != _installation_binding_digest(binding):
            raise ValueError("installation_binding binding_digest does not match its body")
        stages = value.get("stages")
        if not isinstance(stages, dict):
            raise ValueError("stages must be an object")
        unknown_stages = set(stages) - set(EXPECTED_IPS)
        if unknown_stages:
            raise ValueError("stages contains unknown phase")
        seen_digests: set[str] = set()
        first_missing = None
        passed = []
        for name, expected in EXPECTED_IPS.items():
            row = stages.get(name, {"status": "NOT_RUN"})
            if not isinstance(row, dict):
                raise ValueError(f"{name} must be a stage record")
            if row.get("status") in UNFINISHED_STATUSES:
                first_missing = first_missing or name
                continue
            if row.get("status") != STATUS_PASS or row.get("evidence_level") != "L3":
                raise ValueError(f"{name} is not an L3 PASS")
            if first_missing:
                raise ValueError(f"{name} PASS requires a contiguous P1-P4 prefix; missing {first_missing}")
            for key in BINDING_FIELDS:
                if row.get(key) != value[key]:
                    raise ValueError(f"{name} {key} is not bound")
            ip_ids = row.get("ip_ids")
            if not isinstance(ip_ids, list) or len(ip_ids) != len(expected) or set(ip_ids) != expected:
                raise ValueError(f"{name} does not enumerate its required IP cases")
            _stage_evidence_files(path.parent, row, expected, seen_digests, value)
            passed.append(name)
        if not passed:
            raise ValueError("no completed L3 stage supplied")
        detail = f"installed-product L3 evidence passed schema and binding checks for {', '.join(passed)}"
        if first_missing:
            detail += f"; {first_missing} evidence outstanding"
        return value, detail
    except (OSError, ValueError, TypeError, json.JSONDecodeError) as error:
        return None, f"installed-product evidence unavailable or invalid: {error}"


def _check_release_outputs(steps: list, log_path: Path, expected: dict[str, dict]) -> None:
    required = {}
    for name, observation in expected.items():
        matches = [step for step in steps if isinstance(step, dict) and step.get("id") == name]
        if len(matches) != 1 or matches[0].get("status") != "pass":
            raise ValueError(f"{name} must have one successful step")
        step = matches[0]
        size, digest = step.get("output_bytes"), step.get("output_sha256")
        if type(size) is not int or not 0 < size <= 65536 or not isinstance(digest, str):
            raise ValueError(f"{name} output reference is invalid")
        if (size, digest) in required:
            raise ValueError("signing steps reference the same observation")
        required[(size, digest)] = observation
    # runAction hashes the exact JSON line, excluding its newline. Stream past
    # unrelated build/test output and check the three observations it recorded.
    with log_path.open("rb") as stream:
        for line in stream:
            payload = line.rstrip(b"\r\n")
            if len(payload) > 65536:
                continue
            ref = (len(payload), "sha256:" + hashlib.sha256(payload).hexdigest())
            if ref in required:
                if json.loads(payload) != required.pop(ref):
                    raise ValueError("signing step observation differs from the candidate")
                if not required:
                    return
    raise ValueError("missing matching signing step output in pipeline.log")
