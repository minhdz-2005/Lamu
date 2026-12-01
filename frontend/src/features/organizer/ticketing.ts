import { authMode } from "@/lib/authMode";

// Ticket types, availability, tickets and check-in belong to Registration,
// which is not wired in real mode yet: those paths would hit the in-app mock,
// which does not know real events (404) and gets no token (401). Until then
// the organizer page manages events only and says so, instead of failing.
export const ticketingAvailable = authMode === "mock";

export const TICKETING_PENDING =
  "Bán vé và check-in cần Registration service, chưa được tích hợp ở chế độ real. Hiện bạn quản lý được sự kiện: tạo, publish, hủy ở tab Sự kiện của tôi.";
