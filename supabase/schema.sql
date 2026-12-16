-- ============================================================
--  GeoControl – Schema Supabase
--  Execute este arquivo no SQL Editor do Supabase
-- ============================================================

-- Habilita UUID
create extension if not exists "pgcrypto";

-- ── CLIENTES ─────────────────────────────────────────────────
create table if not exists clientes (
  id          text primary key default gen_random_uuid()::text,
  nome        text not null,
  contato     text,
  email       text,
  telefone    text,
  ativo       boolean default true,
  observacoes text,
  created_at  timestamptz default now()
);

-- ── EQUIPAMENTOS (catálogo) ───────────────────────────────────
create table if not exists equipamentos (
  id          text primary key default gen_random_uuid()::text,
  serial      text not null unique,
  tipo        text,
  modelo      text,
  observacoes text,
  created_at  timestamptz default now()
);

-- ── PLANOS EWS ───────────────────────────────────────────────
create table if not exists planos (
  id                  text primary key default gen_random_uuid()::text,
  codigo_plano        text,            -- vazio = EWS ainda nao atribuiu plano
  tipo_plano          text,
  custo_mensal        numeric(10,2) default 0,
  status              text default 'inativo',
  serial_atual        text,
  data_ativacao       date,
  data_vencimento_ews date,
  valor_anuidade_ews  numeric(10,2) default 0,
  observacoes         text,
  created_at          timestamptz default now()
);

-- ── LOCAIS ───────────────────────────────────────────────────
create table if not exists locais (
  id          text primary key default gen_random_uuid()::text,
  nome        text not null,
  id_cliente  text references clientes(id),
  localizacao text,
  geotecnico  text,
  observacoes text,
  created_at  timestamptz default now()
);

-- ── INSTALAÇÕES ──────────────────────────────────────────────
create table if not exists instalacoes (
  id               text primary key default gen_random_uuid()::text,
  id_local         text references locais(id),
  serial           text,
  id_plano         text references planos(id),
  status           text default 'ativo',
  valor_anuidade   numeric(10,2) default 0,
  data_instalacao  date,
  data_inicio      date,
  data_vencimento  date,
  data_cobranca    date,
  observacoes      text,
  created_at       timestamptz default now()
);

-- ── EVENTOS ──────────────────────────────────────────────────
create table if not exists eventos (
  id              text primary key default gen_random_uuid()::text,
  id_local        text references locais(id),
  id_instalacao   text references instalacoes(id),
  tipo_evento     text,
  descricao       text,
  serial          text,
  serial_anterior text,
  serial_novo     text,
  data_evento     date,
  responsavel     text,
  created_at      timestamptz default now()
);

-- ── ROW LEVEL SECURITY (RLS) ─────────────────────────────────
-- ATENÇÃO: este arquivo já teve políticas "public_all using (true)".
-- Elas liberavam leitura e escrita para QUALQUER UM com a chave
-- anônima, que é pública por natureza (vai no JavaScript entregue
-- ao navegador). Foram removidas em 16/12/2026 e não devem voltar.
--
-- O acesso agora exige login e respeita o nível do perfil:
--   admin        → tudo, inclusive excluir
--   editor       → criar e editar, sem excluir
--   visualizador → apenas leitura
--
-- As funções meu_nivel(), pode_editar() e pode_excluir() são
-- security definer e estão em auth_setup.sql, junto da tabela
-- `perfis`. Rode auth_setup.sql antes deste bloco.

alter table clientes     enable row level security;
alter table equipamentos enable row level security;
alter table planos       enable row level security;
alter table locais       enable row level security;
alter table instalacoes  enable row level security;
alter table eventos      enable row level security;

do $$
declare t text; suf text;
begin
  foreach t in array array['clientes','equipamentos','planos',
                           'locais','instalacoes','eventos']
  loop
    -- Derruba tanto o nome antigo aberto quanto as duas grafias que
    -- já circularam, senão as policies se somam e ficam duplicadas.
    execute format('drop policy if exists "public_all" on %I', t);
    foreach suf in array array['leitura','insercao','edicao','exclusao',
                               'ler','inserir','atualizar','excluir']
    loop
      execute format('drop policy if exists "%s_%s" on %I', t, suf, t);
    end loop;

    execute format(
      'create policy "%s_leitura" on %I for select to authenticated using (true)', t, t);
    execute format(
      'create policy "%s_insercao" on %I for insert to authenticated with check (pode_editar())', t, t);
    execute format(
      'create policy "%s_edicao" on %I for update to authenticated '
      'using (pode_editar()) with check (pode_editar())', t, t);
    execute format(
      'create policy "%s_exclusao" on %I for delete to authenticated using (pode_excluir())', t, t);
  end loop;
end $$;
