#!/bin/sh
# 저장소에서 쓰는 cargo.  ./cargo.sh test --workspace
# .build.env가 있으면 먼저 읽는다. 빌드 결과나 툴체인을 다른 디스크에 둘 때 쓰며 Git에는 올리지 않는다.
set -eu
cd "$(dirname "$0")"
if [ -f ./.build.env ]; then . ./.build.env; fi
exec cargo "$@"
