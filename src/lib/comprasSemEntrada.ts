// Compras que não entraram no estoque: as contas de "essa despesa parece
// compra de estoque?", "de qual produto?" e "será que já entrou?". Só função
// pura, sem banco: a tela mostra a sugestão e quem confirma é a pessoa.
import type { Product, StockMovement } from './types'

// Começo da nota gravada pela RPC receive_expense_into_stock (banco). Marca a
// Compra que nasceu de uma despesa que JÁ existia no Financeiro.
export const COMPRA_DO_FINANCEIRO_NOTA = 'Compra já paga no Financeiro'

export interface DespesaSemEntrada {
  id: string
  event_id: string | null
  status: string
  category: string | null
  description: string | null
  quantity: number
  unit_value: number
  dex_fee: number
  total: number
  created_at: string
  stock_movement_id: string | null
  stock_dismissed: boolean
}

export type MovimentoResumido = Pick<StockMovement,
  'id' | 'product_id' | 'stock_location_id' | 'movement_type' | 'quantity' | 'unit_cost' | 'notes' | 'created_at'>

type ProdutoBase = Pick<Product, 'id' | 'name'>

export interface Palpite {
  // forte = categoria de compra, um produto só reconhecido (e que já foi
  // vendido em alguma festa) e nenhum acerto de estoque depois. O resto fica
  // em "talvez".
  grupo: 'forte' | 'talvez'
  motivo: string
  productId: string | null
  quantidade: number | null
  // Mais de um produto, ou o produto junto de outra coisa ("gelo e copos").
  misturada: boolean
}

// ---------- Texto ----------
const semAcento = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const singular = (t: string) => (t.length >= 4 && t.endsWith('s') ? t.slice(0, -1) : t)
const palavras = (s: string) => semAcento(s).split(/[^a-z0-9]+/).filter(Boolean).map(singular)

// Palavras que não ajudam a achar o produto.
const VAZIAS = new Set(['de', 'da', 'do', 'com', 'e', 'para', 'pra', 'un', 'und', 'litro', 'geral', 'drink', 'beetz'])
// Tipo de bebida: "Heineken" na despesa já basta pra achar "CERVEJA HEINEKEN".
const TIPOS = new Set(['cerveja', 'refrigerante', 'vinho', 'gin', 'vodka', 'whisky', 'espumante', 'suco'])
const OPCIONAIS = new Set([...TIPOS, 'garrafa', 'lata', 'cola', 'tradicional'])
// Fala do produto mas não é compra dele ("parcela das mesas", "taça de vinho").
const NAO_E_COMPRA = new Set(['parcela', 'aluguel', 'adesivo', 'taca', 'almoco', 'jantar', 'frete', 'manutencao'])
// Itens de cardápio: ninguém compra dose, combo ou caipirinha pronta.
const DE_CARDAPIO = /^(combo|dose|caipi|drink (?!pronto))/
// Só descreve o item, não é outra coisa: "gelo cubo e escama" é tudo gelo.
const DESCREVE = new Set(['cubo', 'escama', 'barra', 'triturado', 'saco', 'pacote', 'fardo', 'caixa', 'unid', 'unidade',
  'garrafa', 'lata', 'ml', 'kg', 'nota', 'falta', 'sem', 'compra', 'pago', 'pagamento', 'pendencia', 'pendente'])
const CATEGORIA_DE_COMPRA = /compra|insumo|estoque|bebida|material|\bbar\b/

// Mesma palavra, perdoando UMA letra trocada nas palavras maiores ("citros").
function mesmaPalavra(a: string, b: string): boolean {
  if (a === b) return true
  if (a.length < 5 || b.length < 5 || Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  if (i < 3) return false // "falta" não é "Fanta"
  const [x, y] = [a.slice(i), b.slice(i)]
  return x.slice(1) === y.slice(1) || x.slice(1) === y || x === y.slice(1)
}

interface Achado { produto: ProdutoBase; usadas: Set<number>; acertos: number; completo: boolean; palavrasDoProduto: string[] }

function acharProduto(texto: string[], produto: ProdutoBase): Achado | null {
  if (DE_CARDAPIO.test(semAcento(produto.name))) return null
  const todas = palavras(produto.name)
  const uteis = todas.filter((t) => !VAZIAS.has(t) && !/^\d/.test(t))
  const fortes = uteis.filter((t) => !OPCIONAIS.has(t))
  const nucleo = fortes.length > 0 ? fortes : uteis
  if (nucleo.length === 0) return null
  const usadas = new Set<number>()
  let acertos = 0
  for (const t of nucleo) {
    const i = texto.findIndex((p) => mesmaPalavra(p, t))
    if (i >= 0) { usadas.add(i); acertos++; continue }
    // "red bull" na despesa, "REDBULL" no cadastro.
    const j = texto.findIndex((p, k) => k + 1 < texto.length && p + texto[k + 1] === t)
    if (j >= 0) { usadas.add(j); usadas.add(j + 1); acertos++ }
  }
  if (acertos / nucleo.length < 2 / 3) return null
  return { produto, usadas, acertos, completo: acertos === nucleo.length, palavrasDoProduto: todas }
}

// Separa a descrição em "e", "com", "+", vírgula: algum pedaço fala de coisa
// que não é o produto? ("gelo e material de limpeza")
function temOutraCoisa(descricao: string, palavrasDoProduto: string[]): boolean {
  const doProduto = palavrasDoProduto.filter((t) => t.length > 2 && !VAZIAS.has(t))
  return semAcento(descricao).split(/\s(?:e|com|mais)\s|[+,;/&\n]/).some((pedaco) => {
    const ditas = palavras(pedaco).filter((t) => t.length > 1 && !/^\d/.test(t) && !VAZIAS.has(t) && !DESCREVE.has(t))
    return ditas.length > 0
      && !doProduto.some((t) => ditas.join('').includes(t) || ditas.some((p) => mesmaPalavra(p, t)))
  })
}

// Quantidade escrita na descrição: "(150und)", "1.200 un", "30 caixas térmicas".
// Fardo, caixa de bebida e garrafão ficam de fora: não dá pra saber quantas
// unidades têm dentro.
export function quantidadeNaDescricao(descricao: string | null, nomeProduto?: string): number | null {
  const s = semAcento(descricao ?? '')
  const comUnidade = s.match(/(\d{1,3}(?:\.\d{3})+|\d+)\s*(?:unds?|un|unid|unidades?|garrafas?|latas?|sacos?|pacotes?)\b/)
  if (comUnidade) return Number(comUnidade[1].replace(/\./g, '')) || null
  const doProduto = nomeProduto ? palavras(nomeProduto).filter((t) => !VAZIAS.has(t)) : []
  const solto = s.match(/(?:^|\s)(\d+)\s+([a-z]+)/)
  if (solto && doProduto.some((t) => mesmaPalavra(t, singular(solto[2])))) return Number(solto[1]) || null
  return null
}

export function custoUnitario(total: number, quantidade: number): number | null {
  if (!(total > 0) || !(quantidade > 0)) return null
  return Math.round((total / quantidade) * 10000) / 10000
}

// "1.234,56", "1234,56" ou "1234.56" viram número; vazio ou inválido vira 0.
export function lerNumero(s: string): number {
  const t = s.trim()
  const n = Number(t.includes(',') || /^\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, '').replace(',', '.') : t)
  return Number.isFinite(n) ? n : 0
}

// ---------- Datas ----------
// Dia no fuso do aparelho (o lançamento feito às 22h é de hoje, não de amanhã).
export function dia(iso: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso
  const d = new Date(iso)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
export const diaMes = (iso: string) => { const d = dia(iso); return `${d.slice(8, 10)}/${d.slice(5, 7)}` }
const diasEntre = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000)

// A despesa costuma ser lançada dias depois da festa: a mercadoria chegou no
// dia do evento ou antes, então vale a data mais antiga das duas.
export function diaDaCompra(d: Pick<DespesaSemEntrada, 'created_at'>, dataEvento: string | null | undefined): string {
  const lancada = dia(d.created_at)
  return dataEvento && dataEvento < lancada ? dataEvento : lancada
}

// ---------- Avisos ----------
const parecido = (a: number, b: number) => a > 0 && b > 0 && Math.abs(a - b) <= 0.15 * Math.max(a, b)

// O mesmo produto teve Compra até 5 dias antes ou depois, com quantidade ou
// total parecido? Compra que já veio de outra despesa não conta.
export function compraParecida(
  movs: MovimentoResumido[], productId: string, d: Pick<DespesaSemEntrada, 'created_at'>,
  dataEvento: string | null | undefined, total: number, quantidade: number | null
): MovimentoResumido | null {
  const de = diaDaCompra(d, dataEvento)
  const ate = dia(d.created_at)
  return movs.find((m) => {
    if (m.movement_type !== 'Compra' || m.product_id !== productId) return false
    if (m.notes?.startsWith(COMPRA_DO_FINANCEIRO_NOTA)) return false
    const quando = dia(m.created_at)
    if (diasEntre(quando, de) > 5 || diasEntre(ate, quando) > 5) return false
    return parecido(Number(m.quantity), quantidade ?? 0) || parecido(Number(m.quantity) * Number(m.unit_cost ?? 0), total)
  }) ?? null
}

// O estoque foi contado ou acertado DEPOIS da compra? Então o saldo já leva a
// mercadoria em conta, e dar entrada agora contaria duas vezes.
export function acertoDepois(
  movs: MovimentoResumido[], productId: string, locationId: string, diaCompra: string
): MovimentoResumido | null {
  return movs
    .filter((m) => m.movement_type.startsWith('Ajuste') && m.product_id === productId
      && m.stock_location_id === locationId && dia(m.created_at) >= diaCompra)
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0] ?? null
}

// ---------- O palpite ----------
// jaVendidos: produtos com vendido em alguma festa. Caixa térmica e
// outros equipamentos estão no cadastro mas nunca são vendidos.
export function analisarDespesa(
  d: DespesaSemEntrada, produtos: ProdutoBase[], jaVendidos: Set<string>, movs: MovimentoResumido[],
  centralId: string | null, dataEvento: string | null | undefined
): Palpite | null {
  const categoria = d.category?.trim() || 'sem categoria'
  const deCompra = CATEGORIA_DE_COMPRA.test(semAcento(categoria))
  const texto = palavras(d.description ?? '')
  const achados = texto.some((t) => NAO_E_COMPRA.has(t))
    ? []
    : produtos.map((p) => acharProduto(texto, p)).filter((a): a is Achado => !!a)
        .sort((a, b) => Number(b.completo) - Number(a.completo) || b.acertos - a.acertos
          || a.palavrasDoProduto.length - b.palavrasDoProduto.length)
  const melhor = achados[0]

  if (!melhor) {
    return deCompra
      ? { grupo: 'talvez', motivo: `Categoria ${categoria}, sem produto reconhecido`, productId: null, quantidade: null, misturada: false }
      : null
  }

  const misturada =
    achados.some((a) => a.completo && [...a.usadas].every((i) => !melhor.usadas.has(i)))
    || texto.some((t) => TIPOS.has(t) && !melhor.palavrasDoProduto.includes(t))
    || temOutraCoisa(d.description ?? '', melhor.palavrasDoProduto)
  const acertado = !!centralId && !!acertoDepois(movs, melhor.produto.id, centralId, diaDaCompra(d, dataEvento))
  return {
    grupo: deCompra && melhor.completo && !misturada && !acertado && jaVendidos.has(melhor.produto.id) ? 'forte' : 'talvez',
    motivo: `Fala em ${melhor.produto.name}, categoria ${categoria}`,
    productId: melhor.produto.id,
    quantidade: misturada ? null
      : Number(d.quantity) > 1 ? Number(d.quantity)
      : quantidadeNaDescricao(d.description, melhor.produto.name),
    misturada
  }
}
