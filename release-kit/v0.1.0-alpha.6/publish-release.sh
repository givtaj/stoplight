#!/bin/bash
# Publishes the Stoplight v0.1.0-alpha.6 prerelease on GitHub from this folder.
#
# It checks the package against the verified checksum, creates the annotated tag
# v0.1.0-alpha.6 on the release commit, pushes that tag, and creates the prerelease
# with the four release files and release-notes.md as its text.
#
# Needs git and the GitHub CLI (gh), signed in with write access to givtaj/stoplight.
# Run it from anywhere:  bash publish-release.sh
# Rehearse without publishing anything:  DRY_RUN=1 bash publish-release.sh
set -euo pipefail
cd "$(dirname "$0")"

REPO="givtaj/stoplight"
TAG="v0.1.0-alpha.6"
TITLE="Stoplight v0.1.0-alpha.6"
COMMIT="95c90b5875f1cf39fac01cf2b083910c3235180e"
ZIP="stoplight-v0.1.0-alpha.6.zip"
ZIP_SHA256="f39d3e89f00dc0cb7a1799861ff1290e45b7346ffc3091c20f6ff069fdaf6c6c"
ASSETS=("$ZIP" SHA256SUMS build-receipt.json package-receipt.json)
DRY_RUN="${DRY_RUN:-0}"

say() { printf '%s\n' "$*"; }
fail() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }

# 1. The files in this folder must be the verified ones.
for file in "${ASSETS[@]}" release-notes.md; do
  [ -f "$file" ] || fail "$file is missing from $(pwd)."
done
shasum -a 256 -c SHA256SUMS >/dev/null || fail "SHA256SUMS does not match the ZIP."
actual="$(shasum -a 256 "$ZIP" | cut -d' ' -f1)"
[ "$actual" = "$ZIP_SHA256" ] || fail "The ZIP is not the verified package (SHA-256 $actual)."
say "Package verified: $ZIP_SHA256"

# 2. Nothing may be published under this tag yet.
if [ "$DRY_RUN" != "1" ] && gh release view "$TAG" --repo "$REPO" >/dev/null 2>&1; then
  fail "A release for $TAG already exists on $REPO."
fi

# 3. Annotated tag on the release commit, made in a temporary clone.
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
git clone --quiet --no-checkout "https://github.com/$REPO.git" "$work/repo"
git -C "$work/repo" cat-file -e "$COMMIT^{commit}" || fail "Commit $COMMIT is not in $REPO."
git -C "$work/repo" merge-base --is-ancestor "$COMMIT" origin/master || fail "Commit $COMMIT is not on master."
if git -C "$work/repo" rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
  existing="$(git -C "$work/repo" rev-parse "$TAG^{commit}")"
  [ "$existing" = "$COMMIT" ] || fail "Tag $TAG already exists on another commit ($existing)."
  say "Tag $TAG is already on GitHub at the release commit."
else
  # Tag with the same public tagger identity as the v0.1.0-alpha.4 tag, so no private address is published.
  tagger="$(git -C "$work/repo" cat-file tag v0.1.0-alpha.4 | sed -n 's/^tagger \(.*\) <\(.*\)> [0-9][0-9]* [+-][0-9][0-9]*$/\1|\2/p')"
  tagger_name="${tagger%%|*}"
  tagger_email="${tagger#*|}"
  [ -n "$tagger_name" ] && [ -n "$tagger_email" ] && [ "$tagger_name" != "$tagger" ] || fail "Could not read the tagger of v0.1.0-alpha.4."
  case "$tagger_email" in *noreply*) ;; *) fail "The earlier tagger address is not a noreply address." ;; esac
  git -C "$work/repo" -c user.name="$tagger_name" -c user.email="$tagger_email" tag -a "$TAG" "$COMMIT" -m "$TITLE"
  say "Created tag $TAG on $COMMIT as $tagger_name."
  if [ "$DRY_RUN" = "1" ]; then
    git -C "$work/repo" cat-file tag "$TAG" | sed -e 's/<.*>/<address hidden>/'
  else
    git -C "$work/repo" push --quiet origin "refs/tags/$TAG"
    say "Pushed tag $TAG."
  fi
fi

if [ "$DRY_RUN" = "1" ]; then
  say "Dry run: nothing was pushed or published."
  exit 0
fi

# 4. The prerelease, with the four files.
gh release create "$TAG" --repo "$REPO" --verify-tag --prerelease \
  --title "$TITLE" --notes-file release-notes.md "${ASSETS[@]}"
gh release view "$TAG" --repo "$REPO" --json url,isPrerelease,isDraft,tagName,assets \
  --jq '{url, isPrerelease, isDraft, tagName, assets: [.assets[].name]}'
