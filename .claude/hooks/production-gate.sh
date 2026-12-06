#!/usr/bin/env bash
# PreToolUse hook (Bash): blocks production deploys, prod migrations/functions/secrets, pushes to main and merges.
# Exit 2 = blocked (reason on stderr). Approval: the owner says so in chat, then runs it themselves or
# explicitly tells Claude to proceed for that one command.
input=$(cat)
cmd=$(printf '%s' "$input" | python3 -c 'import json,sys
try:
    d = json.load(sys.stdin)
    print(d["tool_input"]["command"])
except Exception:
    sys.exit(3)') || { echo "BLOCKED by production gate: could not parse the command; failing closed." >&2; exit 2; }
# Non-production Supabase refs (dev; add staging when it exists). Anything else is treated as production.
SAFE_REFS="ywubiirafqprhipoihak"
block() { echo "BLOCKED by production gate: $1. Ask the owner for explicit approval in chat first." >&2; exit 2; }
has() { printf '%s' "$cmd" | grep -Eq -- "$1"; }

# Vercel production
has '(^|[;&| ])(npx( --yes)? )?vercel(@[^ ]+)?( [^;&|]*)? (--prod|--target[ =]production)' && block "Vercel production deploy"
has '(^|[;&| ])(npx( --yes)? )?vercel(@[^ ]+)? promote' && block "Vercel promote to production"
# EAS production
has 'eas(-cli(@[^ ]+)?)? build[^;&|]*--profile[ =]production' && block "EAS production build"
has 'eas(-cli(@[^ ]+)?)? update[^;&|]*--(channel|branch)[ =]production' && block "EAS production update"
# Supabase: anything that changes a hosted project
if has 'supabase (db push|link|db reset|migration (up|repair)|functions deploy|secrets (set|unset))'; then
  if has '--db-url[ =]'; then
    has '--db-url[ =]postgres(ql)?://[^ ]*@(127\.0\.0\.1|localhost)[:/]' || block "Supabase --db-url against a non-local database"
  fi
  ref=$(printf '%s' "$cmd" | grep -Eo -- '--(project-ref|remote)[ =][a-z0-9]{10,}' | head -1 | sed -E 's/--(project-ref|remote)[ =]//')
  if [ -z "$ref" ] && has '--remote([ ;&|]|$)'; then
    ref=$(printf '%s' "$cmd" | grep -Eo 'WP_LINKED_REF=[a-z0-9]+' | head -1 | cut -d= -f2)
    [ -z "$ref" ] && ref=$(cat "${CLAUDE_PROJECT_DIR:-.}/supabase/.temp/project-ref" 2>/dev/null || true)
    [ -z "$ref" ] && block "Supabase --remote command with unknown linked project"
  fi
  if [ -n "$ref" ] && ! printf ' %s ' "$SAFE_REFS" | grep -q " $ref "; then block "Supabase command against non-dev project $ref"; fi
fi
# Git: pushes to main (any form) and merges
if has 'git push'; then
  has 'git push[^;&|]*([ :+]main|refs/heads/main)([ ;&|]|$)' && block "push to main"
  if ! has 'git push[^;&|]* [^ -][^ ]* [^ -]'; then
    # bare "git push" / "git push origin": target is the current branch
    [ "$(git -C "${CLAUDE_PROJECT_DIR:-.}" branch --show-current 2>/dev/null)" = main ] && block "push to main (current branch)"
  fi
fi
has 'gh pr merge|pulls/[0-9]+/merge' && block "merging a pull request"
# 02 step 33: bootstrap-platform-admin only against local or SAFE_REFS (--confirm-env is not the owner's OK).
# Triggers when the script is named (anywhere, quoted bodies too) or a glob token could expand to it, and any runner
# word appears (incl. /usr/bin/node, $(which node), bash -c / sh -c); `cat` / `git diff` that only name it pass.
# 04 step A12 (owner OK 6 Dec): the same rule covers scripts/seed-center-menu.ts; $1 = script name without ".ts".
bp_named() {
  local name="${1:-bootstrap-platform-admin}"
  has "$name" && return 0
  # F4b: a glob token counts if its directory part could reach scripts/ or the current folder: empty after dropping "." and empty segments,
  # "$", "~" or ".." anywhere, any segment named scripts, a glob in any segment of an absolute path, or a glob
  # in the leading segment of a relative path (fail closed). apps/**/*.ts and /var/log/* do not count.
  local t d s a n p; while IFS= read -r t; do
    [[ "$name.ts" == ${t##*/} ]] || continue
    d=""; [[ "$t" == */* ]] && d="${t%/*}"
    # Normalise: drop "." and empty segments (collapse //), keep a leading / for absolute paths.
    a=""; [[ "$d" == /* ]] && a="/"; n=""; IFS=/ read -ra p <<< "$d"
    for s in "${p[@]}"; do case "$s" in ''|.) ;; *) n="${n:+$n/}$s" ;; esac; done
    d="$a$n"; [[ -z "$d" ]] && return 0
    [[ "$d" == *'$'* || "$d" == *'~'* || "$d" == *..* ]] && return 0
    [[ "/$d/" == */scripts/* ]] && return 0
    if [[ "$d" == /* ]]; then [[ "$d" == *[]*?[]* ]] && return 0; continue; fi
    s="${d%%/*}"; [[ "$s" == *[]*?[]* ]] && return 0
  done < <(printf '%s' "$cmd" | tr "\"'\`;&|()=<>" ' ' | grep -Eo '[^[:space:]]*[]*?[][^[:space:]]*')
  return 1
}
for gated in bootstrap-platform-admin seed-center-menu; do
if bp_named "$gated" && has '(^|[^A-Za-z0-9_.-])(node(js)?|tsx|ts-node|npx|pnpm|yarn|npm|bunx?|deno|env|exec|eval|xargs|source|which|command|(ba|da|z)?sh)([^A-Za-z0-9_-]|$)'; then
  urls=$(printf '%s' "$cmd" | grep -Eo "SUPABASE_URL=['\"]?[^[:space:]'\";&|]*" | sed -E "s/^SUPABASE_URL=['\"]?//")
  [ -z "$urls" ] && block "$gated without an inline SUPABASE_URL (the owner runs it on staging/prod at release)"
  while IFS= read -r u; do
    [[ "$u" =~ ^http://(127\.0\.0\.1|localhost):[0-9]+/?$ ]] && continue
    [[ "$u" =~ ^https://([a-z0-9]{20})\.supabase\.co/?$ ]] && printf ' %s ' "$SAFE_REFS" | grep -q " ${BASH_REMATCH[1]} " && continue
    block "$gated against a non-local, non-dev project (the owner runs it on staging/prod at release)"
  done <<< "$urls"
fi
done
exit 0
