#!/usr/bin/env bash
# AC-14: production-gate hook blocks prod deploys, prod migrations and pushes to main.
set -uo pipefail
HOOK="$(cd "$(dirname "$0")/../.." && pwd)/.claude/hooks/production-gate.sh"
fail=0
run() { # $1 expected exit, $2 command
  local json; json=$(python3 -c 'import json,sys;print(json.dumps({"tool_name":"Bash","tool_input":{"command":sys.argv[1]}}))' "$2")
  echo "$json" | bash "$HOOK" >/dev/null 2>&1; local got=$?
  if [ "$got" != "$1" ]; then echo "FAIL (want $1 got $got): $2"; fail=1; else echo "ok   (exit $got): $2"; fi
}
# blocked
run 2 "vercel --prod"
run 2 "npx vercel deploy --prod --yes"
run 2 "eas build -p android --profile production"
run 2 "eas update --channel production --message x"
run 2 "supabase db push --project-ref rryzbijeosprdxpscxsx"
run 2 "supabase link --project-ref someprodref"
run 2 "git push origin main"
run 2 "git push -u origin HEAD:main"
run 2 "git push --force origin main"
run 2 "supabase db push --remote=rryzbijeosprdxpscxsx -p x"
run 2 "WP_LINKED_REF=rryzbijeosprdxpscxsx supabase db push --remote -p x"
# allowed
run 0 "supabase db push --remote=ywubiirafqprhipoihak -p x"
run 0 "WP_LINKED_REF=ywubiirafqprhipoihak supabase db push --remote -p x"
run 0 "git push -u origin feat/01-walking-skeleton"
run 0 "supabase db push --project-ref ywubiirafqprhipoihak"
run 0 "eas build -p android --profile dev"
run 0 "eas update --channel dev --message x"
run 0 "vercel deploy"
run 0 "pnpm test"
[ "$fail" = 0 ] && echo "production-gate: all cases pass" || { echo "production-gate: FAILURES"; exit 1; }
