ALTER TABLE "notification_jobs" ADD COLUMN "read_at" TIMESTAMPTZ(6);

-- Hộp thư "Thông báo của tôi" luôn đọc theo (chủ nhân, mới nhất trước), nên cột
-- recipient_user_id cần index riêng; hai index cũ vẫn giữ cho bảng vận hành.
CREATE INDEX "idx_notification_jobs_recipient_user_created_at"
    ON "notification_jobs"("recipient_user_id", "created_at" DESC);
