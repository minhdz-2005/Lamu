#!/usr/bin/env bash
# Smoke test for event-service (default http://127.0.0.1:8091, override with EVENT_URL).
# Usage from repo root (Git Bash): bash services/event-service/scripts/smoke.sh
# From PowerShell: & "C:\Program Files\Git\bin\bash.exe" services/event-service/scripts/smoke.sh
# Bodies are written to a file first: curl on Windows mangles non-ASCII argv.
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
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
RUN_ID="smoke-$RANDOM$RANDOM"
req() { # method path [body] [noauth] [idempotency-key|nokey]
  local args=(-s -o resp.json -w "%{http_code}" -X "$1" "$B$2" -H "Content-Type: application/json")
  [ "$4" != noauth ] && args+=(-H "X-User-Id: $U")
  # POST is not idempotent: every POST carries a fresh Idempotency-Key unless
  # the test passes its own key, or "nokey" to send none. req runs inside $(...)
  # subshells, so the key comes from the clock, not from a shell counter.
  if [ "$1" = POST ] && [ "$5" != nokey ]; then
    args+=(-H "Idempotency-Key: ${5:-$RUN_ID-$(date +%s%N)-$RANDOM}")
  fi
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

# --- Danh sách theo tổ chức, publish, cancel. Org mới mỗi lần chạy để đếm chính xác.
ORG3=$(printf '%08x-%04x-4%03x-8%03x-%04x%08x' $((RANDOM*32768+RANDOM)) $RANDOM $((RANDOM%4096)) $((RANDOM%4096)) $RANDOM $((RANDOM*32768+RANDOM)))
L="/organizations/$ORG3/events"
items() { grep -o '"slug"' resp.json | wc -l | tr -d ' '; }
total() { sed -n 's/.*"total":\([0-9]*\).*/\1/p' resp.json; }
idof() { sed -n 's/.*"event_id":"\([^"]*\)".*/\1/p' resp.json; }
req POST /events "$(body $ORG3 ev-a 2026-12-20T09:00:00+07:00 2026-12-20T17:00:00+07:00)" >/dev/null; A=$(idof)
req POST /events "$(body $ORG3 ev-b 2026-12-22T09:00:00+07:00 2026-12-22T17:00:00+07:00)" >/dev/null; BB=$(idof)
req POST /events "$(body $ORG3 ev-c 2026-12-25T09:00:00+07:00 2026-12-25T17:00:00+07:00)" >/dev/null

check "LIST org -> 200" 200 "$(req GET "$L")" "$(cat resp.json)"
check "  total = 3" 3 "$(total)"
check "  sắp theo starts_at (ev-a đứng đầu)" ok "$(grep -q '"items":\[{"id":"[^"]*","title":"[^"]*","slug":"ev-a"' resp.json && echo ok || echo no)" "$(cat resp.json)"
check "LIST limit=2 -> 2 item, total vẫn 3" "2/3" "$(req GET "$L?limit=2" >/dev/null; echo "$(items)/$(total)")"
check "LIST offset=2 -> 1 item" 1 "$(req GET "$L?offset=2" >/dev/null; items)"
check "LIST from=21/12 -> 2" 2 "$(req GET "$L?from=2026-12-21T00:00:00%2B07:00" >/dev/null; total)" "$(cat resp.json)"
check "LIST from=21/12&to=23/12 -> 1" 1 "$(req GET "$L?from=2026-12-21T00:00:00%2B07:00&to=2026-12-23T00:00:00%2B07:00" >/dev/null; total)"
check "LIST status=PUBLISHED (chưa có) -> 0" 0 "$(req GET "$L?status=PUBLISHED" >/dev/null; total)"
check "LIST status lạ -> 400" 400 "$(req GET "$L?status=OPEN")"
check "LIST limit=0 -> 400" 400 "$(req GET "$L?limit=0")"
check "LIST limit=101 -> 400" 400 "$(req GET "$L?limit=101")"
check "LIST query lạ -> 400" 400 "$(req GET "$L?page=1")"
check "LIST from thiếu offset -> 400" 400 "$(req GET "$L?from=2026-12-21T00:00:00")"
check "LIST to <= from -> 400" 400 "$(req GET "$L?from=2026-12-22T00:00:00Z&to=2026-12-21T00:00:00Z")"
check "LIST orgId sai định dạng -> 404" 404 "$(req GET /organizations/abc/events)"
check "LIST thiếu X-User-Id -> 401" 401 "$(req GET "$L" "" noauth)"

check "PUBLISH DRAFT -> 200" 200 "$(req POST /events/$A/publish)" "$(cat resp.json)"
check "  body status PUBLISHED" ok "$(has '"status":"PUBLISHED"')"
req GET /events/$A >/dev/null
check "  GET: version tăng lên 2" ok "$(has '"version":2')" "$(cat resp.json)"
check "  GET: published_at đã có" ok "$(grep -q '"published_at":"20' resp.json && echo ok || echo no)"
check "PUBLISH lần 2 -> 409 CONFLICT" 409 "$(req POST /events/$A/publish)" "$(cat resp.json)"
check "LIST status=PUBLISHED -> 1" 1 "$(req GET "$L?status=PUBLISHED" >/dev/null; total)"
check "PUBLISH id không tồn tại -> 404" 404 "$(req POST /events/44444444-4444-4444-8444-444444444444/publish)"
check "PUBLISH thiếu X-User-Id -> 401" 401 "$(req POST /events/$A/publish "" noauth)"

check "CANCEL thiếu reason -> 400" 400 "$(req POST /events/$A/cancel '{}')"
check "CANCEL reason toàn khoảng trắng -> 400" 400 "$(req POST /events/$A/cancel '{"reason":"   "}')"
check "CANCEL reason 301 ký tự -> 400" 400 "$(req POST /events/$A/cancel "{\"reason\":\"$(printf 'x%.0s' $(seq 301))\"}")"
check "CANCEL PUBLISHED -> 200" 200 "$(req POST /events/$A/cancel '{"reason":"Diễn giả ốm"}')" "$(cat resp.json)"
req GET /events/$A >/dev/null
check "  GET: CANCELLED + lý do lưu UTF-8" ok "$(grep -q '"status":"CANCELLED"' resp.json && grep -q 'Diễn giả ốm' resp.json && echo ok || echo no)" "$(cat resp.json)"
check "CANCEL lần 2 -> 409" 409 "$(req POST /events/$A/cancel '{"reason":"x"}')"
check "PUBLISH event đã hủy -> 409" 409 "$(req POST /events/$A/publish)"
check "CANCEL DRAFT -> 200" 200 "$(req POST /events/$BB/cancel '{"reason":"Dời lịch"}')" "$(cat resp.json)"

# --- PATCH /events/{id} với If-Match = version đang đọc được.
patch() { # id if-match body
  printf '%s' "$3" > req.json
  if [ -n "$2" ]; then curl -s -o resp.json -w '%{http_code}' -X PATCH "$B/events/$1" -H 'Content-Type: application/json' -H "X-User-Id: $U" -H "If-Match: $2" --data-binary @req.json
  else curl -s -o resp.json -w '%{http_code}' -X PATCH "$B/events/$1" -H 'Content-Type: application/json' -H "X-User-Id: $U" --data-binary @req.json; fi; }
ver() { sed -n 's/.*"version":\([0-9]*\).*/\1/p' resp.json; }
req POST /events "$(body $ORG3 "pub-$SLUG" 2026-12-26T09:00:00+07:00 2026-12-26T17:00:00+07:00)" >/dev/null; P=$(idof)
check "PATCH thiếu If-Match -> 400" 400 "$(patch $P "" '{"title":"Mới"}')"
check "PATCH If-Match không phải số -> 400" 400 "$(patch $P abc '{"title":"Mới"}')"
check "PATCH If-Match lệch version -> 409" 409 "$(patch $P 9 '{"title":"Mới"}')" "$(cat resp.json)"
check "PATCH body rỗng -> 400" 400 "$(patch $P 1 '{}')"
check "PATCH field lạ (status) -> 400" 400 "$(patch $P 1 '{"status":"PUBLISHED"}')"
check "PATCH DRAFT đổi title -> 200" 200 "$(patch $P 1 '{"title":"Ngày hội SOA"}')" "$(cat resp.json)"
check "  version 1 -> 2" 2 "$(ver)"
check "PATCH không đổi gì -> 200, giữ version 2" "200/2" "$(c=$(patch $P 2 '{"title":"Ngày hội SOA"}'); echo "$c/$(ver)")"
check "PATCH DRAFT đổi giờ (If-Match có ngoặc kép) -> 200" 200 "$(patch $P '"2"' '{"starts_at":"2026-12-27T09:00:00+07:00","ends_at":"2026-12-27T17:00:00+07:00"}')" "$(cat resp.json)"
check "PATCH ends_at <= starts_at -> 400" 400 "$(patch $P 3 '{"ends_at":"2026-12-27T08:00:00+07:00"}')"
check "PATCH slug trùng trong org -> 409 SLUG_TAKEN" ok "$(c=$(patch $P 3 '{"slug":"ev-c"}'); [ "$c" = 409 ] && has SLUG_TAKEN)" "$(cat resp.json)"
check "PATCH id sai định dạng -> 404" 404 "$(patch abc 1 '{"title":"x"}')"
req POST /events/$P/publish >/dev/null
check "PATCH PUBLISHED đổi title -> 200 (version 5)" "200/5" "$(c=$(patch $P 4 "{\"title\":\"Ngày hội $SLUG\"}"); echo "$c/$(ver)")" "$(cat resp.json)"
check "PATCH PUBLISHED đổi giờ -> 409 TIME_LOCKED" ok "$(c=$(patch $P 5 '{"starts_at":"2026-12-27T10:00:00+07:00"}'); [ "$c" = 409 ] && has TIME_LOCKED)" "$(cat resp.json)"
check "PATCH PUBLISHED đổi slug -> 409" 409 "$(patch $P 5 '{"slug":"khac-han"}')"
check "PATCH PUBLISHED đổi venue -> 200" 200 "$(patch $P 5 '{"venue":{"name":"Hội trường B"}}')" "$(cat resp.json)"
check "PATCH event đã hủy -> 409" 409 "$(patch $A 3 '{"title":"x"}')" "$(cat resp.json)"

# --- API công khai: không cần X-User-Id, chỉ thấy event đã publish.
check "PUBLIC list theo q -> 200" 200 "$(req GET "/public/events?q=$SLUG" "" noauth)" "$(cat resp.json)"
check "  chỉ event đã publish (1)" 1 "$(total)" "$(cat resp.json)"
check "  item có organization_id, không có description" ok "$(grep -q '"organization_id"' resp.json && ! grep -q '"description"' resp.json && echo ok || echo no)"
check "PUBLIC q viết HOA vẫn khớp slug" 1 "$(req GET "/public/events?q=$(echo "$SLUG" | tr a-z A-Z)" "" noauth >/dev/null; total)"
check "PUBLIC q=% không khớp tất cả" 0 "$(req GET "/public/events?q=%25" "" noauth >/dev/null; total)" "$(cat resp.json)"
check "PUBLIC q=_ không khớp tất cả" 0 "$(req GET "/public/events?q=_" "" noauth >/dev/null; total)"
check "PUBLIC from sau event -> 0" 0 "$(req GET "/public/events?q=$SLUG&from=2027-01-01T00:00:00Z" "" noauth >/dev/null; total)"
check "PUBLIC query lạ -> 400" 400 "$(req GET "/public/events?status=DRAFT" "" noauth)"
check "PUBLIC limit=0 -> 400" 400 "$(req GET "/public/events?limit=0" "" noauth)"
check "PUBLIC q dài 101 -> 400" 400 "$(req GET "/public/events?q=$(printf 'a%.0s' $(seq 101))" "" noauth)"
check "PUBLIC detail theo slug -> 200" 200 "$(req GET "/public/events/pub-$SLUG" "" noauth)" "$(cat resp.json)"
check "  có id/status, không lộ created_by/version" ok "$(grep -q "\"id\":\"$P\"" resp.json && grep -q '"status":"PUBLISHED"' resp.json && ! grep -q 'created_by\|"version"' resp.json && echo ok || echo no)" "$(cat resp.json)"
check "PUBLIC detail event DRAFT -> 404" 404 "$(req GET "/public/events/$SLUG" "" noauth)"
check "PUBLIC detail slug sai định dạng -> 404" 404 "$(req GET "/public/events/A_B" "" noauth)"
req POST /events/$P/cancel '{"reason":"Kiểm thử trang công khai"}' >/dev/null
check "PUBLIC detail event đã hủy sau publish -> 200 CANCELLED" ok "$(c=$(req GET "/public/events/pub-$SLUG" "" noauth); [ "$c" = 200 ] && has '"status":"CANCELLED"')" "$(cat resp.json)"
check "PUBLIC list không còn event đã hủy" 0 "$(req GET "/public/events?q=$SLUG" "" noauth >/dev/null; total)"

# --- Idempotency-Key: POST gọi lại với cùng key trả kết quả cũ, không chạy lại.
K="$RUN_ID-idem"
check "POST thiếu Idempotency-Key -> 400" ok "$(c=$(req POST /events "$(body $ORG3 "idem-$SLUG")" "" nokey); [ "$c" = 400 ] && has IDEMPOTENCY_KEY_REQUIRED)" "$(cat resp.json)"
check "POST Idempotency-Key sai định dạng -> 400" 400 "$(req POST /events "$(body $ORG3 "idem-$SLUG")" "" 'có dấu cách')"
check "POST lần 1 với key -> 201" 201 "$(req POST /events "$(body $ORG3 "idem-$SLUG")" "" "$K")" "$(cat resp.json)"
FIRST=$(idof)
check "POST lặp cùng key, cùng body -> 201 cùng event_id" "201/$FIRST" "$(c=$(req POST /events "$(body $ORG3 "idem-$SLUG")" "" "$K"); echo "$c/$(idof)")" "$(cat resp.json)"
check "POST cùng key nhưng body khác -> 409" 409 "$(req POST /events "$(body $ORG3 "idem2-$SLUG")" "" "$K")" "$(cat resp.json)"
check "PUBLISH lặp cùng key -> 200 cả hai lần" "200/200" "$(a=$(req POST /events/$FIRST/publish "" "" "$K-pub"); b=$(req POST /events/$FIRST/publish "" "" "$K-pub"); echo "$a/$b")" "$(cat resp.json)"
check "PUBLISH key mới sau khi đã publish -> 409" 409 "$(req POST /events/$FIRST/publish)"
check "CANCEL lặp cùng key -> 200 cả hai lần" "200/200" "$(a=$(req POST /events/$FIRST/cancel '{"reason":"Trùng lịch"}' "" "$K-can"); b=$(req POST /events/$FIRST/cancel '{"reason":"Trùng lịch"}' "" "$K-can"); echo "$a/$b")"

# D09: API nội bộ cho Identity, trả tổ chức sở hữu event (kể cả DRAFT), không cần X-User-Id.
check "D09: context event DRAFT -> 200" 200 "$(req GET /internal/events/$ID/authorization-context "" noauth)" "$(cat resp.json)"
check "  đúng event_id + organization_id" ok "$(grep -q "{\"event_id\":\"$ID\",\"organization_id\":\"$ORG\"}" resp.json && echo ok || echo no)" "$(cat resp.json)"
check "D09: id không tồn tại -> 404" 404 "$(req GET /internal/events/44444444-4444-4444-8444-444444444444/authorization-context "" noauth)"
check "D09: id sai định dạng -> 400" 400 "$(req GET /internal/events/abc/authorization-context "" noauth)" "$(cat resp.json)"

# Outbox: cần Docker Compose ở thư mục gốc repo; đặt SKIP_DB=1 để bỏ qua.
if [ -z "$SKIP_DB" ] && command -v docker >/dev/null; then
  sql() { (cd "$ROOT" && docker compose exec -T event-db sh -c "psql -U \"\$POSTGRES_USER\" -d \"\${POSTGRES_DB:-event_db}\" -tAc \"$1\"") 2>/dev/null | tr -d '\r '; }
  check "OUTBOX: EventPublished cho A = 1" 1 "$(sql "select count(*) from outbox_events where aggregate_id='$A' and event_type='EventPublished'")"
  check "OUTBOX: EventCancelled cho A = 1" 1 "$(sql "select count(*) from outbox_events where aggregate_id='$A' and event_type='EventCancelled'")"
  check "OUTBOX: hủy DRAFT không phát event" 0 "$(sql "select count(*) from outbox_events where aggregate_id='$BB'")"
  check "OUTBOX: payload có cancelled_reason" 1 "$(sql "select count(*) from outbox_events where aggregate_id='$A' and payload ? 'cancelled_reason'")"
  check "OUTBOX: sửa khi DRAFT không phát, sau publish phát 2 EventUpdated" 2 "$(sql "select count(*) from outbox_events where aggregate_id='$P' and event_type='EventUpdated'")"
  check "OUTBOX: EventUpdated không có organization_id" 0 "$(sql "select count(*) from outbox_events where aggregate_id='$P' and event_type='EventUpdated' and payload ? 'organization_id'")"
  # Mọi dòng outbox của lần chạy này phải khớp JSON Schema trong shared/contracts/events.
  (cd "$ROOT" && docker compose exec -T event-db sh -c "psql -U \"\$POSTGRES_USER\" -d \"\${POSTGRES_DB:-event_db}\" -tAc \"select json_build_object('event_id',event_id,'event_type',event_type,'version',version,'occurred_at',occurred_at,'aggregate_type',aggregate_type,'aggregate_id',aggregate_id,'producer',producer,'payload',payload) from outbox_events where aggregate_id in ('$A','$P')\"") 2>/dev/null | tr -d '\r' > "$WORK/outbox.jsonl"
  check "OUTBOX: 6 dòng khớp JSON Schema v1" ok "$(cd "$ROOT" && node scripts/check-event-messages.cjs --from-db "$WORK/outbox.jsonl" 2>&1 | grep -q '6 outbox rows' && echo ok || node scripts/check-event-messages.cjs --from-db "$WORK/outbox.jsonl" 2>&1 | tail -1)"
  rm -f "$WORK/outbox.jsonl"
  check "OUTBOX: correlation_id = X-Request-Id của request gốc" 0 "$(sql "select count(*) from outbox_events where aggregate_id in ('$A','$P') and correlation_id is null")"
  check "IDEMPOTENCY: chỉ 1 event được tạo cho key lặp" 1 "$(sql "select count(*) from events where slug='idem-$SLUG'")"
  check "IDEMPOTENCY: publish lặp chỉ ghi 1 EventPublished" 1 "$(sql "select count(*) from outbox_events where aggregate_id='$FIRST' and event_type='EventPublished'")"
  # Worker (tùy chọn): nếu event-worker đang chạy, outbox của lần chạy này phải về SENT.
  if (cd "$ROOT" && docker compose ps --status running event-worker 2>/dev/null | grep -q event-worker); then
    ids="'$A','$P','$FIRST'"; left=1
    for _ in $(seq 30); do left=$(sql "select count(*) from outbox_events where aggregate_id in ($ids) and status<>'SENT'"); [ "$left" = 0 ] && break; sleep 1; done
    check "WORKER: mọi outbox của lần chạy -> SENT" 0 "$left"
    check "WORKER: không có dòng PARKED" 0 "$(sql "select count(*) from outbox_events where aggregate_id in ($ids) and status='PARKED'")"
    # Topology theo docs/api/messaging.md §3: hai queue consumer có bind vào luma.event.
    binds=$(cd "$ROOT" && docker compose exec -T rabbitmq rabbitmqctl -q list_bindings source_name destination_name routing_key 2>/dev/null | tr -d '' | grep '^luma.event' | sort | tr '	' ' ' | tr '
' ';')
    check "BROKER: bind luma.event -> 2 queue, 4 routing key" "luma.event payment.event-cancelled event.cancelled.v1;luma.event registration.event-snapshot event.cancelled.v1;luma.event registration.event-snapshot event.published.v1;luma.event registration.event-snapshot event.updated.v1;" "$binds"
  else
    echo "      (bỏ qua kiểm tra worker: event-worker không chạy)"
  fi
fi

cd / && rm -f "$WORK/req.json" "$WORK/resp.json" && rmdir "$WORK"
echo; echo "TỔNG: $pass PASS, $fail FAIL"
[ "$fail" -eq 0 ]
