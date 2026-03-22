#!/bin/sh
# 本地运行单元测试；需安装 Node 18+。CI 中由 GitHub Actions 执行 npm test。
set -e
cd "$(dirname "$0")"
if command -v node >/dev/null 2>&1; then
  exec node --test tests/
fi
echo "未找到 node，跳过测试。请安装 Node.js 后执行: cd dashboard && npm test" >&2
exit 0
