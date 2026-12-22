#!/usr/bin/env bash
set -euo pipefail

UUID="seasonal-overlay@ianinit"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET_DIR="${HOME}/.local/share/cinnamon/extensions"
LINK_PATH="${TARGET_DIR}/${UUID}"

mkdir -p "${TARGET_DIR}"

if [[ -L "${LINK_PATH}" ]]; then
    ln -sfn "${SCRIPT_DIR}" "${LINK_PATH}"
    echo "Updated symlink: ${LINK_PATH} -> ${SCRIPT_DIR}"
elif [[ -e "${LINK_PATH}" ]]; then
    echo "ERROR: ${LINK_PATH} exists and is not a symlink. Move or remove it manually before running install.sh." >&2
    exit 1
else
    ln -s "${SCRIPT_DIR}" "${LINK_PATH}"
    echo "Created symlink: ${LINK_PATH} -> ${SCRIPT_DIR}"
fi

cat <<'EOF'

Installation complete! Next steps:
  1. Reload Cinnamon (safe restart on X11):
       pkill -HUP cinnamon
     (Or press Alt+F2, type 'r', and press Enter.)

  2. Enable "Seasonal Desktop Overlay" in:
       System Settings -> Extensions

  3. Check logs / debug output:
       tail -n 50 ~/.xsession-errors | grep -i seasonal-overlay
     Or open Melange (Looking Glass) via Alt+F2 -> lg -> Log tab.
EOF
