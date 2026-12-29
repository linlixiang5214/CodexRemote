#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
export COPYFILE_DISABLE=1
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
npm test
node tools/preview-test.ts
bash tools/bundle.sh
APP="build/package/Codex Remote 2-darwin-universal/Codex Remote 2.app"
node tools/desktop-test.ts "$APP/Contents/MacOS/Codex Remote 2"
bash tools/release.sh
