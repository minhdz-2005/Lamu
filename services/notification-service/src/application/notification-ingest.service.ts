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
export class EmailDeliveryFailedError extends Error {
    constructor(
        public readonly jobId: string,
        causeMessage: string,
    ) {
        super(`Email delivery failed for job=${jobId}: ${causeMessage}`);
        this.name = "EmailDeliveryFailedError";
    }
}


const DEFAULT_SMTP_RETRY_DELAYS_MS = [1000, 5000, 25000];
const DEFAULT_DB_STATUS_RETRY_DELAYS_MS = [200, 1000, 3000];
const DEFAULT_DB_STATUS_TIMEOUT_MS = 3000;

@Injectable()
export class NotificationIngestService {
    private readonly logger = new Logger(NotificationIngestService.name);
    private readonly retryDelaysMs: number[];
    private readonly dbStatusRetryDelaysMs: number[];
    private readonly dbStatusTimeoutMs: number;

    constructor(
        private readonly prisma: PrismaService,
        private readonly emailSender: EmailSenderService,
    ) {
        const fromEnv = process.env.CONSUMER_RETRY_DELAYS_MS;
        this.retryDelaysMs = fromEnv
            ? fromEnv.split(",").map((v) => Number(v.trim())).filter((n) => n >= 0)
            : DEFAULT_SMTP_RETRY_DELAYS_MS;

        const dbDelaysEnv = process.env.DB_STATUS_RETRY_DELAYS_MS;
        this.dbStatusRetryDelaysMs = dbDelaysEnv
            ? dbDelaysEnv.split(",").map((v) => Number(v.trim())).filter((n) => n >= 0)
            : DEFAULT_DB_STATUS_RETRY_DELAYS_MS;

        const dbTimeoutEnv = Number(process.env.DB_STATUS_UPDATE_TIMEOUT_MS);
        this.dbStatusTimeoutMs =
            Number.isFinite(dbTimeoutEnv) && dbTimeoutEnv > 0
                ? dbTimeoutEnv
                : DEFAULT_DB_STATUS_TIMEOUT_MS;
    }

    async ingest(event: ParsedNotificationEvent, correlationId?: string): Promise<IngestResult> {
        // Bước A: Transaction nguyên tử (kiểm trùng + ghi processed_messages + tạo job PENDING)
        const traceId = correlationId ?? "-";

        const job = await this.createJobIdempotently(event, traceId);
        if (!job) {
            return { duplicate: true };
        }

        // Bước B: Render email & gửi qua SMTP (ngoài DB transaction để không giữ lock!)
        const rendered = renderEmailTemplate(event.templateKey, event.payload);
        await this.deliverWithRetry(job.id, event.recipientEmail, rendered, traceId);
        return { duplicate: false, jobId: job.id };
    }

    private async createJobIdempotently(event: ParsedNotificationEvent, traceId: string) {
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
                    `Duplicate message ignored: message_id=${event.messageId} correlation_id=${traceId}`,
                );
            }
            return job;
        } catch (err) {
            if (
                err instanceof Prisma.PrismaClientKnownRequestError &&
                err.code === "P2002"
            ) {
                this.logger.log(
                    `Concurrent duplicate message ignored (P2002): message_id=${event.messageId} correlation_id=${traceId}`,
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
        traceId: string,
    ) {
        const maxAttempts = this.retryDelaysMs.length;
        let sentOnAttempt = 0;

        // Pha 1: Chỉ gửi SMTP (retry khi SMTP lỗi; thành công là break ngay -> cấm gửi lặp)
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            try {
                await this.emailSender.send({
                    to,
                    subject: rendered.subject,
                    text: rendered.text,
                    html: rendered.html,
                });
                sentOnAttempt = attempt;
                break;
            } catch (err) {
                const errMsg = err instanceof Error ? err.message : String(err);
                this.logger.warn(
                    `SMTP send failed (job=${jobId}, attempt=${attempt}/${maxAttempts}, correlation_id=${traceId}): ${errMsg}`,
                );

                try {
                    await this.withTimeout(
                        this.prisma.notificationJob.update({
                            where: { id: jobId },
                            data: {
                                status: attempt === maxAttempts ? "FAILED" : "PENDING",
                                attempts: attempt,
                            },
                        }),
                        this.dbStatusTimeoutMs,
                        "DB status update timed out",
                    );
                } catch (dbErr) {
                    this.logger.warn(
                        `Failed to persist attempt=${attempt} for job=${jobId} (correlation_id=${traceId}): ${String(dbErr)}`,
                    );
                }

                if (attempt < maxAttempts) {
                    await new Promise((r) => setTimeout(r, this.retryDelaysMs[attempt - 1]));
                } else {
                    // BR-NTF-03: gửi thất bại ghi FAILED; ném lỗi để consumer đẩy vào DLQ theo dõi
                    throw new EmailDeliveryFailedError(jobId, errMsg);
                }
            }
        }

        // Pha 2: Email ĐÃ gửi thành công -> chỉ retry cập nhật DB sang SENT (hữu hạn + có timeout)
        await this.markJobSentWithRetry(jobId, to, sentOnAttempt, traceId);
    }

    private async markJobSentWithRetry(
        jobId: string,
        to: string,
        attempts: number,
        traceId: string,
    ) {
        const maxDbAttempts = this.dbStatusRetryDelaysMs.length;

        for (let dbAttempt = 1; dbAttempt <= maxDbAttempts; dbAttempt++) {
            try {
                await this.withTimeout(
                    this.prisma.notificationJob.update({
                        where: { id: jobId },
                        data: {
                            status: "SENT",
                            attempts,
                        },
                    }),
                    this.dbStatusTimeoutMs,
                    "DB mark SENT timed out",
                );

                this.logger.log(
                    `Email SENT: job=${jobId} to=${to} attempts=${attempts} correlation_id=${traceId}`,
                );
                return;
            } catch (dbErr) {
                const errMsg = dbErr instanceof Error ? dbErr.message : String(dbErr);
                this.logger.warn(
                    `Failed to mark job=${jobId} as SENT (dbAttempt=${dbAttempt}/${maxDbAttempts}, correlation_id=${traceId}): ${errMsg}`,
                );

                if (dbAttempt < maxDbAttempts) {
                    await new Promise((r) =>
                        setTimeout(r, this.dbStatusRetryDelaysMs[dbAttempt - 1]),
                    );
                } else {
                    // Email đã gửi cho khách rồi -> KHÔNG gửi lặp và KHÔNG ném lỗi vòng lại SMTP;
                    // ghi log ERROR để vận hành đối soát trạng thái PENDING -> SENT.
                    this.logger.error(
                        `Email ALREADY SENT to=${to} but DB failed to mark SENT after ${maxDbAttempts} attempts ` +
                            `(job=${jobId}, correlation_id=${traceId}): ${errMsg}`,
                    );
                }
            }
        }
    }

    private async withTimeout<T>(
        promise: Promise<T>,
        timeoutMs: number,
        timeoutMessage: string,
    ): Promise<T> {
        let timer: NodeJS.Timeout | undefined;
        try {
            return await Promise.race([
                promise,
                new Promise<never>((_, reject) => {
                    timer = setTimeout(
                        () => reject(new Error(`${timeoutMessage} after ${timeoutMs}ms`)),
                        timeoutMs,
                    );
                }),
            ]);
        } finally {
            if (timer) clearTimeout(timer);
        }
    }
}