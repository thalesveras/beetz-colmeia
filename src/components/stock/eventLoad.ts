import { dropMirroredEventOrigins, getStockBalances } from '../../lib/dataService'
import { isDemoMode, supabase } from '../../lib/supabaseClient'
import type { EventItem, StockBalance, StockMovement } from '../../lib/types'

// As contas da carga da festa (tela: EventLoadPlanner). Tudo aqui é conta
// pura, menos lerSaldos no fim.

export type LinhaMovimento = Pick<StockMovement,
  'id' | 'product_id' | 'stock_location_id' | 'event_id' | 'movement_type' | 'quantity' | 'status' | 'created_at' | 'mirror_of'>

export interface UsoProduto {
  enviado: number
  voltou: number
  usado: number
  // true = a festa não foi fechada pra este produto: `usado` é o que foi
  // enviado (menos o que já voltou), ou seja, maior que o consumo de verdade.
  estimado: boolean
}

// 'sem_envio': só tem consumo lançado, ninguém registrou a carga (festas antigas).
// 'tudo_voltou': a carga foi e voltou inteira, sem venda. Vale o que foi enviado.
export type SituacaoBase = 'fechada' | 'em_aberto' | 'tudo_voltou' | 'sem_envio'

const redondo = (n: number) => Math.round(n * 100) / 100
const hojeLocal = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

// Quanto a festa usou de cada produto = vendido + consumo + perdas.
// Não é "chegou menos voltou": quando a venda passa do que foi enviado, a
// virada só devolve o que existe e essa conta fica menor que a venda. Numa
// festa fechada direito as duas dão o mesmo número.
// Ajuste fica de fora: é acerto de sistema, não é gente bebendo.
export function usoDaFesta(movs: LinhaMovimento[], localId: string): { situacao: SituacaoBase; porProduto: Map<string, UsoProduto> } {
  const dentro = (m: LinhaMovimento) => m.stock_location_id === localId
  const soma = new Map<string, { enviado: number; voltou: number; vendido: number; outros: number }>()
  for (const m of dropMirroredEventOrigins(movs, dentro)) {
    if (m.status === 'Cancelado') continue
    const s = soma.get(m.product_id) ?? { enviado: 0, voltou: 0, vendido: 0, outros: 0 }
    const q = Number(m.quantity)
    switch (m.movement_type) {
      case 'Entrada': case 'Compra':
        if (dentro(m)) s.enviado += q
        break
      // Modelo antigo, lançado na central em nome da festa e sem espelho.
      case 'Envio para Evento':
        if (dentro(m)) s.voltou += q
        else s.enviado += q
        break
      case 'Devolução do Evento':
        if (dentro(m)) s.enviado += q
        else s.voltou += q
        break
      // Saída ligada ao evento é a baixa da venda. Sem evento é transferência
      // (virada); com mirror_of é a perna de uma devolução antiga.
      case 'Saída':
        if (m.mirror_of || !m.event_id) s.voltou += q
        else s.vendido += q
        break
      case 'Consumo Interno': case 'Perda': case 'Quebra':
        s.outros += q
        break
    }
    soma.set(m.product_id, s)
  }

  const porProduto = new Map<string, UsoProduto>()
  let enviadoTotal = 0; let usadoTotal = 0; let emAberto = false
  soma.forEach((s, id) => {
    if (s.enviado + s.voltou + s.vendido + s.outros === 0) return
    const sobra = redondo(s.enviado - s.voltou - s.vendido - s.outros)
    // Sem venda e com produto ainda parado lá: falta fechar.
    const estimado = s.vendido === 0 && sobra > 0
    const usado = redondo(estimado ? s.enviado - s.voltou : s.vendido + s.outros)
    porProduto.set(id, { enviado: redondo(s.enviado), voltou: redondo(s.voltou), usado, estimado })
    enviadoTotal += s.enviado; usadoTotal += usado
    if (estimado) emAberto = true
  })
  if (enviadoTotal === 0) return { situacao: 'sem_envio', porProduto: new Map() }
  if (usadoTotal === 0) {
    porProduto.forEach((u) => { u.usado = u.enviado; u.estimado = true })
    return { situacao: 'tudo_voltou', porProduto }
  }
  return { situacao: emAberto ? 'em_aberto' : 'fechada', porProduto }
}

// Sempre unidade inteira, pra cima: ninguém leva meia garrafa.
export const sugestaoInteira = (usado: number) => Math.ceil(redondo(usado))
export const faltaEnviar = (sugerido: number, jaLa: number) => Math.max(0, Math.ceil(redondo(sugerido - Math.max(0, jaLa))))

// "12", "2,5", "1.200" (mil e duzentos, como se escreve aqui). Vazio = 0, que
// é "não mandar". null = não dá pra entender.
export function lerQuantidade(texto: string): number | null {
  const t = texto.trim()
  if (t === '') return 0
  const limpo = t.includes(',') || /^[1-9]\d{0,2}(\.\d{3})+$/.test(t) ? t.replace(/\./g, '').replace(',', '.') : t
  if (!/^\d+(\.\d+)?$/.test(limpo)) return null
  return redondo(Number(limpo))
}

export const chaveSaldo = (produtoId: string, localId: string) => `${produtoId}:${localId}`

// Produto parado no estoque de festas que já passaram (fora o destino): é o
// motivo mais comum da central parecer vazia.
export function paradoEmFestasPassadas(
  saldos: StockBalance[], eventoDoLocal: Map<string, EventItem>, destinoId: string, agora: Date
): Map<string, number> {
  const hoje = hojeLocal(agora)
  const total = new Map<string, number>()
  for (const s of saldos) {
    const ev = eventoDoLocal.get(s.stock_location_id)
    if (!ev || ev.id === destinoId || !ev.event_date || ev.event_date.slice(0, 10) >= hoje || s.balance <= 0) continue
    total.set(s.product_id, redondo((total.get(s.product_id) ?? 0) + Number(s.balance)))
  }
  return total
}

// O que o destino já recebeu por transferência nas últimas 24h, só dos
// produtos que vão ser enviados agora. Serve pra pegar carga mandada em dobro.
export interface RecebidoAgora { quantidade: number; ultimo: string }
export function recebidoNasUltimas24h(
  movs: LinhaMovimento[], localId: string, produtos: Set<string>, agora: Date
): Map<string, RecebidoAgora> {
  const limite = agora.getTime() - 24 * 60 * 60 * 1000
  const achados = new Map<string, RecebidoAgora>()
  for (const m of movs) {
    if (m.status === 'Cancelado' || m.stock_location_id !== localId || !produtos.has(m.product_id)) continue
    if (m.movement_type !== 'Entrada' || !m.mirror_of || new Date(m.created_at).getTime() < limite) continue
    const a = achados.get(m.product_id)
    achados.set(m.product_id, {
      quantidade: redondo((a?.quantidade ?? 0) + Number(m.quantity)),
      ultimo: a && a.ultimo > m.created_at ? a.ultimo : m.created_at
    })
  }
  return achados
}

// Destinos: de ontem pra frente (a festa de ontem ainda pode estar rolando),
// a mais próxima primeiro. O resto fica em "Outros", da mais nova pra mais velha.
export function separarDestinos(events: EventItem[], agora: Date): { proximos: EventItem[]; outros: EventItem[] } {
  const ontem = hojeLocal(new Date(agora.getFullYear(), agora.getMonth(), agora.getDate() - 1))
  const data = (e: EventItem) => (e.event_date ?? '').slice(0, 10)
  const proximo = (e: EventItem) => e.status !== 'Cancelado' && data(e) >= ontem
  return {
    proximos: events.filter(proximo).sort((a, b) => data(a).localeCompare(data(b))),
    outros: events.filter((e) => !proximo(e)).sort((a, b) => data(b).localeCompare(data(a)))
  }
}

// Bases: festas que já passaram e têm movimento no próprio estoque. A view de
// saldos só tem linha pra produto que já se mexeu naquele local.
export function festasBase(events: EventItem[], localDoEvento: Map<string, string>, saldos: StockBalance[], destinoId: string, agora: Date) {
  const hoje = hojeLocal(agora)
  const produtos = new Map<string, number>()
  for (const s of saldos) produtos.set(s.stock_location_id, (produtos.get(s.stock_location_id) ?? 0) + 1)
  return events
    .map((evento) => ({ evento, produtos: produtos.get(localDoEvento.get(evento.id) ?? '') ?? 0 }))
    .filter(({ evento, produtos }) => produtos > 0 && evento.id !== destinoId && !!evento.event_date && evento.event_date.slice(0, 10) < hoje)
    .sort((a, b) => b.evento.event_date.localeCompare(a.evento.event_date))
}

// getStockBalances lê uma página só, e o servidor corta em 1.000 linhas. Aqui
// um saldo cortado viraria "central tem 0", então lê até o fim.
export async function lerSaldos(): Promise<StockBalance[]> {
  if (isDemoMode) return getStockBalances()
  const todos: StockBalance[] = []
  for (let de = 0; ; de += 1000) {
    const { data, error } = await supabase.from('stock_balances').select('*')
      .order('stock_location_id').order('product_id').range(de, de + 999)
    if (error) throw error
    todos.push(...((data ?? []) as StockBalance[]))
    if (!data || data.length < 1000) return todos
  }
}
