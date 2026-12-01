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
        const host =
            process.env.NOTIFICATION_SMTP_HOST ||
            process.env.SMTP_HOST ||
            "mailpit";
        const port = Number(
            process.env.NOTIFICATION_SMTP_PORT ||
                process.env.SMTP_PORT ||
                1025,
        );
        const rawSecure =
            process.env.NOTIFICATION_SMTP_SECURE ?? process.env.SMTP_SECURE;
        const secure =
            rawSecure !== undefined
                ? rawSecure.toLowerCase() === "true"
                : port === 465;

        const user =
            process.env.NOTIFICATION_SMTP_USER ??
            (process.env.NOTIFICATION_SMTP_HOST
                ? undefined
                : process.env.SMTP_USER);
        const pass =
            process.env.NOTIFICATION_SMTP_PASSWORD ??
            (process.env.NOTIFICATION_SMTP_HOST
                ? undefined
                : process.env.SMTP_PASSWORD);

        this.fromAddress =
            process.env.NOTIFICATION_MAIL_FROM ||
            process.env.MAIL_FROM ||
            process.env.SMTP_FROM ||
            "Lamu Notifications <no-reply@luma.local>";

        this.transporter = nodemailer.createTransport({
            host,
            port,
            secure,
            ...(user && pass ? { auth: { user, pass } } : {}),
        });

        this.logger.log(
            `SMTP transporter configured -> ${host}:${port} (secure=${secure}, auth=${Boolean(user && pass)})`,
        );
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