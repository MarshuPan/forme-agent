"""Focused tests for the read-only current-device preflight entry point."""

import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
ENTRY = ROOT / "tools" / "current-device-preflight.ps1"


class CurrentDevicePreflightTests(unittest.TestCase):
    def test_preflight_writes_bounded_evidence_without_install_inputs(self):
        powershell = shutil.which("pwsh") or shutil.which("powershell")
        if powershell is None:
            self.skipTest("PowerShell is not available")
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            candidate_dir = root / "candidate"
            candidate_dir.mkdir()
            candidate = candidate_dir / "pipeline-receipt.json"
            candidate.write_text(
                json.dumps(
                    {
                        "schema_version": 1,
                        "status": "pass",
                        "source_commit": "a" * 40,
                        "release_id": "windows-test",
                        "artifacts": [],
                    }
                ),
                encoding="utf-8",
            )
            output = root / "evidence" / "current-device-preflight.json"
            completed = subprocess.run(
                [
                    powershell,
                    "-NoLogo",
                    "-NoProfile",
                    "-NonInteractive",
                    "-File",
                    str(ENTRY),
                    "-Candidate",
                    str(candidate),
                    "-Out",
                    str(output),
                    "-ProgramRoot",
                    str(root / "program"),
                    "-DataRoot",
                    str(root / "data"),
                    "-ProductUrl",
                    "http://127.0.0.1:1/",
                ],
                cwd=ROOT,
                capture_output=True,
                text=True,
                timeout=30,
            )
            self.assertEqual(completed.returncode, 0, completed.stderr)
            evidence = json.loads(output.read_text(encoding="utf-8-sig"))
            self.assertEqual(evidence["artifact_type"], "forme-current-device-read-only-preflight")
            self.assertEqual(evidence["source_commit"], "a" * 40)
            self.assertEqual(evidence["candidate_release_id"], "windows-test")
            self.assertEqual(evidence["native_installation"], "not_performed")
            self.assertEqual(evidence["product_acceptance"], "not_performed")
            self.assertEqual(evidence["first_install_precondition"], "BLOCKED_EXISTING_FIXED_INSTALLATION")


if __name__ == "__main__":
    unittest.main()
