#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

if [[ $# != 2 ]]; then
  printf 'Usage: %s <built-extension-directory> <new-evidence-directory>\n' "$0" >&2
  exit 2
fi

base_ref=daedlo-universal:d1-alpha7-arm64-7f8d44008fbc
base_id=sha256:7f8d44008fbcaa8c0d60322579d442188ff4ad71cba8998f366dbc60b5dcd9be
expected_source_tree=95e2806c40f873a9fb2fe5763a8f00361339145c
expected_runtime=2edb1287545c274b54fd4eeb6d4900f401c6103c126da84f7f86e6888647d362
platform=linux/arm64
label_key=org.stoplight.qa.d4

qa_dir=$(cd -- "$(dirname -- "$0")" && pwd -P)
extension_dir=$(cd -- "$1" && pwd -P) || fail "Could not open the built extension directory."
evidence_parent=$(cd -- "$(dirname -- "$2")" && pwd -P) || fail "The evidence parent directory must exist."
evidence_dir="$evidence_parent/$(basename -- "$2")"
[[ ! -e "$evidence_dir" && ! -L "$evidence_dir" ]] || fail "The evidence directory already exists."
[[ -f "$extension_dir/manifest.json" && -f "$extension_dir/assets/background.js" ]] ||
  fail "The extension directory must contain manifest.json and assets/background.js."
[[ "$extension_dir" != *,* ]] || fail "The extension directory path cannot contain a comma."

runtime_hash() {
  python3 - "$extension_dir" <<'PY'
import hashlib
import sys
from pathlib import Path

root = Path(sys.argv[1])
files = [root / "manifest.json", root / "sidepanel.html"]
files.extend(p for p in (root / "assets").rglob("*") if p.is_file() and p.suffix != ".map")
fingerprint = hashlib.sha256()
for path in sorted(files):
    fingerprint.update(path.relative_to(root).as_posix().encode() + b"\0")
    fingerprint.update(hashlib.sha256(path.read_bytes()).digest())
print(fingerprint.hexdigest())
PY
}

runtime=$(runtime_hash)
[[ "$runtime" == "$expected_runtime" ]] ||
  fail "The extension manifest, panel or runtime assets do not match the verified M2 build."

context=$(docker context show)
endpoint=$(docker context inspect "$context" --format '{{(index .Endpoints "docker").Host}}')
[[ "$endpoint" == unix://* ]] || fail "Select a local Unix-socket Docker context."
docker_cmd=(docker --context "$context")
engine_platform=$("${docker_cmd[@]}" version --format '{{.Server.Os}}/{{.Server.Arch}}')
[[ "$engine_platform" == "$platform" ]] || fail "The Docker engine must run on Linux ARM64."
base_details=$("${docker_cmd[@]}" image inspect --format '{{.Id}} {{.Os}}/{{.Architecture}}' "$base_ref")
[[ "$base_details" == "$base_id $platform" ]] ||
  fail "The locally cached Daedlo image does not match the expected ID and platform."

umask 077
scratch=$(mktemp -d "${TMPDIR:-/tmp}/stoplight-d4.XXXXXXXX")
ownership=$(basename -- "$scratch")
qa_image=
run_exit=null
evidence_created=false

finish() {
  local status=$? containers_removed=true images_removed=true
  local resources id actual_label pass
  trap - EXIT HUP INT TERM
  set +e

  if resources=$("${docker_cmd[@]}" container ls -a --quiet --no-trunc --filter "label=$label_key=$ownership"); then
    for id in $resources; do
      actual_label=$("${docker_cmd[@]}" container inspect --format "{{index .Config.Labels \"$label_key\"}}" "$id")
      if [[ "$actual_label" == "$ownership" ]]; then
        "${docker_cmd[@]}" container rm -f "$id" >/dev/null
      fi
    done
  fi
  if ! resources=$("${docker_cmd[@]}" container ls -a --quiet --no-trunc --filter "label=$label_key=$ownership") ||
    [[ -n "$resources" ]]; then
    containers_removed=false
  fi

  # The legacy builder can retain a labeled parent. Try again if its child had to be removed first.
  for pass in 1 2; do
    if resources=$("${docker_cmd[@]}" image ls --all --quiet --no-trunc --filter "label=$label_key=$ownership"); then
      for id in $resources; do
        actual_label=$("${docker_cmd[@]}" image inspect --format "{{index .Config.Labels \"$label_key\"}}" "$id")
        if [[ "$actual_label" == "$ownership" ]]; then
          "${docker_cmd[@]}" image rm --no-prune "$id" >/dev/null 2>&1
        fi
      done
    fi
  done
  if ! resources=$("${docker_cmd[@]}" image ls --all --quiet --no-trunc --filter "label=$label_key=$ownership") ||
    [[ -n "$resources" ]]; then
    images_removed=false
  fi

  if [[ "$containers_removed" != true || "$images_removed" != true ]]; then
    printf 'Could not confirm Docker cleanup for %s.\n' "$ownership" >&2
    (( status != 0 )) || status=1
  fi
  if [[ "$evidence_created" == true ]]; then
    printf '{\n  "expectedExtensionSourceTree": "%s",\n  "runtimeSha256": "%s",\n  "enginePlatform": "%s",\n  "baseImageId": "%s",\n  "qaImageId": "%s",\n  "containerExitCode": %s,\n  "ownedContainersRemoved": %s,\n  "ownedImagesRemoved": %s\n}\n' \
      "$expected_source_tree" "$runtime" "$engine_platform" "$base_id" "$qa_image" "$run_exit" "$containers_removed" "$images_removed" \
      > "$evidence_dir/stoplight-run.json" || status=1
  fi
  rm -rf -- "$scratch" || status=1
  exit "$status"
}

trap finish EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir -- "$evidence_dir"
evidence_created=true
mkdir -- "$scratch/build" "$scratch/evidence"
# The mount is inside a private host directory. Allow the image's non-root node user to write there.
chmod 0777 "$scratch/evidence"
cp -- "$qa_dir/Dockerfile" "$qa_dir/browser.mjs" "$qa_dir/fixture.mjs" "$scratch/build/"
[[ "$scratch" != *,* ]] || fail "The temporary directory path cannot contain a comma."

# The legacy builder uses the local image store and does not resolve a Dockerfile frontend image.
DOCKER_BUILDKIT=0 "${docker_cmd[@]}" build --network=none --pull=false --force-rm \
  --build-arg "QA_BASE_IMAGE=$base_id" --build-arg "QA_OWNER=$ownership" \
  --iidfile "$scratch/image-id" "$scratch/build"
qa_image=$(cat "$scratch/image-id")
[[ "$qa_image" =~ ^sha256:[0-9a-f]{64}$ ]] || fail "The build did not return a local SHA-256 image ID."
qa_details=$("${docker_cmd[@]}" image inspect --format "{{.Id}} {{.Os}}/{{.Architecture}} {{index .Config.Labels \"$label_key\"}}" "$qa_image")
[[ "$qa_details" == "$qa_image $platform $ownership" ]] ||
  fail "The QA image does not match the expected local platform and ownership."

run_exit=0
"${docker_cmd[@]}" run --rm --pull=never --platform "$platform" --name "$ownership" \
  --label "$label_key=$ownership" --network none --read-only --init --user node \
  --cap-drop ALL --security-opt no-new-privileges --shm-size 256m \
  --tmpfs /tmp:rw,nosuid,nodev,size=512m,mode=1777 \
  --env TMPDIR=/tmp --env HOME=/tmp --env XDG_CONFIG_HOME=/tmp/config --env XDG_CACHE_HOME=/tmp/cache \
  --mount "type=bind,src=$extension_dir,dst=/extension,readonly" \
  --mount "type=bind,src=$scratch/evidence,dst=/evidence" \
  "$qa_image" || run_exit=$?

[[ "$(runtime_hash)" == "$runtime" ]] || fail "The extension runtime changed during the QA run."
browser_receipt="$scratch/evidence/stoplight-browser.json"
if [[ -f "$browser_receipt" && ! -L "$browser_receipt" ]]; then
  cat "$browser_receipt" > "$evidence_dir/stoplight-browser.json"
elif (( run_exit == 0 )); then
  fail "The browser run did not produce its expected evidence file."
fi
exit "$run_exit"
