import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { estadoAcceso, listaAdmins, puedeVerRuta, type MetaAcceso } from "@/lib/accesos";

export async function middleware(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  const isAuthPage = pathname.startsWith("/login");
  // /correccion/<código>: página pública del enlace que recibe el cliente por correo (Eloqua → Oracle).
  const isPublicAuthRoute =
    pathname.startsWith("/auth/") || pathname.startsWith("/update-password") || pathname.startsWith("/correccion/");

  // Rutas de callback/actualización de contraseña: siempre permitir
  if (isPublicAuthRoute) {
    return NextResponse.next({ request });
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  // Si faltan variables de entorno, evitar 500 en edge y mantener acceso a login.
  if (!supabaseUrl || !supabaseAnonKey) {
    if (!isAuthPage) {
      const url = request.nextUrl.clone();
      url.pathname = "/login";
      return NextResponse.redirect(url);
    }
    return NextResponse.next({ request });
  }

  try {
    let supabaseResponse = NextResponse.next({ request });

    const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    });

    // Refrescar la sesión si ya expiró
    const {
      data: { user },
    } = await supabase.auth.getUser();

    // Si no está autenticado y quiere acceder a una ruta protegida → redirigir a login
    if (!user && !isAuthPage) {
      const url = request.nextUrl.clone();
      url.pathname = "/login";
      return NextResponse.redirect(url);
    }

    // SSO y roles (/modulos/accesos): sin acceso → cerrar sesión (ruta pública, evita el bucle con /login);
    // sin permiso para el módulo → al inicio. Las server actions también pasan por aquí (POST a la misma ruta).
    if (user) {
      const estado = estadoAcceso(user.email, user.app_metadata as MetaAcceso, listaAdmins(process.env.PLATAFORMA_ADMINS));
      if (!estado.acceso) {
        const url = request.nextUrl.clone();
        url.pathname = "/auth/salir";
        url.search = "?error=sin_acceso";
        return NextResponse.redirect(url);
      }
      if (!isAuthPage && !puedeVerRuta(estado, pathname)) {
        const url = request.nextUrl.clone();
        url.pathname = "/modulos";
        url.search = "?sin_permiso=1";
        return NextResponse.redirect(url);
      }
    }

    // Si ya está autenticado y quiere ir a /login → redirigir a home
    if (user && isAuthPage) {
      const url = request.nextUrl.clone();
      url.pathname = "/";
      return NextResponse.redirect(url);
    }

    return supabaseResponse;
  } catch (error) {
    console.error("Middleware auth error:", error);
    if (!isAuthPage) {
      const url = request.nextUrl.clone();
      url.pathname = "/login";
      return NextResponse.redirect(url);
    }
    return NextResponse.next({ request });
  }
}

export const config = {
  matcher: [
    "/((?!api/|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
