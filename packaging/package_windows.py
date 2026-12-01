"""Build a Windows fast candidate, or prepare the same pinned compiler for CI."""
import argparse
from contextlib import contextmanager
import errno
import hashlib
import json
import os
from pathlib import Path
import shutil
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


def package_windows(cache):
    node = shutil.which("node")
    if not node:
        raise ValueError("Node is required to build the Web bundle")
    with exclusive_local_build(cache):
        subprocess.run([sys.executable, "tools/build_resources.py", "check"], cwd=REPO, check=True)
        prepare_frontend(node)
        commit = subprocess.check_output(["git", "rev-parse", "--short=12", "HEAD"], cwd=REPO, text=True).strip()
        attempt = "windows-" + commit + "-" + uuid.uuid4().hex[:12]
        output = REPO / "target/product-bundles" / (attempt + "-pipeline")
        print(f"Package attempt: {output}", flush=True)
        with tempfile.TemporaryDirectory(dir=cache, prefix="compile-") as temporary:
            toolchain = prepare_toolchain(cache, Path(temporary) / "inno")
            subprocess.run([node, "tools/release-pipeline.mjs", "--profile", "fast", "--release-id", attempt,
                            "--target", "windows-x86_64", "--toolchain", str(toolchain),
                            "--output-root", str(output)], cwd=REPO, check=True)
        receipt_path = output / "pipeline-receipt.json"
        receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
        installer = verified_installer(output)
        print(f"Source {receipt['source_commit']} (dirty before={receipt['dirty_before']}, after={receipt['dirty_after']})")
        print(f"Unsigned installer: {installer}")
        print(f"Pipeline receipt: {receipt_path}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prepare-toolchain", type=Path, metavar="NEW_DIR",
                        help="extract the verified compiler into a new directory and print its descriptor")
    args = parser.parse_args()
    if os.name != "nt":
        parser.error("The Windows package requires a native Windows host")
    cache = REPO / "target/packaging-cache"
    if args.prepare_toolchain:
        print(prepare_toolchain(cache, args.prepare_toolchain.resolve()))
    else:
        package_windows(cache)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(f"Windows packaging failed: {error}")
