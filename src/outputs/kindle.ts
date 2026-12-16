import nodemailer, { type Transporter } from 'nodemailer';
import type { KindleConfig } from '../config.js';

/**
 * Send-to-Kindle by email. Secrets only from env (config holds the variable names).
 * The sender address must be on Amazon's Approved Personal Document E-mail List.
 */
export async function sendToKindle(cfg: KindleConfig, epub: Buffer, fileName: string, subject: string,
  env: NodeJS.ProcessEnv = process.env, transportOverride?: Transporter): Promise<string> {
  const need = { user: cfg.usernameEnv, pass: cfg.passwordEnv, from: cfg.fromEnv, to: cfg.toEnv };
  const missing = Object.values(need).filter((k) => !env[k]);
  if (missing.length) throw new Error(`missing environment variables: ${missing.join(', ')}`);
  const transport = transportOverride ?? nodemailer.createTransport({
    host: cfg.host, port: cfg.port, secure: cfg.secure,
    auth: { user: env[need.user]!, pass: env[need.pass]! },
  });
  const info = await transport.sendMail({
    from: env[need.from], to: env[need.to], subject, text: `${subject} is attached.`,
    attachments: [{ filename: fileName, content: epub, contentType: 'application/epub+zip' }],
  });
  return info.messageId;
}
