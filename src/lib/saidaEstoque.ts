import { getStockBalances, listStockMovements } from './dataService'
import { isDemoMode, supabase } from './supabaseClient'
import type { StockMovement } from './types'

// Conferências que o formulário de movimentação faz antes de uma saída. Nada
// aqui bloqueia: só levanta o que a pessoa precisa olhar antes de confirmar.

export interface ItemSaida { productId: string; quantity: number }
export type SaldoPorProduto = Record<string, number>
export interface SaidaNegativa { productId: string; saldo: number; resulta: number }
export interface EnvioRepetido { productId: string; quantity: number; enviadoEm: string }
export type LinhaDeEnvio = Pick<StockMovement, 'id' | 'product_id' | 'stock_location_id' | 'movement_type' | 'quantity' | 'status' | 'created_at' | 'mirror_of'>

// Só o estoque escolhido, e não a tabela toda: o banco devolve no máximo 1000
// linhas por vez, e um saldo que ficasse de fora pareceria zero. Produto que
// não vem na resposta nunca foi movimentado ali, então o saldo é zero mesmo.
export async function saldosDoEstoque(locationId: string): Promise<SaldoPorProduto> {
  let linhas: { product_id: string; balance: number }[]
  if (isDemoMode) {
    linhas = (await getStockBalances()).filter((b) => b.stock_location_id === locationId)
  } else {
    const { data, error } = await supabase.from('stock_balances').select('product_id, balance').eq('stock_location_id', locationId)
    if (error) throw error
    linhas = data
  }
  return Object.fromEntries(linhas.map((l) => [l.product_id, Number(l.balance)]))
}

// Produtos que a saída deixa negativos. O mesmo produto em várias linhas da
// lista conta junto. Arredonda pra 0,1 + 0,2 não virar "faltou" à toa.
export function saidasNegativas(itens: ItemSaida[], saldos: SaldoPorProduto): SaidaNegativa[] {
  const total = new Map<string, number>()
  itens.forEach((i) => total.set(i.productId, (total.get(i.productId) ?? 0) + i.quantity))
  return [...total]
    .map(([productId, qtd]) => {
      const saldo = saldos[productId] ?? 0
      return { productId, saldo, resulta: Math.round((saldo - qtd) * 100) / 100 }
    })
    .filter((n) => n.resulta < 0)
}

// Acha, nas movimentações recebidas, a transferência ativa mais recente com o
// mesmo produto, a mesma quantidade e o mesmo caminho de cada item. O par é a
// Saída na origem com a Entrada espelhada (mirror_of) no destino.
export function acharEnviosRepetidos(itens: ItemSaida[], linhas: LinhaDeEnvio[], origemId: string, destinoId: string): EnvioRepetido[] {
  const ativas = linhas.filter((l) => l.status !== 'Cancelado')
  const chegaram = new Set(
    ativas.filter((l) => l.movement_type === 'Entrada' && l.stock_location_id === destinoId && l.mirror_of).map((l) => l.mirror_of)
  )
  const envios = ativas
    .filter((l) => l.movement_type === 'Saída' && l.stock_location_id === origemId && chegaram.has(l.id))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
  return itens.flatMap((i) => {
    const igual = envios.find((l) => l.product_id === i.productId && Number(l.quantity) === i.quantity)
    return igual ? [{ productId: i.productId, quantity: i.quantity, enviadoEm: igual.created_at }] : []
  })
}

// Mesma carga mandada duas vezes: olha só os produtos da lista, nos dois
// estoques, nas últimas 24 horas.
export async function enviosRepetidos(itens: ItemSaida[], origemId: string, destinoId: string): Promise<EnvioRepetido[]> {
  const desde = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
  let linhas: LinhaDeEnvio[]
  if (isDemoMode) {
    linhas = (await listStockMovements()).filter((m) => m.created_at >= desde)
  } else {
    const { data, error } = await supabase.from('stock_movements')
      .select('id, product_id, stock_location_id, movement_type, quantity, status, created_at, mirror_of')
      .in('product_id', [...new Set(itens.map((i) => i.productId))])
      .in('stock_location_id', [origemId, destinoId])
      .in('movement_type', ['Saída', 'Entrada'])
      .neq('status', 'Cancelado')
      .gte('created_at', desde)
    if (error) throw error
    linhas = data
  }
  return acharEnviosRepetidos(itens, linhas, origemId, destinoId)
}

// "hoje às 14:05" / "ontem às 23:40": 24 horas pra trás só cai num dos dois.
export function quandoFoi(iso: string, agora = new Date()): string {
  const d = new Date(iso)
  const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  return `${d.toDateString() === agora.toDateString() ? 'hoje' : 'ontem'} às ${hora}`
}
