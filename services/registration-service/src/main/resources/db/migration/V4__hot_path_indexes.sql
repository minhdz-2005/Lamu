-- PostgreSQL không tự index cột FK, nên hai đường đọc nóng đang lần tuần tự cả bảng:
--   * GET /users/me/tickets lọc `registrations.user_id` (mỗi người mở trang vé của mình là một lần quét);
--   * bảng vé công khai + EventCancelled lọc `reservations.event_id` (dù ràng buộc FK đã có ở V1).
-- Index đầy đủ (event_id) chứ không phải (event_id, status): EventSnapshotService cần mọi trạng thái
-- của event, còn nhánh HELD thì `idx_reservations_held` đã che một phần.
CREATE INDEX idx_registrations_user ON registrations (user_id);
CREATE INDEX idx_reservations_event ON reservations (event_id);
