import {
    BadRequestException,
    Controller,
    Get,
    Query,
} from "@nestjs/common";
import { PrismaService } from "../infrastructure/prisma.service";

const VALID_STATUSES = new Set(["PENDING", "SENT", "FAILED"]);

@Controller("internal/notifications")
export class NotificationsController {
    constructor(private readonly prisma: PrismaService) { }

    @Get()
    async list(
        @Query("status") status?: string,
        @Query("limit") rawLimit?: string,
        @Query("offset") rawOffset?: string,
    ) {
        if (status !== undefined && status !== "" && !VALID_STATUSES.has(status)) {
            throw new BadRequestException(
                `Invalid status "${status}". Allowed: PENDING, SENT, FAILED`,
            );
        }

        const limit = rawLimit !== undefined && rawLimit !== "" ? Number(rawLimit) : 20;
        const offset = rawOffset !== undefined && rawOffset !== "" ? Number(rawOffset) : 0;

        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
            throw new BadRequestException("limit must be an integer between 1 and 100");
        }
        if (!Number.isInteger(offset) || offset < 0) {
            throw new BadRequestException("offset must be an integer >= 0");
        }

        const where = status ? { status } : {};

        const [rows, total] = await this.prisma.$transaction([
            this.prisma.notificationJob.findMany({
                where,
                orderBy: { createdAt: "desc" },
                take: limit,
                skip: offset,
            }),
            this.prisma.notificationJob.count({ where }),
        ]);

        return {
            items: rows.map((row) => ({
                id: row.id,
                event_type: row.eventType,
                template_key: row.templateKey,
                recipient_email: row.recipientEmail,
                status: row.status,
                attempts: row.attempts,
                created_at: row.createdAt.toISOString(),
            })),
            total,
        };
    }
}