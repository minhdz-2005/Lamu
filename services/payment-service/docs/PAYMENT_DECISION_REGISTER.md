# Sổ quyết định Payment — các quyết định đã chấp nhận

## Phạm vi triển khai Stage 2 PAY-04 — 2026-12-02

**Checkpoint PAY-05 — 2026-12-10: IMPLEMENTED / SCOPED VERIFIED, commit/push theo chỉ thị người dùng 2026-12-10.** ReservationCreated hợp lệ tạo đúng một payment PENDING (hoặc FAILED `EVENT_CANCELLED` khi tombstone đã tồn tại) trong một transaction READ COMMITTED: event advisory lock → marker `processed_messages` → so sánh immutable payload → insert; consumer chỉ ACK sau commit. Worker opt-in chỉ subscribe `payment.checkout`. [Evidence PAY-05](PAYMENT_TEST_PLAN.md#evidence-pay-05--2026-12-10). Chưa đóng Stage 2: chưa PAY-06/10/15/17 đầy đủ, settlement, refund, Outbox relay hoặc handler `EventCancelled`; các cancellation race tests chỉ là SQL fixture. Banner PAY-04 ngay dưới là snapshot lịch sử.

PAY-04 **technical messaging foundation IMPLEMENTED / VERIFIED**; chưa runtime startup/domain handlers/transactional dedupe/Outbox relay và chưa triển khai PAY-05. Người dùng đã cho phép chia nhỏ commit và push riêng PAY-04. Base trước các commit này là cb01f2b, đã merge main@19d8530 (PR #12). [Checkpoint hiện hành](PAYMENT_TEST_PLAN.md#checkpoint-commitpush-pay-04--2026-12-02) ghi re-verification và giới hạn; snapshot trước push: final pre-push hook/push outcome PENDING; actual hook và remote outcome được báo trong chat. Các câu no commit/push, HEAD b2add83 và evidence ngày 2026-12-01 bên dưới là snapshot lịch sử, không còn là permission blocker. IDs và các quyết định ACCEPTED giữ nguyên.

Snapshot giai đoạn phân tích/phê duyệt trước implementation (lịch sử): Cập nhật 2026-11-30. Chỉ sửa tài liệu; chưa triển khai code, schema hoặc migration. DEC-01..DEC-11 là ACCEPTED theo ADR-0009; DEC-12..DEC-21 là ACCEPTED theo [ADR-0010](../../../docs/adr/0010-payment-reliability-and-data-decisions.md), được người dùng phê duyệt ngày 2026-11-30; chưa triển khai code.

## Governance

Người dùng đã phê duyệt rõ DEC-12..21 ngày 2026-11-30, chọn phương án A cho DEC-15 và các lựa chọn cụ thể DEC-16/17. Approval evidence nguyên văn và nội dung binding nằm trong [ADR-0010](../../../docs/adr/0010-payment-reliability-and-data-decisions.md). DEC-01..11 giữ theo ADR-0009/0008; input Excel/Word giữ nguyên lịch sử. Không suy service owners đã ký hoặc runtime đã được kiểm chứng. Chỉ cập nhật docs/ADR; chưa có quyền implementation.

Các alternatives và problem evidence bên dưới được giữ để giải thích tradeoff; không phải mọi alternative được chấp nhận. Chi tiết DDL ngoài lựa chọn đã duyệt vẫn cần engineering review. Test/harness mới và STRETCH giữ trạng thái riêng.

## Accepted decisions

| ID     | Status   | Vấn đề/chủ đề             | Quyết định                                                                              | PAY gốc     |
| ------ | -------- | ------------------------- | --------------------------------------------------------------------------------------- | ----------- |
| DEC-01 | ACCEPTED | Schema durable            | payments expiry/due/correlation; outbox stable event ID/aggregate/correlation/causation | 01,03,07,10 |
| DEC-02 | ACCEPTED | Early cancel compensation | ops refund MUST; automatic release queue PAY-22 STRETCH                                 | 16,20,22    |
| DEC-03 | ACCEPTED | Cancel before create      | Durable cancelled_events; chưa chứng minh concurrent protocol                           | 03,05,15    |
| DEC-04 | ACCEPTED | Omitted refund amount     | remaining; hết số dư trả 409                                                            | 13,16       |
| DEC-05 | ACCEPTED | HMAC simulate             | >=32 bytes;timestamp±300;sha256 canonical;constant time                                 | 11          |
| DEC-06 | ACCEPTED | No Payment resolver       | org snapshot từ incoming payload; no reverse Event HTTP                                 | 05,15,16    |
| DEC-07 | ACCEPTED | Topology/RefundCompleted  | Payment topology;RefundCompleted mandatory false                                        | 04,10       |
| DEC-08 | ACCEPTED | Pending cancellation      | PENDING->FAILED không PaymentFailed                                                     | 15          |
| DEC-09 | ACCEPTED | Refund scope              | Identity payment.refund resource_type EVENT                                             | 16          |
| DEC-10 | ACCEPTED | Actor header              | Một X-User-Id UUID hợp lệ;missing/bad 401                                               | 16          |
| DEC-11 | ACCEPTED | Historical sync           | Sync d538e33;ADR-0007+;preserve Runtime/frontend                                        | 01,26       |

DEC-06 thay thế định hướng resolver Open trong input: Payment dùng organization_id từ payload. Identity authorization EVENT vẫn bắt buộc. DEC-03 chấp nhận bảng cancelled_events; DEC-13 bổ sung protocol locking đã được duyệt. DEC-01 chấp nhận durable fields nhưng không mặc nhiên duyệt mọi DDL detail. `/readyz` hiện hành kiểm DB và broker; không copy readiness DB-only của Identity hoặc đổi health contract ngầm.

## DEC-12..DEC-21 — ACCEPTED ngày 2026-11-30

### DEC-12 — Scheduling clock

| Trường                                          | Nội dung                                                                                                                                                                                     |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status                                          | ACCEPTED                                                                                                                                                                                     |
| Problem Statement / Repository Evidence         | Technical specification cũ dùng occurred_at + delay; architecture.md:221 quy định delay sau khi tiêu ReservationCreated.                                                                     |
| Related Backlog Items                           | PAY-03, PAY-05, PAY-07                                                                                                                                                                       |
| Related Microservices                           | Payment, Registration                                                                                                                                                                        |
| Possible Solutions / Advantages / Disadvantages | Dùng occurrence time đơn giản nhưng broker backlog làm thay đổi thời gian chờ. Dùng processing time phù hợp nhịp hiện hành nhưng phải định nghĩa điểm bắt đầu rõ ràng.                       |
| Accepted Solution                               | Processing time tại lần create đầu tiên + delay; persist một lần, duplicate/restart không reset.                                                                                             |
| Risk / Implementation Complexity                | MEDIUM; cần prototype hoặc real-infrastructure test theo verification bên dưới trước khi nghiệm thu implementation                                                                           |
| Technical / Security / Data Consistency Impact  | Thay đổi timing và recovery, không thêm cơ chế xác thực hoặc public API.                                                                                                                     |
| Approval Evidence                               | Người dùng đã phê duyệt ngày 2026-11-30; ADR-0010. Business execution evidence chưa có; chỉ PAY-02 foundation được cho phép và đã triển khai, không mở phạm vi decision-dependent nghiệp vụ. |
| Verification                                    | Delivery bị trì hoãn trước create, duplicate delivery và restart trước/sau due. Runtime: NOT RUN.                                                                                            |

### DEC-13 — Event-scoped serialization

| Trường                                          | Nội dung                                                                                                                                                                                                                                                        |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status                                          | ACCEPTED                                                                                                                                                                                                                                                        |
| Problem Statement / Repository Evidence         | DEC-03 chấp nhận tombstone nhưng chưa mô tả hai transaction cùng thấy payment/tombstone chưa tồn tại.                                                                                                                                                           |
| Related Backlog Items                           | PAY-05, PAY-15, PAY-17, PAY-19                                                                                                                                                                                                                                  |
| Related Microservices                           | Payment                                                                                                                                                                                                                                                         |
| Possible Solutions / Advantages / Disadvantages | Transaction advisory lock không thêm bảng nhưng mọi writer phải tuân thủ. Guard row dễ inspect nhưng thêm storage và protocol.                                                                                                                                  |
| Accepted Solution                               | Transaction advisory lock theo event; READ COMMITTED/pinned connection, statement lock riêng rồi đọc tombstone; event→payment. Payload immutable mâu thuẫn không overwrite, quarantine/manual review qua DLQ hiện hữu; benign duplicate giữ behavior canonical. |
| Risk / Implementation Complexity                | HIGH; cần prototype hoặc real-infrastructure test theo verification bên dưới trước khi nghiệm thu implementation                                                                                                                                                |
| Technical / Security / Data Consistency Impact  | Bảo vệ consistency; cần giới hạn lock wait. Không HTTP/broker/SMTP trong lúc giữ row lock.                                                                                                                                                                      |
| Approval Evidence                               | Người dùng đã phê duyệt ngày 2026-11-30; ADR-0010. Business execution evidence chưa có; chỉ PAY-02 foundation được cho phép và đã triển khai, không mở phạm vi decision-dependent nghiệp vụ.                                                                    |
| Verification                                    | Hai PostgreSQL sessions với barrier; đảo thứ tự create/cancel và kiểm snapshot sau lock. Runtime: NOT RUN.                                                                                                                                                      |

### DEC-14 — Single-active Outbox relay

| Trường                                          | Nội dung                                                                                                                                                                                     |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status                                          | ACCEPTED                                                                                                                                                                                     |
| Problem Statement / Repository Evidence         | Outbox chưa có ownership/claim. BIGSERIAL không tự bảo đảm global FIFO hoặc một publisher khi rollout overlap.                                                                               |
| Related Backlog Items                           | PAY-10, PAY-18, PAY-19                                                                                                                                                                       |
| Related Microservices                           | Payment; Registration là consumer chịu duplicate delivery                                                                                                                                    |
| Possible Solutions / Advantages / Disadvantages | Một relay với no-overlap rollout ít complexity nhưng giảm tính linh hoạt deployment. Lease/fencing hỗ trợ scale nhưng thêm state và recovery logic.                                          |
| Accepted Solution                               | Một relay active; stop/start không overlap. Stable eventID/dedupe bắt buộc, multi-relay deferred.                                                                                            |
| Risk / Implementation Complexity                | MEDIUM; cần prototype hoặc real-infrastructure test theo verification bên dưới trước khi nghiệm thu implementation                                                                           |
| Technical / Security / Data Consistency Impact  | Tradeoff availability/ordering; giữ at-least-once, không hứa exactly-once.                                                                                                                   |
| Approval Evidence                               | Người dùng đã phê duyệt ngày 2026-11-30; ADR-0010. Business execution evidence chưa có; chỉ PAY-02 foundation được cho phép và đã triển khai, không mở phạm vi decision-dependent nghiệp vụ. |
| Verification                                    | Restart/rollout overlap, confirm-before-mark crash và same-ID republish. Runtime: NOT RUN.                                                                                                   |

### DEC-15 — Refund intent retry safety

| Trường                                          | Nội dung                                                                                                                                                                                     |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status                                          | ACCEPTED                                                                                                                                                                                     |
| Problem Statement / Repository Evidence         | HTTP refund không có operation key; row lock không phân biệt partial refund mới với retry sau response timeout.                                                                              |
| Related Backlog Items                           | PAY-13, PAY-16, PAY-19                                                                                                                                                                       |
| Related Microservices                           | Payment, Identity                                                                                                                                                                            |
| Possible Solutions / Advantages / Disadvantages | Giữ contract và ops reconciliation không thêm API nhưng cần thao tác thủ công. Operation key + payload binding chống retry trùng nhưng đổi HTTP/DB contract.                                 |
| Accepted Solution                               | Phương án A: giữ HTTP refund hiện hành, không thêm operation-key; không auto retry ambiguous partial refund; ops đối soát trước retry. Phương án B chưa được duyệt.                          |
| Risk / Implementation Complexity                | HIGH; cần prototype hoặc real-infrastructure test theo verification bên dưới trước khi nghiệm thu implementation                                                                             |
| Technical / Security / Data Consistency Impact  | Có nguy cơ lặp refund intent dù tổng refund vẫn không vượt amount. Cần audit và fail-closed authorization.                                                                                   |
| Approval Evidence                               | Người dùng đã phê duyệt ngày 2026-11-30; ADR-0010. Business execution evidence chưa có; chỉ PAY-02 foundation được cho phép và đã triển khai, không mở phạm vi decision-dependent nghiệp vụ. |
| Verification                                    | Partial refund commit rồi mất response; đối soát trước retry; payload mismatch nếu sau này thêm key. Runtime: NOT RUN.                                                                       |

### DEC-16 — Column decision ledger

| Trường                                          | Nội dung                                                                                                                                                                                                                                                         |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status                                          | ACCEPTED                                                                                                                                                                                                                                                         |
| Problem Statement / Repository Evidence         | Word §6 và technical specification khác nhau về idempotency_key, refunds.provider_reference, reason và correlation_id type.                                                                                                                                      |
| Related Backlog Items                           | PAY-03, PAY-05, PAY-13, PAY-16                                                                                                                                                                                                                                   |
| Related Microservices                           | Payment                                                                                                                                                                                                                                                          |
| Possible Solutions / Advantages / Disadvantages | Cột idempotency explicit khớp baseline nhưng redundant; unique reservation_id bảo vệ business key nhưng cần rationale. Optional request reason cần default thay vì tự ép caller.                                                                                 |
| Accepted Solution                               | Giữ payments.idempotency_key UUID NOT NULL UNIQUE = reservation_id, giữ reservation_id UNIQUE và equality enforcement; giữ nullable refunds.provider_reference; reason HTTP optional với server defaults; correlation_id TEXT; cập nhật updated_at mỗi mutation. |
| Risk / Implementation Complexity                | MEDIUM; cần prototype hoặc real-infrastructure test theo verification bên dưới trước khi nghiệm thu implementation                                                                                                                                               |
| Technical / Security / Data Consistency Impact  | Ảnh hưởng schema, auditability và migration; không thêm cross-service FK.                                                                                                                                                                                        |
| Approval Evidence                               | Người dùng đã phê duyệt ngày 2026-11-30; ADR-0010. Business execution evidence chưa có; chỉ PAY-02 foundation được cho phép và đã triển khai, không mở phạm vi decision-dependent nghiệp vụ.                                                                     |
| Verification                                    | Column/constraint/index ledger, empty DB migration và schema assertions. Runtime: NOT RUN.                                                                                                                                                                       |

### DEC-17 — Durable metadata và transport mapping

| Trường                                          | Nội dung                                                                                                                                                                                                                                                                          |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status                                          | ACCEPTED                                                                                                                                                                                                                                                                          |
| Problem Statement / Repository Evidence         | Outbox có causation_id nhưng payments chưa lưu origin message ID; mô tả AMQP timestamp chưa phân biệt với occurred_at JSON.                                                                                                                                                       |
| Related Backlog Items                           | PAY-04, PAY-07, PAY-10                                                                                                                                                                                                                                                            |
| Related Microservices                           | Payment, Registration, Event                                                                                                                                                                                                                                                      |
| Possible Solutions / Advantages / Disadvantages | Lưu origin ID giúp recovery nhưng thêm metadata. Scheduled trigger có thể có semantics riêng nhưng phải được định nghĩa. Transport timestamp numeric khác JSON RFC3339.                                                                                                           |
| Accepted Solution                               | payments.origin_message_id UUID NOT NULL immutable từ ReservationCreated envelope.event_id; Outbox payload JSONB lưu toàn immutable envelope và giữ metadata nhất quán; AMQP messageId/correlationId/numeric timestamp/custom headers.causation_id; không sửa strict JSON schema. |
| Risk / Implementation Complexity                | MEDIUM; cần prototype hoặc real-infrastructure test theo verification bên dưới trước khi nghiệm thu implementation                                                                                                                                                                |
| Technical / Security / Data Consistency Impact  | Ảnh hưởng tracing và compatibility; schema/transport thay đổi cần review producer/consumer.                                                                                                                                                                                       |
| Approval Evidence                               | Người dùng đã phê duyệt ngày 2026-11-30; ADR-0010. Business execution evidence chưa có; chỉ PAY-02 foundation được cho phép và đã triển khai, không mở phạm vi decision-dependent nghiệp vụ.                                                                                      |
| Verification                                    | Kiểm broker properties và immutable metadata trước/sau restart/republish. Runtime: NOT RUN.                                                                                                                                                                                       |

### DEC-18 — Retry attempts và ambiguous commit

| Trường                                          | Nội dung                                                                                                                                                                                     |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status                                          | ACCEPTED                                                                                                                                                                                     |
| Problem Statement / Repository Evidence         | Cụm ba lần có thể hiểu khác nhau; lỗi timeout/disconnect không chứng minh transaction đã rollback.                                                                                           |
| Related Backlog Items                           | PAY-10, PAY-13, PAY-16, PAY-17                                                                                                                                                               |
| Related Microservices                           | Payment; Registration và Event phối hợp retry contract                                                                                                                                       |
| Possible Solutions / Advantages / Disadvantages | Initial + 3 retries làm rõ timeline. Retry mọi lỗi đơn giản nhưng có thể lặp partial refund. Known-aborted retry hạn chế rủi ro.                                                             |
| Accepted Solution                               | Initial attempt +3 retries1s/5s/25s =4attempts; chỉ retry DB TX known-aborted; unknown commit phải đối soát.                                                                                 |
| Risk / Implementation Complexity                | HIGH; cần prototype hoặc real-infrastructure test theo verification bên dưới trước khi nghiệm thu implementation                                                                             |
| Technical / Security / Data Consistency Impact  | Consumer retry khác publisher retry; tác động tài chính khi commit outcome không rõ.                                                                                                         |
| Approval Evidence                               | Người dùng đã phê duyệt ngày 2026-11-30; ADR-0010. Business execution evidence chưa có; chỉ PAY-02 foundation được cho phép và đã triển khai, không mở phạm vi decision-dependent nghiệp vụ. |
| Verification                                    | Retry timeline, serialization/deadlock rollback và connection loss tại commit boundary. Runtime: NOT RUN.                                                                                    |

### DEC-19 — Cancellation volume và reason length

| Trường                                          | Nội dung                                                                                                                                                                                           |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status                                          | ACCEPTED                                                                                                                                                                                           |
| Problem Statement / Repository Evidence         | Cancellation reason cho phép 300 ký tự; thêm prefix có thể vượt failure_reason VARCHAR(300). All-event transaction chưa có size bound.                                                             |
| Related Backlog Items                           | PAY-09, PAY-15, PAY-19                                                                                                                                                                             |
| Related Microservices                           | Payment, Event                                                                                                                                                                                     |
| Possible Solutions / Advantages / Disadvantages | Một TX dễ bảo đảm atomicity nhưng giữ nhiều locks. Chunking giảm lock duration nhưng cần durable progress và ACK protocol.                                                                         |
| Accepted Solution                               | failure_reason EVENT_CANCELLED ngắn; full cancellation reason ở tombstone. MVP all-in-one TX, volume/lock-duration gate phải đo trước release; chưa có numeric bound; batching cần decision riêng. |
| Risk / Implementation Complexity                | HIGH; cần prototype hoặc real-infrastructure test theo verification bên dưới trước khi nghiệm thu implementation                                                                                   |
| Technical / Security / Data Consistency Impact  | Ảnh hưởng lock duration, recovery và poison-message handling; không ACK trước khi hoàn tất công việc đã nhận.                                                                                      |
| Approval Evidence                               | Người dùng đã phê duyệt ngày 2026-11-30; ADR-0010. Business execution evidence chưa có; chỉ PAY-02 foundation được cho phép và đã triển khai, không mở phạm vi decision-dependent nghiệp vụ.       |
| Verification                                    | Reason đủ 300 ký tự; cancellation với nhiều payments; crash tại boundary nếu chọn chunking. Runtime: NOT RUN.                                                                                      |

### DEC-20 — Delayed success delivery compensation

| Trường                                          | Nội dung                                                                                                                                                                                     |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status                                          | ACCEPTED                                                                                                                                                                                     |
| Problem Statement / Repository Evidence         | Payment settle trước expiry nhưng broker outage làm PaymentSucceeded tới Registration sau khi reservation đã release.                                                                        |
| Related Backlog Items                           | PAY-10, PAY-14, PAY-16, PAY-20, PAY-21                                                                                                                                                       |
| Related Microservices                           | Payment, Registration                                                                                                                                                                        |
| Possible Solutions / Advantages / Disadvantages | Ops refund giữ topology hiện tại nhưng cần audit/runbook. Automatic release compensation đóng gap nhưng mở rộng PAY-22.                                                                      |
| Accepted Solution                               | Ops compensation/runbook và fault test cho success giao sau expiry; no-ticket không proof đã refund; PAY-22 automatic vẫn STRETCH.                                                           |
| Risk / Implementation Complexity                | HIGH; cần prototype hoặc real-infrastructure test theo verification bên dưới trước khi nghiệm thu implementation                                                                             |
| Technical / Security / Data Consistency Impact  | Financial recovery gap; không thêm public endpoint hoặc tự nâng automatic compensation vào MUST.                                                                                             |
| Approval Evidence                               | Người dùng đã phê duyệt ngày 2026-11-30; ADR-0010. Business execution evidence chưa có; chỉ PAY-02 foundation được cho phép và đã triển khai, không mở phạm vi decision-dependent nghiệp vụ. |
| Verification                                    | Settle trước hạn → broker down → reservation expiry → broker recovery → no wrong ticket → ops refund có evidence. Runtime: NOT RUN.                                                          |

### DEC-21 — Decision clock sau lock

| Trường                                          | Nội dung                                                                                                                                                                                     |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status                                          | ACCEPTED                                                                                                                                                                                     |
| Problem Statement / Repository Evidence         | PostgreSQL now()/CURRENT_TIMESTAMP là transaction start time; lock wait qua expiry có thể chọn sai nhánh.                                                                                    |
| Related Backlog Items                           | PAY-06, PAY-07, PAY-11, PAY-14                                                                                                                                                               |
| Related Microservices                           | Payment, Registration                                                                                                                                                                        |
| Possible Solutions / Advantages / Disadvantages | Đọc clock_timestamp() sau lock đồng bộ DB clock. Injectable application clock dễ test nhưng cần clock discipline rõ.                                                                         |
| Accepted Solution                               | Đọc DB clock_timestamp() một lần sau required locks; strict decision_time > expires_at; equality không late; Registration recheck riêng.                                                     |
| Risk / Implementation Complexity                | HIGH; cần prototype hoặc real-infrastructure test theo verification bên dưới trước khi nghiệm thu implementation                                                                             |
| Technical / Security / Data Consistency Impact  | Expiry consistency và boundary behavior; không bổ sung payment status.                                                                                                                       |
| Approval Evidence                               | Người dùng đã phê duyệt ngày 2026-11-30; ADR-0010. Business execution evidence chưa có; chỉ PAY-02 foundation được cho phép và đã triển khai, không mở phạm vi decision-dependent nghiệp vụ. |
| Verification                                    | Transaction bắt đầu trước hạn nhưng chỉ lấy được lock sau hạn; test trước/đúng/sau expires_at. Runtime: NOT RUN.                                                                             |

## Các giới hạn phải giữ

- PAY-22 automatic refund theo ReservationReleased vẫn STRETCH; không tự thêm queue để đóng delayed-delivery gap.
- PAY-23 real provider, PAY-24 REST create và PAY-25 reconciliation cần approval riêng. Ops UI không thuộc 25 PBI gốc.
- Không thêm REFUNDED/EXPIRED payment status, ledger, saga_log, CQRS, event sourcing, cross-service FK hoặc reverse HTTP từ consumer.
- Không xóa Outbox/dedupe/tombstone, reset DB, purge queue, rotate credentials hoặc replay DLQ trong lần cập nhật tài liệu.
- `/readyz` hiện hành kiểm DB và broker. Không copy readiness DB-only của Identity sang Payment hoặc đổi contract ngầm.
- DEC-03 chấp nhận bảng cancelled_events; protocol locking chi tiết ở DEC-13 đã ACCEPTED theo ADR-0010. DEC-01 chấp nhận durable metadata; các lựa chọn cụ thể DEC-16 đã ACCEPTED; DDL details khác vẫn cần review.

## Thứ tự review

Ưu tiên DEC-13/21/12 trước persistence và settlement; DEC-16 trước migration; DEC-14/17/18 trước publisher/consumer; DEC-15/19/20 trước refund/cancel/E2E release. Chưa phân công owner cụ thể hoặc cam kết ngày sprint. Decision approval đã có; lệnh triển khai code riêng và execution evidence vẫn chưa có; không phải lý do hạ quality bar. Phương án thay thế phải chứng minh cùng business invariants.

## Lịch sử phê duyệt

- 2026-11-30: Ban đầu DEC-12..21 được ghi PROPOSED; sau khi trình bày từng phương án, người dùng phê duyệt recommendations, DEC-15 A và các lựa chọn DEC-16/17. Chuyển 10 decision sang ACCEPTED, ghi ADR-0010. Chưa code/migration/runtime verification.

## PAY-03 execution mapping — 2026-12-01

Người dùng đã cho phép riêng PAY-03 schema/migrations; scoped schema VERIFIED và final full mandatory gates PASS. Không đổi ACCEPTED DEC-12..21 hoặc thêm decision ID. DEC-16/17 được map vào origin NOT NULL/immutability, field ledger và durable Outbox snapshot; DEC-03 có cancelled_events. Chưa coi schema có sẵn là hoàn thành causation/restart/publisher/consumer runtime protocol.

Local DDL choices đã review: UUID DB defaults, VND default, refund currency/actor UUID, tombstone org/created_at, provider_reference128/failure_reason 300/event_type 64/aggregate_type 32; bỏ optional provider/consumer_name/routing_key. Prisma 7.10.1 partialIndexes preview và normalized raw predicate là toolchain representation để giữ actual diff gate. Các facts này được append execution notes tại [ADR-0010](../../../docs/adr/0010-payment-reliability-and-data-decisions.md); không tự nâng local detail thành accepted architectural decision mới. [Evidence](PAYMENT_TEST_PLAN.md#evidence-pay-03--2026-12-01).

## PAY-04 execution mapping — 2026-12-01

**Technical foundation VERIFIED**, không đổi ACCEPTED DEC IDs/status. DEC-17 có transport mapping: stable message_id, correlation TEXT context, causation UUID custom header và numeric AMQP timestamp; transport correlationId bị giới hạn255 UTF-8 bytes theo AMQP shortstr, DB TEXT không đổi. Oversize reject/no truncate, inbound present null causation bị reject. DEC-18 có technical retry bốn attempts với1/5/25s rồi NACK false; ACK send failure không rerun resolved handler.

Đây chưa là durable origin/causation persistence, DB dedupe hoặc domain commit-before-ACK proof. DEC-14 relay ownership chưa hiện thực, pure publication helper không phải relay. [PAY-04 evidence](PAYMENT_TEST_PLAN.md#evidence-pay-04--2026-12-01) tách rõ technical acceptance với các PBI sau; Stage 2 chưa hoàn tất, không PAY-05/commit/push.
