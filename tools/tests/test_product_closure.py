"""Tests for the product-closure evidence aggregator."""

from concurrent.futures import ThreadPoolExecutor
import base64
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from threading import Barrier
import unittest
from unittest.mock import patch


ENTRY = Path(__file__).resolve().parents[1] / "product_closure.py"
spec = importlib.util.spec_from_file_location("forme_product_closure", ENTRY)
closure = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = closure
spec.loader.exec_module(closure)


class ProductClosureTests(unittest.TestCase):
    @staticmethod
    def _compact_json(value: dict) -> bytes:
        return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")

    @classmethod
    def _action_step(cls, action_id: str, payload: dict) -> dict:
        body = cls._compact_json(payload)
        return {
            "id": action_id,
            "status": "pass",
            "duration_ms": 0,
            "output_bytes": len(body),
            "output_sha256": "sha256:" + hashlib.sha256(body).hexdigest(),
        }

    @classmethod
    def _write_formal_candidate(cls, path: Path, head: str) -> dict:
        attempt = path.parent
        release_id = "windows-" + head[:12] + "-" + "1" * 12
        bundle = attempt / "bundle"
        bundle.mkdir(parents=True, exist_ok=True)
        files = []
        binary_names = (
            "forme-hostd", "forme-webd", "forme-gatewayd", "forme-cli",
            "forme-hostctl", "forme-executord", "forme-file-worker", "forme-pty-worker",
        )
        source_paths = [*(f"bin/{name}.exe" for name in binary_names),
                        "share/forme/web/index.html", "share/forme/web/dependencies.json",
                        "NOTICE", "LICENSE"]
        for relative in source_paths:
            source = bundle / relative
            source.parent.mkdir(parents=True, exist_ok=True)
            content = f"repository-owned signed fixture {relative}".encode("utf-8")
            source.write_bytes(content)
            files.append({
                "path": relative,
                "bytes": len(content),
                "sha256": hashlib.sha256(content).hexdigest(),
            })
        inventory = {
            "schema_version": 1,
            "product": "forme",
            "release_id": release_id,
            "target": "windows-x86_64",
            "development": False,
            "files": files,
        }
        inventory_path = bundle / "bundle-inventory.json"
        inventory_path.write_text(json.dumps(inventory, separators=(",", ":")), encoding="utf-8")
        key_der = bytes.fromhex("302e020100300506032b657004220420") + bytes([0x36]) * 32
        key_file = attempt / "fixture-signing.pem"
        key_file.write_text(
            "-----BEGIN PRIVATE KEY-----\n"
            + base64.b64encode(key_der).decode("ascii")
            + "\n-----END PRIVATE KEY-----\n",
            encoding="ascii",
        )
        key_file.chmod(0o600)
        compatibility = {
            "schema_version": 1,
            "config_range": {"schema_version": 1, "read_min": 1, "read_max": 2, "write_version": 1},
            "data_range": {"schema_version": 1, "read_min": 1, "read_max": 2, "write_version": 1},
            "minimum_upgrader": 1,
        }
        compatibility_file = attempt / "compatibility.json"
        compatibility_file.write_text(json.dumps(compatibility, separators=(",", ":")), encoding="utf-8")
        signed = attempt / "signed-release"
        signer = ENTRY.parent / "sign-product-release.mjs"
        signed_run = subprocess.run(
            ["node", str(signer), "--bundle", str(bundle), "--output", str(signed),
             "--key-file", str(key_file), "--key-id", "fixture-release-key",
             "--compatibility-file", str(compatibility_file)],
            cwd=ENTRY.parents[2],
            capture_output=True,
            text=True,
            check=False,
        )
        if signed_run.returncode != 0:
            raise AssertionError(signed_run.stderr or signed_run.stdout)
        signed_receipt = json.loads(signed_run.stdout)
        installer = attempt / "windows" / "forme-0.0.1-windows-x86_64.signed.exe"
        installer.parent.mkdir(parents=True, exist_ok=True)
        installer.write_bytes(b"authenticode signed fixture installer")
        installer_bytes = installer.read_bytes()
        installer_sha = "sha256:" + hashlib.sha256(installer_bytes).hexdigest()
        source_package = b"unsigned fixture installer"
        source_sha = "sha256:" + hashlib.sha256(source_package).hexdigest()
        native_receipt = {
            "schema_version": 1,
            "source_package": {"name": "forme-0.0.1-windows-x86_64.exe", "bytes": len(source_package), "sha256": source_sha},
            "signed_package": {"name": installer.name, "bytes": len(installer_bytes), "sha256": installer_sha},
            "certificate": {"store_location": "CurrentUser", "thumbprint": "A" * 40, "subject": "ForMe Test Signer", "issuer": "ForMe Test Root"},
            "signature_type": "Authenticode",
            "signature_status": "Valid",
            "trust_status": "trusted",
            "status_message": "fixture",
            "native_package_signature": "authenticode_valid",
            "native_installation": "not_performed",
            "release_ready": False,
        }
        native_receipt_path = Path(str(installer) + ".signing-receipt.json")
        native_receipt_path.write_text(json.dumps(native_receipt, separators=(",", ":")), encoding="utf-8")
        verify_output = {
            "schema_version": 1,
            "release_digest": signed_receipt["release_digest"],
            "verification": "signature_and_closed_content",
            "native_installation": "not_performed",
        }
        m5 = attempt / "m5-current"
        m5.mkdir(exist_ok=True)
        (m5 / "release-audit.json").write_text("{}", encoding="utf-8")
        pipeline_log = attempt / "pipeline.log"
        action_payloads = {
            "signed-release": signed_receipt,
            "verify-signed-release": verify_output,
            "authenticode": native_receipt,
        }
        pipeline_log.write_text("".join(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"
                                for payload in action_payloads.values()), encoding="utf-8")
        receipt = {
            "schema_version": 1,
            "product": "forme",
            "profile": "release",
            "target": "windows-x86_64",
            "release_id": release_id,
            "version": "0.1.0",
            "source_commit": head,
            "source_commit_after": head,
            "dirty_before": False,
            "dirty_after": False,
            "steps": [
                cls._action_step("signed-release", signed_receipt),
                cls._action_step("verify-signed-release", verify_output),
                cls._action_step("authenticode", native_receipt),
                {"id": "verify-m5", "status": "pass", "duration_ms": 0, "output_bytes": 0, "output_sha256": "sha256:" + "0" * 64},
            ],
            "artifacts": [
                {"kind": "signed-release", "path": "signed-release"},
                {"kind": "authenticode-installer", "path": "windows/" + installer.name},
                {"kind": "m5-current", "path": "m5-current"},
            ],
            "release_artifact_ready": True,
            "native_installation": "not_performed",
            "product_acceptance": "not_performed",
            "status": "pass",
        }
        path.write_text(json.dumps(receipt, separators=(",", ":")), encoding="utf-8")
        return receipt

    @staticmethod
    def _write_installed_evidence(
        path: Path, candidate: dict, head: str, max_stage: str | None = None
    ) -> dict:
        installation_id = "installation:test"
        release_id = candidate["release_id"]
        release_digest = candidate["release_digest"]
        value = {
            "artifact_type": "forme-installed-product-l3",
            "schema_version": 1,
            "source_commit": head,
            "release_id": release_id,
            "release_digest": release_digest,
            "receipt_digest": "",
            "installation_id": installation_id,
            "owner_id": "owner:test",
            "provider_profile": "provider:test",
            "stages": {},
        }
        binding = {
            "schema_version": 1,
            "installation_id": installation_id,
            "release_id": release_id,
            "release_digest": release_digest,
            "source_commit": head,
            "binding_digest": "",
        }
        binding["binding_digest"] = closure._installation_binding_digest(binding)
        value["installation_binding"] = binding
        evidence_root = path.parent / "evidence"
        stage_names = list(closure.EXPECTED_IPS)
        if max_stage is not None:
            stage_names = stage_names[: stage_names.index(max_stage) + 1]
        for name in stage_names:
            ip_ids = closure.EXPECTED_IPS[name]
            evidence_files = []
            for ip_id in sorted(ip_ids):
                evidence_path = evidence_root / f"{ip_id}.json"
                evidence_path.parent.mkdir(parents=True, exist_ok=True)
                evidence_path.write_text(json.dumps({
                    "ip_id": ip_id, "status": "PASS",
                    "probe": {"fixture_event": f"observed-{ip_id}", "observed_count": 1},
                }), encoding="utf-8")
                contents = evidence_path.read_bytes()
                evidence_files.append(
                    {
                        "path": evidence_path.relative_to(path.parent).as_posix(),
                        "bytes": len(contents),
                        "sha256": "sha256:" + hashlib.sha256(contents).hexdigest(),
                        "ip_id": ip_id,
                    }
                )
            value["stages"][name] = {
                "status": "PASS",
                "evidence_level": "L3",
                "source_commit": head,
                "release_id": release_id,
                "release_digest": release_digest,
                "installation_id": installation_id,
                "ip_ids": sorted(ip_ids),
                "evidence_files": evidence_files,
            }
        value["receipt_digest"] = closure._installed_evidence_digest(value)
        path.write_text(json.dumps(value), encoding="utf-8")
        return value

    def test_source_matches_short_or_full_head(self):
        head = "a" * 40
        self.assertTrue(closure._source_matches("a" * 12, head))
        self.assertTrue(closure._source_matches(head, head))
        self.assertFalse(closure._source_matches("b" * 12, head))
        self.assertFalse(closure._source_matches("invalid", head))

    def test_candidate_requires_current_source_and_passed_pipeline(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "pipeline-receipt.json"
            path.write_text(json.dumps({"status": "pass", "source_commit": "a" * 12, "dirty_before": False, "dirty_after": False}), encoding="utf-8")
            result = closure.inspect_candidate(path, "a" * 40)
            self.assertEqual(result["status"], closure.STATUS_BLOCKED)
            self.assertTrue(result["source_matches_head"])

            path.write_text(
                json.dumps({"status": "pass", "source_commit": "b" * 12, "dirty_before": False, "dirty_after": False}),
                encoding="utf-8",
            )
            result = closure.inspect_candidate(path, "a" * 40)
            self.assertEqual(result["status"], closure.STATUS_BLOCKED)

            path.write_text(
                json.dumps({"status": "pass", "source_commit": "a" * 12, "dirty_before": True, "dirty_after": False}),
                encoding="utf-8",
            )
            result = closure.inspect_candidate(path, "a" * 40)
            self.assertEqual(result["status"], closure.STATUS_BLOCKED)

    def test_invalid_candidate_is_blocked_without_exception(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "pipeline-receipt.json"
            path.write_text("[]", encoding="utf-8")
            result = closure.inspect_candidate(path, "a" * 40)
            self.assertEqual(result["status"], closure.STATUS_BLOCKED)
            self.assertIn("invalid", result["detail"])

    def test_m5_export_requires_the_same_clean_release_attempt_and_successful_gate(self):
        head = "a" * 40
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "pipeline-receipt.json"

            receipt = self._write_formal_candidate(path, head)

            def inspect(**changes):
                path.write_text(json.dumps({**receipt, **changes}), encoding="utf-8")
                return closure.inspect_candidate(path, head)

            # A release attempt with a successful M5 gate carries the export.
            result = inspect()
            self.assertEqual(result["status"], closure.STATUS_PASS)
            self.assertEqual(result["m5_current"], "m5-current")
            for changes in (
                {"profile": "fast"}, {"source_commit": "b" * 40}, {"source_commit_after": "b" * 40},
                {"dirty_before": True}, {"dirty_after": True}, {"steps": []},
                {"steps": [{"id": "verify-m5", "status": "fail"}]}, {"artifacts": []},
                {"artifacts": [{"kind": "m5-current", "path": "../other-attempt/m5-current"}]},
            ):
                with self.subTest(changes=changes):
                    self.assertNotIn("m5_current", inspect(**changes))

    def test_fast_or_unsigned_candidate_cannot_pass_formal_release_gate(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "pipeline-receipt.json"
            receipt = self._write_formal_candidate(path, "a" * 40)
            receipt["profile"] = "fast"
            path.write_text(json.dumps(receipt), encoding="utf-8")
            self.assertEqual(closure.inspect_candidate(path, "a" * 40)["status"], closure.STATUS_BLOCKED)

            receipt["profile"] = "release"
            receipt["steps"] = [step for step in receipt["steps"] if step["id"] != "authenticode"]
            path.write_text(json.dumps(receipt), encoding="utf-8")
            self.assertEqual(closure.inspect_candidate(path, "a" * 40)["status"], closure.STATUS_BLOCKED)

    def test_signed_candidate_rejects_changed_artifacts_and_step_observations(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            path = root / "pipeline-receipt.json"
            receipt = self._write_formal_candidate(path, "a" * 40)
            files = root / "signed-release"
            for relative in ("manifest.json", "signature.ed25519", "content/web/index.html"):
                with self.subTest(relative=relative):
                    artifact = files / relative
                    original = artifact.read_bytes()
                    artifact.write_bytes(bytes([original[0] ^ 1]) + original[1:])
                    self.assertEqual(closure.inspect_candidate(path, "a" * 40)["status"], closure.STATUS_BLOCKED)
                    artifact.write_bytes(original)
            extra = files / "content" / "extra.bin"
            extra.write_bytes(b"outside manifest")
            self.assertEqual(closure.inspect_candidate(path, "a" * 40)["status"], closure.STATUS_BLOCKED)
            extra.unlink()
            for step in receipt["steps"][:3]:
                with self.subTest(step=step["id"]):
                    original = step["output_sha256"]
                    step["output_sha256"] = "sha256:" + "0" * 64
                    path.write_text(json.dumps(receipt), encoding="utf-8")
                    self.assertEqual(closure.inspect_candidate(path, "a" * 40)["status"], closure.STATUS_BLOCKED)
                    step["output_sha256"] = original

    def test_missing_candidate_path_is_allowed_for_first_run(self):
        result = closure.inspect_candidate(Path("C:/does-not-exist/pipeline-receipt.json"), "a" * 40)
        self.assertEqual(result["status"], closure.STATUS_BLOCKED)
        self.assertIn("unavailable", result["detail"])

    def test_output_directory_is_isolated_when_occupied(self):
        with tempfile.TemporaryDirectory() as temporary:
            requested = Path(temporary) / "closure"
            requested.mkdir()
            (requested / "product-closure-receipt.json").write_text("old", encoding="utf-8")
            log_dir = closure._reserve_log_dir(requested, "a" * 40)
            self.assertTrue(log_dir.is_dir())
            self.assertTrue(log_dir.is_relative_to(requested / "attempts"))
            self.assertEqual((requested / "product-closure-receipt.json").read_text(), "old")

    def test_packaged_candidate_uses_only_the_declared_receipt(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            old = root / "target/product-bundles/windows-aaaaaaaaaaaa-111111111111-pipeline/pipeline-receipt.json"
            old.parent.mkdir(parents=True)
            old.write_text("{}", encoding="utf-8")
            result = root / "result.json"
            result.write_text(json.dumps({"schema_version": 1, "pipeline_receipt": old.relative_to(root).as_posix()}), encoding="utf-8")
            with patch.object(closure, "REPO", root):
                self.assertEqual(closure._packaged_candidate(result), old)

            result.write_text(json.dumps({"schema_version": 1, "pipeline_receipt": "target/product-bundles/windows-bbbbbbbbbbbb-222222222222-pipeline/pipeline-receipt.json"}), encoding="utf-8")
            with patch.object(closure, "REPO", root):
                with self.assertRaisesRegex(ValueError, "missing"):
                    closure._packaged_candidate(result)

    def test_package_success_without_a_result_path_is_blocked(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            output = root / "closure"
            with patch.object(closure, "REPO", root), \
                    patch.object(closure, "_git_state", return_value={"head": "a" * 40, "branch": "main", "clean": True, "changed_paths": []}), \
                    patch.object(closure, "_check", side_effect=lambda check_id, *args, **kwargs: {
                        "check_id": check_id, "outcome": closure.STATUS_PASS, "blocking": False,
                        "command": check_id, "log": None, "detail": "ok", "returncode": 0,
                    }):
                receipt_path = closure.run(closure.parse_args(["--package", "--out", str(output)]))
            receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
            package_check = next(row for row in receipt["checks"] if row["check_id"] == "windows_package")
            self.assertEqual(package_check["outcome"], closure.STATUS_BLOCKED)
            self.assertIsNone(receipt["candidate"])

    def test_downstream_stages_cannot_pass_when_p0_is_blocked(self):
        installed = {"stages": {
            name: {"status": "PASS", "evidence_level": "L3"}
            for name in ("P1", "P2", "P3", "P4")
        }}
        stages, _ = closure.build_stages(
            resource_ok=True,
            m5_ok=True,
            core_ok=False,
            candidate={"status": closure.STATUS_PASS},
            installed=installed,
        )
        self.assertEqual(stages["P0"]["status"], closure.STATUS_BLOCKED)
        self.assertEqual(stages["P1"]["status"], closure.STATUS_BLOCKED)
        self.assertEqual(stages["P2"]["status"], closure.STATUS_BLOCKED)
        self.assertEqual(stages["P3"]["status"], closure.STATUS_BLOCKED)
        self.assertEqual(stages["P4"]["status"], closure.STATUS_NOT_RUN)

    def test_dirty_current_tree_cannot_close_p0(self):
        stages, required = closure.build_stages(
            resource_ok=True,
            m5_ok=True,
            core_ok=True,
            candidate={"status": closure.STATUS_PASS},
            installed=None,
            tree_clean=False,
        )
        self.assertEqual(stages["P0"]["status"], closure.STATUS_BLOCKED)
        self.assertIn("clean current tree", required)

    def test_prior_core_pass_requires_matching_fresh_audit_and_unchanged_source(self):
        initial = {"head": "a" * 40, "branch": "main", "clean": True, "changed_paths": []}
        cases = [
            ("stale", "current", initial, closure.STATUS_BLOCKED),
            ("current", "current", {**initial, "head": "b" * 40}, closure.STATUS_BLOCKED),
            ("current", "current", {**initial, "clean": False}, closure.STATUS_BLOCKED),
            ("current", "current", initial, closure.STATUS_PASS),
        ]
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            candidate = root / "candidate" / "pipeline-receipt.json"
            self._write_formal_candidate(candidate, initial["head"])
            prior = root / "prior"
            prior.mkdir()
            for previous, observed, final, expected in cases:
                with self.subTest(previous=previous, final=final):
                    (prior / "receipt").write_text(previous)
                    run_real = closure._run
                    def run_check(command):
                        if command[0] == "node":
                            return run_real(command)
                        code = 0
                        if command[1].endswith("core_brain_release_audit.py"):
                            path = Path(command[3])
                            if command[2] == "--output":
                                path.mkdir()
                                (path / "receipt").write_text(observed)
                            elif command[2] == "--compare":
                                code = int((path / "receipt").read_text() != (Path(command[4]) / "receipt").read_text())
                            elif command[2] != "--verify":
                                self.fail(command)
                        return closure.CommandResult(code, "", "")

                    args = closure.parse_args(["--candidate", str(candidate), "--core-receipt", str(prior),
                                               "--core-source-commit", initial["head"], "--out", str(root / "out")])
                    with patch.object(closure, "_run", side_effect=run_check), \
                         patch.object(closure, "_git_state", side_effect=[initial, final]):
                        report = closure.run(args)
                    evidence = json.loads(report.read_text(encoding="utf-8"))
                    self.assertEqual(evidence["source_after"], final)
                    self.assertEqual(evidence["stages"]["P0"]["status"], expected)
                    self.assertEqual((report.parent / "core-current" / "receipt").read_text(), observed)
                    self.assertEqual((prior / "receipt").read_text(), previous)

    def test_simultaneous_runs_reserve_separate_log_directories(self):
        with tempfile.TemporaryDirectory() as temporary:
            requested = Path(temporary) / "closure"
            arrived = Barrier(2)
            list_entries = Path.iterdir

            def simultaneous_listing(path):
                snapshot = list(list_entries(path))
                if path == requested:
                    arrived.wait(timeout=10)
                return iter(snapshot)

            with patch.object(Path, "iterdir", simultaneous_listing), ThreadPoolExecutor(2) as pool:
                futures = [pool.submit(closure._reserve_log_dir, requested, "a" * 40) for _ in range(2)]
                logs = {future.result() for future in futures}
            self.assertEqual(len(logs), 2)
            self.assertIn(requested / "logs", logs)
            self.assertTrue(all(path.is_dir() for path in logs))

    def test_ci_receipt_and_logs_travel_together_outside_checkout(self):
        with tempfile.TemporaryDirectory() as temporary:
            runner_temp = Path(temporary)
            output = runner_temp / "forme-product-closure"
            candidate = runner_temp / "forme-release-pipeline" / "pipeline-receipt.json"
            result = subprocess.run(
                [sys.executable, str(ENTRY), "--candidate", str(candidate), "--out", str(output)],
                capture_output=True, text=True, timeout=60,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            downloaded = output.rename(runner_temp / "downloaded-artifact")
            receipt = json.loads((downloaded / "product-closure-receipt.json").read_text(encoding="utf-8"))
            self.assertEqual(receipt["candidate"]["status"], closure.STATUS_BLOCKED)
            logs = [row["log"] for row in receipt["checks"] if row["log"] is not None]
            self.assertIn("logs/build_resources.log", logs)
            for reference in logs:
                path = Path(reference)
                self.assertEqual(path.parent, Path("logs"))
                self.assertTrue((downloaded / path).is_file())

    def test_installed_evidence_requires_bound_ip_sets(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            candidate_path = root / "candidate" / "pipeline-receipt.json"
            self._write_formal_candidate(candidate_path, "a" * 40)
            candidate = closure.inspect_candidate(candidate_path, "a" * 40)
            path = root / "installed.json"
            value = self._write_installed_evidence(path, candidate, "a" * 40)
            installed, detail = closure.inspect_installed_evidence(path, "a" * 40, candidate)
            self.assertIsNotNone(installed)
            self.assertIn("passed", detail)

            value["stages"]["P1"]["ip_ids"] = ["IP01"]
            value["receipt_digest"] = closure._installed_evidence_digest(value)
            path.write_text(json.dumps(value), encoding="utf-8")
            installed, detail = closure.inspect_installed_evidence(path, "a" * 40, candidate)
            self.assertIsNone(installed)
            self.assertIn("P1", detail)

    def test_installed_evidence_digest_rejects_body_tampering(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            candidate_path = root / "candidate" / "pipeline-receipt.json"
            self._write_formal_candidate(candidate_path, "a" * 40)
            candidate = closure.inspect_candidate(candidate_path, "a" * 40)
            path = root / "installed.json"
            value = self._write_installed_evidence(path, candidate, "a" * 40)
            value["owner_id"] = "owner:tampered"
            path.write_text(json.dumps(value), encoding="utf-8")
            installed, detail = closure.inspect_installed_evidence(path, "a" * 40, candidate)
            self.assertIsNone(installed)
            self.assertIn("receipt_digest", detail)

    def test_installed_evidence_requires_passing_candidate_and_release_binding(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            candidate_path = root / "candidate" / "pipeline-receipt.json"
            self._write_formal_candidate(candidate_path, "a" * 40)
            candidate = closure.inspect_candidate(candidate_path, "a" * 40)
            path = root / "installed.json"
            value = self._write_installed_evidence(path, candidate, "a" * 40)

            installed, detail = closure.inspect_installed_evidence(path, "a" * 40, None)
            self.assertIsNone(installed)
            self.assertIn("passing release candidate", detail)

            mismatched = {**candidate, "release_id": "windows-other-111111111111"}
            installed, detail = closure.inspect_installed_evidence(path, "a" * 40, mismatched)
            self.assertIsNone(installed)
            self.assertIn("release_id", detail)

            value["release_digest"] = "sha256:" + "e" * 64
            value["receipt_digest"] = closure._installed_evidence_digest(value)
            path.write_text(json.dumps(value), encoding="utf-8")
            installed, detail = closure.inspect_installed_evidence(path, "a" * 40, candidate)
            self.assertIsNone(installed)
            self.assertIn("release_digest", detail)

    def test_installed_evidence_rejects_invalid_installation_binding_and_file_receipt(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            candidate_path = root / "candidate" / "pipeline-receipt.json"
            self._write_formal_candidate(candidate_path, "a" * 40)
            candidate = closure.inspect_candidate(candidate_path, "a" * 40)
            path = root / "installed.json"
            value = self._write_installed_evidence(path, candidate, "a" * 40)

            value["installation_binding"]["installation_id"] = "installation:other"
            value["receipt_digest"] = closure._installed_evidence_digest(value)
            path.write_text(json.dumps(value), encoding="utf-8")
            installed, detail = closure.inspect_installed_evidence(path, "a" * 40, candidate)
            self.assertIsNone(installed)
            self.assertIn("installation_binding", detail)

            value = self._write_installed_evidence(path, candidate, "a" * 40)
            evidence = value["stages"]["P1"]["evidence_files"][0]
            evidence["bytes"] += 1
            value["receipt_digest"] = closure._installed_evidence_digest(value)
            path.write_text(json.dumps(value), encoding="utf-8")
            installed, detail = closure.inspect_installed_evidence(path, "a" * 40, candidate)
            self.assertIsNone(installed)
            self.assertIn("bytes", detail)

            value = self._write_installed_evidence(path, candidate, "a" * 40)
            value["stages"]["P1"]["evidence_files"][0]["path"] = "../escape.json"
            value["receipt_digest"] = closure._installed_evidence_digest(value)
            path.write_text(json.dumps(value), encoding="utf-8")
            installed, detail = closure.inspect_installed_evidence(path, "a" * 40, candidate)
            self.assertIsNone(installed)
            self.assertIn("path", detail)

    def test_installed_evidence_rejects_empty_and_reused_files(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            candidate_path = root / "candidate" / "pipeline-receipt.json"
            self._write_formal_candidate(candidate_path, "a" * 40)
            candidate = closure.inspect_candidate(candidate_path, "a" * 40)
            path = root / "installed.json"
            value = self._write_installed_evidence(path, candidate, "a" * 40)

            evidence = value["stages"]["P1"]["evidence_files"][0]
            (path.parent / evidence["path"]).write_bytes(b"")
            evidence["bytes"] = 0
            evidence["sha256"] = "sha256:" + hashlib.sha256(b"").hexdigest()
            value["receipt_digest"] = closure._installed_evidence_digest(value)
            path.write_text(json.dumps(value), encoding="utf-8")
            installed, detail = closure.inspect_installed_evidence(path, "a" * 40, candidate)
            self.assertIsNone(installed)
            self.assertIn("empty", detail)

            value = self._write_installed_evidence(path, candidate, "a" * 40)
            first = value["stages"]["P1"]["evidence_files"][0]
            second = value["stages"]["P1"]["evidence_files"][1]
            second["path"] = first["path"]
            second["bytes"] = first["bytes"]
            second["sha256"] = first["sha256"]
            value["receipt_digest"] = closure._installed_evidence_digest(value)
            path.write_text(json.dumps(value), encoding="utf-8")
            installed, detail = closure.inspect_installed_evidence(path, "a" * 40, candidate)
            self.assertIsNone(installed)
            self.assertIn("reused", detail)

            # A distinct filename in a different stage also cannot recycle IP01.
            value = self._write_installed_evidence(path, candidate, "a" * 40)
            first = value["stages"]["P1"]["evidence_files"][0]
            second = value["stages"]["P2"]["evidence_files"][0]
            (root / second["path"]).write_bytes((root / first["path"]).read_bytes())
            second.update(bytes=first["bytes"], sha256=first["sha256"])
            value["receipt_digest"] = closure._installed_evidence_digest(value)
            path.write_text(json.dumps(value), encoding="utf-8")
            installed, detail = closure.inspect_installed_evidence(path, "a" * 40, candidate)
            self.assertIsNone(installed)
            self.assertIn("reused", detail)

    def test_installed_evidence_accepts_only_a_contiguous_stage_prefix(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            candidate_path = root / "candidate" / "pipeline-receipt.json"
            self._write_formal_candidate(candidate_path, "a" * 40)
            candidate = closure.inspect_candidate(candidate_path, "a" * 40)
            path = root / "installed.json"
            value = self._write_installed_evidence(path, candidate, "a" * 40, max_stage="P1")
            installed, detail = closure.inspect_installed_evidence(path, "a" * 40, candidate)
            self.assertIsNotNone(installed)
            self.assertIn("passed", detail)

            stages, _ = closure.build_stages(resource_ok=True, m5_ok=True, core_ok=True,
                                             candidate=candidate, installed=installed)
            self.assertEqual([stages[name]["status"] for name in closure.EXPECTED_IPS],
                             ["PASS", "BLOCKED", "BLOCKED", "NOT_RUN"])

            value = self._write_installed_evidence(path, candidate, "a" * 40, max_stage="P2")
            del value["stages"]["P1"]
            value["receipt_digest"] = closure._installed_evidence_digest(value)
            path.write_text(json.dumps(value), encoding="utf-8")
            installed, detail = closure.inspect_installed_evidence(path, "a" * 40, candidate)
            self.assertIsNone(installed)
            self.assertIn("contiguous", detail)

    def test_installed_evidence_rejects_ip_content_binding_mismatch(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            candidate_path = root / "candidate" / "pipeline-receipt.json"
            self._write_formal_candidate(candidate_path, "a" * 40)
            candidate = closure.inspect_candidate(candidate_path, "a" * 40)
            path = root / "installed.json"
            value = self._write_installed_evidence(path, candidate, "a" * 40, max_stage="P1")
            evidence = value["stages"]["P1"]["evidence_files"][0]
            evidence_path = path.parent / evidence["path"]
            for change, expected in [
                ({"ip_id": "IP99", "status": "PASS"}, "ip_id"),
                ({"ip_id": "IP01", "status": "FAIL", "probe": "SCM"}, "status"),
                ({"ip_id": "IP01", "status": "PASS", "release_id": "wrong", "probe": "SCM"}, "release_id"),
                ({"ip_id": "IP01", "status": "PASS"}, "no observation"),
            ]:
                with self.subTest(change=change):
                    contents = json.dumps(change).encode()
                    evidence_path.write_bytes(contents)
                    evidence.update(bytes=len(contents), sha256="sha256:" + hashlib.sha256(contents).hexdigest())
                    value["receipt_digest"] = closure._installed_evidence_digest(value)
                    path.write_text(json.dumps(value), encoding="utf-8")
                    installed, detail = closure.inspect_installed_evidence(path, "a" * 40, candidate)
                    self.assertIsNone(installed)
                    self.assertIn(expected, detail)

    def test_missing_l3_evidence_blocks_p1_to_p3_and_leaves_p4_unrun(self):
        stages, required = closure.build_stages(
            resource_ok=True,
            m5_ok=True,
            core_ok=True,
            candidate={"status": closure.STATUS_PASS},
            installed=None,
        )
        self.assertEqual(stages["P0"]["status"], closure.STATUS_PASS)
        for name in ("P1", "P2", "P3"):
            self.assertEqual(stages[name]["status"], closure.STATUS_BLOCKED)
        self.assertEqual(stages["P4"]["status"], closure.STATUS_NOT_RUN)
        self.assertIn("P1 L3 receipt", required)
        self.assertIn("P2 L3 receipt", required)
        self.assertIn("P3 L3 receipt", required)
        self.assertIn("P1-P3 L3 receipts", required)

    def test_all_l3_stages_are_required_before_p4(self):
        installed = {
            "stages": {
                "P1": {"status": "PASS", "evidence_level": "L3"},
                "P2": {"status": "PASS", "evidence_level": "L3"},
                "P3": {"status": "PASS", "evidence_level": "L3"},
            }
        }
        stages, _ = closure.build_stages(
            resource_ok=True,
            m5_ok=True,
            core_ok=True,
            candidate={"status": closure.STATUS_PASS},
            installed=installed,
        )
        self.assertEqual(stages["P4"]["status"], closure.STATUS_NOT_RUN)

        installed["stages"]["P4"] = {"status": "PASS", "evidence_level": "L3"}
        stages, _ = closure.build_stages(
            resource_ok=True,
            m5_ok=True,
            core_ok=True,
            candidate={"status": closure.STATUS_PASS},
            installed=installed,
        )
        self.assertEqual(stages["P4"]["status"], closure.STATUS_PASS)


if __name__ == "__main__":
    unittest.main()
