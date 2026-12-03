// Supabase Edge Function: retired SMS OTP bridge.
//
// Messenger Pro no longer sends SMS OTPs or uses Supabase's phone OTP flow.
// Phone numbers are account identifiers only and remain unverified unless a
// real carrier integration is explicitly added. Sign-in uses WebAuthn passkeys
// or approval from an already signed-in trusted device.
//
// This function is intentionally left as a hard 410 so old clients cannot
// accidentally trigger paid SMS delivery after deployment.
import { serve } from "https://deno.land/std@0.208.0/http/server.ts";

serve((_req: Request) => {
  return new Response(
    JSON.stringify({
      error:
        "SMS OTP dispatch is retired. Messenger Pro uses passkeys and trusted-device approval; no SMS is sent and phone numbers remain unverified identifiers.",
      code: "sms_otp_retired",
    }),
    {
      status: 410,
      headers: { "Content-Type": "application/json" },
    },
  );
});
