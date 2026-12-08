import {
    BadRequestException,
    Controller,
    Get,
    Headers,
    HttpCode,
    Post,
    Query,
    UnauthorizedException,
} from "@nestjs/common";
import { PrismaService } from "../infrastructure/prisma.service";

const VALID_STATUSES = new Set(["PENDING", "SENT", "FAILED"]);
const UUID_REGEX =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Hộp thư của chính người dùng (`/api/users/me/notifications` qua Gateway).
 *
 * Gateway verify JWT rồi mới set `X-User-Id` — cùng quy tắc với
 * `GET /users/me/tickets` của Registration (catalog §0). Header thiếu hoặc không
 * phải UUID nghĩa là chưa có phiên hợp lệ nên trả 401, không trả toàn bộ bảng.
 * `GET /internal/notifications` giữ nguyên cho bảng vận hành: nó không tự giới
 * hạn chủ nhân và chỉ chạy trong mạng nội bộ.
 */
@Controller("users/me")
export class UserNotificationsController {
    constructor(private readonly prisma: PrismaService) { }

    @Get("notifications")
    async list(
        @Headers("x-user-id") rawUserId?: string,
        @Query("status") status?: string,
        @Query("unread") rawUnread?: string,
        @Query("limit") rawLimit?: string,
        @Query("offset") rawOffset?: string,
    ) {
        const userId = requireUserId(rawUserId);
        if (status !== undefined && status !== "" && !VALID_STATUSES.has(status)) {
            throw new BadRequestException(
                `Invalid status "${status}". Allowed: PENDING, SENT, FAILED`,
            );
        }
        const limit = readPaging(rawLimit, 20, 1, 100);
        const offset = readPaging(rawOffset, 0, 0, Number.MAX_SAFE_INTEGER);
        const unreadOnly = rawUnread === "1" || rawUnread === "true";

        const where = {
            recipientUserId: userId,
            ...(status ? { status } : {}),
            ...(unreadOnly ? { readAt: null } : {}),
        };
        const [rows, total, unread] = await this.prisma.$transaction([
            this.prisma.notificationJob.findMany({
                where,
                orderBy: { createdAt: "desc" },
                take: limit,
                skip: offset,
            }),
            this.prisma.notificationJob.count({ where }),
            this.prisma.notificationJob.count({
                where: { recipientUserId: userId, readAt: null },
            }),
        ]);

        return {
            items: rows.map((row) => ({
                id: row.id,
                event_type: row.eventType,
                template_key: row.templateKey,
                status: row.status,
                read_at: row.readAt ? row.readAt.toISOString() : null,
                created_at: row.createdAt.toISOString(),
                payload: row.payload,
            })),
            total,
            unread,
        };
    }

    /**
     * Đánh dấu tất cả đã đọc. Monotone (chỉ ghi `read_at` khi còn null) nên gọi
     * lặp lại không đổi kết quả — vì vậy không cần Idempotency-Key ở Gateway.
     */
    @Post("notifications/read")
    @HttpCode(200)
    async markRead(@Headers("x-user-id") rawUserId?: string) {
        const userId = requireUserId(rawUserId);
        const done = await this.prisma.notificationJob.updateMany({
            where: { recipientUserId: userId, readAt: null },
            data: { readAt: new Date() },
        });
        return { marked_read: done.count, unread: 0 };
    }
}

function requireUserId(raw?: string): string {
    const value = raw?.trim();
    if (!value || !UUID_REGEX.test(value)) {
        throw new UnauthorizedException("Missing or invalid X-User-Id header");
    }
    return value;
}

function readPaging(
    raw: string | undefined,
    fallback: number,
    min: number,
    max: number,
): number {
    if (raw === undefined || raw === "") return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min || value > max) {
        throw new BadRequestException(
            `Expected an integer between ${min} and ${max}, got "${raw}"`,
        );
    }
    return value;
}
