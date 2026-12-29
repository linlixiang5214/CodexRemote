#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
app="build/package/Codex Remote 2-darwin-universal/Codex Remote 2.app"
res="$app/Contents/Resources"
cp build/VoiceTranscriber "$res/"
if [[ -f docs/guide.html ]]; then cp docs/guide.html "$res/"; fi
codesign --force --sign - "$res/VoiceTranscriber"
codesign --force --deep --sign - --timestamp=none "$app"
codesign --verify --deep --strict --verbose=1 "$app"
lipo -archs "$app/Contents/MacOS/Codex Remote 2"
