"""Pure checks for the product-closure evidence aggregator."""

import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest


ENTRY = Path(__file__).resolve().parents[1] / "product_closure.py"
spec = importlib.util.spec_from_file_location("forme_product_closure", ENTRY)
closure = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = closure
spec.loader.exec_module(closure)


class ProductClosureTests(unittest.TestCase):
    def test_source_matches_short_or_full_head(self):
        head = "a" * 40
        self.assertTrue(closure._source_matches("a" * 12, head))
        self.assertTrue(closure._source_matches(head, head))
        self.assertFalse(closure._source_matches("b" * 12, head))
        self.assertFalse(closure._source_matches("invalid", head))

    def test_candidate_requires_current_source_and_passed_pipeline(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "pipeline-receipt.json"
            path.write_text(
                json.dumps({"status": "pass", "source_commit": "a" * 12, "dirty_before": False, "dirty_after": False}),
                encoding="utf-8",
            )
            result = closure.inspect_candidate(path, "a" * 40)
            self.assertEqual(result["status"], closure.STATUS_PASS)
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

    def test_missing_candidate_path_is_allowed_for_first_run(self):
        result = closure.inspect_candidate(Path("C:/does-not-exist/pipeline-receipt.json"), "a" * 40)
        self.assertEqual(result["status"], closure.STATUS_BLOCKED)
        self.assertIn("unavailable", result["detail"])

    def test_output_directory_is_isolated_when_occupied(self):
        with tempfile.TemporaryDirectory() as temporary:
            requested = Path(temporary) / "closure"
            requested.mkdir()
            (requested / "product-closure-receipt.json").write_text("old", encoding="utf-8")
            output, isolated = closure._select_output_dir(requested, "a" * 40)
            self.assertTrue(isolated)
            self.assertNotEqual(output, requested)
            self.assertTrue(output.is_relative_to(requested / "attempts"))
            self.assertFalse(output.exists())

    def test_installed_evidence_requires_bound_ip_sets(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "installed.json"
            value = {
                "artifact_type": "forme-installed-product-l3",
                "schema_version": 1,
                "source_commit": "a" * 40,
                "release_digest": "sha256:" + "b" * 64,
                "receipt_digest": "",
                "installation_id": "installation:test",
                "owner_id": "owner:test",
                "provider_profile": "provider:test",
                "stages": {},
            }
            for name, ip_ids in closure.EXPECTED_IPS.items():
                value["stages"][name] = {
                    "status": "PASS",
                    "evidence_level": "L3",
                    "source_commit": "a" * 40,
                    "release_digest": "sha256:" + "b" * 64,
                    "installation_id": "installation:test",
                    "ip_ids": sorted(ip_ids),
                }
            value["receipt_digest"] = closure._installed_evidence_digest(value)
            path.write_text(json.dumps(value), encoding="utf-8")
            installed, detail = closure.inspect_installed_evidence(path, "a" * 40, None)
            self.assertIsNotNone(installed)
            self.assertIn("passed", detail)

            value["stages"]["P1"]["ip_ids"] = ["IP01"]
            value["receipt_digest"] = closure._installed_evidence_digest(value)
            path.write_text(json.dumps(value), encoding="utf-8")
            installed, detail = closure.inspect_installed_evidence(path, "a" * 40, None)
            self.assertIsNone(installed)
            self.assertIn("P1", detail)

    def test_installed_evidence_digest_rejects_body_tampering(self):
        with tempfile.TemporaryDirectory() as temporary:
            value = {
                "artifact_type": "forme-installed-product-l3",
                "schema_version": 1,
                "source_commit": "a" * 40,
                "release_digest": "sha256:" + "b" * 64,
                "receipt_digest": "",
                "installation_id": "installation:test",
                "owner_id": "owner:test",
                "provider_profile": "provider:test",
                "stages": {},
            }
            for name, ip_ids in closure.EXPECTED_IPS.items():
                value["stages"][name] = {
                    "status": "PASS",
                    "evidence_level": "L3",
                    "source_commit": "a" * 40,
                    "release_digest": "sha256:" + "b" * 64,
                    "installation_id": "installation:test",
                    "ip_ids": sorted(ip_ids),
                }
            value["receipt_digest"] = closure._installed_evidence_digest(value)
            value["owner_id"] = "owner:tampered"
            path = Path(temporary) / "installed.json"
            path.write_text(json.dumps(value), encoding="utf-8")
            installed, detail = closure.inspect_installed_evidence(path, "a" * 40, None)
            self.assertIsNone(installed)
            self.assertIn("receipt_digest", detail)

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
