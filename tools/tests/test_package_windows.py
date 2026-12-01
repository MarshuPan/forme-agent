"""Local Windows release configuration, early failures and output evidence."""
from contextlib import nullcontext, redirect_stdout
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ENTRY = Path(__file__).resolve().parents[2] / "packaging/package_windows.py"
spec = importlib.util.spec_from_file_location("forme_package_windows", ENTRY)
pack = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pack)


class WindowsPackageTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.repo = self.root / "work"
        self.repo.mkdir()
        self.enterContext(mock.patch.object(pack, "REPO", self.repo))
        self.config = self.root / "profile.json"
        self.key = self.root / "private input.pem"
        self.key.write_bytes(b"\xff" * 64)
        self.compat = self.root / "compat.json"
        self.compat.write_text('{"schema_version":1}', encoding="utf-8")
        self.trust = self.root / "public-trust.json"
        self.trust.write_text(json.dumps({"pinned_keys": {"fixture-key": list(range(32))}}), encoding="utf-8")
        self.binding = {"key_file": str(self.key), "key_id": "fixture-key", "compatibility_file": str(self.compat),
                        "trust_config": str(self.trust), "certificate_thumbprint": "ab" * 20}
        self.write_config()

    def write_config(self):
        self.config.write_text(json.dumps(self.binding), encoding="utf-8")

    def test_binding_rejects_invalid_inputs_before_build(self):
        attempts = [
            ("key_file", str(self.repo / "local.key")), ("key_file", "example.pem"),
            ("key_file", str(self.root / "missing")), ("trust_config", str(self.key)), ("certificate_thumbprint", "123"),
            ("key_id", "fixture."), ("key_id", "unpinned"), ("store_location", "typo"), ("accidental_secret", "private"),
        ]
        with mock.patch.object(pack, "exclusive_local_build") as lock, mock.patch.object(pack, "prepare_toolchain") as compiler:
            for field, value in attempts:
                self.config.write_text(json.dumps(dict(self.binding, **{field: value})), encoding="utf-8")
                with self.subTest(field=field), self.assertRaises(ValueError) as failure:
                    pack.package_windows(self.repo / "cache", self.config, "1.2.3")
                self.assertNotIn(str(self.key), str(failure.exception))
            self.write_config()
            for version in (None, "", "latest", "1.2.03", "1.2.345678"):
                with self.subTest(version=version), self.assertRaisesRegex(ValueError, "version"):
                    pack.package_windows(self.repo / "cache", self.config, version)
            self.config.write_text('{"key_id":"a","key_id":"b"}', encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "JSON"):
                pack.package_windows(self.repo / "cache", self.config, "1.2.3")
            lock.assert_not_called()
            compiler.assert_not_called()

    def test_dirty_checkout_rejected_before_dependency_or_tool_preparation(self):
        with mock.patch.object(pack, "exclusive_local_build", return_value=nullcontext()), \
                mock.patch.object(pack.shutil, "which", return_value="node"), \
                mock.patch.object(pack.subprocess, "check_output", return_value=b"?? work"), \
                mock.patch.object(pack, "prepare_frontend") as frontend, mock.patch.object(pack, "prepare_toolchain") as tool, \
                self.assertRaisesRegex(ValueError, "clean checkout"):
            pack.package_windows(self.repo / "cache", self.config, "1.2.3")
        frontend.assert_not_called()
        tool.assert_not_called()

    def test_formal_release_rejects_web_refresh_before_build(self):
        with mock.patch.object(pack, "exclusive_local_build") as lock, \
                self.assertRaisesRegex(ValueError, "committed Web assets"):
            pack.package_windows(self.repo / "cache", self.config, "1.2.3", refresh_web=True)
        lock.assert_not_called()

    def write_outputs(self, output):
        def record(name, data):
            return {"name": name, "bytes": len(data), "sha256": "sha256:" + hashlib.sha256(data).hexdigest()}
        def put(name, data):
            path = output / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data if isinstance(data, bytes) else json.dumps(data).encode())
        raw, signed = b"native", b"native-with-signature"
        package = record("forme.exe", raw)
        final = record("forme.exe.signed.exe", signed)
        path = "windows/" + final["name"]
        put("native/artifacts/forme.exe", raw)
        put("native/native-build-receipt.json", {"artifact": {"path": package["name"], "bytes": len(raw),
                                                             "sha256": package["sha256"][7:]}})
        put(path, signed)
        put(path + ".signing-receipt.json", {"source_package": package, "signed_package": final, "trust_status": "trusted",
                                             "signature_type": "Authenticode", "signature_status": "Valid",
                                             "certificate": {"store_location": "CurrentUser", "thumbprint": "AB" * 20}})
        receipt = {"profile": "release", "status": "pass", "release_artifact_ready": True, "dirty_before": False,
                   "dirty_after": False, "source_commit": "c" * 40, "artifacts": [{"kind": "authenticode-installer", "path": path}]}
        put("pipeline-receipt.json", receipt)
        return receipt

    def test_release_dispatch_and_authenticated_output(self):
        cache = self.repo / "cache"
        cache.mkdir()
        calls = []
        def capture(args, **_kwargs):
            if "tools/release-pipeline.mjs" in args:
                calls.append(args)
                self.write_outputs(Path(args[args.index("--output-root") + 1]))
            return subprocess.CompletedProcess(args, 0)
        log = io.StringIO()
        with mock.patch.object(pack, "exclusive_local_build", return_value=nullcontext()), \
                mock.patch.object(pack.shutil, "which", return_value="node"), \
                mock.patch.object(pack.subprocess, "check_output", side_effect=[b"", "c"*12]), \
                mock.patch.object(pack, "prepare_frontend"), mock.patch.object(pack, "prepare_toolchain", return_value="fixed.json"), \
                mock.patch.object(pack.subprocess, "run", side_effect=capture), redirect_stdout(log):
            pack.package_windows(cache, self.config, "1.2.3")
        options = dict(zip(calls[0][2::2], calls[0][3::2]))
        self.assertEqual(options["--profile"], "release")
        self.assertEqual(options["--version"], "1.2.3")
        self.assertEqual(options["--toolchain"], "fixed.json")
        for key in ("key_id", "key_file", "trust_config", "compatibility_file"):
            self.assertEqual(options["--" + key.replace("_", "-")], self.binding[key])
        self.assertEqual(options["--certificate-thumbprint"], "AB" * 20)
        self.assertEqual(options["--store-location"], "CurrentUser")
        self.assertIn("Signed installer:", log.getvalue())
        self.assertNotIn(str(self.key), log.getvalue())

    def test_signed_outputs_fail_on_tampered_bytes_or_receipt(self):
        output = self.repo / "attempt"
        receipt = self.write_outputs(output)
        config = pack.release_inputs(self.config, "2.0.0")
        signed = pack.verified_signed_installer(output, receipt, config)
        signed.write_bytes(b"wrong-size")
        with self.assertRaisesRegex(ValueError, "signing receipt"):
            pack.verified_signed_installer(output, receipt, config)
        receipt = self.write_outputs(output)
        with self.assertRaisesRegex(ValueError, "certificate"):
            pack.verified_signed_installer(output, receipt, dict(config, store_location="LocalMachine"))
        receipt["release_artifact_ready"] = False
        with self.assertRaisesRegex(ValueError, "completed signed"):
            pack.verified_signed_installer(output, receipt, config)

    def test_cli_requires_explicit_config_and_version_pair(self):
        result = subprocess.run([sys.executable, str(ENTRY), "--release-config", str(self.config)],
                                capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn(str(self.key), result.stderr)
        self.assertFalse((self.repo / "target").exists())


if __name__ == "__main__":
    unittest.main()

