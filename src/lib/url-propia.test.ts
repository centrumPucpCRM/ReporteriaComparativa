import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { urlPropia } from "./url-propia";

const guardado = { ...process.env };
afterEach(() => {
  for (const k of ["VERCEL_ENV", "VERCEL_PROJECT_PRODUCTION_URL", "APP_URL", "VERCEL_URL"]) {
    if (guardado[k] === undefined) delete process.env[k];
    else process.env[k] = guardado[k];
  }
});

describe("urlPropia", () => {
  it("en producción usa el dominio de producción, no la URL del despliegue", () => {
    process.env.VERCEL_ENV = "production";
    process.env.VERCEL_PROJECT_PRODUCTION_URL = "reporteria-comparativa.vercel.app";
    assert.equal(urlPropia("https://reporteria-comparativa-abc123.vercel.app"), "https://reporteria-comparativa.vercel.app");
  });
  it("fuera de producción respeta el origen que llegó", () => {
    delete process.env.VERCEL_ENV;
    assert.equal(urlPropia("http://localhost:3000/"), "http://localhost:3000");
  });
  it("si el origen no es una URL (relanzar desde la corrección del cliente) usa APP_URL", () => {
    delete process.env.VERCEL_ENV;
    process.env.APP_URL = "https://mi-app.pe/";
    assert.equal(urlPropia("correccion-cliente"), "https://mi-app.pe");
  });
});
