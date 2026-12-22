#!/usr/bin/env bash
set -euo pipefail

UUID="seasonal-overlay@ianinit"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VERSION="$(python3 -c "import json; print(json.load(open('${SCRIPT_DIR}/metadata.json'))['version'])")"
DIST_DIR="${SCRIPT_DIR}/dist"
STAGE_DIR="$(mktemp -d)"
ARCHIVE_PATH="${DIST_DIR}/${UUID}-v${VERSION}.zip"

cleanup() {
    rm -rf "${STAGE_DIR}"
}
trap cleanup EXIT

mkdir -p "${DIST_DIR}" "${STAGE_DIR}/${UUID}"

cp "${SCRIPT_DIR}/metadata.json" \
   "${SCRIPT_DIR}/settings-schema.json" \
   "${SCRIPT_DIR}/extension.js" \
   "${SCRIPT_DIR}/windowTracker.js" \
   "${SCRIPT_DIR}/icon.png" \
   "${STAGE_DIR}/${UUID}/"

cp -r "${SCRIPT_DIR}/seasons" "${STAGE_DIR}/${UUID}/"

rm -f "${ARCHIVE_PATH}"
(
    cd "${STAGE_DIR}"
    zip -rq "${ARCHIVE_PATH}" "${UUID}"
)

echo "Packaged ${ARCHIVE_PATH}"
echo "Install with:"
echo "  unzip -o \"${ARCHIVE_PATH}\" -d ~/.local/share/cinnamon/extensions/"
echo "  pkill -HUP cinnamon"
