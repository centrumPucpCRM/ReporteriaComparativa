/**
 * A qué URL llamarse a sí misma la app (relanzar la cola, el siguiente paso del padrón). En producción, el dominio de
 * producción del proyecto (variable de sistema de Vercel): la URL propia de cada despliegue puede estar protegida
 * (Deployment Protection) y responder 401. Si `origen` no es una URL (p. ej. «correccion-cliente»), usa `APP_URL`.
 */
export function urlPropia(origen: string): string {
  const prod = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (process.env.VERCEL_ENV === "production" && prod) return `https://${prod.replace(/^https?:\/\//, "")}`;
  if (/^https?:\/\//.test(origen)) return origen.replace(/\/+$/, "");
  const app = process.env.APP_URL?.trim() || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "");
  return app.replace(/\/+$/, "") || "http://localhost:3000";
}
