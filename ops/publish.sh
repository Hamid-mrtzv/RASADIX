#!/bin/sh
# Builds both images from the current commit, pushes them, and prints the Dokploy template as
# one line for "Import". Sign in with docker login first. The registry decides who can read them.
#   sh ops/publish.sh ghcr.io/<you>/rasadix 13.0
# PLATFORM is that of the server: linux/amd64 unless set, or linux/arm64.
set -eu
cd "$(dirname "$0")/.."
name=${1:-} version=${2:-}
stop() { echo "$1" >&2; exit 1; }
case $name$version in
  *[!a-z0-9.:/_-]*) stop 'Only small letters, digits and . : / _ - may be in the name and the version' ;;
esac
echo "$name" | grep -Eqx '[a-z0-9.-]+(:[0-9]+)?(/[a-z0-9._-]+)+' ||
  stop 'usage: sh ops/publish.sh <registry>/<you>/rasadix <version>'
# "latest" says nothing about what runs, or what to go back to.
echo "$version" | grep -Eqx '[0-9]+(\.[0-9]+)*' || stop 'The version must look like 13 or 13.1'
commit=$(git rev-parse HEAD)
changes=$(git status --porcelain)
[ -z "$changes" ] || stop "Commit first: a version has to belong to a commit
$changes"
# The app is pushed last, so a version without it was left halfway and may be repeated.
if answer=$(docker buildx imagetools inspect "$name-app:$version" 2>&1); then
  stop "$name-app:$version exists. Choose another version"
fi
case $answer in
  *"not found"*) ;;
  *) stop "The registry cannot be asked: $answer" ;;
esac
template=$(NAME=$name VERSION=$version node -e '
  const read = (name) => fs.readFileSync(`ops/dokploy/${name}`, "utf8");
  const config = read("template.toml")
    .replace(/RASADIX_IMAGE=[^"]*/, `RASADIX_IMAGE=${process.env.NAME}`)
    .replace(/RASADIX_VERSION=[^"]*/, `RASADIX_VERSION=${process.env.VERSION}`);
  console.log(btoa(JSON.stringify({ compose: read("docker-compose.yml"), config })))')
for target in migrate app; do
  docker build --platform "${PLATFORM:-linux/amd64}" --target "$target" \
    --label "org.opencontainers.image.revision=$commit" \
    -t "$name-$target:$version" --push . >&2
done
echo "$template"
