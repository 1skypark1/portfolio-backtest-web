#!/usr/bin/env bash
# Leak check of the pre-push hook (#79, docs/adr/0003-publish-from-a-rewritten-repository.md). Run by .githooks/pre-push
# as `push-leak-check.sh <remote-name-or-url>` with git's pre-push lines on stdin: <local ref> <local sha> <remote ref>
# <remote sha>. For every ref that is pushed, branch or tag, new or existing, it looks at what the push adds:
#   1. gitleaks over the new commits (secrets). Missing, failing or finding something: the push is refused.
#   2. the word list outside the repository, one extended regex per line, `#` starts a comment, case-sensitive
#      (PBL_PUSH_BLOCKLIST, default ~/Documents/pbl-private/push-blocklist.txt). Checked: added lines, file paths, commit
#      messages, author and committer, the message of an annotated tag, and the ref name. A missing list only warns (an
#      outside contributor's clone has none) and gitleaks alone decides. An unreadable list or a broken pattern refuses.
# "New commits" are those reachable from the pushed sha and from no remote-tracking ref of the remote nor the remote's
# current sha, so a branch cut from published history does not re-scan it. A deleted ref has nothing to scan.
# The refusal names the commit and the place (message, author, committer, path, file:line, tag, ref name) and the
# gitleaks rule. It never prints the matched value or the pattern: the point is that nothing leaks twice.
# `git push --no-verify` skips the whole hook; this is a safety net for mistakes, not a boundary.
set -euo pipefail

remote="${1:?usage: push-leak-check.sh <remote>}"
blocklist="${PBL_PUSH_BLOCKLIST:-${HOME:-}/Documents/pbl-private/push-blocklist.txt}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
# A finding is kept twice, in step: the full place, and a safe one that names no path or ref. The full place is printed
# unless it matches the word list itself (a file or branch named after a listed word would print the value).
findings="$tmp/findings"
findings_safe="$tmp/findings-safe"
: > "$findings"
: > "$findings_safe"
add_finding() {
  printf '%s\n' "$1" >> "$findings"
  printf '%s\n' "$2" >> "$findings_safe"
}

refuse() {
  echo "pre-push: $*" >&2
  exit 1
}

# --- the word list -------------------------------------------------------------------------------------------------
patterns=""
if [ -e "$blocklist" ]; then
  [ -f "$blocklist" ] && [ -r "$blocklist" ] || refuse "the word list $blocklist cannot be read; fix it, or move it away to push with gitleaks alone"
  patterns="$tmp/patterns"
  # Drop comments and blank lines. grep exits 1 when nothing is left, which is a list with no entries.
  { tr -d '\r' < "$blocklist" | grep -v -E '^[[:space:]]*(#|$)' > "$patterns"; } || [ $? -eq 1 ] || refuse "the word list $blocklist cannot be read"
  # An invalid pattern is an error here, not a silent pass later.
  rc=0
  printf '' | grep -E -f "$patterns" >/dev/null 2>&1 || rc=$?
  [ "$rc" -le 1 ] || refuse "the word list $blocklist has a pattern git's grep -E cannot compile; fix it before pushing"
else
  echo "pre-push: warning: no word list at $blocklist; checking for secrets with gitleaks only (an owner clone has the list outside the repository)" >&2
fi

command -v gitleaks >/dev/null 2>&1 || refuse "gitleaks is not installed, so the push is not checked (brew install gitleaks)"

# gitleaks prints findings to a template file; the template holds the rule, file, line and commit and never the secret.
cat > "$tmp/template" <<'TEMPLATE'
{{ range . }}{{ .RuleID }} {{ .File }}:{{ .StartLine }} commit {{ .Commit }}
{{ end }}
TEMPLATE

gitleaks_args=(git --no-banner --log-level error --exit-code 99 --report-format template --report-template "$tmp/template")
if [ ! -f .gitleaks.toml ] && [ -f "$here/../.gitleaks.toml" ]; then
  gitleaks_args+=(--config "$here/../.gitleaks.toml") # a worktree cut before the project's rules existed
fi

# Records the place of every text line that matches the list. $tmp/texts, $tmp/locs and $tmp/safe hold one entry per line, in step.
scan_texts() {
  [ -n "$patterns" ] && [ -s "$tmp/texts" ] || return 0
  local rc=0
  LC_ALL="${PBL_PUSH_LOCALE:-en_US.UTF-8}" grep -a -n -E -f "$patterns" "$tmp/texts" 2>/dev/null | cut -d: -f1 > "$tmp/hits" || rc=$?
  # pipefail: grep's status 1 (no match) comes through as 1, an error as 2.
  [ "$rc" -le 1 ] || refuse "the word list check failed; not pushing"
  [ -s "$tmp/hits" ] || return 0
  awk 'FILENAME == ARGV[1] { loc[FNR] = $0; next } FILENAME == ARGV[2] { safe[FNR] = $0; next } !seen[$1]++ { print loc[$1] "\t" safe[$1] }' "$tmp/locs" "$tmp/safe" "$tmp/hits" > "$tmp/pairs"
  while IFS=$'\t' read -r full safe; do add_finding "$full" "$safe"; done < "$tmp/pairs"
}

# git's pre-push lines are read up front: nothing started below may consume them.
refs="$(cat)"

ref_no=0
while read -r _local_ref local_sha remote_ref remote_sha; do
  ref_no=$((ref_no + 1))
  [[ "$local_sha" =~ ^0+$ ]] && continue

  # The commits the push adds, as `<sha> --not <boundary shas>` for both gitleaks and git log.
  exclude=(--remotes="$remote")
  if ! [[ "$remote_sha" =~ ^0+$ ]] && git cat-file -e "$remote_sha^{commit}" 2>/dev/null; then exclude+=("$remote_sha"); fi
  listing="$(git rev-list --boundary "$local_sha" --not "${exclude[@]}" 2>/dev/null)" \
    || refuse "cannot list the commits $remote_ref would add; not pushing"
  range=("$local_sha")
  boundary=()
  new_commits=0
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    if [ "${line:0:1}" = "-" ]; then boundary+=("${line:1}"); else new_commits=$((new_commits + 1)); fi
  done <<< "$listing"
  if [ "${#boundary[@]}" -gt 0 ]; then range+=(--not "${boundary[@]}"); fi

  if [ "$new_commits" -gt 0 ]; then
    rc=0
    : > "$tmp/report"
    gitleaks "${gitleaks_args[@]}" --report-path "$tmp/report" --log-opts "${range[*]}" . > "$tmp/gitleaks.out" 2>&1 || rc=$?
    if [ "$rc" -eq 99 ]; then
      while IFS= read -r line; do
        [ -n "$line" ] || continue
        rule="${line%% *}"; rest="${line#* }"; place="${rest%% commit *}"; sha="${rest##* commit }"
        add_finding "  $remote_ref: gitleaks rule $rule at $place in commit ${sha:0:12}" "  ref #$ref_no: gitleaks rule $rule in commit ${sha:0:12}"
      done < "$tmp/report"
      [ -s "$tmp/report" ] || add_finding "  $remote_ref: gitleaks found a secret" "  ref #$ref_no: gitleaks found a secret"
    elif [ "$rc" -ne 0 ]; then
      refuse "gitleaks failed (exit $rc), so $remote_ref is not checked; not pushing"
    fi
  fi

  [ -n "$patterns" ] || continue
  : > "$tmp/texts"; : > "$tmp/locs"; : > "$tmp/safe"
  printf '%s\n' "$remote_ref" >> "$tmp/texts"
  printf '%s\n' "  $remote_ref: ref name" >> "$tmp/locs"
  printf '%s\n' "  ref #$ref_no: ref name" >> "$tmp/safe"

  if [ "$(git cat-file -t "$local_sha" 2>/dev/null)" = tag ]; then
    tag_text="$(git cat-file -p "$local_sha")"
    while IFS= read -r line; do
      printf '%s\n' "$line" >> "$tmp/texts"
      printf '%s\n' "  $remote_ref: annotated tag message or tagger" >> "$tmp/locs"
      printf '%s\n' "  ref #$ref_no: annotated tag message or tagger" >> "$tmp/safe"
    done <<< "$tag_text"
  fi

  if [ "$new_commits" -gt 0 ]; then
    # \001 never appears in these tags' own text; the markers split the stream into commit, author, committer, message, diff.
    git -c core.quotePath=false log --no-color --text --no-ext-diff --no-textconv --no-renames -U0 --cc \
      --format=$'\001C %H\n\001A %an <%ae>\n\001K %cn <%ce>\n\001M\n%B\n\001D' "${range[@]}" > "$tmp/log" \
      || refuse "cannot read the commits $remote_ref would add; not pushing"
    LC_ALL=C awk -v ref="$remote_ref" -v refno="$ref_no" -v texts="$tmp/texts" -v locs="$tmp/locs" -v safe="$tmp/safe" '
      function emit(where, safewhere, text) {
        print text >> texts
        print "  " ref ": commit " short " " where >> locs
        print "  ref #" refno ": commit " short " " safewhere >> safe
      }
      /^\001C / { short = substr($0, 4, 12); sect = "hdr"; fileno = 0; next }
      /^\001A / { emit("author", "author", substr($0, 4)); next }
      /^\001K / { emit("committer", "committer", substr($0, 4)); next }
      /^\001M$/ { sect = "msg"; next }
      /^\001D$/ { sect = "diff"; inhunk = 0; file = ""; next }
      sect == "msg" { emit("message", "message", $0); next }
      sect != "diff" { next }
      /^diff / { inhunk = 0; fileno++; next }
      !inhunk && /^\+\+\+ / {
        file = substr($0, 5); sub(/^b\//, "", file)
        if (file != "/dev/null") emit("path " file, "path of changed file #" fileno, file)
        next
      }
      /^@@+ / {
        inhunk = 1; np = 0
        for (i = 1; substr($0, i, 1) == "@"; i++) np++
        np--
        if (match($0, /\+[0-9]+/)) lineno = substr($0, RSTART + 1, RLENGTH - 1) - 1; else lineno = 0
        next
      }
      !inhunk { next }
      /^\\/ { next }
      {
        head = substr($0, 1, np); added = 1; removed = 0
        for (i = 1; i <= np; i++) { c = substr(head, i, 1); if (c != "+") added = 0; if (c == "-") removed = 1 }
        if (!removed) lineno++
        if (added) emit("file " file " line " lineno, "changed file #" fileno " line " lineno, substr($0, np + 1))
      }
    ' "$tmp/log" || refuse "cannot scan the commits $remote_ref would add; not pushing"
  fi

  scan_texts
done <<< "$refs"

if [ -s "$findings" ]; then
  # Print the full place, except where it would print a listed word: there the safe place stands in.
  : > "$tmp/unsafe"
  if [ -n "$patterns" ]; then
    rc=0
    LC_ALL="${PBL_PUSH_LOCALE:-en_US.UTF-8}" grep -a -n -E -f "$patterns" "$findings" 2>/dev/null | cut -d: -f1 > "$tmp/unsafe" || rc=$?
    [ "$rc" -le 1 ] || refuse "the word list check failed; not pushing"
  fi
  {
    echo "pre-push: refused. This push would publish content that must not leave this machine:"
    awk 'FILENAME == ARGV[1] { unsafe[$1] = 1; next } FILENAME == ARGV[2] { full[FNR] = $0; next } { print (FNR in unsafe) ? $0 : full[FNR] }' "$tmp/unsafe" "$findings" "$findings_safe" | sort -u
    echo "pre-push: fix or rewrite the commits above (the values are not printed), then push again. The word list is $blocklist; a gitleaks rule is in .gitleaks.toml."
  } >&2
  exit 1
fi
exit 0
