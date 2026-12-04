// Supabase Edge Function: retired SMS OTP bridge.
//
// This legacy Supabase phone-OTP bridge is retired. The application now sends
// real registration codes from the server through /api/auth/otp/request using
// a configured SMS provider; Supabase Auth phone OTP is deliberately not used.
//
// This function is intentionally left as a hard 410 so old clients cannot
// accidentally trigger a second, unmanaged SMS path after deployment.
import { serve } from "https://deno.land/std@0.208.0/http/server.ts";

serve((_req: Request) => {
  return new Response(
    JSON.stringify({
      error:
        "This Supabase OTP bridge is retired. Messenger Pro sends registration codes from the server at /api/auth/otp/request and signs in with passkeys or trusted devices.",
      code: "sms_otp_retired",
    }),
    {
      status: 410,
      headers: { "Content-Type": "application/json" },
    },
  );
});
