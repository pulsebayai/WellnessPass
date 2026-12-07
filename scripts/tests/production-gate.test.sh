#!/usr/bin/env bash
# AC-14: production-gate hook blocks prod deploys, prod migrations and pushes to main.
set -uo pipefail
HOOK="$(cd "$(dirname "$0")/../.." && pwd)/.claude/hooks/production-gate.sh"
fail=0
run_raw() { # $1 expected exit, $2 raw stdin
  printf '%s' "$2" | bash "$HOOK" >/dev/null 2>&1; local got=$?
  if [ "$got" != "$1" ]; then echo "FAIL (want $1 got $got): raw $2"; fail=1; else echo "ok   (exit $got): raw input"; fi
}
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
run 2 "supabase db push --db-url postgres://postgres:x@db.rryzbijeosprdxpscxsx.supabase.co:5432/postgres"
run 2 "supabase functions deploy pin-login --project-ref rryzbijeosprdxpscxsx"
run 2 "supabase functions deploy pin-login --remote=rryzbijeosprdxpscxsx --yes"
run 2 "supabase secrets set FOO=bar --project-ref rryzbijeosprdxpscxsx"
run 2 "npx vercel deploy --prebuilt --target=production"
run 2 "vercel promote https://x.vercel.app"
run 2 "git push origin +main"
run 2 "gh pr merge 1 --squash"
run_raw 2 "not json at all"
# allowed
run 0 "supabase db push --db-url postgresql://postgres:postgres@127.0.0.1:54322/postgres"
run 0 "supabase functions deploy pin-login --remote=ywubiirafqprhipoihak --yes"
run 0 "supabase secrets set FOO=bar --project-ref ywubiirafqprhipoihak"
run 0 "supabase db push --remote=ywubiirafqprhipoihak -p x"
run 0 "WP_LINKED_REF=ywubiirafqprhipoihak supabase db push --remote -p x"
run 0 "git push -u origin feat/01-walking-skeleton"
run 0 "supabase db push --project-ref ywubiirafqprhipoihak"
run 0 "eas build -p android --profile dev"
run 0 "eas update --channel dev --message x"
run 0 "vercel deploy"
run 0 "pnpm test"
# 02 step 33 (owner decision 2): bootstrap-platform-admin.ts against a non-local, non-dev project needs the owner's
# explicit OK (blocked; --confirm-env is the script's own guard, not the owner's OK); local / dev allowed.
run 2 "SUPABASE_URL=https://rryzbijeosprdxpscxsx.supabase.co node scripts/bootstrap-platform-admin.ts --phone +919000051234 --name 'E2E Tmp Bootstrap'"
run 2 "SUPABASE_URL=https://rryzbijeosprdxpscxsx.supabase.co SUPABASE_SERVICE_ROLE_KEY=x node scripts/bootstrap-platform-admin.ts --phone +919000051234 --name 'E2E Tmp Bootstrap' --confirm-env=rryzbijeosprdxpscxsx"
run 0 "SUPABASE_URL=http://127.0.0.1:54321 node scripts/bootstrap-platform-admin.ts --phone +919000051234 --name 'E2E Tmp Bootstrap'"
run 0 "SUPABASE_URL=https://ywubiirafqprhipoihak.supabase.co node scripts/bootstrap-platform-admin.ts --phone +919000051234 --name 'E2E Tmp Bootstrap'"
# 02 step 33 follow-up, verifier F1: other ways to start the script against a non-local, non-dev project must be blocked
# too (wrapped in bash -c / sh -c, absolute or substituted interpreter path, globbed script path).
PROD_URL="https://rryzbijeosprdxpscxsx.supabase.co"
LOCAL_URL="http://127.0.0.1:54321"
DEV_URL="https://ywubiirafqprhipoihak.supabase.co"
BA_ARGS="--phone +919000051234 --name E2E-Tmp-Bootstrap"
for U in "$PROD_URL"; do
  run 2 "bash -c 'SUPABASE_URL=$U node scripts/bootstrap-platform-admin.ts $BA_ARGS'"
  run 2 "SUPABASE_URL=$U bash -c 'node scripts/bootstrap-platform-admin.ts $BA_ARGS'"
  run 2 "sh -c \"SUPABASE_URL=$U node scripts/bootstrap-platform-admin.ts $BA_ARGS\""
  run 2 "SUPABASE_URL=$U sh -c \"node scripts/bootstrap-platform-admin.ts $BA_ARGS\""
  run 2 "SUPABASE_URL=$U /usr/bin/node scripts/bootstrap-platform-admin.ts $BA_ARGS"
  run 2 "SUPABASE_URL=$U \"\$(which node)\" scripts/bootstrap-platform-admin.ts $BA_ARGS"
  run 2 "SUPABASE_URL=$U \$(which node) scripts/bootstrap-platform-admin.ts $BA_ARGS"
  run 2 "SUPABASE_URL=$U node scripts/bootstrap-platform-*.ts $BA_ARGS"
  run 2 "SUPABASE_URL=$U npx tsx ./scripts/bootstrap-platform-admin.ts $BA_ARGS"
  run 2 "SUPABASE_URL=$LOCAL_URL bash -c 'SUPABASE_URL=$U /usr/bin/node scripts/bootstrap-platform-admin.ts $BA_ARGS'"
done
# Look-alike targets (verifier F3) must be blocked by the hook as well.
run 2 "SUPABASE_URL=https://ywubiirafqprhipoihak.supabase.co.evil.com node scripts/bootstrap-platform-admin.ts $BA_ARGS"
run 2 "SUPABASE_URL=https://ywubiirafqprhipoihak.supabase.co@rryzbijeosprdxpscxsx.supabase.co node scripts/bootstrap-platform-admin.ts $BA_ARGS"
run 2 "SUPABASE_URL=http://127.0.0.1:1@x.supabase.co node scripts/bootstrap-platform-admin.ts $BA_ARGS"
run 2 "SUPABASE_URL=http://localhost.evil.com:54321 node scripts/bootstrap-platform-admin.ts $BA_ARGS"
# Guards: the same forms against local / dev stay allowed; commands that only read or lint the repo stay allowed.
for U in "$LOCAL_URL" "$DEV_URL"; do
  run 0 "bash -c 'SUPABASE_URL=$U node scripts/bootstrap-platform-admin.ts $BA_ARGS'"
  run 0 "SUPABASE_URL=$U bash -c 'node scripts/bootstrap-platform-admin.ts $BA_ARGS'"
  run 0 "sh -c \"SUPABASE_URL=$U node scripts/bootstrap-platform-admin.ts $BA_ARGS\""
  run 0 "SUPABASE_URL=$U /usr/bin/node scripts/bootstrap-platform-admin.ts $BA_ARGS"
  run 0 "SUPABASE_URL=$U \"\$(which node)\" scripts/bootstrap-platform-admin.ts $BA_ARGS"
  run 0 "SUPABASE_URL=$U node scripts/bootstrap-platform-*.ts $BA_ARGS"
  run 0 "SUPABASE_URL=$U npx tsx ./scripts/bootstrap-platform-admin.ts $BA_ARGS"
done
run 0 "pnpm lint"
run 0 "git diff scripts/bootstrap-platform-admin.ts"
run 0 "cat scripts/bootstrap-platform-admin.ts"
# 02 step 33 F4b (owner decision): only glob tokens whose directory part can be scripts/ or . (current folder) count
# as "could be the script". Globs under other folders plus a runner word stay allowed.
run 0 "rm -rf test-results/* && pnpm test"
run 0 "ls -la apps/* && pnpm test"
run 0 "npx prettier --check 'apps/**/*.ts'"
run 0 "pnpm prettier --write 'apps/**/*.ts'"
# A bare *.ts has directory part "." and the cwd is unknown (it may be scripts/), so it still counts: blocked
# (fail closed) until an inline local/dev SUPABASE_URL is given. Accepted false block per the owner's rule.
run 2 "git diff -- '*.ts' | head; pnpm typecheck"
# Globs that can expand to the script against a prod URL stay blocked.
run 2 "SUPABASE_URL=$PROD_URL node scripts/b*.ts $BA_ARGS"
run 2 "SUPABASE_URL=$PROD_URL node scripts/* $BA_ARGS"
run 2 "cd scripts && SUPABASE_URL=$PROD_URL node ./b*.ts $BA_ARGS"
run 2 "SUPABASE_URL=$PROD_URL node ./scripts/boot* $BA_ARGS"
run 2 "SUPABASE_URL=$PROD_URL node b*.ts $BA_ARGS"
run 2 "SUPABASE_URL=$PROD_URL node */b*.ts $BA_ARGS"
run 2 "SUPABASE_URL=$PROD_URL node apps/../scripts/b*.ts $BA_ARGS"
# 02 step 33 F4b follow-up (orchestrator): absolute and variable paths. A relative path whose leading segment is a fixed
# name other than scripts (no .., $, ~) cannot reach scripts/ and does not count; an absolute path counts if any segment
# is a glob or its last directory segment is scripts; anything with $, ~, .., an empty or . directory counts (fail closed).
run 2 "SUPABASE_URL=$PROD_URL node /home/claude/wellnesspass/scripts/b*.ts $BA_ARGS"
run 2 "SUPABASE_URL=$PROD_URL node ~/wellnesspass/scripts/b*.ts $BA_ARGS"
run 2 "SUPABASE_URL=$PROD_URL node \$PWD/scripts/b*.ts $BA_ARGS"
run 2 "SUPABASE_URL=$PROD_URL node \"\$HOME\"/x/scripts/boot* $BA_ARGS"
run 2 "SUPABASE_URL=$PROD_URL node /abs/path/*/b*.ts $BA_ARGS"
run 2 "SUPABASE_URL=$PROD_URL node \${DIR}/b*.ts $BA_ARGS"
run 2 "SUPABASE_URL=$PROD_URL node /tmp/scripts/b*.ts $BA_ARGS"
# Guards: absolute path with only fixed segments whose last directory is not scripts; relative globs under a fixed
# non-scripts leading folder.
run 0 "ls /var/log/* && pnpm test"
run 0 "npx prettier --check 'packages/*/src/*.ts'"
# 02 step 33 F4b follow-up guards (builder Deviation: any `scripts` directory segment counts). Parent-folder cwd form and
# a nested scripts folder stay blocked (fail closed); a relative glob under a fixed non-scripts folder stays allowed.
run 2 "SUPABASE_URL=$PROD_URL node wellnesspass/scripts/b*.ts $BA_ARGS"
run 2 "SUPABASE_URL=$PROD_URL node apps/scripts/b*.ts $BA_ARGS"
run 0 "ls apps/web/e2e/* && pnpm test"
# 02 step 33 final verifier F1: a directory part made only of . segments (and empty segments from //) is the cwd, which
# may be scripts/, so it counts (fail closed); .. anywhere counts too. Fixed non-scripts folders after ./ stay allowed.
run 2 "SUPABASE_URL=$PROD_URL node ././b* $BA_ARGS"
run 2 "SUPABASE_URL=$PROD_URL node ./././b* $BA_ARGS"
run 2 "SUPABASE_URL=$PROD_URL node .//./b* $BA_ARGS"
run 2 "SUPABASE_URL=$PROD_URL node ././/b*.ts $BA_ARGS"
run 2 "SUPABASE_URL=$PROD_URL node ././/scripts/../b*.ts $BA_ARGS"
run 0 "ls ./apps/* && pnpm test"
run 0 "ls ././apps/* && pnpm test"
# 04 step A12 (AC-20, spec l.291, plan I-1; owner OK 6 Dec to extend the hook): scripts/seed-center-menu.ts gets the same
# gate as bootstrap-platform-admin.ts: blocked (exit 2) without an inline local/dev SUPABASE_URL, for every wrapper
# form and look-alike URL (--confirm-env is the script's own guard, not the owner's OK); local / dev allowed; commands
# that only read the file allowed. Red before the hook edit: the hook exits 0 for every seed-center-menu command.
SM_ARGS="--slug e2e-center"
run 2 "SUPABASE_URL=$PROD_URL node scripts/seed-center-menu.ts $SM_ARGS"
run 2 "SUPABASE_URL=$PROD_URL SUPABASE_SERVICE_ROLE_KEY=x node scripts/seed-center-menu.ts $SM_ARGS --confirm-env=rryzbijeosprdxpscxsx"
run 2 "SUPABASE_URL='$PROD_URL' node scripts/seed-center-menu.ts $SM_ARGS"
run 2 "SUPABASE_URL=\"$PROD_URL\" node scripts/seed-center-menu.ts $SM_ARGS"
# no inline SUPABASE_URL (the environment may hold any target): blocked
run 2 "node scripts/seed-center-menu.ts $SM_ARGS"
run 2 "SUPABASE_SERVICE_ROLE_KEY=x node scripts/seed-center-menu.ts $SM_ARGS"
run 2 "npx tsx scripts/seed-center-menu.ts $SM_ARGS"
run 2 "pnpm exec tsx scripts/seed-center-menu.ts $SM_ARGS"
run 2 "cd scripts && node seed-center-menu.ts $SM_ARGS"
# wrapper variants (as 02 step 33 F1)
for U in "$PROD_URL"; do
  run 2 "bash -c 'SUPABASE_URL=$U node scripts/seed-center-menu.ts $SM_ARGS'"
  run 2 "SUPABASE_URL=$U bash -c 'node scripts/seed-center-menu.ts $SM_ARGS'"
  run 2 "sh -c \"SUPABASE_URL=$U node scripts/seed-center-menu.ts $SM_ARGS\""
  run 2 "SUPABASE_URL=$U sh -c \"node scripts/seed-center-menu.ts $SM_ARGS\""
  run 2 "SUPABASE_URL=$U /usr/bin/node scripts/seed-center-menu.ts $SM_ARGS"
  run 2 "SUPABASE_URL=$U \"\$(which node)\" scripts/seed-center-menu.ts $SM_ARGS"
  run 2 "SUPABASE_URL=$U \$(which node) scripts/seed-center-menu.ts $SM_ARGS"
  run 2 "SUPABASE_URL=$U env node scripts/seed-center-menu.ts $SM_ARGS"
  run 2 "SUPABASE_URL=$U npx tsx ./scripts/seed-center-menu.ts $SM_ARGS"
  run 2 "SUPABASE_URL=$U node /home/claude/wellnesspass/scripts/seed-center-menu.ts $SM_ARGS"
  run 2 "SUPABASE_URL=$LOCAL_URL bash -c 'SUPABASE_URL=$U /usr/bin/node scripts/seed-center-menu.ts $SM_ARGS'"
  run 2 "SUPABASE_URL=$LOCAL_URL node scripts/seed-fixtures.ts && SUPABASE_URL=$U node scripts/seed-center-menu.ts $SM_ARGS"
  # globs that can expand to the script (F4b rule: directory part scripts/, ., $, ~, .. or an absolute glob)
  run 2 "SUPABASE_URL=$U node scripts/seed-center-*.ts $SM_ARGS"
  run 2 "SUPABASE_URL=$U node scripts/seed-c*.ts $SM_ARGS"
  run 2 "SUPABASE_URL=$U node ./scripts/seed-center-menu.t? $SM_ARGS"
  run 2 "cd scripts && SUPABASE_URL=$U node ./seed-c*.ts $SM_ARGS"
  run 2 "SUPABASE_URL=$U node \$PWD/scripts/seed-c*.ts $SM_ARGS"
  run 2 "SUPABASE_URL=$U node ~/wellnesspass/scripts/seed-c* $SM_ARGS"
  run 2 "SUPABASE_URL=$U node apps/../scripts/seed-c*.ts $SM_ARGS"
  run 2 "SUPABASE_URL=$U node /abs/path/*/seed-c*.ts $SM_ARGS"
done
# look-alike targets (verifier F3 list)
run 2 "SUPABASE_URL=https://ywubiirafqprhipoihak.supabase.co.evil.com node scripts/seed-center-menu.ts $SM_ARGS"
run 2 "SUPABASE_URL=https://ywubiirafqprhipoihak.supabase.com node scripts/seed-center-menu.ts $SM_ARGS"
run 2 "SUPABASE_URL=https://ywubiirafqprhipoihak.supabase.co@rryzbijeosprdxpscxsx.supabase.co node scripts/seed-center-menu.ts $SM_ARGS"
run 2 "SUPABASE_URL=http://127.0.0.1:1@x.supabase.co node scripts/seed-center-menu.ts $SM_ARGS"
run 2 "SUPABASE_URL=http://localhost.evil.com:54321 node scripts/seed-center-menu.ts $SM_ARGS"
run 2 "SUPABASE_URL=http://ywubiirafqprhipoihak.supabase.co node scripts/seed-center-menu.ts $SM_ARGS"
# Guards: the same forms against local / dev stay allowed; commands that only read the file stay allowed.
for U in "$LOCAL_URL" "$DEV_URL"; do
  run 0 "SUPABASE_URL=$U node scripts/seed-center-menu.ts $SM_ARGS"
  run 0 "bash -c 'SUPABASE_URL=$U node scripts/seed-center-menu.ts $SM_ARGS'"
  run 0 "SUPABASE_URL=$U bash -c 'node scripts/seed-center-menu.ts $SM_ARGS'"
  run 0 "sh -c \"SUPABASE_URL=$U node scripts/seed-center-menu.ts $SM_ARGS\""
  run 0 "SUPABASE_URL=$U /usr/bin/node scripts/seed-center-menu.ts $SM_ARGS"
  run 0 "SUPABASE_URL=$U \"\$(which node)\" scripts/seed-center-menu.ts $SM_ARGS"
  run 0 "SUPABASE_URL=$U node scripts/seed-center-*.ts $SM_ARGS"
  run 0 "SUPABASE_URL=$U npx tsx ./scripts/seed-center-menu.ts $SM_ARGS"
done
run 0 "cat scripts/seed-center-menu.ts"
run 0 "git diff scripts/seed-center-menu.ts"
run 0 "git add scripts/seed-center-menu.ts scripts/menu-default.ts"
run 0 "grep -n slug scripts/seed-center-menu.ts"
# the bootstrap rule is unchanged by the extension (spot checks; the full block is above)
run 2 "SUPABASE_URL=$PROD_URL node scripts/bootstrap-platform-admin.ts $BA_ARGS"
run 0 "SUPABASE_URL=$DEV_URL node scripts/bootstrap-platform-admin.ts $BA_ARGS"
[ "$fail" = 0 ] && echo "production-gate: all cases pass" || { echo "production-gate: FAILURES"; exit 1; }
