import { TemplateKey } from "./notification-event";

export interface RenderedEmail {
    subject: string;
    text: string;
    html: string;
}

function str(value: unknown, fallback = "—"): string {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number") return String(value);
    return fallback;
}

function escapeHtml(input: string): string {
    return input
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
}

function formatVietnamTime(iso: unknown): string {
    if (typeof iso !== "string" || !iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return new Intl.DateTimeFormat("vi-VN", {
        timeZone: "Asia/Ho_Chi_Minh",
        dateStyle: "medium",
        timeStyle: "short",
    }).format(d);
}

function releaseReasonLabel(reason: string): string {
    switch (reason) {
        case "EXPIRED":
            return "Hết thời gian giữ chỗ trước khi hoàn tất thanh toán";
        case "CANCELLED":
            return "Bạn đã chủ động hủy lượt giữ chỗ";
        case "PAYMENT_FAILED":
            return "Thanh toán không thành công";
        case "EVENT_CANCELLED":
            return "Sự kiện đã bị ban tổ chức hủy";
        default:
            return reason;
    }
}

export function renderEmailTemplate(
    templateKey: TemplateKey,
    payload: Record<string, unknown>,
): RenderedEmail {
    const eventTitle = str(payload.event_title, "Sự kiện Lamu");
    const eventStartsAt = formatVietnamTime(payload.event_starts_at);

    switch (templateKey) {
        case "registration_confirmed": {
            const totalAmount = str(payload.total_amount, "0");
            const subject = `[Lamu] Xác nhận đăng ký: ${eventTitle}`;
            const text = [
                `Xin chào,`,
                `Đăng ký tham dự sự kiện "${eventTitle}" của bạn đã được xác nhận.`,
                `- Thời gian: ${eventStartsAt} (GMT+7)`,
                `- Tổng tiền: ${totalAmount} VND`,
                `Vé điện tử sẽ được gửi trong email riêng. Hẹn gặp bạn tại sự kiện!`,
            ].join("\n");

            const html = `
        <div style="font-family:sans-serif;line-height:1.6;color:#111">
          <h2>Đăng ký thành công</h2>
          <p>Đăng ký tham dự sự kiện <strong>${escapeHtml(eventTitle)}</strong> của bạn đã được xác nhận.</p>
          <ul>
            <li><strong>Thời gian:</strong> ${escapeHtml(eventStartsAt)} (GMT+7)</li>
            <li><strong>Tổng tiền:</strong> ${escapeHtml(totalAmount)} VND</li>
          </ul>
          <p>Vé điện tử của bạn sẽ được gửi kèm mã check-in. Hẹn gặp bạn tại sự kiện!</p>
        </div>`;
            return { subject, text, html };
        }

        case "ticket_issued": {
            const code = str(payload.code);
            const ticketType = str(payload.ticket_type_name, "Tiêu chuẩn");
            const subject = `[Lamu] Vé của bạn (${code}) - ${eventTitle}`;
            const text = [
                `Xin chào,`,
                `Vé tham dự sự kiện "${eventTitle}" của bạn đã được phát hành:`,
                `- Mã vé check-in: ${code}`,
                `- Loại vé: ${ticketType}`,
                `- Thời gian: ${eventStartsAt} (GMT+7)`,
                `Vui lòng xuất trình mã vé này tại quầy check-in.`,
            ].join("\n");

            const html = `
        <div style="font-family:sans-serif;line-height:1.6;color:#111">
          <h2>Vé tham dự của bạn đã sẵn sàng</h2>
          <p>Sự kiện: <strong>${escapeHtml(eventTitle)}</strong></p>
          <p style="font-size:20px;font-weight:bold;letter-spacing:2px;background:#f4f4f5;padding:12px 16px;display:inline-block;border-radius:6px;">
            ${escapeHtml(code)}
          </p>
          <ul>
            <li><strong>Loại vé:</strong> ${escapeHtml(ticketType)}</li>
            <li><strong>Thời gian:</strong> ${escapeHtml(eventStartsAt)} (GMT+7)</li>
          </ul>
          <p>Vui lòng đọc hoặc xuất trình mã vé trên tại quầy check-in.</p>
        </div>`;
            return { subject, text, html };
        }

        case "reservation_released": {
            const reason = str(payload.reason, "EXPIRED");
            const reasonText = releaseReasonLabel(reason);
            const subject = `[Lamu] Đã giải phóng chỗ giữ - ${eventTitle}`;
            const text = [
                `Xin chào,`,
                `Lượt giữ chỗ cho sự kiện "${eventTitle}" đã được giải phóng.`,
                `- Thời gian sự kiện: ${eventStartsAt} (GMT+7)`,
                `- Lý do: ${reasonText}`,
                `Bạn có thể quay lại trang sự kiện để đặt lại nếu vẫn còn chỗ.`,
            ].join("\n");

            const html = `
        <div style="font-family:sans-serif;line-height:1.6;color:#111">
          <h2>Lượt giữ chỗ đã được giải phóng</h2>
          <p>Lượt giữ chỗ cho sự kiện <strong>${escapeHtml(eventTitle)}</strong> không còn hiệu lực.</p>
          <ul>
            <li><strong>Thời gian sự kiện:</strong> ${escapeHtml(eventStartsAt)} (GMT+7)</li>
            <li><strong>Lý do:</strong> ${escapeHtml(reasonText)}</li>
          </ul>
          <p>Nếu bạn vẫn muốn tham dự, vui lòng quay lại trang sự kiện để đặt chỗ mới.</p>
        </div>`;
            return { subject, text, html };
        }

        case "booking_cancelled": {
            const reason = str(payload.cancelled_reason, "Ban tổ chức đã hủy sự kiện");
            const subject = `[Lamu] Thông báo hủy sự kiện: ${eventTitle}`;
            const text = [
                `Xin chào,`,
                `Rất tiếc, sự kiện "${eventTitle}" (dự kiến ${eventStartsAt} GMT+7) đã bị hủy.`,
                `- Lý do: ${reason}`,
                `Vé đã phát hành của bạn đã được vô hiệu hóa. Nếu bạn đã thanh toán, hệ thống sẽ tự động hoàn tiền 100%.`,
            ].join("\n");

            const html = `
        <div style="font-family:sans-serif;line-height:1.6;color:#111">
          <h2>Thông báo hủy sự kiện</h2>
          <p>Sự kiện <strong>${escapeHtml(eventTitle)}</strong> (dự kiến ${escapeHtml(eventStartsAt)} GMT+7) đã bị hủy.</p>
          <p><strong>Lý do:</strong> ${escapeHtml(reason)}</p>
          <p>Vé đã phát hành của bạn đã được vô hiệu hóa. Nếu đơn hàng có phí, hệ thống sẽ <strong>tự động hoàn tiền 100%</strong>.</p>
        </div>`;
            return { subject, text, html };
        }
    }
}