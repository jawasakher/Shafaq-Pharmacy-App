import { Injectable, Logger } from '@nestjs/common';
import emailjs from '@emailjs/nodejs';
import nodemailer from 'nodemailer';
import { OtpDeliveryPort } from './otp-delivery.port.js';

@Injectable()
export class EmailJsOtpDeliveryService implements OtpDeliveryPort {
  private readonly logger = new Logger(EmailJsOtpDeliveryService.name);

  async sendOtp(target: string, code: string, name?: string): Promise<void> {
    if (process.env.NODE_ENV === 'test') throw new Error('External OTP delivery is disabled in tests');
    const serviceId = process.env.EMAILJS_SERVICE_ID;
    const templateId = process.env.EMAILJS_TEMPLATE_ID;
    const publicKey = process.env.EMAILJS_PUBLIC_KEY;
    const privateKey = process.env.EMAILJS_PRIVATE_KEY;

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) {
      throw new Error('Configured OTP transport requires an email destination');
    }

    // 2. Try Nodemailer if SMTP / Gmail credentials are configured
    const smtpUser = process.env.SMTP_USER || process.env.GMAIL_USER;
    const smtpPass = process.env.SMTP_PASS || process.env.GMAIL_PASS;

    if (smtpUser && smtpPass) {
      try {
        const transporter = nodemailer.createTransport({
          service: 'gmail',
          auth: {
            user: smtpUser,
            pass: smtpPass,
          },
        });

        await transporter.sendMail({
          from: `"منصة شَفَق" <${smtpUser}>`,
          to: target,
          subject: 'رمز التحقق الخاص بك من منصة شَفَق 🛡️',
          html: `
            <div dir="rtl" style="font-family: Arial, sans-serif; padding: 20px; color: #16485C; background-color: #F4FCFE;">
              <h2>مرحباً مستخدم شفق،</h2>
              <p>رمز التحقق (OTP) الخاص بك لإكمال الدخول إلى منصة شَفَق هو:</p>
              <h1 style="color: #19A9CC; letter-spacing: 4px;">${code}</h1>
              <p>هذا الرمز صالح لمدة 5 دقائق فقط. لا تشاركه مع أي شخص.</p>
            </div>
          `,
        });
        this.logger.log('OTP delivered via SMTP');
        return;
      } catch {
        this.logger.warn('SMTP delivery failed');
      }
    }

    // 3. Send via EmailJS SDK passing ALL common variable names for templates
    if (!serviceId || !templateId || !publicKey || !privateKey) {
      throw new Error('OTP delivery provider is not configured');
    }
    try {
      emailjs.init({ publicKey, privateKey });
      await emailjs.send(serviceId, templateId, {
        to_email: target,
        email: target,
        user_email: target,
        recipient_email: target,
        to_name: name || 'مستخدم شفق',
        user_name: name || 'مستخدم شفق',
        otp_code: code,
        otp: code,
        code: code,
        verification_code: code,
        passcode: code,
        pin: code,
        token: code,
        user_code: code,
        message: code,
        content: code,
        text: code,
        val: code,
        value: code,
        number: code,
      });

      this.logger.log('OTP delivered via EmailJS');
    } catch {
      throw new Error('OTP delivery failed');
    }
  }
}
