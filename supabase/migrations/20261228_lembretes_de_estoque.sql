-- Lembretes de estoque que funcionam (28/12/2026)
-- A rotina diária das 9h (cron 'daily-stock-alerts') tinha dois defeitos:
--   * "Devolução pendente" só olhava 'Envio para Evento', um tipo que o app não
--     cria mais. A sobra ficava no estoque da festa e ninguém era avisado.
--   * "Produto parado" devia repetir no máximo por semana, mas procurava o nome
--     do produto no corpo do aviso e o nome está no título. Repetia todo dia, um
--     aviso por produto por pessoa, inclusive pra toda a equipe do Bar.
-- Agora são três resumos, um aviso por pessoa cada, só pra Diretoria e pro setor
-- Estoque (a mesma regra do resumo de estoque baixo):
--   1) Festa sem virada: todo dia, enquanto tiver sobra no estoque de festa passada.
--   2) Estoque parado: no máximo uma vez a cada 7 dias.
--   3) Contar a central: no máximo uma vez a cada 7 dias.
-- Nome, parâmetro e retorno da função não mudam, então o cron segue igual.

-- A equipe do Bar deixa de receber os avisos de estoque, como já é no estoque
-- baixo. A divergência de inventário entra junto porque o "Contar a central" usa
-- a mesma chave, e porque cada produto ajustado numa contagem avisava o Bar todo.
update public.role_permissions
   set can_receive_alert_pending_return = false,
       can_receive_alert_stock_idle = false,
       can_receive_alert_inventory_diff = false
 where role = 'operacional';

create or replace function public.run_daily_stock_alerts(p_idle_days integer default 30)
 returns table(kind text, detalhe text)
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_hoje date := (now() at time zone 'America/Fortaleza')::date;
  v_n int; v_un numeric; v_sem_vendido int; v_lista text;
  v_tit_virada text; v_txt_virada text;
  v_tit_parado text; v_txt_parado text;
  v_tit_contar text; v_txt_contar text;
  v_contagem timestamptz;
  v_enviados int;
  r record;
begin
  -- 1) Festa sem virada. A festa de ontem ainda não conta: a equipe tem um dia
  --    pra desmontar. O status não ajuda, porque a festa costuma ficar como
  --    'Planejado' depois de acontecer. "Falta lançar o vendido" é quando nenhum
  --    produto tem vendido: um ou outro em branco é normal em festa já fechada.
  select count(*), sum(x.un), count(*) filter (where x.sem_vendido),
         string_agg(
           x.name || ' (há ' || (v_hoje - x.dia) || ' dias' ||
             case when x.sem_vendido then ', falta lançar o vendido' else '' end || ')',
           '; ' order by x.rn) filter (where x.rn <= 5)
    into v_n, v_un, v_sem_vendido, v_lista
  from (
    select e.name, d.dia, sum(b.balance) as un,
           not exists (
             select 1 from public.event_products ep
             where ep.event_id = e.id and ep.sold_quantity is not null) as sem_vendido,
           row_number() over (order by d.dia, e.name) as rn
    from public.stock_balances b
    join public.stock_locations sl on sl.id = b.stock_location_id
    join public.events e on e.id = sl.event_id
    -- Festa de mais de um dia conta a partir do último.
    cross join lateral (select greatest(e.event_date, e.end_date) as dia) d
    where b.balance > 0 and e.status <> 'Cancelado' and d.dia < v_hoje - 1
    group by e.id, e.name, d.dia
  ) x;

  if v_n > 0 then
    v_tit_virada := case when v_n = 1 then 'Festa sem virada: 1' else 'Festas sem virada: ' || v_n end;
    v_txt_virada := replace(to_char(v_un, 'FM999,999,990'), ',', '.') || ' un de sobra ainda no estoque '
      || case when v_n = 1 then 'da festa: ' when v_n > 5 then 'das festas. As mais antigas: ' else 'das festas: ' end
      || v_lista
      || case when v_n > 5 then '; e mais ' || (v_n - 5) || '.' else '.' end
      || case when v_sem_vendido > 0
           then ' Lance o vendido (falta em ' || v_sem_vendido || ') antes de fazer a virada.'
           else ' Confira o vendido e faça a virada pra sobra voltar pra central.' end;
  end if;

  -- 2) Estoque parado: saldo fora das festas, sem movimentação há p_idle_days.
  select count(*),
         string_agg(x.product_name || ' (' || x.saldo || ', há ' || x.dias || ' dias)',
                    '; ' order by x.rn) filter (where x.rn <= 5)
    into v_n, v_lista
  from (
    select b.product_name, sum(b.balance) as saldo,
           v_hoje - (min(u.ultimo) at time zone 'America/Fortaleza')::date as dias,
           row_number() over (order by min(u.ultimo), sum(b.balance) desc) as rn
    from public.stock_balances b
    join public.stock_locations sl on sl.id = b.stock_location_id and sl.event_id is null
    cross join lateral (
      select max(sm.created_at) as ultimo from public.stock_movements sm
      where sm.product_id = b.product_id and sm.stock_location_id = b.stock_location_id
        and sm.status <> 'Cancelado') u
    where b.balance > 0 and u.ultimo <= now() - make_interval(days => p_idle_days)
    group by b.product_id, b.product_name
  ) x;

  if v_n > 0 then
    v_tit_parado := 'Estoque parado: ' || v_n || case when v_n = 1 then ' produto' else ' produtos' end;
    v_txt_parado := 'Com saldo e sem movimentação há ' || p_idle_days || ' dias ou mais. '
      || case when v_n > 5 then 'Os mais antigos: ' else '' end || v_lista
      || case when v_n > 5 then '; e mais ' || (v_n - 5) || '.' else '.' end
      || ' Confira se ainda estão na prateleira.';
  end if;

  -- 3) Contar a central. Só dá pra ver a contagem que gerou ajuste: a que bate em
  --    tudo não grava nada. Por isso o texto fala em contagem "registrada".
  select max(sm.created_at) into v_contagem
  from public.stock_movements sm
  join public.stock_locations sl on sl.id = sm.stock_location_id and sl.is_central
  where sm.status <> 'Cancelado' and sm.notes like 'Inventário físico%';

  if (v_contagem is null or v_contagem < now() - interval '14 days')
     and exists (
       select 1 from public.stock_movements sm
       join public.stock_locations sl on sl.id = sm.stock_location_id and sl.is_central
       where sm.status <> 'Cancelado' and (v_contagem is null or sm.created_at > v_contagem))
  then
    v_tit_contar := 'Contar a central';
    v_txt_contar := case when v_contagem is null
        then 'A central ainda não tem contagem registrada. '
        else 'A última contagem registrada da central foi em '
          || to_char(v_contagem at time zone 'America/Fortaleza', 'DD/MM') || ' e o estoque já mudou depois. ' end
      || 'O saldo do app pode não bater com a prateleira. '
      -- Contar antes da virada faz a sobra entrar duas vezes: no ajuste e na virada.
      || case when exists (
           select 1 from public.stock_balances b
           join public.stock_locations sl on sl.id = b.stock_location_id
           join public.events e on e.id = sl.event_id
           where b.balance > 0 and e.status <> 'Cancelado'
             and greatest(e.event_date, e.end_date) < v_hoje)
         then 'Faça primeiro as viradas pendentes e depois conte, senão a sobra entra duas vezes.'
         else 'Conte e registre em Estoque, na aba Contagem.' end;
  end if;

  -- Um insert só por resumo: o gatilho de push dispara uma vez com todo mundo.
  -- A repetição é medida em dia de Fortaleza, não em horas, pra uma diferença de
  -- segundos no horário do cron não pular um dia. O começo do título entra na
  -- conta porque a mesma chave tem outros avisos (os antigos, um por produto, e a
  -- divergência de inventário).
  for r in
    select * from (values
      ('virada',   'can_receive_alert_pending_return', 'Festa',            1, v_tit_virada, v_txt_virada),
      ('parado',   'can_receive_alert_stock_idle',     'Estoque parado',   7, v_tit_parado, v_txt_parado),
      ('contagem', 'can_receive_alert_inventory_diff', 'Contar a central', 7, v_tit_contar, v_txt_contar)
    ) as m(tipo, chave, prefixo, intervalo, titulo, texto)
    where m.titulo is not null
  loop
    insert into public.notifications (profile_id, kind, title, body, link, alert_key)
    select pf.id, 'Estoque', r.titulo, r.texto, '/estoque', r.chave
    from public.profiles pf
    left join public.departments d on d.id = pf.department_id
    where pf.onboarding_completed and pf.approval_status = 'Aprovado'
      and (
        public.alert_enabled(pf.id, r.chave)
        or (d.name = 'Estoque' and coalesce((
              select ap.enabled from public.alert_prefs ap
              where ap.profile_id = pf.id and ap.alert_key = r.chave), true))
      )
      and not exists (
        select 1 from public.notifications n
        where n.profile_id = pf.id
          and n.alert_key = r.chave
          and n.title like r.prefixo || '%'
          and (n.created_at at time zone 'America/Fortaleza')::date > v_hoje - r.intervalo);
    get diagnostics v_enviados = row_count;

    if v_enviados > 0 then
      kind := r.tipo; detalhe := r.titulo || ' (' || v_enviados || ' avisos)'; return next;
    end if;
  end loop;
end $function$;

-- Mesmas permissões de antes: só o cron e o service_role rodam.
revoke execute on function public.run_daily_stock_alerts(integer) from public, anon, authenticated;

-- COMO VOLTAR ATRÁS: rode o bloco abaixo sem os marcadores de comentário. Ele
-- religa os avisos do Bar e devolve a função como estava antes desta migration.
-- Os avisos já enviados ficam no sininho.
/*
update public.role_permissions
   set can_receive_alert_pending_return = true,
       can_receive_alert_stock_idle = true,
       can_receive_alert_inventory_diff = true
 where role = 'operacional';

CREATE OR REPLACE FUNCTION public.run_daily_stock_alerts(p_idle_days integer DEFAULT 30)
 RETURNS TABLE(kind text, detalhe text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r record; p record; v_last timestamptz;
begin
  for r in
    select b.product_id, b.product_name, b.stock_location_id, b.stock_location_name, b.balance,
           (select max(sm.created_at) from stock_movements sm
             where sm.product_id = b.product_id and sm.stock_location_id = b.stock_location_id
               and sm.status <> 'Cancelado') as ultimo
    from stock_balances b
    join stock_locations sl on sl.id = b.stock_location_id and sl.event_id is null
    where b.balance > 0
  loop
    if r.ultimo is not null and r.ultimo > now() - make_interval(days => p_idle_days) then continue; end if;
    select max(n.created_at) into v_last from notifications n
    where n.alert_key = 'can_receive_alert_stock_idle' and n.body like '%' || r.product_name || '%';
    if v_last is not null and v_last > now() - interval '7 days' then continue; end if;
    for p in select id from profiles where onboarding_completed and approval_status = 'Aprovado' loop
      perform public.notify_if(
        p.id, 'can_receive_alert_stock_idle', 'Estoque',
        'Produto parado: ' || r.product_name,
        r.balance || ' em ' || r.stock_location_name || ' sem movimentação há mais de ' || p_idle_days || ' dias.',
        '/estoque'
      );
    end loop;
    kind := 'parado'; detalhe := r.product_name; return next;
  end loop;

  for r in
    select e.id, e.name, e.event_date,
           sum(case when sm.movement_type = 'Envio para Evento' then sm.quantity else 0 end) as enviado,
           sum(case when sm.movement_type = 'Devolução do Evento' then sm.quantity else 0 end) as devolvido
    from events e
    join stock_movements sm on sm.event_id = e.id and sm.status <> 'Cancelado'
    where e.event_date < current_date and e.status in ('Concluído', 'Em andamento')
    group by e.id, e.name, e.event_date
    having sum(case when sm.movement_type = 'Envio para Evento' then sm.quantity else 0 end)
         > sum(case when sm.movement_type = 'Devolução do Evento' then sm.quantity else 0 end)
  loop
    select max(n.created_at) into v_last from notifications n
    where n.alert_key = 'can_receive_alert_pending_return' and n.link = '/eventos/' || r.id;
    if v_last is not null and v_last > now() - interval '7 days' then continue; end if;
    for p in select id from profiles where onboarding_completed and approval_status = 'Aprovado' loop
      perform public.notify_if(
        p.id, 'can_receive_alert_pending_return', 'Estoque',
        'Devolução pendente: ' || r.name,
        'Saíram ' || r.enviado || ' e voltaram ' || r.devolvido || '. O evento foi em ' ||
          to_char(r.event_date, 'DD/MM') || ' — falta baixar a sobra ou registrar consumo.',
        '/eventos/' || r.id
      );
    end loop;
    kind := 'devolucao'; detalhe := r.name; return next;
  end loop;
end $function$;
*/
