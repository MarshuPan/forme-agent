"""Build a Windows candidate, or prepare the same pinned compiler for CI."""
import argparse
from contextlib import contextmanager
import errno
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
from urllib.request import urlopen
import uuid
from zipfile import ZipFile

REPO = Path(__file__).resolve().parents[1]
ARCHIVE_NAME = "tools.innosetup.6.6.1.nupkg"
ARCHIVE_URL = f"https://api.nuget.org/v3-flatcontainer/tools.innosetup/6.6.1/{ARCHIVE_NAME}"
ARCHIVE_SHA = "9c994256f6fb3ed7f28e9637b97a3a328c2a3d1d5ba57537ac6b7dcc414ddbe2"
COMPILER_SHA = "f8deb3e9e54303c178fd3513357ebc4d580a63bd072e24c221442b06f884b8fc"


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def prepare_toolchain(cache, destination):
    archives = cache / "archives"
    archives.mkdir(parents=True, exist_ok=True)
    archive = archives / ARCHIVE_NAME
    # Established checkouts may already have the reviewed NuGet archive.
    if not archive.is_file() or digest(archive) != ARCHIVE_SHA:
        existing = next((path for path in (REPO / "target").glob("native-toolchain-*/" + ARCHIVE_NAME)
                         if path.is_file() and digest(path) == ARCHIVE_SHA), None)
        with tempfile.NamedTemporaryFile(dir=archives, delete=False) as staging:
            stage_path = Path(staging.name)
        try:
            if existing:
                shutil.copyfile(existing, stage_path)
            else:
                with urlopen(ARCHIVE_URL, timeout=120) as src, stage_path.open("wb") as out:
                    shutil.copyfileobj(src, out)
            if digest(stage_path) != ARCHIVE_SHA:
                raise ValueError("Inno Setup NuGet archive failed its SHA-256 check")
            stage_path.replace(archive)
        finally:
            stage_path.unlink(missing_ok=True)

    # Each attempt extracts from the verified archive. Neighboring compiler DLLs
    # and templates cannot be inherited from an earlier working directory.
    destination.mkdir(parents=True, exist_ok=False)
    with archive.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != ARCHIVE_SHA:
            raise ValueError("Inno Setup NuGet archive changed before extraction")
        stream.seek(0)
        with ZipFile(stream) as package:
            package.extractall(destination)
    compiler = destination / "tools" / "ISCC.exe"
    if digest(compiler) != COMPILER_SHA:
        raise ValueError("Extracted ISCC.exe failed its SHA-256 check")
    descriptor = destination / "toolchain.json"
    tool = {"id": "iscc", "path": str(compiler), "sha256": COMPILER_SHA,
            "version_label": "Inno Setup 6.6.1; Tools.InnoSetup 6.6.1"}
    descriptor.write_text(json.dumps({"schema_version": 1, "tools": [tool]}), encoding="utf-8")
    return descriptor


@contextmanager
def exclusive_local_build(cache):
    import msvcrt

    cache.mkdir(parents=True, exist_ok=True)
    with (cache / "local-build.lock").open("a+b") as lock:
        lock.seek(0)
        waiting = False
        while True:
            try:
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                break
            except OSError as error:
                if error.errno not in (errno.EACCES, errno.EAGAIN):
                    raise
                if not waiting:
                    print("Waiting for the current local package build to finish.", flush=True)
                    waiting = True
                time.sleep(1)
        try:
            yield
        finally:
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)


def prepare_frontend(node):
    frontend = REPO / "frontend"
    modules = frontend / "node_modules"
    stamp = modules / ".forme-package-inputs"
    runtime = subprocess.check_output([node, "--version"], text=True).strip()
    inputs = " ".join((runtime, digest(frontend / "package-lock.json"), digest(frontend / "package.json")))
    if (stamp.is_file() and stamp.read_text(encoding="ascii") == inputs
            and (modules / "vite/bin/vite.js").is_file() and (modules / "typescript/bin/tsc").is_file()):
        return
    npm = shutil.which("npm.cmd")
    if not npm:
        raise ValueError("npm.cmd is required to install the locked frontend dependencies")
    subprocess.run([npm, "ci", "--ignore-scripts", "--no-fund"], cwd=frontend, check=True)
    stamp.write_text(inputs, encoding="ascii")


def verified_installer(output):
    native = json.loads((output / "native/native-build-receipt.json").read_text(encoding="utf-8"))
    artifact = native["artifact"]
    name = artifact["path"]
    if not name.lower().endswith(".exe") or Path(name).name != name:
        raise ValueError("Native receipt must identify one installer filename")
    installer = (output / "native/artifacts" / name).resolve(strict=True)
    if installer.parent != (output / "native/artifacts").resolve(strict=True):
        raise ValueError("Installer must belong to this attempt")
    if installer.stat().st_size != artifact["bytes"] or digest(installer) != artifact["sha256"]:
        raise ValueError("Produced installer differs from the native build receipt")
    return installer


def external_input(value, field, maximum_bytes):
    if not isinstance(value, str) or re.search(r"[\x00-\x1f%\x22'\x60$]", value):
        raise ValueError(f"Invalid {field} path")
    path = Path(value)
    if not path.is_absolute() or ".." in path.parts or path.is_relative_to(REPO):
        raise ValueError(f"{field} requires an absolute path outside the checkout")
    try:
        for part in (path, *path.parents):
            info = part.lstat()
            if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                raise ValueError(f"{field} path contains a link")
        info = path.stat()
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or not 0 < info.st_size <= maximum_bytes:
            raise ValueError(f"Invalid {field} file")
        resolved = path.resolve(strict=True)
        if resolved.is_relative_to(REPO):
            raise ValueError(f"{field} must be outside the checkout")
        return resolved
    except OSError:
        raise ValueError(f"{field} is unavailable") from None


def json_fields(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Duplicate JSON field")
    return result


def read_object(path, field):
    try:
        value = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=json_fields)
        if isinstance(value, dict):
            return value
    except (ValueError, OSError):
        pass
    raise ValueError(f"Invalid {field} JSON object")


def release_inputs(config_file, version):
    if not version or not re.fullmatch(r"(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){2}", version):
        raise ValueError("--release-config requires an explicit major.minor.patch --version")
    config = read_object(external_input(str(config_file), "release_config", 65536), "release_config")
    required = {"key_id", "key_file", "compatibility_file", "trust_config", "certificate_thumbprint"}
    schema = config.pop("schema_version", 1)
    store = config.pop("store_location", "CurrentUser")
    if type(schema) is not int or schema != 1 or set(config) != required:
        raise ValueError("Release configuration fields are incomplete or unsupported")
    key_id = config["key_id"]
    if not isinstance(key_id, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", key_id) or key_id.endswith("."):
        raise ValueError("Invalid key_id")
    if store not in ("CurrentUser", "LocalMachine"):
        raise ValueError("Invalid store_location")
    thumbprint = config["certificate_thumbprint"]
    if not isinstance(thumbprint, str) or not re.fullmatch(r"[A-Fa-f0-9]{40}", thumbprint.replace(" ", "").replace("-", "")):
        raise ValueError("Invalid certificate_thumbprint")
    config["certificate_thumbprint"] = thumbprint.replace(" ", "").replace("-", "").upper()
    config["store_location"] = store
    for field, limit in (("key_file", 16384), ("compatibility_file", 4096), ("trust_config", 65536)):
        config[field] = str(external_input(config[field], field, limit))
    # Keep the signing key opaque to the wrapper, including under aliased inputs.
    if len({Path(config[field]) for field in ("key_file", "compatibility_file", "trust_config")}) != 3:
        raise ValueError("Signing, compatibility and public trust inputs must be distinct")
    # The Node signer owns schema ranges; hostd owns the trust policy and
    # cryptographic verification. Catch missing JSON or an unpinned identity here.
    read_object(Path(config["compatibility_file"]), "compatibility_file")
    keys = read_object(Path(config["trust_config"]), "trust_config").get("pinned_keys")
    if not isinstance(keys, dict) or key_id not in keys:
        raise ValueError("trust_config does not pin the configured signing key")
    return config


def verified_signed_installer(output, receipt, config):
    unsigned = verified_installer(output)
    signed = output / "windows" / (unsigned.name + ".signed.exe")
    expected_path = signed.relative_to(output).as_posix()
    artifacts = [item["path"] for item in receipt["artifacts"] if item["kind"] == "authenticode-installer"]
    if (receipt["profile"] != "release" or receipt["status"] != "pass" or receipt["release_artifact_ready"] is not True
            or artifacts != [expected_path] or signed.resolve(strict=True) != signed):
        raise ValueError("Release receipt did not identify a completed signed installer")
    signing = read_object(signed.with_name(signed.name + ".signing-receipt.json"), "native signing receipt")
    if (signing.get("trust_status") != "trusted" or signing.get("signature_type") != "Authenticode"
            or signing.get("signature_status") != "Valid" or signing["certificate"]["thumbprint"] != config["certificate_thumbprint"]
            or signing["certificate"]["store_location"] != config["store_location"]):
        raise ValueError("Unexpected certificate or trust status in native signing receipt")
    for path, field in ((unsigned, "source_package"), (signed, "signed_package")):
        package = signing[field]
        if package["name"] != path.name or package["bytes"] != path.stat().st_size or package["sha256"] != "sha256:" + digest(path):
            raise ValueError("Native signing receipt does not match the installer")
    return signed


def package_windows(cache, release_config=None, version=None, refresh_web=False):
    config = release_inputs(release_config, version) if release_config is not None else None
    if config and refresh_web:
        raise ValueError("Formal release packaging requires committed Web assets")
    node = shutil.which("node")
    if not node:
        raise ValueError("Node is required to build the Web bundle")
    with exclusive_local_build(cache):
        if config:
            status = subprocess.check_output(["git", "status", "--porcelain=v1", "--untracked-files=all"], cwd=REPO)
            if status:
                raise ValueError("Release packaging requires a clean checkout")
        subprocess.run([sys.executable, "tools/build_resources.py", "check"], cwd=REPO, check=True)
        prepare_frontend(node)
        commit = subprocess.check_output(["git", "rev-parse", "--short=12", "HEAD"], cwd=REPO, text=True).strip()
        attempt = "windows-" + commit + "-" + uuid.uuid4().hex[:12]
        output = REPO / "target/product-bundles" / (attempt + "-pipeline")
        print(f"Package attempt: {output}", flush=True)
        with tempfile.TemporaryDirectory(dir=cache, prefix="compile-") as temporary:
            toolchain = prepare_toolchain(cache, Path(temporary) / "inno")
            args = [node, "tools/release-pipeline.mjs", "--profile", "release" if config else "fast", "--release-id", attempt,
                    "--target", "windows-x86_64", "--toolchain", str(toolchain), "--output-root", str(output)]
            if refresh_web:
                args.append("--refresh-web")
            if config:
                args.extend(["--version", version])
                for field, value in config.items():
                    args.extend(["--" + field.replace("_", "-"), value])
            # CalledProcessError includes the entire command, including key paths.
            if subprocess.run(args, cwd=REPO).returncode:
                raise ValueError(f"Pipeline failed; inspect the attempt at {output}")
        receipt_path = output / "pipeline-receipt.json"
        receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
        installer = verified_signed_installer(output, receipt, config) if config else verified_installer(output)
        print(f"Source {receipt['source_commit']} (dirty before={receipt['dirty_before']}, after={receipt['dirty_after']})")
        print(f"{'Signed' if config else 'Unsigned'} installer: {installer}")
        print(f"Pipeline receipt: {receipt_path}")
        return receipt_path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--prepare-toolchain", type=Path, metavar="NEW_DIR",
                        help="extract the verified compiler into a new directory and print its descriptor")
    mode.add_argument("--release-config", type=Path, metavar="FILE", help="load external signing profile")
    parser.add_argument("--version", help="explicit version for release packaging")
    parser.add_argument("--refresh-web", action="store_true",
                        help="regenerate committed Web assets before a fast candidate")
    parser.add_argument("--result-file", type=Path, help="write this build's verified pipeline receipt path to a new JSON file")
    args = parser.parse_args()
    if os.name != "nt":
        parser.error("The Windows package requires a native Windows host")
    if bool(args.release_config) != bool(args.version):
        parser.error("--release-config and --version must be supplied together")
    cache = REPO / "target/packaging-cache"
    if args.prepare_toolchain:
        if args.result_file:
            parser.error("--result-file requires a package build")
        print(prepare_toolchain(cache, args.prepare_toolchain.resolve()))
    else:
        if args.result_file and args.result_file.exists():
            raise ValueError("Package result file already exists")
        receipt = package_windows(cache, args.release_config, args.version, args.refresh_web)
        if args.result_file:
            args.result_file.parent.mkdir(parents=True, exist_ok=True)
            with args.result_file.open("x", encoding="utf-8") as output:
                json.dump({"schema_version": 1, "pipeline_receipt": receipt.relative_to(REPO).as_posix()}, output)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(f"Windows packaging failed: {error}")
