import { createBrowserClient } from "@supabase/ssr";

/**
 * Login con Google (SSO, como en Frilo). Usa un cliente PKCE propio: el de `client.ts` es implicit (para el reset de
 * contraseña entre navegadores) y el código de Google tiene que volver a `/auth/callback` con el verifier en cookie.
 * `isSingleton: false`: si no, @supabase/ssr devolvería el cliente implicit ya creado.
 */
export async function iniciarConGoogle(next = "/modulos"): Promise<string | null> {
  const supabase = createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!.trim(), process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!.trim(), {
    isSingleton: false,
    auth: { flowType: "pkce" },
  });
  const { error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(next)}`,
      queryParams: { prompt: "select_account" },
    },
  });
  return error ? error.message : null;
}
