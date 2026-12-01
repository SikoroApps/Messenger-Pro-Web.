// Supabase Edge Function: Phone-only SMS OTP verification bridge
// Deploy with: supabase functions deploy otp-dispatch
import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

serve(async (req: Request) => {
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), { status: 405 });
  }
  const { phone } = await req.json();
  if (typeof phone !== "string" || !/^\+[1-9]\d{6,14}$/.test(phone)) {
    return new Response(JSON.stringify({ error: "Invalid E.164 phone number" }), { status: 400 });
  }
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
  );
  const { error } = await supabase.auth.signInWithOtp({ phone });
  if (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: 400 });
  }
  return new Response(JSON.stringify({ ok: true, phone }), {
    headers: { "Content-Type": "application/json" },
  });
});
