#!/usr/bin/env bash
set -euo pipefail
: "${BASE_URL:?Set BASE_URL, e.g. https://your-app.vercel.app}"
JAR1=$(mktemp); JAR2=$(mktemp); JARA=$(mktemp); JARL=$(mktemp); PDF=$(mktemp --suffix=.pdf)
trap 'rm -f "$JAR1" "$JAR2" "$JARA" "$JARL" "$PDF" /tmp/po-rule-body' EXIT
request(){ local expected="$1"; shift; local code; code=$(curl -sS -o /tmp/po-rule-body -w '%{http_code}' "$@"); if [[ "$code" != "$expected" ]]; then echo "FAIL expected $expected, got $code: $(cat /tmp/po-rule-body)"; exit 1; fi; echo "PASS HTTP $expected"; }
login(){ curl -fsS -c "$2" -H 'Content-Type: application/json' -d "{\"username\":\"$1\",\"password\":\"$3\"}" "$BASE_URL/api/auth/login" >/dev/null; }
request 401 "$BASE_URL/api/pos"
login creator1 "$JAR1" 'Creator@123'; login creator2 "$JAR2" 'Creator@123'; login approver1 "$JARA" 'Approver@123'; login lead1 "$JARL" 'Lead@123'
STAMP=$(date +%s)
create_po(){ local jar="$1"; local no="$2"; curl -fsS -b "$jar" -H 'Content-Type: application/json' -d "{\"po_number\":\"VERIFY-$no-$STAMP\",\"po_date\":\"2026-11-28\",\"vendor_name\":\"Verify Vendor\",\"total_paise\":10000,\"items\":[{\"description\":\"Test item\",\"qty\":1,\"unit_price_paise\":10000,\"line_total_paise\":10000}]}" "$BASE_URL/api/pos"; }
CREATED=$(create_po "$JAR1" creator1); ID=$(node -e 'let x="";process.stdin.on("data",d=>x+=d).on("end",()=>console.log(JSON.parse(x).po.id))' <<<"$CREATED")
request 403 -b "$JAR1" -H 'Content-Type: application/json' -d '{"decision":"APPROVE"}' "$BASE_URL/api/pos/$ID/decision"
request 404 -b "$JAR2" "$BASE_URL/api/pos/$ID"
request 400 -b "$JARA" -H 'Content-Type: application/json' -d '{"decision":"REJECT","reason":" "}' "$BASE_URL/api/pos/$ID/decision"
LEAD_CREATED=$(create_po "$JARL" lead1); LEAD_ID=$(node -e 'let x="";process.stdin.on("data",d=>x+=d).on("end",()=>console.log(JSON.parse(x).po.id))' <<<"$LEAD_CREATED")
request 403 -b "$JARL" -H 'Content-Type: application/json' -d '{"decision":"APPROVE"}' "$BASE_URL/api/pos/$LEAD_ID/decision"
# Minimal PDF accepted by the route's signature gate; the workflow does not parse it at submit time.
printf '%%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%%%EOF\n' > "$PDF"
curl -fsS -b "$JAR1" -F "file=@$PDF;type=application/pdf" "$BASE_URL/api/pos/$ID/pdf" >/dev/null
request 200 -b "$JAR1" -X POST "$BASE_URL/api/pos/$ID/submit"
request 409 -b "$JAR1" -X PATCH -H 'Content-Type: application/json' -d '{"po_number":"VERIFY-EDIT","po_date":"2026-11-28","vendor_name":"Verify Vendor","total_paise":10000,"items":[{"description":"Test item","qty":1,"unit_price_paise":10000}]}' "$BASE_URL/api/pos/$ID"
request 200 -b "$JARA" -H 'Content-Type: application/json' -d '{"decision":"APPROVE"}' "$BASE_URL/api/pos/$ID/decision"
request 409 -b "$JARA" -H 'Content-Type: application/json' -d '{"decision":"APPROVE"}' "$BASE_URL/api/pos/$ID/decision"
echo "All automated permission/workflow rules passed."
