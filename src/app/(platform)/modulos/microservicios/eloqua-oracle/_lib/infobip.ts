/**
 * Prueba del paso Infobip desde la plataforma (server-only): corre el flujo de venta activa del
 * InfobipExt desplegado (POST /api/v1/sales/active) para un lead que ya existe en Oracle.
 *
 * No hay modo de prueba en InfobipExt: la llamada crea o reasigna una conversación real, envía la
 * plantilla de WhatsApp, escribe en el lead de Oracle y en la reportería. Por eso solo se permite con
 * un lead cuyo contacto tenga en Oracle el celular de prueba (el tuyo): así el WhatsApp te llega a ti y
 * no se le cambia el teléfono en Infobip a un cliente real. La conversación queda en la cola del
 * número de la cartera, asignada al dueño del lead.
 */
import { ventaActiva, vincularLead, type ResultadoVentaActiva } from "@/lib/infobip-ext-venta-activa";
import { contactoPorPartyId, leadPorNumero } from "@/lib/oracle-crm";

/** Celular del contacto de prueba en Oracle (ANDRE CUEVA, PartyNumber 1099550). */
export const TELEFONO_PRUEBA = "51925934629";
/**
 * Celulares ficticios para los casos de prueba en Test (no son de nadie): pasan el candado del procesador para poder
 * emular un celular ajeno o inválido, y Validar teléfono los da por inválidos sin escribirles. En Prod no hay candado.
 */
export const TELEFONOS_FICTICIOS_TEST = ["51999888777", "51900000000", "51911111111", "51922222222"];

/**
 * Tope de espera, no lo que tarda: responde apenas InfobipExt termina. La página corre con
 * maxDuration = 60 s y se deja margen para leer Oracle antes y después.
 */
const TIMEOUT_PRUEBA_MS = 45_000;

export interface PruebaInfobip extends ResultadoVentaActiva {
  leadNumber: string;
  telefono: string;
  rdvPartyNumber: string;
  codigoCrm: string;
}

export async function probarVentaActiva(leadNumber: string): Promise<PruebaInfobip> {
  const n = leadNumber.trim();
  const lead = await leadPorNumero(n);
  if (!lead) throw new Error(`No existe el lead ${n} en Oracle`);
  const contacto = await contactoPorPartyId(lead.contactoPartyId);
  if (!contacto) throw new Error(`El lead ${n} no tiene un contacto (CustomerId ${lead.contactoPartyId || "vacío"})`);
  if (contacto.celular !== TELEFONO_PRUEBA) {
    throw new Error(
      `El contacto del lead ${n} no tiene tu celular (${TELEFONO_PRUEBA}) en Oracle: la prueba le escribiría a un cliente real o le cambiaría el teléfono en Infobip. Usa un lead de un contacto con tu celular.`,
    );
  }

  const r = await ventaActiva(
    {
      dni: contacto.documento,
      contactoPartyId: lead.contactoPartyId,
      contactoPartyNumber: lead.contactoPartyNumber,
      telefono: TELEFONO_PRUEBA,
      rdvPartyId: lead.rdvPartyId,
      rdvPartyNumber: lead.rdvPartyNumber,
      codigoCrm: lead.codigoCrm,
      leadNumber: lead.leadNumber,
    },
    TIMEOUT_PRUEBA_MS,
  );

  const confirmado = await confirmarVinculo(r, lead.leadId, lead.leadNumber);
  return { ...confirmado, leadNumber: lead.leadNumber, telefono: TELEFONO_PRUEBA, rdvPartyNumber: lead.rdvPartyNumber, codigoCrm: lead.codigoCrm };
}

/**
 * INFOBIP_VINCULAR sí se puede confirmar: se relee el lead en Oracle. Si /sales/active no lo vinculó
 * (usa el LeadNumber y Oracle responde 404), se vincula con /sales/vincular-lead, que recibe el LeadId.
 */
export async function confirmarVinculo(r: ResultadoVentaActiva, leadId: string, leadNumber: string): Promise<ResultadoVentaActiva> {
  if (!r.ok || !r.conversationId) return r;
  let vinculada = (await leadPorNumero(leadNumber).catch(() => null))?.conversacionVinculada ?? null;
  if (vinculada !== r.conversationId) {
    await vincularLead(leadId, r.conversationId).catch(() => false);
    vinculada = (await leadPorNumero(leadNumber).catch(() => null))?.conversacionVinculada ?? null;
  }
  return {
    ...r,
    eventos: r.eventos.map((e) =>
      e.paso !== "INFOBIP_VINCULAR"
        ? e
        : vinculada === r.conversationId
          ? { ...e, detalle: { CTRIdConversacionInfobip_c: vinculada, confirmado: true } }
          : {
              ...e,
              resultado: "ERROR",
              detalle: {
                confirmado: true,
                CTRIdConversacionInfobip_c: vinculada,
                esperado: r.conversationId,
                motivo: "El lead no quedó vinculado a la conversación, ni con /sales/active ni con /sales/vincular-lead. No detiene el flujo.",
              },
            },
    ),
  };
}
