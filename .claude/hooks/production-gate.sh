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
if has '(^|[;&|( ])(node|tsx|npx|pnpm|bun|deno)( [^;&|]*)? [^ ;&|]*bootstrap-platform-admin'; then
  urls=$(printf '%s' "$cmd" | grep -Eo "SUPABASE_URL=['\"]?[^ '\";&|]*" | sed -E "s/^SUPABASE_URL=['\"]?//")
  [ -z "$urls" ] && block "bootstrap-platform-admin without an inline SUPABASE_URL (the owner runs it on staging/prod at release)"
  for u in $urls; do
    printf '%s' "$u" | grep -Eq '^http://(127\.0\.0\.1|localhost)(:[0-9]+)?(/|$)' && continue
    r=$(printf '%s' "$u" | sed -nE 's#^https://([a-z0-9]+)\.supabase\.co/?$#\1#p')
    [ -n "$r" ] && printf ' %s ' "$SAFE_REFS" | grep -q " $r " && continue
    block "bootstrap-platform-admin against a non-local, non-dev project (the owner runs it on staging/prod at release)"
  done
fi
exit 0
