#!/usr/bin/env bash
# Smoke test for event-service (default http://127.0.0.1:8091, override with EVENT_URL).
# Usage from repo root: bash services/event-service/scripts/smoke.sh
# Bodies are written to a file first: curl on Windows mangles non-ASCII argv.
WORK=$(mktemp -d) && cd "$WORK" || exit 1
B=${EVENT_URL:-http://127.0.0.1:8091}
U=22222222-2222-4222-8222-222222222222
ORG=11111111-1111-4111-8111-111111111111
ORG2=33333333-3333-4333-8333-333333333333
SLUG="hoi-thao-soa-$RANDOM"
DEFAULT_VENUE='{"name":"Hội trường A","address":"227 Nguyễn Văn Cừ"}'
pass=0; fail=0
check() { # name expected actual detail
  if [ "$2" = "$3" ]; then pass=$((pass+1)); printf "PASS  %-44s %s\n" "$1" "$3";
  else fail=$((fail+1)); printf "FAIL  %-44s expected %s got %s\n      %s\n" "$1" "$2" "$3" "$4"; fi; }
req() { # method path [body] [noauth]
  local args=(-s -o resp.json -w "%{http_code}" -X "$1" "$B$2" -H "Content-Type: application/json")
  [ "$4" != noauth ] && args+=(-H "X-User-Id: $U")
  if [ -n "$3" ]; then printf '%s' "$3" > req.json; args+=(--data-binary @req.json); fi
  curl "${args[@]}"; }
body() { # org slug [starts] [ends] [venue] [extra-json-fields]
  local s="${3:-2026-12-20T09:00:00+07:00}" e="${4:-2026-12-20T17:00:00+07:00}" v="$5"
  [ -z "$v" ] && v="$DEFAULT_VENUE"
  printf '{"organization_id":"%s","title":"Hội thảo SOA 2026","slug":"%s","description":"Giới thiệu kiến trúc microservices","starts_at":"%s","ends_at":"%s","venue":%s%s}' "$1" "$2" "$s" "$e" "$v" "$6"; }
has() { grep -q "$1" resp.json && echo ok || echo no; }

check "GET /healthz" 200 "$(req GET /healthz "" noauth)"
check "GET /readyz (DB ok)" 200 "$(req GET /readyz "" noauth)"

check "POST hợp lệ -> 201" 201 "$(req POST /events "$(body $ORG $SLUG)")" "$(cat resp.json)"
echo "      body: $(cat resp.json)"
ID=$(sed -n 's/.*"event_id":"\([^"]*\)".*/\1/p' resp.json)

check "GET /events/{id} -> 200" 200 "$(req GET /events/$ID)" "$(cat resp.json)"
check "  starts_at đổi sang UTC (02:00Z)" ok "$(has '"starts_at":"2026-12-20T02:00:00.000Z"')" "$(cat resp.json)"
check "  status mặc định DRAFT" ok "$(has '"status":"DRAFT"')"
check "  created_by = X-User-Id" ok "$(has "\"created_by\":\"$U\"")"
check "  tiếng Việt lưu đúng UTF-8" ok "$(has 'Hội thảo SOA 2026')" "$(cat resp.json)"
check "  timezone mặc định Asia/Ho_Chi_Minh" ok "$(has '"timezone":"Asia/Ho_Chi_Minh"')"

check "Slug trùng cùng org -> 409" 409 "$(req POST /events "$(body $ORG $SLUG)")" "$(cat resp.json)"
check "  code = SLUG_TAKEN" ok "$(has SLUG_TAKEN)" "$(cat resp.json)"
check "Slug trùng nhưng KHÁC org -> 201" 201 "$(req POST /events "$(body $ORG2 $SLUG)")" "$(cat resp.json)"
check "Slug viết hoa được chuyển thường -> 201" 201 "$(req POST /events "$(body $ORG "UP-$SLUG")")" "$(cat resp.json)"
check "Thiếu X-User-Id -> 401" 401 "$(req POST /events "$(body $ORG a-$SLUG)" noauth)" "$(cat resp.json)"
check "X-User-Id không phải UUID -> 401" 401 "$(curl -s -o resp.json -w '%{http_code}' $B/events/$ID -H 'X-User-Id: abc')"
check "venue có key lạ -> 400" 400 "$(req POST /events "$(body $ORG v-$SLUG "" "" '{"name":"A","city":"HCM"}')")" "$(cat resp.json)"
check "venue là chuỗi -> 400" 400 "$(req POST /events "$(body $ORG w-$SLUG "" "" '"HCM"')")" "$(cat resp.json)"
check "venue rỗng {} -> 201" 201 "$(req POST /events "$(body $ORG e-$SLUG "" "" '{}')")" "$(cat resp.json)"
check "ends_at <= starts_at -> 400" 400 "$(req POST /events "$(body $ORG t-$SLUG 2026-12-20T17:00:00+07:00 2026-12-20T09:00:00+07:00)")" "$(cat resp.json)"
check "Kết thúc sau hơn 2 năm -> 400" 400 "$(req POST /events "$(body $ORG y-$SLUG 2029-01-01T09:00:00+07:00 2029-01-01T17:00:00+07:00)")" "$(cat resp.json)"
check "Thời gian thiếu offset -> 400" 400 "$(req POST /events "$(body $ORG o-$SLUG 2026-12-20T09:00:00 2026-12-20T17:00:00)")" "$(cat resp.json)"
check "timezone khác -> 400" 400 "$(req POST /events "$(body $ORG z-$SLUG "" "" "" ',"timezone":"UTC"')")" "$(cat resp.json)"
check "Field lạ (status) ngoài DTO -> 400" 400 "$(req POST /events "$(body $ORG f-$SLUG "" "" "" ',"status":"PUBLISHED"')")" "$(cat resp.json)"
check "Slug có khoảng trắng -> 400" 400 "$(req POST /events "$(body $ORG 'hoi thao')")" "$(cat resp.json)"
check "JSON hỏng -> 400" 400 "$(req POST /events '{"title":')" "$(cat resp.json)"
check "GET id không tồn tại -> 404" 404 "$(req GET /events/44444444-4444-4444-8444-444444444444)" "$(cat resp.json)"
check "GET id sai định dạng -> 404" 404 "$(req GET /events/abc)" "$(cat resp.json)"
check "  lỗi có envelope + request_id" ok "$(has '"request_id"')" "$(cat resp.json)"

cd / && rm -f "$WORK/req.json" "$WORK/resp.json" && rmdir "$WORK"
echo; echo "TỔNG: $pass PASS, $fail FAIL"
[ "$fail" -eq 0 ]
