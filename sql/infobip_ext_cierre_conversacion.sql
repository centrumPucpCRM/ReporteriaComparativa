-- Cierres de conversación Infobip pedidos desde Moments (botón «no_interesado»).
-- Ejecutar una sola vez en Supabase → SQL Editor. Lo usa /api/infobip-ext/cerrar-conversacion.
--
-- request_id = sha256 del body normalizado: el mismo pedido dos veces es la misma fila.
-- Estados: PENDING → PROCESSING → (RETRYING →) PREVIEW | CLOSED | ALREADY_CLOSED | REVIEW_REQUIRED | FAILED.

create table if not exists "Infobip_ext".cierre_conversacion (
  request_id          text        primary key check (request_id ~ '^[0-9a-f]{64}$'),
  telefono_cliente    text        not null,
  numero_centrum      text        not null,
  id_mensaje_entrante text        not null,
  dry_run             boolean     not null default true,
  estado              text        not null default 'PENDING' check (estado in
                        ('PENDING', 'PROCESSING', 'RETRYING', 'PREVIEW', 'CLOSED', 'ALREADY_CLOSED', 'REVIEW_REQUIRED', 'FAILED')),
  conversation_id     text,
  current_status      text,
  changed             boolean,
  error_code          text,
  upstream_status     integer,
  intentos            integer     not null default 0,
  lease_hasta         timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create index if not exists cierre_conversacion_estado_idx on "Infobip_ext".cierre_conversacion (estado, created_at desc);
create index if not exists cierre_conversacion_telefono_idx on "Infobip_ext".cierre_conversacion (telefono_cliente, numero_centrum);

alter table "Infobip_ext".cierre_conversacion enable row level security;
grant all on "Infobip_ext".cierre_conversacion to service_role;
