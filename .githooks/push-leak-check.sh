#!/usr/bin/env bash
# Leak check of the pre-push hook (#79, docs/adr/0003-publish-from-a-rewritten-repository.md). Run by .githooks/pre-push
# as `push-leak-check.sh <remote-name> <remote-url>` with git's pre-push lines on stdin: <local ref> <local sha>
# <remote ref> <remote sha>. For every ref that is pushed, branch or tag, new or existing, it looks at what the push adds:
#   1. gitleaks over the new commits and over their messages (secrets). Missing, failing or finding something: refused.
#   2. the word list outside the repository, one extended regex per line, `#` starts a comment, case-sensitive
#      (PBL_PUSH_BLOCKLIST, default ~/Documents/pbl-private/push-blocklist.txt). Checked: added lines, the paths of
#      files a commit adds or changes, commit messages, author and committer, the message of an annotated tag, and the
#      ref name. A missing list only warns (an outside contributor's clone has none) and gitleaks alone decides. An
#      unreadable list or a broken pattern refuses.
# The new commits are those the remote does not have: reachable from the pushed sha and from no ref that
# `git ls-remote` reports for the destination. Local remote-tracking refs are not trusted, since a stale one would hide
# old history behind a branch that is no longer on the remote. A deleted ref has nothing to scan.
# The refusal names the commit and the place (message, author, committer, path, file line, tag, ref number) and the
# gitleaks rule. It never prints a matched value or a pattern: a path or ref name that itself matches the list is shown
# by its number instead. `git push --no-verify` skips the whole hook; this is a safety net for mistakes, not a boundary.
set -euo pipefail

remote_url="${2:-${1:?usage: push-leak-check.sh <remote-name> <remote-url>}}"
blocklist="${PBL_PUSH_BLOCKLIST:-${HOME:-}/Documents/pbl-private/push-blocklist.txt}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# The list is matched in a UTF-8 locale and again byte-wise, so a line that is not valid UTF-8 cannot hide a word.
locales=(en_US.UTF-8 C)

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# A finding is kept twice, in step: the full place, and a safe one that names no path or ref. The full place is printed
# unless it matches the word list itself (a file or branch named after a listed word would print the value).
# $3 is the path in the finding ("" if none), $4 the ref name. Whether a place is unsafe is decided on those two alone, so
# an anchored pattern (^name$) is judged against the name and not against the sentence around it.
findings="$tmp/findings"
findings_safe="$tmp/findings-safe"
findings_name="$tmp/findings-name"
findings_ref="$tmp/findings-ref"
: > "$findings"
: > "$findings_safe"
: > "$findings_name"
: > "$findings_ref"
add_finding() {
  printf '%s\n' "$1" >> "$findings"
  printf '%s\n' "$2" >> "$findings_safe"
  printf '%s\n' "${3:-}" >> "$findings_name"
  printf '%s\n' "${4:-$remote_ref}" >> "$findings_ref"
}

refuse() {
  echo "pre-push: $*" >&2
  exit 1
}

# Prints the numbers of the lines of $1 that match the word list, in either locale.
list_hits() {
  local loc rc
  : > "$tmp/hits.all"
  for loc in "${locales[@]}"; do
    rc=0
    LC_ALL="$loc" grep -a -n -E -f "$patterns" "$1" > "$tmp/hits.one" 2>/dev/null || rc=$?
    [ "$rc" -le 1 ] || refuse "the word list check failed; not pushing"
    LC_ALL=C sed 's/:.*//' "$tmp/hits.one" >> "$tmp/hits.all"
  done
  sort -un "$tmp/hits.all"
}

# --- the word list -------------------------------------------------------------------------------------------------
patterns=""
if [ -e "$blocklist" ]; then
  [ -f "$blocklist" ] && [ -r "$blocklist" ] || refuse "the word list $blocklist cannot be read; fix it, or move it away to push with gitleaks alone"
  patterns="$tmp/patterns"
  # Drop comments and blank lines. grep exits 1 when nothing is left, which is a list with no entries.
  { tr -d '\r' < "$blocklist" | grep -v -E '^[[:space:]]*(#|$)' > "$patterns"; } || [ $? -eq 1 ] || refuse "the word list $blocklist cannot be read"
  # A pattern grep -E cannot compile is an error here, not a silent pass later.
  : > "$tmp/empty"
  for loc in "${locales[@]}"; do
    rc=0
    LC_ALL="$loc" grep -E -f "$patterns" "$tmp/empty" >/dev/null 2>&1 || rc=$?
    [ "$rc" -le 1 ] || refuse "the word list $blocklist has a pattern grep -E cannot compile; fix it before pushing"
  done
else
  echo "pre-push: warning: no word list at $blocklist; checking for secrets with gitleaks only (an owner clone has the list outside the repository)" >&2
fi

command -v gitleaks >/dev/null 2>&1 || refuse "gitleaks is not installed, so the push is not checked (brew install gitleaks)"

# gitleaks prints findings to a template file; the template holds the rule, file, line and commit and never the secret.
cat > "$tmp/template" <<'TEMPLATE'
{{ range . }}{{ .RuleID }} {{ .File }}:{{ .StartLine }} commit {{ .Commit }}
{{ end }}
TEMPLATE
gitleaks_common=(--no-banner --log-level error --exit-code 99 --report-format template --report-template "$tmp/template" --report-path "$tmp/report")
if [ -f .gitleaks.toml ]; then
  gitleaks_common+=(--config .gitleaks.toml)
elif [ -f "$here/../.gitleaks.toml" ]; then
  gitleaks_common+=(--config "$here/../.gitleaks.toml") # a worktree cut before the project's rules existed
fi

# The refs the destination has, as commit shas this clone also has. Everything reachable from them is not new. A tip this
# clone lacks cannot be used, so a clone that is behind the remote scans more than needed and may refuse: git fetch fixes it.
remote_tips=()
git ls-remote "$remote_url" > "$tmp/remote-refs" || refuse "cannot list the refs of the destination, so the new commits are unknown; not pushing"
cut -f1 "$tmp/remote-refs" | sed 's/$/^{commit}/' | git cat-file --batch-check > "$tmp/remote-tips" 2>/dev/null || true
while read -r sha type _; do
  [ "$type" = commit ] && remote_tips+=("$sha")
done < "$tmp/remote-tips"

# Runs gitleaks and records what it found. $1 is `commits` or `messages`; the rest are the gitleaks arguments.
run_gitleaks() {
  local kind="$1" rc=0 line rule rest place sha
  shift
  : > "$tmp/report"
  gitleaks "$@" > "$tmp/gitleaks.out" 2>&1 || rc=$?
  if [ "$rc" -eq 99 ]; then
    while IFS= read -r line; do
      [ -n "$line" ] || continue
      rule="${line%% *}"; rest="${line#* }"; place="${rest%% commit *}"; sha="${rest##* commit }"
      if [ "$kind" = messages ]; then
        add_finding "  $remote_ref: gitleaks rule $rule in a commit message" "  ref #$ref_no: gitleaks rule $rule in a commit message" ""
      else
        add_finding "  $remote_ref: gitleaks rule $rule at $place in commit ${sha:0:12}" "  ref #$ref_no: gitleaks rule $rule in commit ${sha:0:12}" "${place%:*}"
      fi
    done < "$tmp/report"
    [ -s "$tmp/report" ] || add_finding "  $remote_ref: gitleaks found a secret" "  ref #$ref_no: gitleaks found a secret" ""
  elif [ "$rc" -ne 0 ]; then
    refuse "gitleaks failed (exit $rc), so ref #$ref_no is not checked; not pushing"
  fi
}

# Records the place of every line of $tmp/texts that matches the list. $tmp/locs, $tmp/safe and $tmp/names are in step with it.
scan_texts() {
  [ -s "$tmp/texts" ] || return 0
  list_hits "$tmp/texts" > "$tmp/hits"
  [ -s "$tmp/hits" ] || return 0
  awk 'FILENAME == ARGV[1] { loc[FNR] = $0; next } FILENAME == ARGV[2] { safe[FNR] = $0; next } FILENAME == ARGV[3] { name[FNR] = $0; next } { print loc[$1] "\t" safe[$1] "\t" name[$1] }' \
    "$tmp/locs" "$tmp/safe" "$tmp/names" "$tmp/hits" > "$tmp/pairs"
  while IFS=$'\t' read -r full safe name; do add_finding "$full" "$safe" "$name"; done < "$tmp/pairs"
}

# Appends one text to check, with the place to print for it, the place to print when the first would show a value, and
# the path it names ("" if none).
add_text() {
  printf '%s\n' "$1" >> "$tmp/texts"
  printf '%s\n' "$2" >> "$tmp/locs"
  printf '%s\n' "$3" >> "$tmp/safe"
  printf '%s\n' "${4:-}" >> "$tmp/names"
}

# git's pre-push lines are read up front: nothing started below may consume them. A push with nothing to send gives none.
refs="$(cat)"

ref_no=0
while read -r _local_ref local_sha remote_ref _remote_sha; do
  ref_no=$((ref_no + 1))
  [ -n "$local_sha" ] || continue
  [[ "$local_sha" =~ ^0+$ ]] && continue
  [ -n "${remote_ref:-}" ] || continue

  # The commits the push adds, as `<sha> --not <boundary shas>` for both gitleaks and git log.
  if [ "${#remote_tips[@]}" -gt 0 ]; then
    listing="$(git rev-list --boundary "$local_sha" --not "${remote_tips[@]}" 2>/dev/null)" || listing="@@failed"
  else
    listing="$(git rev-list --boundary "$local_sha" 2>/dev/null)" || listing="@@failed"
  fi
  [ "$listing" != "@@failed" ] || refuse "cannot list the commits ref #$ref_no would add; not pushing"
  range=("$local_sha")
  boundary=()
  new_commits=0
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    if [ "${line:0:1}" = "-" ]; then boundary+=("${line:1}"); else new_commits=$((new_commits + 1)); fi
  done <<< "$listing"
  if [ "${#boundary[@]}" -gt 0 ]; then range+=(--not "${boundary[@]}"); fi

  if [ "$new_commits" -gt 0 ]; then
    run_gitleaks commits git "${gitleaks_common[@]}" --log-opts "${range[*]}" .
    # gitleaks reads the changes of a commit, not its message.
    git log --format='%B' "${range[@]}" > "$tmp/messages" 2>/dev/null || refuse "cannot read the commits ref #$ref_no would add; not pushing"
    run_gitleaks messages stdin "${gitleaks_common[@]}" < "$tmp/messages"
  fi

  [ -n "$patterns" ] || continue
  : > "$tmp/texts"; : > "$tmp/locs"; : > "$tmp/safe"; : > "$tmp/names"
  add_text "$remote_ref" "  $remote_ref: ref name" "  ref #$ref_no: ref name"

  if [ "$(git cat-file -t "$local_sha" 2>/dev/null)" = tag ]; then
    tag_text="$(git cat-file -p "$local_sha")"
    while IFS= read -r line; do
      add_text "$line" "  $remote_ref: annotated tag message or tagger" "  ref #$ref_no: annotated tag message or tagger"
    done <<< "$tag_text"
  fi

  if [ "$new_commits" -gt 0 ]; then
    # The markers carry a per-run name so that no commit message can imitate one and shift the parser's state.
    mark="@@$(basename "$tmp")@@"
    git -c core.quotePath=false log --no-color --text --no-ext-diff --no-textconv --no-renames -U0 --cc \
      --format="${mark}C %H"$'\n'"${mark}A %an <%ae>"$'\n'"${mark}K %cn <%ce>"$'\n'"${mark}M"$'\n%B\n'"${mark}D" "${range[@]}" \
      | LC_ALL=C tr -d '\000' > "$tmp/log" || refuse "cannot read the commits ref #$ref_no would add; not pushing"
    LC_ALL=C awk -v mark="$mark" -v ref="$remote_ref" -v refno="$ref_no" -v texts="$tmp/texts" -v locs="$tmp/locs" -v safe="$tmp/safe" -v names="$tmp/names" '
      function emit(where, safewhere, text, name) {
        print name >> names
        print text >> texts
        print "  " ref ": commit " short " " where >> locs
        print "  ref #" refno ": commit " short " " safewhere >> safe
      }
      # The path of a file the commit adds or changes is reported once its header is known not to be a deletion.
      function flush() { if (pend) emit("path " path, "path of changed file #" fileno, path, path); pend = 0 }
      index($0, mark "C ") == 1 { flush(); short = substr($0, length(mark) + 4, 12); sect = "hdr"; fileno = 0; next }
      index($0, mark "A ") == 1 { emit("author", "author", substr($0, length(mark) + 3), ""); next }
      index($0, mark "K ") == 1 { emit("committer", "committer", substr($0, length(mark) + 3), ""); next }
      $0 == mark "M" { sect = "msg"; next }
      $0 == mark "D" { sect = "diff"; inhunk = 0; pend = 0; next }
      sect == "msg" { emit("message", "message", $0, ""); next }
      sect != "diff" { next }
      /^diff --git / {
        flush(); inhunk = 0; fileno++; pend = 1
        rest = substr($0, 12); n = length(rest); half = (n - 5) / 2
        if (half == int(half) && half > 0) path = substr(rest, 3, half); else path = rest
        next
      }
      /^diff --cc / || /^diff --combined / { flush(); inhunk = 0; fileno++; pend = 1; path = $0; sub(/^diff --[a-z]+ /, "", path); next }
      !inhunk && /^deleted file mode/ { pend = 0; next }
      !inhunk && /^index / { flush(); next }
      /^@@+ / {
        flush(); inhunk = 1; np = 0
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
        if (added) emit("file " path " line " lineno, "changed file #" fileno " line " lineno, substr($0, np + 1), path)
      }
      END { flush() }
    ' "$tmp/log" || refuse "cannot scan the commits ref #$ref_no would add; not pushing"
  fi

  scan_texts
done <<< "$refs"

if [ -s "$findings" ]; then
  # Print the full place, except where its path or ref name is on the list: there the safe place stands in.
  : > "$tmp/unsafe"
  if [ -n "$patterns" ]; then
    { list_hits "$findings_name"; list_hits "$findings_ref"; } | sort -un > "$tmp/unsafe"
  fi
  {
    echo "pre-push: refused. This push would publish content that must not leave this machine:"
    awk 'FILENAME == ARGV[1] { unsafe[$1] = 1; next } FILENAME == ARGV[2] { full[FNR] = $0; next } { print (FNR in unsafe) ? $0 : full[FNR] }' \
      "$tmp/unsafe" "$findings" "$findings_safe" | sort -u
    echo "pre-push: fix or rewrite the commits above (the values are not printed), then push again. The word list is $blocklist; a gitleaks rule is in .gitleaks.toml."
    echo "pre-push: if those commits are already on the remote, this clone is behind it: git fetch, then push again."
  } >&2
  exit 1
fi
exit 0
