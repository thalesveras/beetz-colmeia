-- Cortar os avisos (10/12/2026)
-- Em 30 dias saíram ~2.600 avisos por dia, quase todos por push, e 97 a 98%
-- nunca foram abertos. Dois gatilhos respondem por 94% disso:
--   * "Vaga aberta": cada vaga cadastrada avisava ~360 pessoas, uma vaga por vez.
--   * "Estoque baixo": cada movimentação de um produto já abaixo do mínimo
--     avisava de novo ~127 pessoas, incluindo toda a equipe do Bar.
-- E "Despesa paga" avisava a própria pessoa que acabou de marcar como paga.

-- 1) Vaga aberta: um aviso por evento por pessoa a cada 24h, só para evento
--    que ainda não passou, e não para quem já se candidatou nele.
create or replace function public.notify_on_new_staffing_slot()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_event_name text; v_date date; v_title text; r record;
begin
  select e.name, e.event_date into v_event_name, v_date
  from public.events e where e.id = new.event_id;

  if v_date is not null and v_date < (now() at time zone 'America/Fortaleza')::date then
    return new;
  end if;

  v_title := 'Vagas abertas: ' || coalesce(v_event_name, 'evento');

  for r in
    select p.id from public.profiles p
    where p.onboarding_completed = true and p.approval_status = 'Aprovado'
      and not exists (
        select 1 from public.event_staffing_applications a
        where a.event_id = new.event_id and a.profile_id = p.id)
      and not exists (
        select 1 from public.notifications n
        where n.profile_id = p.id
          and n.alert_key = 'can_receive_alert_staffing_new_slot'
          and n.title = v_title
          and n.created_at > now() - interval '24 hours')
  loop
    perform public.notify_if(
      r.id, 'can_receive_alert_staffing_new_slot', 'Escala', v_title,
      coalesce(to_char(v_date, 'DD/MM') || ' · ', '') || 'Veja as funções com vaga na Escala.',
      '/escala'
    );
  end loop;
  return new;
end $function$;

-- 2) Estoque baixo: sai o aviso a cada movimentação; entra um resumo por dia,
--    às 9h, com os produtos abaixo do mínimo. Vai para quem tem o aviso ligado
--    (Diretoria) e para o setor Estoque. A equipe do Bar deixa de receber.
drop trigger if exists trg_notify_on_low_stock on public.stock_movements;

update public.role_permissions set can_receive_alert_stock_low = false where role = 'operacional';

create or replace function public.run_daily_low_stock_summary()
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_n int; v_neg int; v_lista text; v_body text; v_sent int := 0; p record;
begin
  select count(*), count(*) filter (where x.saldo < 0),
         string_agg(x.linha, '; ' order by x.falta desc) filter (where x.rn <= 5)
    into v_n, v_neg, v_lista
  from (
    select pr.name || ' (' || b.balance || ' de mín. ' || pr.low_stock_threshold || ', ' ||
             coalesce(b.stock_location_name, 'estoque') || ')' as linha,
           pr.low_stock_threshold - b.balance as falta,
           b.balance as saldo,
           row_number() over (order by pr.low_stock_threshold - b.balance desc) as rn
    from public.stock_balances b
    join public.products pr on pr.id = b.product_id
    join public.stock_locations sl on sl.id = b.stock_location_id and sl.event_id is null
    where pr.low_stock_threshold is not null and b.balance <= pr.low_stock_threshold
  ) x;

  if coalesce(v_n, 0) = 0 then return 0; end if;

  -- Saldo negativo quase sempre é entrada que não foi lançada, não falta real.
  v_body := case when v_neg > 0
      then v_neg || ' com saldo negativo (confira as entradas). '
      else '' end
    || 'Os que mais faltam: ' || v_lista
    || case when v_n > 5 then '; e mais ' || (v_n - 5) || '.' else '.' end;

  for p in
    select pf.id
    from public.profiles pf
    left join public.departments d on d.id = pf.department_id
    where pf.onboarding_completed and pf.approval_status = 'Aprovado'
      and (
        public.alert_enabled(pf.id, 'can_receive_alert_stock_low')
        or (d.name = 'Estoque' and coalesce((
              select ap.enabled from public.alert_prefs ap
              where ap.profile_id = pf.id and ap.alert_key = 'can_receive_alert_stock_low'), true))
      )
      and not exists (
        select 1 from public.notifications n
        where n.profile_id = pf.id
          and n.alert_key = 'can_receive_alert_stock_low'
          and n.created_at > now() - interval '20 hours')
  loop
    insert into public.notifications (profile_id, kind, title, body, link, alert_key)
    values (
      p.id, 'Estoque',
      'Estoque baixo: ' || v_n || case when v_n = 1 then ' produto' else ' produtos' end,
      v_body,
      '/estoque', 'can_receive_alert_stock_low'
    );
    v_sent := v_sent + 1;
  end loop;
  return v_sent;
end $function$;

select cron.schedule('daily-low-stock-summary', '0 12 * * *', 'select public.run_daily_low_stock_summary()');

-- 3) Despesa revisada: não avisa a própria pessoa quando foi ela quem mudou o status.
create or replace function public.notify_on_expense_reviewed()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if new.status = old.status or new.created_by is null then return new; end if;
  if new.status not in ('Aprovado', 'Rejeitado', 'Pago') then return new; end if;
  if auth.uid() is not null and auth.uid() = new.created_by then return new; end if;

  perform public.notify_if(
    new.created_by, 'can_receive_alert_expense_reviewed', 'Despesa',
    'Despesa ' || lower(new.status),
    coalesce(new.description, 'Sua despesa') || ' foi marcada como ' || lower(new.status) || '.',
    coalesce('/eventos/' || new.event_id, '/financeiro/despesas')
  );
  return new;
end $function$;
