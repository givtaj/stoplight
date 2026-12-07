#!/bin/sh
# Recreate the M2 unpacked extension using the published alpha.5 WASM and local npm cache.
set -eu

if [ "$#" -ne 2 ]; then
    echo "Usage: $0 ALPHA5_ZIP NEW_EXTENSION_DIR" >&2
    exit 2
fi

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
archive=$1
parent=$(cd "$(dirname "$2")" && pwd -P)
output="$parent/$(basename "$2")"
if [ -e "$output" ] || [ -L "$output" ]; then
    echo "Output path already exists: $output" >&2
    exit 1
fi

scratch=$(mktemp -d "$parent/.stoplight-m2.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 1' HUP INT TERM

# M2 uses the reviewed recovery source with the preceding alpha.5 manifest.
commit=aa34151e3190a056d51d3d759fadc5524766fa59
manifest_commit=d3bea2469705e2643cf39097bcb3130841ebadd0
git -C "$repo" archive --format=tar --output="$scratch/source.tar" "$commit" extension
tar -xf "$scratch/source.tar" -C "$scratch"
git -C "$repo" show "$manifest_commit:extension/public/manifest.json" > "$scratch/extension/public/manifest.json"

python3 - "$archive" "$scratch/extension" <<'PY'
import hashlib
import io
import json
import sys
import zipfile
from pathlib import Path

archive = Path(sys.argv[1]).read_bytes()
expected = "860b6b2187f8f10ee1880500997d7f9b64379f34a2943b17c64048bc090bf821"
if hashlib.sha256(archive).hexdigest() != expected:
    sys.exit("SHA-256 mismatch for the alpha.5 upload ZIP")

generated = Path(sys.argv[2]) / "src/generated/stoplight_wasm"
generated.mkdir(parents=True)
with zipfile.ZipFile(io.BytesIO(archive)) as package:
    source_map = json.loads(package.read("assets/example-B4YtrGsE.js.map"))
    index = source_map["sources"].index("../../src/generated/stoplight_wasm/stoplight_wasm.js")
    (generated / "stoplight_wasm.js").write_bytes(source_map["sourcesContent"][index].encode())
    (generated / "stoplight_wasm_bg.wasm").write_bytes(package.read("assets/stoplight_wasm_bg-uxD4rpDy.wasm"))
PY

(
    cd "$scratch/extension"
    npm ci --offline --no-audit --no-fund --ignore-scripts --include=dev --include=optional
    ./node_modules/.bin/vite build
)

python3 - "$scratch/extension/dist" "$output" <<'PY'
import hashlib
import sys
from pathlib import Path

dist, output = map(Path, sys.argv[1:])
digest = hashlib.sha256((dist / "assets/background.js").read_bytes()).hexdigest()
if digest != "aa652e887248666a042f382bd06ef02844f2eb2136de1d2946a1669bc14756ad":
    sys.exit(f"M2 worker SHA-256 mismatch: {digest}")

# Reserve the destination, then publish the verified tree in one rename on the same filesystem.
output.mkdir()
try:
    dist.rename(output)
except OSError:
    output.rmdir()
    raise
print(f"M2 extension: {output}\nBackground worker SHA-256: {digest}")
PY
