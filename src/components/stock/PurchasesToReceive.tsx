import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ChevronDown, ChevronUp, ShoppingCart } from 'lucide-react'
import { useAuth } from '../../contexts/AuthContext'
import { canAddStockMovement, canViewExpensesTab, canViewFinancialSummary } from '../../lib/permissions'
import { getEventFinancialSummary, listEventProducts, listPurchasesToReceive, receiveExpenseIntoStock, setExpenseStockDismissed } from '../../lib/dataService'
import {
  acertoDepois, analisarDespesa, compraParecida, custoUnitario, diaDaCompra, diaMes, lerNumero,
  type DespesaSemEntrada, type MovimentoResumido, type Palpite
} from '../../lib/comprasSemEntrada'
import { eventLabel } from '../../lib/eventLabel'
import type { EventItem, EventProduct, Product, StockBalance, StockLocation } from '../../lib/types'

const inputClass = 'w-full min-w-0 min-h-[44px] border border-beetz-dark/15 rounded-xl px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-beetz-yellow'
const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const num = (v: number) => v.toLocaleString('pt-BR', { maximumFractionDigits: 2 })
const mensagem = (err: unknown) => (err as { message?: string } | null)?.message ?? ''

interface Props {
  products: Product[]
  locations: StockLocation[]
  events: EventItem[]
  balances: StockBalance[]
  onReceived: () => void
}

type Linha = { d: DespesaSemEntrada; palpite: Palpite; evento: EventItem | null }

// Gelo, água de coco e outras compras são pagas no Financeiro e não viram
// estoque: o saldo desses produtos vive negativo. Aqui a despesa que já existe
// vira a entrada, sem criar um segundo gasto. A tela só sugere; quem confirma
// produto, quantidade e valor é a pessoa.
// Só pra quem lança estoque E vê as despesas.
export default function PurchasesToReceive(props: Props) {
  const { accessRole } = useAuth()
  if (!canAddStockMovement(accessRole) || !canViewExpensesTab(accessRole)) return null
  return <Lista {...props} />
}

function Lista({ products, locations, events, balances, onReceived }: Props) {
  const [aberto, setAberto] = useState(false)
  const [mostrar, setMostrar] = useState<'talvez' | 'fora' | null>(null)
  const [despesas, setDespesas] = useState<DespesaSemEntrada[]>([])
  const [movimentos, setMovimentos] = useState<MovimentoResumido[]>([])
  const [jaVendidos, setJaVendidos] = useState<Set<string>>(new Set())
  const [erroCarga, setErroCarga] = useState(false)
  const [editando, setEditando] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [aviso, setAviso] = useState<{ ok: boolean; texto: string } | null>(null)

  async function carregar() {
    try {
      const r = await listPurchasesToReceive()
      setDespesas(r.despesas); setMovimentos(r.movimentos); setJaVendidos(r.jaVendidos); setErroCarga(false)
    } catch { setErroCarga(true) }
  }
  // Junto com os saldos: cancelar uma entrada no Histórico traz a despesa de volta.
  useEffect(() => { if (products.length > 0) carregar() }, [products, balances])

  // A lista é comprida no celular: sem rolar, a resposta ficaria fora da tela.
  const avisoRef = useRef<HTMLParagraphElement | null>(null)
  useEffect(() => { if (aviso) avisoRef.current?.scrollIntoView({ block: 'center' }) }, [aviso])

  const central = locations.find((l) => l.is_central) ?? locations.find((l) => !l.event_id) ?? null

  const { fortes, talvez, fora } = useMemo(() => {
    const porId = new Map(events.map((e) => [e.id, e]))
    const r = { fortes: [] as Linha[], talvez: [] as Linha[], fora: [] as Linha[] }
    for (const d of despesas) {
      const evento = d.event_id ? porId.get(d.event_id) ?? null : null
      const palpite = analisarDespesa(d, products, jaVendidos, movimentos, central?.id ?? null, evento?.event_date)
      if (!palpite) continue
      ;(d.stock_dismissed ? r.fora : palpite.grupo === 'forte' ? r.fortes : r.talvez).push({ d, palpite, evento })
    }
    // Produto reconhecido primeiro (a ordem por data já vem do banco).
    r.talvez.sort((a, b) => Number(!!b.palpite.productId) - Number(!!a.palpite.productId))
    return r
  }, [despesas, movimentos, jaVendidos, products, events, central?.id])

  async function tirarDaLista(d: DespesaSemEntrada, tirar: boolean) {
    setOcupado(d.id); setAviso(null)
    try {
      const ok = await setExpenseStockDismissed(d.id, tirar)
      if (!ok) setAviso({ ok: false, texto: 'Essa despesa mudou agora há pouco. Atualizei a lista.' })
      else if (tirar) setAviso({ ok: true, texto: 'Saiu da lista pra equipe toda. Dá pra voltar em "Tiradas da lista", no fim. O financeiro não mudou.' })
      setEditando(null)
      await carregar()
    } catch {
      setAviso({ ok: false, texto: 'Não consegui salvar. Confira a internet e tente de novo.' })
    } finally { setOcupado(null) }
  }

  if (erroCarga && despesas.length === 0) {
    return (
      <p className="text-sm text-beetz-dark/60 bg-beetz-gray rounded-xl px-4 py-2 flex flex-wrap items-center gap-x-2">
        Não consegui buscar as compras do Financeiro.
        <button type="button" onClick={carregar} className="font-semibold underline min-h-[40px]">Tentar de novo</button>
      </p>
    )
  }
  // Sem os produtos carregados não há o que sugerir.
  if (products.length === 0) return null
  if (!aviso && fortes.length + talvez.length + fora.length === 0) return null

  const linha = ({ d, palpite, evento }: Linha) => {
    const total = Number(d.total)
    const repetida = palpite.productId
      ? compraParecida(movimentos, palpite.productId, d, evento?.event_date, total, palpite.quantidade) : null
    const acerto = palpite.productId && central
      ? acertoDepois(movimentos, palpite.productId, central.id, diaDaCompra(d, evento?.event_date)) : null
    return (
      <li key={d.id} className="p-4">
        <div className="flex items-start justify-between gap-3">
          <p className="font-semibold text-sm min-w-0 break-words">{d.description?.trim() || 'Despesa sem descrição'}</p>
          <p className="font-bold text-sm shrink-0">{brl(total)}</p>
        </div>
        <p className="text-xs text-beetz-dark/55 mt-0.5 break-words">
          Lançada em {diaMes(d.created_at)} · {evento ? eventLabel(evento) : 'Beetz (empresa)'}
        </p>
        <p className="text-xs text-beetz-dark/55 break-words">{palpite.motivo}</p>
        <div className="flex flex-wrap gap-1.5 mt-1.5 empty:hidden">
          {repetida && <Etiqueta>Pode já ter entrado em {diaMes(repetida.created_at)}</Etiqueta>}
          {acerto && <Etiqueta>Estoque acertado depois, em {diaMes(acerto.created_at)}</Etiqueta>}
          {palpite.misturada && <Etiqueta>Mais de uma coisa junto</Etiqueta>}
        </div>
        {d.stock_dismissed ? (
          <button type="button" disabled={!!ocupado} onClick={() => tirarDaLista(d, false)}
            className="mt-3 min-h-[44px] text-sm font-semibold px-4 rounded-xl border border-beetz-dark/15 disabled:opacity-50">
            Voltar pra lista
          </button>
        ) : editando === d.id ? (
          <Entrada
            d={d} palpite={palpite} evento={evento} central={central}
            products={products} locations={locations} balances={balances} movimentos={movimentos}
            onCancelar={() => setEditando(null)}
            onNaoEDeEstoque={() => tirarDaLista(d, true)}
            onRecusou={(texto) => { setAviso({ ok: false, texto }); carregar(); onReceived() }}
            onPronto={async (texto) => {
              setEditando(null); setAviso({ ok: true, texto })
              await carregar(); onReceived()
            }}
          />
        ) : (
          <div className="grid grid-cols-2 gap-2 mt-3 sm:flex">
            <button type="button" disabled={!!ocupado} onClick={() => { setEditando(d.id); setAviso(null) }}
              className="min-h-[44px] honey-gradient text-beetz-dark font-bold text-sm px-4 rounded-xl disabled:opacity-50">
              Dar entrada
            </button>
            <button type="button" disabled={!!ocupado} onClick={() => tirarDaLista(d, true)}
              className="min-h-[44px] text-sm font-semibold px-3 rounded-xl border border-beetz-dark/15 text-beetz-dark/70 disabled:opacity-50">
              {repetida || acerto ? 'Já está no estoque' : 'Não é de estoque'}
            </button>
          </div>
        )}
      </li>
    )
  }

  const grupo = (chave: 'talvez' | 'fora', titulo: string, itens: Linha[]) => itens.length > 0 && (
    <div className="border-t border-beetz-dark/5">
      <button type="button" aria-expanded={mostrar === chave} onClick={() => setMostrar(mostrar === chave ? null : chave)}
        className="w-full min-h-[44px] flex items-center justify-between gap-2 px-4 text-left text-sm font-semibold text-beetz-dark/65">
        {titulo} ({itens.length}) {mostrar === chave ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
      </button>
      {mostrar === chave && <ul className="divide-y divide-beetz-dark/5 border-t border-beetz-dark/5">{itens.map(linha)}</ul>}
    </div>
  )

  return (
    <section className="bg-white rounded-2xl shadow-soft border border-beetz-dark/5">
      <button type="button" aria-expanded={aberto} onClick={() => setAberto((v) => !v)}
        className="w-full flex items-center gap-3 p-4 text-left">
        <ShoppingCart size={20} className="shrink-0 text-beetz-dark/60" />
        <span className="flex-1 min-w-0">
          <span className="block font-bold text-sm">Compras que não entraram no estoque</span>
          <span className="block text-xs text-beetz-dark/55">Pagas no Financeiro nos últimos 60 dias.</span>
        </span>
        <span className={`shrink-0 text-xs font-bold px-2.5 py-1 rounded-full ${fortes.length > 0 ? 'bg-beetz-yellow text-beetz-dark' : 'bg-beetz-gray text-beetz-dark/60'}`}>
          {fortes.length}
        </span>
        {aberto ? <ChevronUp size={18} className="shrink-0" /> : <ChevronDown size={18} className="shrink-0" />}
      </button>
      {aviso && (
        <p ref={avisoRef} role="status" className={`mx-4 mb-4 text-sm rounded-xl px-3 py-2 ${aviso.ok ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'}`}>
          {aviso.texto}
        </p>
      )}
      {aberto && (
        <>
          <p className="px-4 pb-3 text-xs text-beetz-dark/60">
            Dar entrada soma no saldo e usa a despesa que já existe: não cria outro gasto.
          </p>
          {fortes.length > 0
            ? <ul className="divide-y divide-beetz-dark/5 border-t border-beetz-dark/5">{fortes.map(linha)}</ul>
            : <p className="px-4 pb-4 text-sm text-beetz-dark/55">Nenhuma compra clara esperando entrada.</p>}
          {grupo('talvez', 'Talvez sejam de estoque', talvez)}
          {grupo('fora', 'Tiradas da lista', fora)}
        </>
      )}
    </section>
  )
}

function Etiqueta({ children }: { children: React.ReactNode }) {
  return <span className="text-[11px] font-semibold bg-amber-100 text-amber-800 px-2 py-0.5 rounded-full">{children}</span>
}

interface EntradaProps {
  d: DespesaSemEntrada
  palpite: Palpite
  evento: EventItem | null
  central: StockLocation | null
  products: Product[]
  locations: StockLocation[]
  balances: StockBalance[]
  movimentos: MovimentoResumido[]
  onCancelar: () => void
  onNaoEDeEstoque: () => void
  onRecusou: (texto: string) => void
  onPronto: (texto: string) => void
}

function Entrada({ d, palpite, evento, central, products, locations, balances, movimentos, onCancelar, onNaoEDeEstoque, onRecusou, onPronto }: EntradaProps) {
  const { accessRole } = useAuth()
  const totalDespesa = Number(d.total)
  const taxa = Number(d.dex_fee)
  const [productId, setProductId] = useState(palpite.productId ?? '')
  const [locationId, setLocationId] = useState(central?.id ?? '')
  const [quantidade, setQuantidade] = useState(palpite.quantidade ? String(palpite.quantidade) : '')
  // Despesa misturada: o total é de tudo, então a pessoa diz a parte deste
  // produto. Nos outros casos já vem o que foi pago.
  const [total, setTotal] = useState(palpite.misturada ? '' : totalDespesa.toFixed(2).replace('.', ','))
  const [salvando, setSalvando] = useState(false)
  const [ciente, setCiente] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [doEvento, setDoEvento] = useState<EventProduct[] | null>(null)
  const [resultado, setResultado] = useState<number | null>(null)

  // Ligar a despesa a uma Compra tira ela INTEIRA dos gastos do evento (ver
  // getEventFinancialSummary). Categoria Estoque já fica fora deles.
  const mudaFechamento = !!d.event_id && d.category !== 'Estoque'
  const veResultado = mudaFechamento && canViewFinancialSummary(accessRole)

  useEffect(() => {
    if (d.event_id) listEventProducts(d.event_id).then(setDoEvento).catch(() => { /* fica como vendido não informado */ })
    if (d.event_id && veResultado) {
      getEventFinancialSummary(d.event_id).then((r) => setResultado(r.lucroOuPerda)).catch(() => { /* o aviso sai só com a diferença */ })
    }
  }, [d.event_id, veResultado])
  // Mudou qualquer campo, o "mesmo assim" precisa ser dito de novo.
  useEffect(() => { setCiente(false) }, [productId, locationId, quantidade, total, doEvento])

  const produto = products.find((p) => p.id === productId)
  const local = locations.find((l) => l.id === locationId)
  // Só central e almoxarifado: no estoque da festa, o vendido já baixou sem esta
  // mercadoria, e a entrada viraria sobra que não existe.
  const opcoesDeLocal = locations.filter((l) => !l.event_id)
  const qtd = lerNumero(quantidade)
  const valor = lerNumero(total)
  const custo = custoUnitario(valor, qtd)
  const saldo = Number(balances.find((b) => b.product_id === productId && b.stock_location_id === locationId)?.balance ?? 0)

  const repetida = productId ? compraParecida(movimentos, productId, d, evento?.event_date, valor || totalDespesa, qtd || null) : null
  const acerto = productId ? acertoDepois(movimentos, productId, locationId, diaDaCompra(d, evento?.event_date)) : null
  const normal = Number(produto?.reference_cost ?? 0)
  const custoEstranho = !!custo && normal > 0 && (custo > normal * 2.5 || custo < normal / 2.5)

  const qtdVendida = (doEvento ?? []).filter((p) => p.product_id === productId)
    .reduce((s, p) => s + Number(p.sold_quantity ?? 0), 0)
  const soParte = mudaFechamento && valor > 0 && valor < totalDespesa - 0.009
  // Gelo e outros itens são gastos na festa sem serem vendidos: dar entrada
  // neles subiria o resultado e criaria estoque que não existe.
  const podeTerSidoUsado = mudaFechamento && !soParte && !!custo && qtdVendida < qtd
  const misturada = mudaFechamento && palpite.misturada
  const temAlerta = !!repetida || !!acerto || custoEstranho || podeTerSidoUsado || misturada
  const pronto = !!productId && !!locationId && !!custo && !soParte

  async function confirmar() {
    if (!pronto || salvando) return
    if (temAlerta && !ciente) { setCiente(true); return }
    setSalvando(true); setErro(null)
    try {
      await receiveExpenseIntoStock({ expenseId: d.id, productId, locationId, quantity: qtd, total: valor })
      onPronto(`Entraram ${num(qtd)} un de ${produto?.name} em ${local?.name}. A despesa ficou ligada a esta compra, sem gasto novo.`)
    } catch (err) {
      // Com código, foi o banco que recusou (já entrou, sem permissão): nada foi
      // gravado. Sem código, a resposta não chegou; repetir é seguro porque o
      // banco não aceita a mesma despesa duas vezes.
      if ((err as { code?: string } | null)?.code) {
        onRecusou(mensagem(err) || 'Não consegui dar entrada.')
      } else {
        setErro('Fiquei sem resposta. Confira a internet e toque de novo: a mesma compra não entra duas vezes.')
      }
      setSalvando(false)
    }
  }

  return (
    <div className="mt-3 bg-beetz-gray rounded-xl p-3 space-y-3">
      {misturada ? (
        <Alerta>
          Esta despesa parece juntar mais de uma coisa. Divida a despesa no Financeiro antes: uma linha só com a
          mercadoria. Se for mais de um produto, uma linha pra cada.
        </Alerta>
      ) : palpite.misturada && (
        <Alerta>
          Esta despesa parece ter mais de uma coisa. Aqui entra um produto só: escreva a quantidade e o valor dele.
          Os outros vão em Nova movimentação, com "gerar despesa" desmarcado.
        </Alerta>
      )}
      <label className="block text-xs font-semibold">
        Produto
        <select className={`${inputClass} mt-1 font-normal`} value={productId} onChange={(e) => setProductId(e.target.value)}>
          <option value="">Selecionar...</option>
          {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <label className="block text-xs font-semibold">
        Entra em qual estoque
        <select className={`${inputClass} mt-1 font-normal`} value={locationId} onChange={(e) => setLocationId(e.target.value)}>
          {!central && <option value="">Selecionar...</option>}
          {opcoesDeLocal.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="block text-xs font-semibold">
          Quantidade em un
          <input inputMode="decimal" autoComplete="off" className={`${inputClass} mt-1 font-normal`} placeholder="Ex: 48"
            value={quantidade} onChange={(e) => setQuantidade(e.target.value)} />
        </label>
        <label className="block text-xs font-semibold">
          Total pago (R$)
          <input inputMode="decimal" autoComplete="off" className={`${inputClass} mt-1 font-normal`}
            value={total} onChange={(e) => setTotal(e.target.value)} />
        </label>
      </div>
      <p className="text-xs text-beetz-dark/60">
        Conte em unidades, não em fardos ou caixas.{taxa > 0 && ` A despesa inclui ${brl(taxa)} de taxa.`}
        {valor > 0 && !soParte && Math.abs(valor - totalDespesa) >= 0.01 && ` No Financeiro ela continua com ${brl(totalDespesa)}.`}
      </p>
      {soParte && (
        <Alerta>
          O valor está menor que a despesa, e dar entrada tira ela inteira ({brl(totalDespesa)}) dos gastos da festa. Tem
          outra coisa junto? Divida a despesa no Financeiro antes: uma linha só com a mercadoria. É tudo mercadoria? Deixe
          o total cheio{taxa > 0 ? ', com a taxa' : ''}.
        </Alerta>
      )}
      {produto && custo && !soParte && (
        <p className="text-sm font-semibold">
          {custo.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 4 })} por un.
          {' '}Saldo em {local?.name}: {num(saldo)} → {num(saldo + qtd)}
        </p>
      )}

      {repetida && (
        <Alerta>
          Pode já ter entrado em {diaMes(repetida.created_at)}: compra de {num(Number(repetida.quantity))} un
          {repetida.unit_cost ? `, ${brl(Number(repetida.quantity) * Number(repetida.unit_cost))}` : ''}. Se for a mesma, toque em Voltar e em "Já está no estoque".
        </Alerta>
      )}
      {acerto && (
        <Alerta>
          Este estoque foi contado ou acertado em {diaMes(acerto.created_at)}, depois desta compra. Se a contagem já pegou
          a mercadoria, dar entrada agora conta duas vezes.
        </Alerta>
      )}
      {custoEstranho && (
        <Alerta>O custo normal é {brl(normal)} por un. Confira se a quantidade está em unidades.</Alerta>
      )}
      {podeTerSidoUsado && (
        <Alerta>
          {!doEvento ? 'O vendido desta festa ainda não carregou.'
            : qtdVendida > 0 ? `Só ${num(qtdVendida)} un aparecem como vendidas nesta festa.`
            : 'Esta festa não tem venda informada deste produto.'}
          {' '}Se foi usado na festa e não sobrou, toque em "Não é de estoque": a despesa continua como gasto da festa.
        </Alerta>
      )}
      {mudaFechamento && !soParte && (
        <p className="text-xs text-beetz-dark/70 bg-white rounded-lg px-3 py-2">
          Dando entrada, o resultado desta festa sobe {brl(totalDespesa)}
          {resultado !== null && (
            <>: de <span className="whitespace-nowrap">{brl(resultado)}</span> para <span className="whitespace-nowrap">{brl(resultado + totalDespesa)}</span></>
          )}. A despesa deixa de ser gasto
          dela e vira estoque. O custo fica só pelo vendido na aba Produtos.
        </p>
      )}
      {erro && <p role="alert" className="text-sm bg-red-50 text-red-700 rounded-lg px-3 py-2">{erro}</p>}

      <div className="grid grid-cols-2 gap-2 sm:flex">
        {podeTerSidoUsado && (
          <button type="button" disabled={salvando} onClick={onNaoEDeEstoque}
            className="col-span-2 min-h-[44px] text-sm font-semibold px-4 rounded-xl border border-beetz-dark/15 bg-white disabled:opacity-50">
            Não é de estoque
          </button>
        )}
        <button type="button" disabled={!pronto || salvando} onClick={confirmar}
          className="min-h-[44px] honey-gradient text-beetz-dark font-bold text-sm px-4 rounded-xl disabled:opacity-50">
          {salvando ? 'Salvando...' : ciente ? 'Sim, mesmo assim' : 'Confirmar entrada'}
        </button>
        <button type="button" disabled={salvando} onClick={onCancelar}
          className="min-h-[44px] text-sm font-semibold px-4 rounded-xl border border-beetz-dark/15 bg-white disabled:opacity-50">
          Voltar
        </button>
      </div>
    </div>
  )
}

function Alerta({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex gap-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
      <AlertTriangle size={15} className="shrink-0 mt-0.5" /> <span>{children}</span>
    </p>
  )
}
