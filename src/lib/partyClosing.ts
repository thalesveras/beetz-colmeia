import type { EventItem, StockBalance, StockLocation } from './types'
import { PDV_BAIXA_NOTA, VENDIDO_BAIXA_NOTA } from './dataService'
import { isDemoMode, supabase } from './supabaseClient'

// ---------- Fechar o estoque da festa ----------
// Festa que já passou e ainda tem saldo no próprio estoque precisa de três
// passos, nesta ordem: vendido → consumo e perdas → virada. As contas daqui
// alimentam a lista do Resumo, a virada e o aviso da contagem da central.

// 'nada' = ninguém lançou · 'parte' = falta produto que pesa · 'feito' = pode virar
// 'sem-resposta' = a consulta falhou, então não dá pra afirmar nada.
export type SoldStatus = 'nada' | 'parte' | 'feito' | 'sem-resposta'

export interface PartySales {
  // Baixas automáticas de venda vigentes (PDV ou vendido informado).
  baixas: { event_id: string; product_id: string; quantity: number }[]
  // Linhas da aba Produtos com o vendido em ZERO: "não vendeu" dito por alguém.
  zeros: { event_id: string; product_id: string }[]
}

export interface PartyStock {
  eventId: string
  units: number // o que sobrou (só saldo positivo: é o que a virada leva)
  negatives: number // produtos no vermelho: a virada não mexe neles
  sold: SoldStatus
  informed: number
  missing: string[] // produtos com sobra e sem venda, do maior saldo pro menor
}

export interface PendingParty extends PartyStock {
  event: EventItem
  locationId: string
  days: number
}

// O vendido entra UM produto por vez (leva de 15 a 80 minutos) e ninguém
// digita zero: destilado que não vendeu fica em branco pra sempre. Por isso
// "todos preenchidos" nunca aconteceria. A régua é o PESO: do que estava no
// estoque da festa, quanto pertence a produtos com venda lançada. Nas festas
// já fechadas isso deu de 83% a 100%, e 14 de 16 passaram de 90%. Abaixo da
// régua é "pela metade", que só pede um toque a mais, nunca trava.
const SOLD_DONE_SHARE = 0.9

const TZ = 'America/Fortaleza'
export const dayInFortaleza = (d: Date | string = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d))
export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000)

// Um retrato por evento com saldo diferente de zero no próprio estoque (de
// qualquer data: a virada também aceita festa de hoje). `sales` null = falhou.
export function summarizeEventStocks(
  locations: StockLocation[], balances: StockBalance[], sales: PartySales | null
): Map<string, PartyStock> {
  const out = new Map<string, PartyStock>()
  for (const loc of locations) {
    const eventId = loc.event_id
    if (!eventId) continue
    const rows = balances.filter((b) => b.stock_location_id === loc.id)
    if (!rows.some((b) => b.balance !== 0)) continue

    const sold = new Map<string, number>()
    for (const z of sales?.zeros ?? []) if (z.event_id === eventId) sold.set(z.product_id, 0)
    for (const m of sales?.baixas ?? []) {
      if (m.event_id === eventId) sold.set(m.product_id, (sold.get(m.product_id) ?? 0) + Number(m.quantity))
    }
    let covered = 0; let open = 0; let informed = 0
    const missing: StockBalance[] = []
    for (const b of rows) {
      const left = Math.max(b.balance, 0)
      const s = sold.get(b.product_id)
      if (s !== undefined) { informed++; covered += s + left }
      else if (left > 0) { missing.push(b); open += left }
    }
    out.set(eventId, {
      eventId,
      units: Math.round(rows.reduce((s, b) => s + Math.max(b.balance, 0), 0) * 100) / 100,
      negatives: rows.filter((b) => b.balance < 0).length,
      sold: !sales ? 'sem-resposta'
        : informed === 0 ? 'nada'
        : covered >= SOLD_DONE_SHARE * (covered + open) ? 'feito' : 'parte',
      informed,
      missing: missing.sort((a, b) => b.balance - a.balance).map((b) => b.product_name)
    })
  }
  return out
}

// Festas que já passaram e ainda têm saldo, da mais antiga pra mais nova.
// Festa de vários dias só entra depois do último; a que termina de madrugada
// (end_date = dia seguinte) entra já no dia seguinte.
export function listPendingParties(
  events: EventItem[], locations: StockLocation[], stocks: Map<string, PartyStock>, today: string
): PendingParty[] {
  return events
    .filter((e) => e.status !== 'Cancelado' && e.event_date < today && !(e.end_date && e.end_date > today))
    .flatMap((event) => {
      const stock = stocks.get(event.id)
      const loc = locations.find((l) => l.event_id === event.id)
      return stock && loc ? [{ ...stock, event, locationId: loc.id, days: daysBetween(event.event_date, today) }] : []
    })
    .sort((a, b) => a.event.event_date.localeCompare(b.event.event_date))
}

// "A, B, C e mais 4": nome de produto sem virar parede no celular.
export function shortList(names: string[], max = 3): string {
  return names.slice(0, max).join(', ') + (names.length > max ? ` e mais ${names.length - max}` : '')
}

// Consulta só os eventos que têm saldo, e só as linhas que contam: perto de 25
// baixas por festa, então cabe folgado numa ida só (o servidor corta em 1.000).
export async function getPartySales(eventIds: string[]): Promise<PartySales> {
  if (isDemoMode || eventIds.length === 0) return { baixas: [], zeros: [] }
  const [baixas, zeros] = await Promise.all([
    supabase.from('stock_movements').select('event_id, product_id, quantity')
      .in('event_id', eventIds).eq('status', 'Ativo').eq('movement_type', 'Saída')
      .in('notes', [PDV_BAIXA_NOTA, VENDIDO_BAIXA_NOTA]),
    supabase.from('event_products').select('event_id, product_id').in('event_id', eventIds).eq('sold_quantity', 0)
  ])
  if (baixas.error) throw baixas.error
  if (zeros.error) throw zeros.error
  return { baixas: baixas.data ?? [], zeros: zeros.data ?? [] } as PartySales
}

// Começo da nota que a Contagem grava em cada ajuste.
export const INVENTORY_NOTE_PREFIX = 'Inventário físico'

// Quando a contagem mexeu pela última vez neste estoque. Contagem que bateu
// com o sistema não gera ajuste, então isto é o último AJUSTE, não a última
// contagem. null = nunca.
export async function getLastInventoryAt(locationId: string): Promise<string | null> {
  if (isDemoMode) return null
  const { data, error } = await supabase.from('stock_movements').select('created_at')
    .eq('stock_location_id', locationId).neq('status', 'Cancelado').like('notes', `${INVENTORY_NOTE_PREFIX}%`)
    .order('created_at', { ascending: false }).limit(1)
  if (error) throw error
  return (data as { created_at: string }[] | null)?.[0]?.created_at ?? null
}
