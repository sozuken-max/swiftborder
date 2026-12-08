#!/usr/bin/env bash
# Put the unlisted backend data page into hosting/<slug>/ before `firebase deploy`.
#
# The repo is public, so the page's address must never be committed. The slug (32 random hex
# characters) lives only in .backend-page-slug at the repo root, and hosting/<slug>/ is gitignored.
# Firebase deploys local files, not git, so the page goes live with the next `firebase deploy`.
#
# Whoever deploys Hosting must run this first, with the same slug: a deploy without the folder
# removes the page (it fails closed; nothing leaks). Share the slug privately, then:
#   BACKEND_PAGE_SLUG=<slug> bash scripts/stage_backend_page.sh
# The page also needs the forecast-api password (services/forecastapi/README.md).
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
slug_file="$root/.backend-page-slug"
src="$root/hosting_private/backend/index.html"

if [ -n "${BACKEND_PAGE_SLUG:-}" ]; then
  slug="$BACKEND_PAGE_SLUG"
elif [ -s "$slug_file" ]; then
  slug="$(tr -d '[:space:]' < "$slug_file")"
else
  slug="$(openssl rand -hex 16)"
fi
if ! [[ "$slug" =~ ^[0-9a-f]{32}$ ]]; then
  echo "slug must be 32 lowercase hex characters" >&2
  exit 1
fi
( umask 077 && printf '%s\n' "$slug" > "$slug_file" )

# Remove any earlier staged copy under another name, so an old address stops working on deploy.
for dir in "$root"/hosting/*/; do
  name="$(basename "$dir")"
  if [[ "$name" =~ ^[0-9a-f]{32}$ ]] && [ "$name" != "$slug" ]; then rm -rf "$dir"; fi
done

dest="$root/hosting/$slug"
mkdir -p "$dest"
cp "$src" "$dest/index.html"

if ! git -C "$root" check-ignore -q "hosting/$slug/index.html"; then
  rm -rf "$dest"
  echo "refusing: hosting/$slug/ is not gitignored, so the address could be committed" >&2
  exit 1
fi

project="$(sed -n 's/.*"default": *"\([^"]*\)".*/\1/p' "$root/.firebaserc")"
echo "Staged. After 'firebase deploy --only hosting' the page is at:"
echo "  https://${project}.web.app/${slug}/"
