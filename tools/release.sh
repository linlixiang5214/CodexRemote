#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
export COPYFILE_DISABLE=1
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
name='CodexRemote-2.2.0-macOS-Universal'
parent='build/package/Codex Remote 2-darwin-universal'
app="$parent/Codex Remote 2.app"
stage='build/disk'
release='build/release'
codesign --verify --strict --deep "$app"
rm -rf -- "$stage"
mkdir -p "$release" "$stage/接入配置" "$stage/开源许可"
ditto --norsrc "$app" "$stage/Codex Remote 2.app"
ln -s /Applications "$stage/Applications"
cp docs/guide.html "$stage/使用指南.html"
cp docs/permissions.json "$stage/接入配置/飞书-仅个人.json"
cp docs/team-permissions.json "$stage/接入配置/飞书-含团队.json"
cp "$parent/LICENSE" "$stage/开源许可/Electron.txt"
cp "$parent/LICENSES.chromium.html" "$stage/开源许可/"
cp node_modules/lucide-react/LICENSE "$stage/开源许可/Lucide.txt"
node tools/notices.ts > "$stage/开源许可/第三方许可.txt"
if find "$stage" -name '*.sqlite*' -o -name 'auth.json' -o -name 'state.json' -o -name 'settings.json' -o -name '.env' -o -name '*.log' | grep -q .; then
  echo "应用包含运行时数据，停止打包";exit 1
fi
hdiutil create -quiet -ov -volname 'Codex Remote 2' -srcfolder "$stage" -fs HFS+ -format UDZO "$release/$name.dmg"
hdiutil verify -quiet "$release/$name.dmg"
rm -f -- "$release/CodexRemote-2.2.0-Source.zip"
zip -q -X -r "$release/CodexRemote-2.2.0-Source.zip" README.md package.json package-lock.json .gitignore tsconfig*.json ui src tests tools docs mac -x '*/.DS_Store' '*.log' '*/auth.json' '*/.env*' '*.sqlite*' '*/settings.json' '*/state.json'
(cd "$release" && shasum -a 256 "$name.dmg" 'CodexRemote-2.2.0-Source.zip' > SHA256SUMS && shasum -a 256 -c SHA256SUMS)
echo "打包完成 $release"
