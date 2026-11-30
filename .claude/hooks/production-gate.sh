#!/usr/bin/env bash
# PreToolUse hook (Bash): blocks production deploys, prod migrations and pushes to main.
# Exit 2 = blocked (reason on stderr). Approval: owner says so in chat, then runs it themselves
# or explicitly tells Claude to proceed for that one command.
input=$(cat)
cmd=$(printf '%s' "$input" | python3 -c 'import json,sys
try: print(json.load(sys.stdin).get("tool_input",{}).get("command",""))
except Exception: print("")')
# Non-production Supabase refs (dev, staging). Anything else is treated as production.
SAFE_REFS="ywubiirafqprhipoihak"
block() { echo "BLOCKED by production gate: $1. Ask the owner for explicit approval in chat first." >&2; exit 2; }

if printf '%s' "$cmd" | grep -Eq '(^|[;&| ])(npx )?vercel( [^;&|]*)? --prod'; then block "Vercel production deploy"; fi
if printf '%s' "$cmd" | grep -Eq 'eas build[^;&|]*--profile[ =]production'; then block "EAS production build"; fi
if printf '%s' "$cmd" | grep -Eq 'eas update[^;&|]*--(channel|branch)[ =]production'; then block "EAS production update"; fi
if printf '%s' "$cmd" | grep -Eq 'supabase (db push|link|db reset|migration (up|repair))'; then
  ref=$(printf '%s' "$cmd" | grep -Eo -- '--(project-ref|remote)[ =][a-z0-9]{10,}' | head -1 | sed -E 's/--(project-ref|remote)[ =]//')
  if [ -z "$ref" ] && printf '%s' "$cmd" | grep -Eq -- '--remote([ ;&|]|$)'; then
    # bare --remote targets the linked project
    ref=$(printf '%s' "$cmd" | grep -Eo 'WP_LINKED_REF=[a-z0-9]+' | head -1 | cut -d= -f2)
    [ -z "$ref" ] && ref=$(cat "${CLAUDE_PROJECT_DIR:-.}/supabase/.temp/project-ref" 2>/dev/null || true)
    [ -z "$ref" ] && block "Supabase --remote command with unknown linked project"
  fi
  if [ -n "$ref" ] && ! printf ' %s ' "$SAFE_REFS" | grep -q " $ref "; then block "Supabase command against non-dev project $ref"; fi
fi
if printf '%s' "$cmd" | grep -Eq 'git push'; then
  if printf '%s' "$cmd" | grep -Eq 'git push[^;&|]*([ :]main|[ :]refs/heads/main)([ ;&|]|$)'; then block "push to main"; fi
fi
exit 0
