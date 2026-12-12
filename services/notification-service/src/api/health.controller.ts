import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { PrismaService } from "../infrastructure/prisma.service";
import { RabbitMqConsumer } from "../messaging/rabbitmq.consumer";
@Controller()
export class HealthController {
    constructor(
        private readonly prisma: PrismaService,
        private readonly rabbitMq: RabbitMqConsumer
    ) { }

    @Get("healthz")
    async health() {
        await this.$checkDb();
        return {
            status: "ok",
            service: "notification-service",
            db: "connected",
            timestamp: new Date().toISOString(),
        };
    }
    @Get("readyz")
    async ready() {
        let dbUp = false;
        try {
            await this.$checkDb();
            dbUp = true;
        } catch {
            dbUp = false;
        }

        const rabbitUp = this.rabbitMq.isReady();
        const body = {
            status: dbUp && rabbitUp ? "ready" : "not_ready",
            service: "notification-service",
            checks: {
                db: dbUp ? "up" : "down",
                rabbitmq: rabbitUp ? "up" : "down",
            },
            timestamp: new Date().toISOString(),
        };

        if (!dbUp || !rabbitUp) {
            throw new ServiceUnavailableException({
                code: "NOT_READY",
                message: `Dependencies not ready (db=${body.checks.db}, rabbitmq=${body.checks.rabbitmq})`,
            });
        }

        return body;
    }
    private async $checkDb() {
        await this.prisma.$queryRaw`SELECT 1`;
    }
}