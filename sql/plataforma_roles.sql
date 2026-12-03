-- Roles de la plataforma (SSO con Google, 03/12/2026): qué módulos ve cada rol. Los usuarios y su rol viven en
-- Supabase Auth (app_metadata), no aquí. Ejecutar una sola vez en Supabase → SQL Editor. Va en `public`, que ya está
-- expuesto; con RLS y sin políticas solo la lee el service role (la pantalla /modulos/accesos).
--
-- modulos: ids de src/lib/accesos.ts (reporteria, links-personalizados, eloqua-oracle, eloqua-webhooks, infobip-ext,
--          sistema-vacaciones). es_admin: ve todo y la pantalla de accesos.

create table if not exists public.plataforma_rol (
  id          text        primary key,
  nombre      text        not null,
  modulos     text[]      not null default '{}',
  es_admin    boolean     not null default false,
  updated_at  timestamptz not null default now()
);

alter table public.plataforma_rol enable row level security;
revoke all on public.plataforma_rol from anon, authenticated;
grant all on public.plataforma_rol to service_role;

insert into public.plataforma_rol (id, nombre, modulos, es_admin) values
  ('admin', 'Administrador',
   array['reporteria','links-personalizados','eloqua-oracle','eloqua-webhooks','infobip-ext','sistema-vacaciones'], true),
  ('ejecutivo', 'Ejecutivo', array['links-personalizados'], false)
on conflict (id) do nothing;
