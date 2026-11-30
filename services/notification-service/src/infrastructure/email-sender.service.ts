import { Injectable, Logger } from "@nestjs/common";
import nodemailer, { Transporter } from "nodemailer";

export interface SendMailInput {
    to: string;
    subject: string;
    text: string;
    html: string;
}

@Injectable()
export class EmailSenderService {
    private readonly logger = new Logger(EmailSenderService.name);
    private readonly transporter: Transporter;
    private readonly fromAddress: string;

    constructor() {
        const host = process.env.SMTP_HOST ?? "mailpit";
        const port = Number(process.env.SMTP_PORT ?? 1025);
        this.fromAddress =
            process.env.SMTP_FROM ?? "Lamu Notifications <no-reply@luma.local>";

        this.transporter = nodemailer.createTransport({
            host,
            port,
            secure: false,
        });

        this.logger.log(`SMTP transporter configured -> ${host}:${port}`);
    }

    async send(input: SendMailInput): Promise<void> {
        await this.transporter.sendMail({
            from: this.fromAddress,
            to: input.to,
            subject: input.subject,
            text: input.text,
            html: input.html,
        });
    }
}