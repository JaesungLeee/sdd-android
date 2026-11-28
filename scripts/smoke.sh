#!/bin/sh
# 스모크 테스트: 패키지를 빈 디렉터리에 설치해 사용자처럼 실행한다.
# 번들의 banner나 define 주입이 깨진 것은 단위 테스트가 아니라 여기서 드러난다.
# 사용: scripts/smoke.sh <sdd-android-X.Y.Z.tgz>
set -eu

tarball=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
version=$(node -p "require('./package.json').version")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

cd "$work"
npm init -y >/dev/null
npm install --no-audit --no-fund --silent "$tarball"
bin="$work/node_modules/.bin/sdd-android"

actual=$("$bin" --version)
if [ "$actual" != "$version" ]; then
  echo "설치한 패키지의 버전이 $actual이다. $version이어야 한다." >&2
  exit 1
fi

mkdir repo
cd repo
git init -q
"$bin" init --yes
"$bin" check

# 기획서 가져오기: 설치할 때 받고, 같은 체인의 다음 버전으로 갱신한다.
# 받기와 해시 기록은 저장소에 설치된 번들이 하므로 번들이 깨지면 여기서 드러난다.
# 사용: proposal <version> <updated> <role> [<추가 개정 기록 줄>]
proposal() {
  # 형식 문자열이 -로 시작하면 printf가 옵션으로 읽으므로 첫 구분선은 인자로 준다.
  printf '%s\nversion: %s\nstatus: created\ncreated: 2026-10-01\nupdated: %s\nrevisions:\n  - version: 1.0.0\n    date: 2026-10-01\n%s---\n# 기획서: 스모크\n\n# 3. 기능 명세\n\n## 예약\n\n### [SCR-001] 예약하기\n\n- **역할**: %s\n' --- "$1" "$2" "${4:-}" "$3"
}
proposal 1.0.0 2026-10-01 "예약을 만든다." > "$work/proposal-1.0.0.md"
proposal 1.1.0 2026-10-02 "예약을 만들고 취소한다." "  - version: 1.1.0
    date: 2026-10-02
    items: { SCR-001: minor }
" > "$work/proposal-1.1.0.md"

mkdir ../imported
cd ../imported
git init -q
"$bin" init --yes --proposal "$work/proposal-1.0.0.md"
if ! cmp -s "$work/proposal-1.0.0.md" docs/project-proposal.md; then
  echo "init --proposal이 기획서를 받은 그대로 저장하지 않았다." >&2
  exit 1
fi
"$bin" doc import proposal "$work/proposal-1.1.0.md"
"$bin" check
if ! "$bin" status | grep -qx "proposal: created 1.1.0"; then
  echo "가져온 기획서의 상태가 proposal: created 1.1.0이 아니다." >&2
  "$bin" status >&2
  exit 1
fi
echo "스모크 테스트 통과: $version"
