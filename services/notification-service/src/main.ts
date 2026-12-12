import "reflect-metadata";
import "dotenv/config";
import { ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { ErrorEnvelopeFilter } from "./api/error-envelope.filter";

async function bootstrap() {
    const app = await NestFactory.create(AppModule);

    app.useGlobalPipes(
        new ValidationPipe({
            whitelist: true,
            transform: true,
        }),
    );
    app.useGlobalFilters(new ErrorEnvelopeFilter());
    app.enableShutdownHooks();
    const port = Number(process.env.PORT ?? 8080);
    await app.listen(port, "0.0.0.0");
    console.log(`[notification-service] listening on port ${port}`);
}

bootstrap();