import { dropMirroredEventOrigins, getStockBalances } from '../../lib/dataService'
import { isDemoMode, supabase } from '../../lib/supabaseClient'
import type { EventItem, StockBalance, StockMovement } from '../../lib/types'

// As contas da carga da festa (tela: EventLoadPlanner). Tudo aqui é conta
// pura, menos as leituras no fim (lerSaldos e lerChegadas24h).

export type LinhaMovimento = Pick<StockMovement,
  'id' | 'product_id' | 'stock_location_id' | 'event_id' | 'movement_type' | 'quantity' | 'status' | 'created_at' | 'mirror_of'>

export interface UsoProduto {
  // A carga que a equipe levou de verdade (ver quantoFoi).
  foi: number
  voltou: number
  usado: number
  // true = falta a venda deste produto: `usado` é um teto, maior que o consumo
  // de verdade.
  estimado: boolean
}

// 'sem_envio': só tem consumo lançado, ninguém registrou a carga (festas antigas).
// 'sem_venda': a sobra já voltou, mas nenhuma venda foi lançada. Não dá pra
// saber o que foi usado, mesmo que tenha consumo ou perda lançados.
export type SituacaoBase = 'fechada' | 'em_aberto' | 'sem_venda' | 'sem_envio'

const redondo = (n: number) => Math.round(n * 100) / 100
const hojeLocal = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

// Até quando a festa vai. O maior dos dois porque existe data de fim digitada
// errada, antes do começo. A festa de ontem ainda conta como em andamento: ela
// passa da meia-noite.
const fimDaFesta = (e: EventItem) => {
  const [comeco, fim] = [(e.event_date ?? '').slice(0, 10), (e.end_date ?? '').slice(0, 10)]
  return fim > comeco ? fim : comeco
}
const diaAnterior = (d: Date) => hojeLocal(new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1))
const jaPassou = (e: EventItem, agora: Date) => fimDaFesta(e) !== '' && fimDaFesta(e) < diaAnterior(agora)

interface Lancamento { q: number; em: number }
const UM_DIA = 24 * 60 * 60 * 1000

// O que a festa levou de um produto. Não é a soma crua das chegadas:
// 1. Chegada lançada depois da primeira venda da festa é acerto no sistema (a
//    venda não cabia no saldo, a carga foi digitada de novo), não é caminhão.
// 2. Volta igual a uma chegada das 24h anteriores desfaz essa chegada, se ainda
//    sobrar outra: é carga em dobro que alguém devolveu.
// Também não é "chegou menos voltou antes da venda": a virada costuma ser feita
// ANTES de digitar a venda, e essa conta dava quase zero numa festa grande.
// E ninguém usa o que não foi, então nunca é menos que o usado.
function quantoFoi(chegadas: Lancamento[], voltas: Lancamento[], usado: number, primeiraVenda: number): number {
  const antes = chegadas.filter((c) => c.em < primeiraVenda)
  // Produto que só tem chegada atrasada foi esquecido na carga: aí ela vale.
  const carga = antes.length > 0 ? antes : [...chegadas]
  for (const v of voltas) {
    if (carga.length < 2) break
    const i = carga.findIndex((c) => c.q === v.q && c.em <= v.em && v.em - c.em <= UM_DIA)
    if (i >= 0) carga.splice(i, 1)
  }
  return redondo(Math.max(carga.reduce((s, c) => s + c.q, 0), usado))
}

// Quanto a festa usou de cada produto = vendido + consumo + perdas.
// Não é "chegou menos voltou": quando a venda passa do que foi enviado, a
// virada só devolve o que existe e essa conta fica menor que a venda. Numa
// festa fechada direito as duas dão o mesmo número.
// Ajuste fica de fora: é acerto de sistema, não é gente bebendo.
export function usoDaFesta(movs: LinhaMovimento[], localId: string): { situacao: SituacaoBase; porProduto: Map<string, UsoProduto> } {
  const dentro = (m: LinhaMovimento) => m.stock_location_id === localId
  const soma = new Map<string, { chegadas: Lancamento[]; voltas: Lancamento[]; vendido: number; outros: number }>()
  let primeiraVenda = Infinity
  for (const m of dropMirroredEventOrigins(movs, dentro)) {
    if (m.status === 'Cancelado') continue
    const s = soma.get(m.product_id) ?? { chegadas: [], voltas: [], vendido: 0, outros: 0 }
    const l = { q: Number(m.quantity), em: new Date(m.created_at).getTime() }
    switch (m.movement_type) {
      case 'Entrada': case 'Compra':
        if (dentro(m)) s.chegadas.push(l)
        break
      // Modelo antigo, lançado na central em nome da festa e sem espelho.
      case 'Envio para Evento':
        (dentro(m) ? s.voltas : s.chegadas).push(l)
        break
      case 'Devolução do Evento':
        (dentro(m) ? s.chegadas : s.voltas).push(l)
        break
      // Saída ligada ao evento é a baixa da venda. Sem evento é transferência
      // (virada); com mirror_of é a perna de uma devolução antiga.
      case 'Saída':
        if (m.mirror_of || !m.event_id) s.voltas.push(l)
        else { s.vendido += l.q; primeiraVenda = Math.min(primeiraVenda, l.em) }
        break
      case 'Consumo Interno': case 'Perda': case 'Quebra':
        s.outros += l.q
        break
    }
    soma.set(m.product_id, s)
  }

  const total = (ls: Lancamento[]) => ls.reduce((t, l) => t + l.q, 0)
  const semVenda = primeiraVenda === Infinity
  const porProduto = new Map<string, UsoProduto>()
  let chegouTotal = 0; let temSobra = false
  soma.forEach((s, id) => {
    const chegou = total(s.chegadas); const voltou = total(s.voltas); const lancado = s.vendido + s.outros
    if (chegou + voltou + lancado === 0) return
    const sobra = redondo(chegou - voltou - lancado) > 0
    const foi = quantoFoi(s.chegadas, s.voltas, lancado, primeiraVenda)
    // Sem nenhuma venda na festa, a virada devolve no papel até o que foi
    // bebido: nenhum número de uso vale. Com venda, falta só quem ficou parado lá.
    const estimado = semVenda || (s.vendido === 0 && sobra)
    const usado = redondo(semVenda ? foi : estimado ? chegou - voltou : lancado)
    porProduto.set(id, { foi, voltou: redondo(voltou), usado, estimado })
    chegouTotal += chegou
    if (estimado && sobra) temSobra = true
  })
  if (chegouTotal === 0) return { situacao: 'sem_envio', porProduto: new Map() }
  return { situacao: temSobra ? 'em_aberto' : semVenda ? 'sem_venda' : 'fechada', porProduto }
}

// Sempre unidade inteira, pra cima: ninguém leva meia garrafa.
export const sugestaoInteira = (quantidade: number) => Math.ceil(redondo(quantidade))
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
  const total = new Map<string, number>()
  for (const s of saldos) {
    const ev = eventoDoLocal.get(s.stock_location_id)
    if (!ev || ev.id === destinoId || !jaPassou(ev, agora) || s.balance <= 0) continue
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
  const limite = agora.getTime() - UM_DIA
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

// Chegou coisa que a conferência na tela não mostrava?
export const chegouMais = (visto: Map<string, RecebidoAgora>, atual: Map<string, RecebidoAgora>) =>
  Array.from(atual).some(([id, r]) => r.quantidade > (visto.get(id)?.quantidade ?? 0))

// Itens que deixam a central negativa no sistema.
export interface Falta { tem: number; fica: number }
export function faltasNaCentral(
  itens: { productId: string; quantidade: number }[], saldos: StockBalance[], centralId: string
): Map<string, Falta> {
  const tem = new Map(saldos.filter((s) => s.stock_location_id === centralId).map((s) => [s.product_id, Number(s.balance)]))
  const faltas = new Map<string, Falta>()
  for (const { productId, quantidade } of itens) {
    const saldo = tem.get(productId) ?? 0
    if (quantidade > saldo) faltas.set(productId, { tem: redondo(saldo), fica: redondo(saldo - quantidade) })
  }
  return faltas
}

// Destinos: de ontem pra frente (a festa de ontem ainda pode estar rolando),
// a mais próxima primeiro. O resto fica em "Outros", da mais nova pra mais velha.
export function separarDestinos(events: EventItem[], agora: Date): { proximos: EventItem[]; outros: EventItem[] } {
  const data = (e: EventItem) => (e.event_date ?? '').slice(0, 10)
  const proximo = (e: EventItem) => e.status !== 'Cancelado' && !!data(e) && !jaPassou(e, agora)
  return {
    proximos: events.filter(proximo).sort((a, b) => data(a).localeCompare(data(b))),
    outros: events.filter((e) => !proximo(e)).sort((a, b) => data(b).localeCompare(data(a)))
  }
}

// Antes desta data o estoque foi zerado e a carga das festas quase não era
// lançada: o que sobrou no sistema não diz o que foi. É data fixa porque os
// dados não separam sozinhos (há festa velha com compra ou envio solto).
const PRIMEIRA_FESTA_COM_CARGA = '2026-10-31'

// Bases: festas que já passaram e têm movimento no próprio estoque. A view de
// saldos só tem linha pra produto que já se mexeu naquele local.
export function festasBase(events: EventItem[], localDoEvento: Map<string, string>, saldos: StockBalance[], destinoId: string, agora: Date) {
  const produtos = new Map<string, number>()
  for (const s of saldos) produtos.set(s.stock_location_id, (produtos.get(s.stock_location_id) ?? 0) + 1)
  return events
    .map((evento) => ({ evento, produtos: produtos.get(localDoEvento.get(evento.id) ?? '') ?? 0 }))
    .filter(({ evento, produtos }) => produtos > 0 && evento.id !== destinoId && jaPassou(evento, agora) && evento.event_date.slice(0, 10) >= PRIMEIRA_FESTA_COM_CARGA)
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

// O que chegou no estoque da festa nas últimas 24h. Lê direto pelo local, que a
// tela já conhece, e qualquer falha vira erro: aqui "não consegui ler" não pode
// parecer "não chegou nada".
export async function lerChegadas24h(localId: string): Promise<LinhaMovimento[]> {
  if (isDemoMode || !localId) return []
  const { data, error } = await supabase.from('stock_movements').select('*')
    .eq('stock_location_id', localId).eq('movement_type', 'Entrada').neq('status', 'Cancelado')
    .gte('created_at', new Date(Date.now() - UM_DIA).toISOString())
    .order('created_at', { ascending: false })
  if (error) throw error
  return (data ?? []) as LinhaMovimento[]
}
