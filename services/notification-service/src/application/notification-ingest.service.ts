import { Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { renderEmailTemplate } from "../domain/email-templates";
import { ParsedNotificationEvent } from "../domain/notification-event";
import { EmailSenderService } from "../infrastructure/email-sender.service";
import { PrismaService } from "../infrastructure/prisma.service";

export interface IngestResult {
    duplicate: boolean;
    jobId?: string;
}

const DEFAULT_SMTP_RETRY_DELAYS_MS = [1000, 5000, 25000];

@Injectable()
export class NotificationIngestService {
    private readonly logger = new Logger(NotificationIngestService.name);
    private readonly retryDelaysMs: number[];

    constructor(
        private readonly prisma: PrismaService,
        private readonly emailSender: EmailSenderService,
    ) {
        const fromEnv = process.env.CONSUMER_RETRY_DELAYS_MS;
        this.retryDelaysMs = fromEnv
            ? fromEnv.split(",").map((v) => Number(v.trim())).filter((n) => n >= 0)
            : DEFAULT_SMTP_RETRY_DELAYS_MS;
    }

    async ingest(event: ParsedNotificationEvent): Promise<IngestResult> {
        // Bước A: Transaction nguyên tử (kiểm trùng + ghi processed_messages + tạo job PENDING)
        const job = await this.createJobIdempotently(event);
        if (!job) {
            return { duplicate: true };
        }

        // Bước B: Render email & gửi qua SMTP (ngoài DB transaction để không giữ lock!)
        const rendered = renderEmailTemplate(event.templateKey, event.payload);
        await this.deliverWithRetry(job.id, event.recipientEmail, rendered);

        return { duplicate: false, jobId: job.id };
    }

    private async createJobIdempotently(event: ParsedNotificationEvent) {
        try {
            const job = await this.prisma.$transaction(async (tx) => {
                const existed = await tx.processedMessage.findUnique({
                    where: { messageId: event.messageId },
                });
                if (existed) {
                    return null;
                }

                await tx.processedMessage.create({
                    data: { messageId: event.messageId },
                });

                return tx.notificationJob.create({
                    data: {
                        recipientUserId: event.recipientUserId,
                        recipientEmail: event.recipientEmail,
                        eventType: event.eventType,
                        templateKey: event.templateKey,
                        payload: event.payload as Prisma.InputJsonValue,
                        status: "PENDING",
                        attempts: 0,
                    },
                });
            });

            if (!job) {
                this.logger.log(
                    `Duplicate message ignored: message_id=${event.messageId}`,
                );
            }
            return job;
        } catch (err) {
            if (
                err instanceof Prisma.PrismaClientKnownRequestError &&
                err.code === "P2002"
            ) {
                this.logger.log(
                    `Concurrent duplicate message ignored (P2002): message_id=${event.messageId}`,
                );
                return null;
            }
            throw err;
        }
    }

    private async deliverWithRetry(
        jobId: string,
        to: string,
        rendered: { subject: string; text: string; html: string },
    ) {
        const maxAttempts = this.retryDelaysMs.length;

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            try {
                await this.emailSender.send({
                    to,
                    subject: rendered.subject,
                    text: rendered.text,
                    html: rendered.html,
                });

                await this.prisma.notificationJob.update({
                    where: { id: jobId },
                    data: {
                        status: "SENT",
                        attempts: attempt,
                    },
                });

                this.logger.log(
                    `Email SENT: job=${jobId} to=${to} attempts=${attempt}`,
                );
                return;
            } catch (err) {
                const errMsg = err instanceof Error ? err.message : String(err);
                this.logger.warn(
                    `SMTP send failed (job=${jobId}, attempt=${attempt}/${maxAttempts}): ${errMsg}`,
                );

                await this.prisma.notificationJob.update({
                    where: { id: jobId },
                    data: {
                        status: attempt === maxAttempts ? "FAILED" : "PENDING",
                        attempts: attempt,
                    },
                });

                if (attempt < maxAttempts) {
                    await new Promise((r) => setTimeout(r, this.retryDelaysMs[attempt - 1]));
                } else {
                    // BR-NTF-03: gửi thất bại ghi FAILED; ném lỗi để consumer đẩy vào DLQ theo dõi
                    throw err;
                }
            }
        }
    }
}