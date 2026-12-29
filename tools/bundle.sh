#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
export COPYFILE_DISABLE=1
mkdir -p build
for arch in arm64 x86_64; do
  xcrun swiftc -swift-version 5 -O -parse-as-library -target "$arch-apple-macos14.0" mac/Voice.swift -o "build/Voice-$arch"
done
lipo -create build/Voice-arm64 build/Voice-x86_64 -output build/VoiceTranscriber
node tools/bundle.ts
bash tools/sign.sh
