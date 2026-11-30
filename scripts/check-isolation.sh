#!/usr/bin/env bash
# Fails (exit 1) if the corporate repo still references the family app's identity or production services.
# Run from anywhere:  bash scripts/check-isolation.sh
set -u
cd "$(dirname "$0")/.."
fail=0

# Patterns that must not appear anywhere in the source. (Family API host, family app ids, EAS owner/project.)
patterns=(
  'family-expense-tracker'
  'familyexpense'
  '5l2h\.onrender\.com'
  'aravindsiddy'
  '17be463c-fffd-44ff-908d-b7588b3549f3'
)
for p in "${patterns[@]}"; do
  hits=$(grep -rlIE "$p" . \
    --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=.yarn --exclude-dir=dist --exclude-dir=.turbo \
    --exclude=yarn.lock --exclude=check-isolation.sh 2>/dev/null)
  if [ -n "$hits" ]; then echo "LEAK: pattern $p in:"; echo "$hits" | head -5; fail=1; fi
done

# Only the git-ignored local .env and *.example files may exist.
while IFS= read -r f; do
  case "$f" in
    ./.env) ;;
    */.env.local) ;; # git-ignored local overrides
    *.example) ;;
    *) echo "WARN: unexpected env file $f"; fail=1 ;;
  esac
done < <(find . -name '.env*' -not -path '*/node_modules/*' 2>/dev/null)

# The mobile app must not hardcode a hosted API address.
if grep -nE "https?://[a-z0-9.-]+\.(onrender|vercel|herokuapp)\.(com|app)" apps/mobile/src/lib/api.ts apps/mobile/eas.json 2>/dev/null; then
  echo "LEAK: hardcoded hosted API address in mobile app"; fail=1
fi

if [ $fail -eq 0 ]; then echo "Isolation check passed."; else echo "Isolation check FAILED."; fi
exit $fail
