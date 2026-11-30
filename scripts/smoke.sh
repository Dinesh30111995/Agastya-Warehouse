#!/usr/bin/env bash
# =====================================================================
#  End-to-end smoke test against a running server.
#
#  Checks the guards, signs in, calls every endpoint, loads every page,
#  and downloads both exports. Read-only: every request is a GET except
#  the two auth POSTs.
#
#      # terminal 1
#      APP_ENV=staging npm start
#
#      # terminal 2
#      scripts/smoke.sh 4567 someone@agastya.org 'their-password'
#
#  Port defaults to 3000. Without an email and password the signed-out
#  checks still run, which is enough to prove the server is up and the
#  guards work.
# =====================================================================
set -uo pipefail

PORT="${1:-3000}"
EMAIL="${2:-}"
PASSWORD="${3:-}"
BASE="http://localhost:${PORT}"
JAR="$(mktemp)"
TMP="$(mktemp -d)"
trap 'rm -rf "$JAR" "$TMP"' EXIT

pass=0; fail=0
if [ -t 1 ]; then G=$'\033[32m'; R=$'\033[31m'; D=$'\033[2m'; B=$'\033[1m'; X=$'\033[0m';
else G=""; R=""; D=""; B=""; X=""; fi

head() { printf '\n%s%s%s\n' "$B" "$1" "$X"; printf '%s\n' "${1//?/-}"; }

# check <label> <expected-code> <curl args...>
check() {
  local label="$1" want="$2"; shift 2
  local out code time size
  out=$(curl -s -o "$TMP/body" -w '%{http_code} %{time_total} %{size_download}' "$@" 2>/dev/null)
  code=${out%% *}; time=$(echo "$out" | cut -d' ' -f2); size=$(echo "$out" | cut -d' ' -f3)
  if [ "$code" = "$want" ]; then
    pass=$((pass+1)); printf '  %sOK%s    %-46s %s %s(%ss, %sB)%s\n' "$G" "$X" "$label" "$code" "$D" "$time" "$size" "$X"
  else
    fail=$((fail+1)); printf '  %sFAIL%s  %-46s got %s, wanted %s\n' "$R" "$X" "$label" "$code" "$want"
    head -c 200 "$TMP/body" 2>/dev/null | sed 's/^/        /'; echo
  fi
}

printf '%sTarget%s %s\n' "$B" "$X" "$BASE"

# ---------------------------------------------------------------------
head 'Server reachable'
if ! curl -s -o /dev/null --max-time 5 "$BASE/login.html"; then
  printf '  %sFAIL%s  nothing answering on %s\n' "$R" "$X" "$BASE"
  printf '        Start it first:  APP_ENV=staging npm start\n'
  exit 1
fi
printf '  %sOK%s    responding\n' "$G" "$X"

# ---------------------------------------------------------------------
head 'Guards (signed out)'
check 'login page is public'            200 -H 'Accept: text/html' "$BASE/login.html"
check 'brand.js is public'              200 "$BASE/brand.js"
check 'API refuses'                     401 "$BASE/api/users"
check 'stylesheet is behind the guard'  401 "$BASE/app.css"
check 'unknown API path'                401 "$BASE/api/does-not-exist"
check 'page redirects to sign-in'       302 -H 'Accept: text/html' "$BASE/"

head 'Security headers'
hdrs=$(curl -s -D - -o /dev/null -H 'Accept: text/html' "$BASE/login.html")
for h in 'X-Frame-Options: DENY' 'X-Content-Type-Options: nosniff' \
         'Referrer-Policy' 'Cache-Control: no-store' 'Cross-Origin-Opener-Policy'; do
  if grep -qi "$h" <<<"$hdrs"; then
    pass=$((pass+1)); printf '  %sOK%s    %s\n' "$G" "$X" "$h"
  else
    fail=$((fail+1)); printf '  %sFAIL%s  missing: %s\n' "$R" "$X" "$h"
  fi
done
if grep -qi 'x-powered-by' <<<"$hdrs"; then
  fail=$((fail+1)); printf '  %sFAIL%s  x-powered-by is exposed\n' "$R" "$X"
else
  pass=$((pass+1)); printf '  %sOK%s    x-powered-by hidden\n' "$G" "$X"
fi

# ---------------------------------------------------------------------
if [ -z "$EMAIL" ]; then
  printf '\n%sNo credentials given, stopping after the signed-out checks.%s\n' "$D" "$X"
  printf '%sRe-run as: scripts/smoke.sh %s you@example.com '"'"'password'"'"'%s\n' "$D" "$PORT" "$X"
  printf '\n%s%d passed, %d failed%s\n' "$B" "$pass" "$fail" "$X"
  [ "$fail" -eq 0 ] || exit 1
  exit 0
fi

head 'Sign-in'
code=$(curl -s -c "$JAR" -o "$TMP/login" -w '%{http_code}' -X POST "$BASE/api/auth/login" \
  -H 'Content-Type: application/json' \
  --data-binary "$(printf '{"email":%s,"password":%s}' \
      "$(printf '%s' "$EMAIL" | sed 's/\\/\\\\/g; s/"/\\"/g; s/^/"/; s/$/"/')" \
      "$(printf '%s' "$PASSWORD" | sed 's/\\/\\\\/g; s/"/\\"/g; s/^/"/; s/$/"/')")")

if [ "$code" != "200" ]; then
  fail=$((fail+1))
  printf '  %sFAIL%s  sign-in returned %s\n' "$R" "$X" "$code"
  sed 's/^/        /' "$TMP/login"; echo
  if [ "$code" = "403" ]; then
    printf '        %sThis address is not in AUTH_ALLOWED_EMAILS. Add it, or set that\n' "$D"
    printf '        variable empty to allow any account.%s\n' "$X"
  elif [ "$code" = "429" ]; then
    printf '        %sLocked out by the throttle. Wait 15 minutes or restart the server\n' "$D"
    printf '        (the counters are in memory).%s\n' "$X"
  fi
  printf '\n%s%d passed, %d failed%s\n' "$B" "$pass" "$fail" "$X"
  exit 1
fi
pass=$((pass+1))
printf '  %sOK%s    signed in as %s\n' "$G" "$X" "$EMAIL"
grep -q 'HttpOnly' "$JAR" 2>/dev/null \
  && { pass=$((pass+1)); printf '  %sOK%s    session cookie is HttpOnly\n' "$G" "$X"; } \
  || { fail=$((fail+1)); printf '  %sFAIL%s  cookie is not HttpOnly\n' "$R" "$X"; }

python3 -c 'import json,sys; u=json.load(open(sys.argv[1]))["user"]; print("        id=%s  name=%s  role=%s  region=%s" % (u["id"],u["name"],u.get("roleCode"),u.get("region")))' "$TMP/login" 2>/dev/null || true

TOKEN=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["csrfToken"])' "$TMP/login" 2>/dev/null || echo '')

# ---------------------------------------------------------------------
head 'CSRF'
check 'POST without a token is refused'  403 -b "$JAR" -X POST "$BASE/api/auth/logout"
check 'POST with a wrong token refused'  403 -b "$JAR" -X POST "$BASE/api/auth/logout" -H 'X-CSRF-Token: wrong'

# ---------------------------------------------------------------------
head 'Data API'
check 'auth/me'                 200 -b "$JAR" "$BASE/api/auth/me"
check 'auth/stats'              200 -b "$JAR" "$BASE/api/auth/stats"
check 'users'                   200 -b "$JAR" "$BASE/api/users?pageSize=10"
check 'users/facets'            200 -b "$JAR" "$BASE/api/users/facets"
check 'users.csv'               200 -b "$JAR" "$BASE/api/users.csv"
check 'audit-overview'          200 -b "$JAR" "$BASE/api/audit-overview"
check 'audit-sources'           200 -b "$JAR" "$BASE/api/audit-sources"
check 'audit-records'           200 -b "$JAR" "$BASE/api/audit-records?source=structured"
check 'volunteer-dashboard'     200 -b "$JAR" "$BASE/api/volunteer-dashboard"
check 'volunteer-trend'         200 -b "$JAR" "$BASE/api/volunteer-trend?range=12m&metric=students"
check 'volunteer-organisations' 200 -b "$JAR" "$BASE/api/volunteer-organisations?pageSize=10"
check 'volunteer-export/preview' 200 -b "$JAR" "$BASE/api/volunteer-export/preview?scope=all"

head 'Pages'
for p in / /volunteers.html /audits.html /cohort.html /batch-distribution.html; do
  check "$p" 200 -b "$JAR" -H 'Accept: text/html' "$BASE$p"
done

# ---------------------------------------------------------------------
head 'Exports'
curl -s -b "$JAR" -o "$TMP/u.csv" "$BASE/api/users.csv"
rows=$(( $(wc -l < "$TMP/u.csv") - 1 ))
# Byte comparison in Python: grep cannot be trusted on binary across locales.
if python3 -c 'import sys; sys.exit(0 if open(sys.argv[1],"rb").read(3)==b"\xef\xbb\xbf" else 1)' "$TMP/u.csv"; then
  pass=$((pass+1)); printf '  %sOK%s    users.csv has a UTF-8 BOM            %s rows\n' "$G" "$X" "$rows"
else
  fail=$((fail+1)); printf '  %sFAIL%s  users.csv is missing the BOM\n' "$R" "$X"
fi
if python3 -c 'import sys; d=open(sys.argv[1],"rb").read(); b=d[3:] if d[:3]==b"\xef\xbb\xbf" else d; sys.exit(0 if b[:2]!=b"ID" else 1)' "$TMP/u.csv"; then
  pass=$((pass+1)); printf '  %sOK%s    users.csv will not be mistaken for SYLK\n' "$G" "$X"
else
  fail=$((fail+1)); printf '  %sFAIL%s  users.csv starts with ID - Excel/WPS will refuse it\n' "$R" "$X"
fi

printf '  %s...generating the volunteer workbook, this can take a few seconds%s\n' "$D" "$X"
check 'volunteer-export.xlsx' 200 -b "$JAR" "$BASE/api/volunteer-export.xlsx?scope=all"
curl -s -b "$JAR" -o "$TMP/v.xlsx" "$BASE/api/volunteer-export.xlsx?scope=all"
if python3 -c 'import zipfile,sys; zipfile.ZipFile(sys.argv[1]).namelist()' "$TMP/v.xlsx" 2>/dev/null; then
  pass=$((pass+1)); printf '  %sOK%s    workbook opens as a valid xlsx      %sB\n' "$G" "$X" "$(wc -c < "$TMP/v.xlsx")"
else
  fail=$((fail+1)); printf '  %sFAIL%s  workbook is not a readable xlsx\n' "$R" "$X"
fi

# ---------------------------------------------------------------------
head 'Sign out'
if [ -n "$TOKEN" ]; then
  check 'logout with a valid token' 200 -b "$JAR" -X POST "$BASE/api/auth/logout" -H "X-CSRF-Token: $TOKEN"
  check 'session is dead afterwards' 401 -b "$JAR" "$BASE/api/users"
fi

printf '\n%s%d passed, %d failed%s\n' "$B" "$pass" "$fail" "$X"
[ "$fail" -eq 0 ] || exit 1
