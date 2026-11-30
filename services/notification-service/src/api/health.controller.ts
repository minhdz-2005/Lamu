import { Controller, Get } from "@nestjs/common";
import { PrismaService } from "../infrastructure/prisma.service";

@Controller()
export class HealthController {
    constructor(private readonly prisma: PrismaService) { }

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

    private async $checkDb() {
        await this.prisma.$queryRaw`SELECT 1`;
    }
}