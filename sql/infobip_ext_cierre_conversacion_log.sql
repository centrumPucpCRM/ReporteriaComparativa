-- Instante de cierre, nota en Infobip y log de cada paso del cierre de conversaciones.
-- Ejecutar una sola vez en Supabase → SQL Editor, después de infobip_ext_cierre_conversacion.sql.
-- Sin esto el servicio cierra igual; solo no guarda el instante, la nota ni el log.

alter table "Infobip_ext".cierre_conversacion
  add column if not exists cerrado_en timestamptz,
  add column if not exists nota_id    text;

create table if not exists "Infobip_ext".cierre_conversacion_log (
  id         bigint      generated always as identity primary key,
  request_id text        not null references "Infobip_ext".cierre_conversacion (request_id) on delete cascade,
  creado_en  timestamptz not null default now(),
  evento     text        not null,   -- solicitud_recibida, intento, conversacion_encontrada, nota_creada, nota_fallida,
                                     -- preview, closed, already_closed, reintento, review_required, failed
  detalle    jsonb
);

create index if not exists cierre_conversacion_log_req_idx on "Infobip_ext".cierre_conversacion_log (request_id, id);
create index if not exists cierre_conversacion_log_fecha_idx on "Infobip_ext".cierre_conversacion_log (creado_en desc);

alter table "Infobip_ext".cierre_conversacion_log enable row level security;
grant all on "Infobip_ext".cierre_conversacion_log to service_role;
