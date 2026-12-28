import type { Env } from '../types/env.js';

export async function sendOtpEmail(
  env: Env,
  toEmail: string,
  otp: string
): Promise<{ sent: boolean; devMode?: boolean }> {
  const apiKey = env.RESEND_API_KEY?.trim();
  const from = env.EMAIL_FROM?.trim() || 'Moi Management <onboarding@resend.dev>';

  if (!apiKey) {
    // Only allow console fallback outside production
    if (env.ENVIRONMENT === 'production') {
      throw new Error('RESEND_API_KEY is not configured');
    }
    console.info(`[DEV OTP] Recipient: ${toEmail} | Code: ${otp}`);
    return { sent: true, devMode: true };
  }

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from,
      to: [toEmail],
      subject: 'Moi Management Admin Login OTP',
      html: `
        <div style="font-family: Inter, Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; border: 1px solid #E2E8F0; border-radius: 8px;">
          <h2 style="color: #172D49; margin: 0 0 16px;">Admin Login Verification</h2>
          <p style="color: #1E293B; font-size: 14px; margin: 0 0 16px;">Use the 6-digit code below to sign in to Moi Management. It expires in 5 minutes.</p>
          <div style="background: #F5F7FA; border: 1px solid #E2E8F0; border-radius: 6px; padding: 16px; text-align: center; font-size: 28px; font-weight: 700; letter-spacing: 6px; color: #172D49;">
            ${otp}
          </div>
          <p style="color: #64748B; font-size: 12px; margin: 16px 0 0;">If you did not request this code, you can ignore this email.</p>
        </div>
      `,
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Failed to send OTP email (${response.status}): ${errText}`);
  }

  return { sent: true };
}
