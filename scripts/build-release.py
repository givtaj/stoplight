#!/usr/bin/env python3
"""Build and check a Stoplight release candidate from a clean clone of one commit.

The release files appear in outputs/v<version_name>/ only when every check passed.
Nothing is tagged, uploaded or published.
"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
TOOLS = {"rustc": "1.99.1", "wasm-pack": "0.15.0", "node": "22.20.0", "npm": "10.9.3"}
# rustc writes the paths of source files into the WASM. These settings give this computer's
# folders fixed names, so the bytes don't depend on them. The last setting that matches wins.
# The names are those in the published v0.1.0-alpha.7: another name gives another checksum.
PATH_SETTINGS = [
    "--remap-path-prefix=$HOME=/builder",
    "--remap-path-prefix=$CARGO_HOME/registry=/cargo",
    "--remap-path-prefix=$SYSROOT=/rust/toolchains/stable-aarch64-apple-darwin",
    "--remap-path-prefix=$CLONE=/src",
]
BUILD = [
    "cargo fmt --all --check",
    "cargo test --workspace --locked",
    "npm ci",
    "npm run typecheck",
    "npm test",
    "npm run build",
]
BROWSER_INSTALL = "npx playwright install --no-shell chromium"
BROWSER_TESTS = "npm run test:e2e"


def stop(message):
    sys.exit(f"Stopped: {message}")


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def git(*args):
    result = subprocess.run(["git", *args], cwd=ROOT, stdout=subprocess.PIPE, text=True)
    return result.stdout.strip() if result.returncode == 0 else None


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("commit", help="the tag or commit to build")
    name = parser.parse_args().commit
    sys.stdout.reconfigure(line_buffering=True)  # keeps our lines in order with the tools' output

    commit = git("rev-parse", "--verify", "--quiet", f"{name}^{{commit}}")
    if not commit:
        stop(f"there is no tag or commit {name} here.")
    tag = "v" + json.loads(git("show", f"{commit}:extension/public/manifest.json"))["version_name"]
    tagged = git("rev-parse", "--verify", "--quiet", f"refs/tags/{tag}^{{commit}}")
    if tagged and tagged != commit:
        stop(f"{tag} is already the tag of commit {tagged}. Raise the version in the manifest first.")
    release = ROOT / "outputs" / tag
    if release.exists():
        stop(f"outputs/{tag} exists already, and a result is never overwritten.")

    with tempfile.TemporaryDirectory(prefix="stoplight-release-") as folder:
        clone = Path(folder).resolve() / "clone"
        subprocess.run(["git", "clone", "--quiet", "--no-checkout", ROOT, clone], check=True)
        subprocess.run(["git", "checkout", "--quiet", "--detach", commit], cwd=clone, check=True)
        extension = clone / "extension"

        # Ask in the folder of the build: rustup can pick another Rust for another folder.
        for tool, needed in TOOLS.items():
            if not shutil.which(tool):
                stop(f"{tool} is not installed, and this build needs {needed}.")
            output = subprocess.check_output([tool, "--version"], cwd=extension, text=True)
            found = re.search(r"\d\S*", output).group()
            if found != needed:
                stop(f"{tool} is {found}, and this build needs {needed}.")
        # Rust without its source, or another wasm-opt, can give another WASM and no warning.
        sysroot = subprocess.check_output(["rustc", "--print", "sysroot"], cwd=extension, text=True).strip()
        if not Path(sysroot, "lib/rustlib/src/rust/library").is_dir():
            stop("Rust's own source is missing. Install it with `rustup component add rust-src`.")
        if shutil.which("wasm-opt"):
            stop("wasm-pack would use the wasm-opt on your PATH, not its own. Take it off the PATH.")

        dist, result, unpacked = extension / "dist", clone.parent / "result", clone.parent / "unpacked"
        home = str(Path.home())
        cargo_home = os.environ.get("CARGO_HOME") or f"{home}/.cargo"
        flags = [setting.replace("$HOME", home).replace("$CARGO_HOME", cargo_home).replace("$SYSROOT", sysroot)
                 .replace("$CLONE", str(clone)) for setting in PATH_SETTINGS]
        env = {
            **os.environ,
            # These two win over RUSTFLAGS, and over any flags or target folder in Cargo's own settings.
            "CARGO_ENCODED_RUSTFLAGS": "\x1f".join(flags),
            "CARGO_TARGET_DIR": str(clone / "target"),
            "STOPLIGHT_EXTENSION_PATH": str(unpacked),  # what the browser tests load
            "PLAYWRIGHT_SKIP_BROWSER_GC": "1",  # or its install deletes browsers of other projects
        }

        def run(command):
            print(f"\n$ {command}")
            # Cargo finds the workspace from extension/ too.
            if subprocess.run(command.split(), cwd=extension, env=env).returncode:
                stop(f"`{command}` failed. There is no release.")

        print(f"Building {tag} from commit {commit}")
        for command in BUILD:
            run(command)

        files = {path.relative_to(dist).as_posix(): path for path in sorted(dist.rglob("*")) if path.is_file()}
        for file, path in files.items():
            if any(private.encode() in path.read_bytes() for private in (home, cargo_home, sysroot, clone.parent.name)):
                stop(f"the built file {file} contains a path of this computer. There is no release.")

        # The browser tests can end differently in another browser, so the receipt names the one they use.
        executable = os.environ.get("CHROME_EXECUTABLE_PATH")
        if not executable:
            run(BROWSER_INSTALL)
            find = "require('@playwright/test').chromium.executablePath()"
            executable = subprocess.check_output(["node", "-p", find], cwd=extension, text=True).strip()
        browser = subprocess.check_output([executable, "--version"], cwd=extension, text=True).strip()

        result.mkdir()
        receipt = result / "build-receipt.json"
        receipt.write_text(json.dumps({
            "source_commit": commit,
            "source_tree": git("rev-parse", f"{commit}^{{tree}}"),
            "lockfiles": {file: digest(clone / file) for file in ("Cargo.lock", "extension/package-lock.json")},
            "dist_files": {file: digest(path) for file, path in files.items()},
            "tools": {**TOOLS, "browser": browser},
            "platform": f"{platform.system()} {platform.machine()}",
            "path_settings": PATH_SETTINGS,
            "checks": [*BUILD, BROWSER_TESTS],  # nobody gets this file unless all of them passed
        }, indent=2) + "\n")
        print("\nPackaging")
        if subprocess.run([sys.executable, clone / "scripts/package-release.py", "--dist", dist,
                           "--build-receipt", receipt, "--output", result]).returncode:
            stop("packaging failed. There is no release.")

        archive = result / f"stoplight-{tag}.zip"
        zipfile.ZipFile(archive).extractall(unpacked)
        run(BROWSER_TESTS)
        shutil.copytree(result, release)

    print(f"""
Built {tag} from commit {commit}. Every check above passed.
The release files are in outputs/{tag}. SHA-256 of the ZIP: {digest(release / archive.name)}
Nothing was tagged, uploaded or published.
Not checked: the ZIP in an everyday Chrome, the Chrome Web Store, and a build on another computer.""")


if __name__ == "__main__":
    main()
