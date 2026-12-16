-- =====================================================================
-- GeoControl / Controle das Anuidades
-- Migração: ciclo de cobrança EWS + módulo de chamados
-- Data: 16/12/2026
--
-- Idempotente: pode ser rodada mais de uma vez sem quebrar nada.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 0. CORREÇÃO: recursão infinita nas policies de `perfis`
--
--    As duas policies consultavam a própria tabela `perfis` por
--    subquery. Avaliar a policy disparava a policy de novo, o Postgres
--    abortava com "infinite recursion detected", e carregarPerfil()
--    caía no padrão 'visualizador'. Resultado: desde agosto/2026
--    TODOS os usuários entravam como visualizador e nada podia ser
--    editado pelo app, mesmo sendo admin no banco.
--
--    A correção usa meu_nivel(), que é security definer e por isso
--    lê `perfis` sem reentrar na policy.
-- ---------------------------------------------------------------------
drop policy if exists "perfis_leitura" on perfis;
drop policy if exists "perfis_escrita" on perfis;

create policy "perfis_leitura" on perfis for select to authenticated
  using (id = auth.uid() or meu_nivel() = 'admin');

create policy "perfis_escrita" on perfis for all to authenticated
  using (meu_nivel() = 'admin') with check (meu_nivel() = 'admin');


-- ---------------------------------------------------------------------
-- 1. CONFIGURAÇÕES GERAIS
--    Guarda a política de ciclo para não travar o código numa regra só.
-- ---------------------------------------------------------------------
create table if not exists configuracoes (
  chave         text primary key,
  valor         text,
  descricao     text,
  atualizado_em timestamptz default now()
);

insert into configuracoes (chave, valor, descricao) values
  ('ciclo_tipo',          'anual',   'anual = tudo vence 31/12. semestral = 30/06 e 31/12.'),
  ('ciclo_dia_mes',       '12-31',   'Data de alinhamento no formato MM-DD.'),
  ('valor_anuidade_usd',  '308.00',  'Valor cheio da anuidade por equipamento, em US$.'),
  ('meses_gratis_novo',   '12',      'Meses de anuidade grátis que acompanham o equipamento novo.'),
  ('email_suporte_ews',   '',        'E-mail do suporte da EWS que recebe os chamados.'),
  ('prefixo_chamado',     'CH',      'Prefixo do número do chamado.')
on conflict (chave) do nothing;

alter table configuracoes enable row level security;
drop policy if exists "config_leitura"  on configuracoes;
drop policy if exists "config_escrita"  on configuracoes;
create policy "config_leitura" on configuracoes for select to authenticated using (true);
create policy "config_escrita" on configuracoes for all    to authenticated
  using (pode_editar()) with check (pode_editar());


-- ---------------------------------------------------------------------
-- 2. PLANOS: colunas do novo ciclo
-- ---------------------------------------------------------------------
alter table planos add column if not exists imei                 text;
alter table planos add column if not exists origem               text default 'instalado';
alter table planos add column if not exists data_instalacao      date;
alter table planos add column if not exists fim_ano_gratis       date;
alter table planos add column if not exists valor_anual_usd      numeric(10,2) default 308.00;
alter table planos add column if not exists pago_ate             date;
alter table planos add column if not exists classificacao        text;
alter table planos add column if not exists observacao_auditoria text;

comment on column planos.origem is
  'instalado = já em campo, entra na ponte até a data de alinhamento. '
  'estoque = equipamento novo não ativado, com ano grátis a contar da ativação.';
comment on column planos.fim_ano_gratis is
  'Fim do ano de anuidade grátis. A cobrança começa a contar daqui até a data de alinhamento.';
comment on column planos.pago_ate is
  'Até quando a anuidade já está paga à EWS. Base para checar cobrança indevida.';

create index if not exists idx_planos_imei   on planos (imei);
create index if not exists idx_planos_origem on planos (origem);


-- ---------------------------------------------------------------------
-- 3. CHAMADOS
-- ---------------------------------------------------------------------
create sequence if not exists chamado_seq start 1;

create table if not exists chamados (
  id               text primary key default gen_random_uuid()::text,
  numero           text unique not null default (
                     'CH-' || to_char(now() at time zone 'America/Sao_Paulo', 'YYYY')
                           || '-' || lpad(nextval('chamado_seq')::text, 4, '0')
                   ),
  tipo             text not null,
  status           text not null default 'aberto',
  token            text unique not null default (
                     replace(gen_random_uuid()::text, '-', '')
                     || replace(gen_random_uuid()::text, '-', '')
                   ),
  solicitante_id    uuid references auth.users(id) on delete set null,
  solicitante_nome  text,
  solicitante_email text,
  justificativa     text,
  observacoes       text,
  data_solicitada   date,
  data_execucao     date,
  motivo_recusa     text,
  executado_por     text,
  criado_em         timestamptz default now(),
  respondido_em     timestamptz,
  email_enviado_em  timestamptz,
  constraint chamados_tipo_ck check (
    tipo in ('ativacao','suspensao','reativacao','transferencia','alteracao_plano','cancelamento')
  ),
  constraint chamados_status_ck check (
    status in ('aberto','executado','recusado','cancelado')
  )
);

create table if not exists chamado_itens (
  id           text primary key default gen_random_uuid()::text,
  id_chamado   text not null references chamados(id) on delete cascade,
  id_plano     text references planos(id) on delete set null,
  imei         text,
  serial       text,
  imei_destino text,
  local_nome   text,
  cliente_nome text,
  ordem        int default 0
);

create index if not exists idx_chamados_status    on chamados (status);
create index if not exists idx_chamados_criado    on chamados (criado_em desc);
create index if not exists idx_chamado_itens_ch   on chamado_itens (id_chamado);

comment on column chamados.token is
  'Token do link público que a EWS abre para confirmar. Não dá acesso a nada além deste chamado.';


-- ---------------------------------------------------------------------
-- 4. RLS DOS CHAMADOS (usuários autenticados da MecRoc)
-- ---------------------------------------------------------------------
alter table chamados      enable row level security;
alter table chamado_itens enable row level security;

drop policy if exists "chamados_leitura"   on chamados;
drop policy if exists "chamados_insercao"  on chamados;
drop policy if exists "chamados_edicao"    on chamados;
drop policy if exists "chamados_exclusao"  on chamados;
create policy "chamados_leitura"  on chamados for select to authenticated using (true);
create policy "chamados_insercao" on chamados for insert to authenticated with check (pode_editar());
create policy "chamados_edicao"   on chamados for update to authenticated
  using (pode_editar()) with check (pode_editar());
create policy "chamados_exclusao" on chamados for delete to authenticated using (pode_excluir());

drop policy if exists "itens_leitura"   on chamado_itens;
drop policy if exists "itens_insercao"  on chamado_itens;
drop policy if exists "itens_edicao"    on chamado_itens;
drop policy if exists "itens_exclusao"  on chamado_itens;
create policy "itens_leitura"  on chamado_itens for select to authenticated using (true);
create policy "itens_insercao" on chamado_itens for insert to authenticated with check (pode_editar());
create policy "itens_edicao"   on chamado_itens for update to authenticated
  using (pode_editar()) with check (pode_editar());
create policy "itens_exclusao" on chamado_itens for delete to authenticated using (pode_excluir());


-- ---------------------------------------------------------------------
-- 5. ACESSO DA EWS PELO LINK (sem login)
--    Nenhuma policy anônima nas tabelas. O acesso é só por estas três
--    funções, que só enxergam o chamado cujo token foi informado.
-- ---------------------------------------------------------------------

create or replace function chamado_por_token(p_token text)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v json;
begin
  if p_token is null or length(p_token) < 32 then
    return json_build_object('erro', 'token_invalido');
  end if;

  select json_build_object(
           'numero',          c.numero,
           'tipo',            c.tipo,
           'status',          c.status,
           'justificativa',   c.justificativa,
           'observacoes',     c.observacoes,
           'data_solicitada', c.data_solicitada,
           'data_execucao',   c.data_execucao,
           'motivo_recusa',   c.motivo_recusa,
           'criado_em',       c.criado_em,
           'solicitante',     c.solicitante_nome,
           'itens', coalesce((
             select json_agg(json_build_object(
                      'imei',         i.imei,
                      'serial',       i.serial,
                      'imei_destino', i.imei_destino,
                      'local',        i.local_nome,
                      'cliente',      i.cliente_nome
                    ) order by i.ordem)
             from chamado_itens i where i.id_chamado = c.id
           ), '[]'::json)
         )
    into v
    from chamados c
   where c.token = p_token;

  if v is null then
    return json_build_object('erro', 'nao_encontrado');
  end if;
  return v;
end;
$$;

create or replace function confirmar_chamado(
  p_token         text,
  p_data_execucao date,
  p_executado_por text,
  p_observacoes   text default null
)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id     text;
  v_status text;
  v_numero text;
begin
  select id, status, numero into v_id, v_status, v_numero
    from chamados where token = p_token;

  if v_id is null then
    return json_build_object('erro', 'nao_encontrado');
  end if;
  if v_status <> 'aberto' then
    return json_build_object('erro', 'ja_respondido', 'status', v_status);
  end if;
  if p_data_execucao is null then
    return json_build_object('erro', 'data_obrigatoria');
  end if;
  if p_data_execucao > (current_date + 1) then
    return json_build_object('erro', 'data_futura');
  end if;
  if coalesce(trim(p_executado_por), '') = '' then
    return json_build_object('erro', 'responsavel_obrigatorio');
  end if;

  update chamados
     set status        = 'executado',
         data_execucao = p_data_execucao,
         executado_por = trim(p_executado_por),
         observacoes   = coalesce(nullif(trim(p_observacoes), ''), observacoes),
         respondido_em = now()
   where id = v_id;

  return json_build_object('ok', true, 'numero', v_numero, 'status', 'executado');
end;
$$;

create or replace function recusar_chamado(
  p_token         text,
  p_motivo        text,
  p_executado_por text
)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id     text;
  v_status text;
  v_numero text;
begin
  select id, status, numero into v_id, v_status, v_numero
    from chamados where token = p_token;

  if v_id is null then
    return json_build_object('erro', 'nao_encontrado');
  end if;
  if v_status <> 'aberto' then
    return json_build_object('erro', 'ja_respondido', 'status', v_status);
  end if;
  if coalesce(trim(p_motivo), '') = '' then
    return json_build_object('erro', 'motivo_obrigatorio');
  end if;

  update chamados
     set status        = 'recusado',
         motivo_recusa = trim(p_motivo),
         executado_por = nullif(trim(p_executado_por), ''),
         respondido_em = now()
   where id = v_id;

  return json_build_object('ok', true, 'numero', v_numero, 'status', 'recusado');
end;
$$;

revoke all on function chamado_por_token(text)                       from public;
revoke all on function confirmar_chamado(text, date, text, text)     from public;
revoke all on function recusar_chamado(text, text, text)             from public;

grant execute on function chamado_por_token(text)                    to anon, authenticated;
grant execute on function confirmar_chamado(text, date, text, text)  to anon, authenticated;
grant execute on function recusar_chamado(text, text, text)          to anon, authenticated;

-- ---------------------------------------------------------------------
-- 6. CÓDIGO DO PLANO PODE FICAR VAZIO
--    Equipamento sem plano atribuído pela EWS é um estado real: 36 dos
--    403 estão como "Data plan not yet activated". Guardar null diz
--    isso; guardar um traço finge um código que não existe.
-- ---------------------------------------------------------------------
alter table planos alter column codigo_plano drop not null;
