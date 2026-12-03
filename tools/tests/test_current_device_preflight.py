"""Read-only Windows preflight and evidence preservation regression tests."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


ENTRY = Path(__file__).resolve().parents[1] / "current-device-preflight.ps1"
POWERSHELL = shutil.which("pwsh") or shutil.which("powershell")


@unittest.skipUnless(os.name == "nt" and POWERSHELL, "Requires native Windows PowerShell")
class CurrentDevicePreflightTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name).resolve()
        self.candidate = self.root / "candidate" / "pipeline-receipt.json"
        self.candidate.parent.mkdir()
        self.output = self.root / "evidence" / "current-device-preflight.json"
        self.receipt = {"schema_version": 1, "status": "pass", "source_commit": "a" * 40,
                        "release_id": "windows-test", "artifacts": []}
        self.candidate.write_text(json.dumps(self.receipt), encoding="utf-8")

    def invoke(self, output):
        return subprocess.run(
            [POWERSHELL, "-NoProfile", "-NonInteractive", "-File", str(ENTRY), "-Candidate",
             str(self.candidate), "-Out", str(output)], capture_output=True, timeout=45,
        )

    def test_capture_and_repeat_preserves_first_observation(self):
        result = self.invoke(self.output)
        self.assertEqual(result.returncode, 0, result.stderr)
        original = self.output.read_bytes()
        observed = json.loads(original)
        self.assertEqual(observed["source_commit"], self.receipt["source_commit"])
        self.assertEqual(observed["native_installation"], "not_performed")
        self.assertEqual(observed["product_acceptance"], "not_performed")
        if any(s["registered"] for s in observed["services"]):
            self.assertEqual(observed["first_install_precondition"], "BLOCKED_EXISTING_FIXED_INSTALLATION")
        if observed["first_install_precondition"] == "READY":
            self.assertIs(observed["admin_shell"], True)
            self.assertIs(observed["installer_port_available"], True)
            self.assertTrue(all(s["registered"] is False for s in observed["services"]))
            self.assertTrue(all(r["state"] in {"EMPTY_ACL_VERIFIED", "MISSING"} for r in observed["fixed_roots"]))
        self.assertNotEqual(self.invoke(self.output).returncode, 0)
        self.assertEqual(self.output.read_bytes(), original)

    def test_rejects_candidate_output_and_external_signed_artifact(self):
        candidate_output = self.candidate.parent / "evidence.json"
        self.assertNotEqual(self.invoke(candidate_output).returncode, 0)
        self.assertFalse(candidate_output.exists())
        self.receipt["artifacts"] = [{"kind": "authenticode-installer", "path": "../other.exe"}]
        self.candidate.write_text(json.dumps(self.receipt), encoding="utf-8")
        self.assertNotEqual(self.invoke(self.output).returncode, 0)
        self.assertFalse(self.output.exists())

    def test_evidence_parent_junction_is_rejected_before_directory_creation(self):
        alias = self.root / "alias"
        creator = self.root / "junction.ps1"
        creator.write_text("param($Path, $Target)\n$ErrorActionPreference='Stop'\n"
                           "New-Item -ItemType Junction -Path $Path -Target $Target | Out-Null",
                           encoding="utf-8")
        subprocess.run([POWERSHELL, "-NoProfile", "-NonInteractive", "-File", str(creator),
                        str(alias), str(self.candidate.parent)], check=True, capture_output=True)
        self.assertNotEqual(self.invoke(alias / "sub" / "evidence.json").returncode, 0)
        self.assertFalse((self.candidate.parent / "sub").exists())

    def test_preconditions_handle_empty_root_unknown_scm_and_busy_port(self):
        # Run the same functions under controlled SCM/path observations without
        # changing the fixed installation, Windows service catalog or machine ACLs.
        regression = self.root / "preconditions.ps1"
        regression.write_text(r"""
param([string]$Entry, [string]$Scratch)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path (Split-Path $Entry) '..\packaging\windows\service-access.psm1')
$tree = [Management.Automation.Language.Parser]::ParseFile($Entry, [ref]$null, [ref]$null)
$definitions = $tree.EndBlock.Statements | Where-Object {
    $_ -is [Management.Automation.Language.FunctionDefinitionAst]
}
foreach ($definition in $definitions) { . ([ScriptBlock]::Create($definition.Extent.Text)) }
$fixed = Join-Path $Scratch 'root'
$missing = Get-RootObservation $fixed
if ($missing.state -ne 'MISSING') { throw 'missing root' }
[void][IO.Directory]::CreateDirectory($fixed)
function Assert-ForMeSecurity { throw 'inaccessible or mismatched ACL' }
$unreadable = Get-RootObservation $fixed
if ($unreadable.state -ne 'UNVERIFIABLE') { throw 'invalid empty-root ACL accepted' }
function Assert-ForMeSecurity { }
$empty = Get-RootObservation $fixed
if ($empty.state -ne 'EMPTY_ACL_VERIFIED') { throw 'verified empty root' }
[IO.File]::WriteAllText((Join-Path $fixed 'existing'), 'retained')
$nonempty = Get-RootObservation $fixed
if ($nonempty.state -ne 'NONEMPTY') { throw 'nonempty root' }
$absentService = @{ registered = $false }
if ((Get-FirstInstallPrecondition @($missing,$empty) $absentService $true $true) -ne 'READY') { throw 'ready' }
if ((Get-FirstInstallPrecondition $unreadable $absentService $true $true) -ne 'UNVERIFIABLE') { throw 'ACL' }
if ((Get-FirstInstallPrecondition $empty $absentService $false $true) -ne 'BLOCKED_PRODUCT_PORT_UNAVAILABLE') { throw 'port' }
if ((Get-FirstInstallPrecondition $nonempty $absentService $true $true) -ne 'BLOCKED_EXISTING_FIXED_INSTALLATION') { throw 'data' }
function Get-CimInstance { throw 'SCM access denied' }
$services = @(Get-ServiceObservations $fixed)
if ($services.Count -ne 4 -or (Get-FirstInstallPrecondition $empty $services $true $true) -ne 'UNVERIFIABLE') { throw 'SCM' }
""", encoding="utf-8")
        checked = subprocess.run([POWERSHELL, "-NoProfile", "-NonInteractive", "-File", str(regression),
                                  str(ENTRY), str(self.root)], capture_output=True, timeout=30)
        self.assertEqual(checked.returncode, 0, checked.stderr)


if __name__ == "__main__":
    unittest.main()
