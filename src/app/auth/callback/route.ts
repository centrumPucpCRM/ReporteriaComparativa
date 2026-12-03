import { createClient } from "@/lib/supabase/server";
import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { estadoDe } from "@/lib/accesos-servidor";
import { rutaInterna } from "@/lib/accesos";

export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type") as EmailOtpType | null;
  const nextParam = searchParams.get("next");
  // Solo rutas internas: evita open redirect con ?next=https://otro-sitio
  const next = nextParam ? rutaInterna(nextParam, "/modulos") : null;

  // Google (SSO) o Supabase devolvieron error en vez de ?code= (como en Frilo). Con el registro de usuarios desactivado
  // en Supabase, un correo sin cuenta llega aquí como «Signups not allowed».
  const oauthError = searchParams.get("error");
  if (oauthError && !code && !tokenHash) {
    const detalle = `${searchParams.get("error_code") ?? ""} ${searchParams.get("error_description") ?? ""}`;
    const motivo = /signup/i.test(detalle) ? "sin_cuenta"
      : /banned/i.test(detalle) ? "bloqueada"
      : oauthError === "access_denied" ? "cancelado"
      : "auth_callback_error";
    return NextResponse.redirect(`${origin}/login?error=${motivo}`);
  }

  const supabase = await createClient();

  // Cross-browser: token_hash + verifyOtp (no requiere code_verifier en localStorage).
  if (tokenHash && type) {
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
    if (!error) {
      const dest = next ?? (type === "recovery" ? "/auth/reset" : "/update-password");
      return NextResponse.redirect(`${origin}${dest}`);
    }
    if (type === "recovery") {
      return NextResponse.redirect(`${origin}/auth/forgot?error=link_expired`);
    }
    return NextResponse.redirect(`${origin}/login?error=invalid_invite`);
  }

  // Mismo navegador: code PKCE (invite legacy, magic link, etc.).
  if (code) {
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      // SSO: solo pasan los correos que un admin dio de alta (/modulos/accesos). Si Google creó la cuenta recién (el
      // registro sigue abierto en Supabase), se borra para no dejar usuarios sueltos.
      const user = data.user;
      if (user && !estadoDe(user).acceso) {
        const meta = (user.app_metadata ?? {}) as { acceso?: boolean; provider?: string };
        await supabase.auth.signOut();
        if (meta.acceso === undefined && meta.provider !== "email") {
          await createAdminClient().auth.admin.deleteUser(user.id).catch(() => undefined);
          return NextResponse.redirect(`${origin}/login?error=sin_cuenta`);
        }
        return NextResponse.redirect(`${origin}/login?error=sin_acceso`);
      }
      return NextResponse.redirect(`${origin}${next ?? "/update-password"}`);
    }
    if (next?.startsWith("/auth/reset")) {
      return NextResponse.redirect(`${origin}/auth/forgot?error=cross_browser`);
    }
  }

  return NextResponse.redirect(`${origin}/login?error=invalid_invite`);
}
