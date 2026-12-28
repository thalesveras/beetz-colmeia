-- Compras que não entraram no estoque (28/12/2026)
-- Gelo, água de coco e outras compras são pagas no Financeiro como despesa
-- comum e nunca viram estoque, por isso o saldo desses produtos vive negativo.
-- A tela Estoque > Histórico passa a listar essas despesas pra dar entrada.

-- 1) "Não é de estoque": marca na própria despesa, pra valer pra todo mundo
--    que cuida do estoque (e não só no aparelho de quem tocou no botão).
--    Quem pode mudar é quem já pode editar a despesa (policy expenses_update_scoped).
alter table public.expenses
  add column if not exists stock_dismissed boolean not null default false;

comment on column public.expenses.stock_dismissed is
  'Alguém disse que esta despesa não é compra de estoque: sai da lista de compras sem entrada. Não muda o financeiro.';

-- 2) Dar entrada: cria a Compra e liga a despesa que JÁ existe, tudo junto.
--    Ou acontecem as duas coisas ou nenhuma, e a despesa fica travada enquanto
--    isso: dois toques, duas pessoas ou uma repetição depois de queda de
--    internet nunca viram duas entradas. Sem security definer de propósito:
--    vale a permissão de quem chama (só acha a despesa quem pode editar ela).
--    O valor, a quantidade e o status da despesa não mudam.
create or replace function public.receive_expense_into_stock(
  p_expense uuid, p_product uuid, p_location uuid, p_qty numeric, p_total numeric
)
 returns uuid
 language plpgsql
 set search_path to 'public'
as $function$
declare
  v_exp record;
  v_mov_at timestamptz;
  v_id uuid;
begin
  -- NaN passaria no "> 0" (pro Postgres ele é maior que tudo) e estragaria o saldo.
  if p_qty is null or not (p_qty > 0 and p_qty < 'Infinity') then
    raise exception 'Quantidade deve ser maior que zero.';
  end if;
  if p_total is null or not (p_total > 0 and p_total < 'Infinity') then
    raise exception 'Informe o total pago: sem preço o estoque não vale dinheiro.';
  end if;

  select id, event_id, status, category, description, total, created_at, stock_movement_id into v_exp
  from expenses where id = p_expense for update;
  if not found then
    raise exception 'Despesa não encontrada, ou seu perfil não pode mexer nela.';
  end if;
  if v_exp.status is distinct from 'Pago' then
    raise exception 'Só despesa paga entra por aqui. Esta está como %.', v_exp.status;
  end if;

  -- Ligada = já entrou. Cancelar a entrada solta a despesa (gatilho abaixo).
  if v_exp.stock_movement_id is not null then
    select created_at into v_mov_at from stock_movements where id = v_exp.stock_movement_id;
    raise exception 'Esta compra já entrou no estoque em %.',
      coalesce(to_char(v_mov_at at time zone 'America/Fortaleza', 'DD/MM "às" HH24:MI'), 'outro lançamento');
  end if;

  -- Ligar tira a despesa INTEIRA dos gastos do evento. Se só parte dela é
  -- mercadoria, o resto sumiria do fechamento.
  if v_exp.event_id is not null and v_exp.category is distinct from 'Estoque' and p_total < v_exp.total - 0.009 then
    raise exception 'Divida a despesa no Financeiro antes: uma linha só com a mercadoria.';
  end if;

  -- No estoque da festa o vendido já baixou sem esta mercadoria: a entrada
  -- viraria uma sobra que não existe.
  if exists (select 1 from stock_locations where id = p_location and event_id is not null) then
    raise exception 'Dê entrada na central, não no estoque da festa.';
  end if;

  -- O começo da nota é lido pelo app (COMPRA_DO_FINANCEIRO_NOTA): é como ele
  -- sabe que esta despesa veio antes da Compra e não pode ser reescrita por ela.
  insert into stock_movements
    (product_id, stock_location_id, movement_type, quantity, unit_cost, notes, created_by, status)
  values
    (p_product, p_location, 'Compra', p_qty, round(p_total / p_qty, 4),
     'Compra já paga no Financeiro em ' || to_char(v_exp.created_at at time zone 'America/Fortaleza', 'DD/MM')
       || coalesce(': ' || nullif(btrim(left(v_exp.description, 120)), ''), ''),
     auth.uid(), 'Ativo')
  returning id into v_id;

  update expenses set stock_movement_id = v_id, stock_dismissed = false where id = p_expense;
  return v_id;
end $function$;

revoke all on function public.receive_expense_into_stock(uuid, uuid, uuid, numeric, numeric) from public, anon;
grant execute on function public.receive_expense_into_stock(uuid, uuid, uuid, numeric, numeric) to authenticated, service_role;

-- 3) Cancelar uma entrada feita por aqui solta a despesa na mesma operação: ela
--    volta a ser gasto do evento e volta pra lista. Reativar é recusado, porque
--    a despesa já pode ter entrado de novo e o estoque contaria duas vezes.
--    No banco porque a Compra é cancelada por mais de uma tela. Com security
--    definer porque quem cancela no estoque pode não enxergar a despesa, e aí
--    ela ficaria ligada sem ninguém saber. Só mexe na ligação, nada mais.
create or replace function public.release_expense_on_cancel()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if new.status = 'Cancelado' then
    update expenses set stock_movement_id = null where stock_movement_id = new.id;
  elsif old.status = 'Cancelado' then
    raise exception 'Esta entrada não pode ser reativada: a despesa voltou pra lista "Compras que não entraram no estoque", em Estoque > Histórico. Dê entrada de novo por lá.';
  end if;
  return new;
end $function$;

revoke all on function public.release_expense_on_cancel() from public, anon, authenticated;

drop trigger if exists trg_release_expense_on_cancel on public.stock_movements;
create trigger trg_release_expense_on_cancel
  after update of status on public.stock_movements
  for each row
  when (old.status is distinct from new.status and old.movement_type = 'Compra'
        and old.notes like 'Compra já paga no Financeiro%')
  execute function public.release_expense_on_cancel();
