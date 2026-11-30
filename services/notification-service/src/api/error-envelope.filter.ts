import {
    ArgumentsHost,
    Catch,
    ExceptionFilter,
    HttpException,
    HttpStatus,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";

@Catch()
export class ErrorEnvelopeFilter implements ExceptionFilter {
    catch(exception: unknown, host: ArgumentsHost) {
        const ctx = host.switchToHttp();
        const req = ctx.getRequest<Request>();
        const res = ctx.getResponse<Response>();

        const requestId =
            (req.headers["x-request-id"] as string | undefined) || randomUUID();

        let status = HttpStatus.INTERNAL_SERVER_ERROR;
        let code = "INTERNAL_ERROR";
        let message = "Unexpected internal server error";

        if (exception instanceof HttpException) {
            status = exception.getStatus();
            const body = exception.getResponse();

            if (status === HttpStatus.BAD_REQUEST) code = "VALIDATION_FAILED";
            else if (status === HttpStatus.NOT_FOUND) code = "NOT_FOUND";
            else if (status === HttpStatus.UNAUTHORIZED) code = "UNAUTHENTICATED";
            else if (status === HttpStatus.FORBIDDEN) code = "FORBIDDEN";
            else if (status === HttpStatus.CONFLICT) code = "CONFLICT";

            if (typeof body === "string") {
                message = body;
            } else if (typeof body === "object" && body !== null) {
                const obj = body as Record<string, unknown>;
                if (typeof obj.code === "string") code = obj.code;
                if (Array.isArray(obj.message)) message = obj.message.join("; ");
                else if (typeof obj.message === "string") message = obj.message;
            }
        }

        res.setHeader("X-Request-Id", requestId);
        res.status(status).json({
            error: {
                code,
                message,
                request_id: requestId,
            },
        });
    }
}