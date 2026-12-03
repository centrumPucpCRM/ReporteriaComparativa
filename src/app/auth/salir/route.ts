import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";

/** Cierra la sesión y vuelve a /login con el motivo (lo usa el middleware cuando a alguien le quitaron el acceso). */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const motivo = /^[a-z_]+$/.test(searchParams.get("error") ?? "") ? searchParams.get("error") : "sin_acceso";
  const supabase = await createClient();
  await supabase.auth.signOut();
  return NextResponse.redirect(`${origin}/login?error=${motivo}`);
}
