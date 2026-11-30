import { Module } from "@nestjs/common";
import { HealthController } from "./api/health.controller";
import { NotificationsController } from "./api/notifications.controller";
import { NotificationIngestService } from "./application/notification-ingest.service";
import { EmailSenderService } from "./infrastructure/email-sender.service";
import { PrismaService } from "./infrastructure/prisma.service";
import { RabbitMqConsumer } from "./messaging/rabbitmq.consumer";

@Module({
    imports: [],
    controllers: [HealthController, NotificationsController],
    providers: [
        PrismaService,
        EmailSenderService,
        NotificationIngestService,
        RabbitMqConsumer,
    ],
})
export class AppModule { }