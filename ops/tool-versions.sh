# shellcheck shell=bash
# shellcheck disable=SC2034 # read by ops/release-check.sh and the tests, not used here
# Pinned tool versions, so a result does not change under an unnoticed upgrade (F19). The CI downloads exactly these
# (.github/workflows/ci.yml and land.yml, which ops/ci-workflow.test.mjs holds to them) and ops/release-check.sh refuses
# others. Homebrew has no older versions, so when `brew upgrade` moves a tool, move the pin here and in both files together
# (docs/harness/process.md "릴리스 전 확인과 업데이트 잠금"). shellcheck's version is in ops/ops.test.mjs.
gitleaks_version=8.30.1
cargo_deny_version=0.20.2
