import { eventLabel } from '../lib/eventLabel'
import { Link, useSearchParams } from 'react-router-dom'
import { useEffect, useMemo, useState } from 'react'
import {
  Plus, Pencil, Ban, RotateCcw, Check, X, Trash2, ChevronDown, ChevronUp, Package,
  Clock3, ArrowLeftRight, ChevronLeft, ChevronRight, Filter, Wallet, CalendarDays, ListChecks
} from 'lucide-react'
import {
  approveTransferRequest, createStockLocation, createStockMovement, createTransferRequest,
  deleteStockLocation, ensureEventStockLocation, getStockBalances, listProductAvgCosts, listStockAvailability, isPositiveMovementType, listEvents, listProducts, listProfilesLite,
  listStockLocations, listStockMovements, listTransferRequests, registerTransferReturn,
  transferEventLeftover, updateCompraMovement, updateStockLocation, updateStockMovement, updateTransferRequestStatus
} from '../lib/dataService'
import type { EventItem, Product, ProductAvgCost, Profile, StockAvailable, StockBalance, StockLocation, StockMovement, TransferRequest, TransferRequestStatus } from '../lib/types'
import StockMovementForm from '../components/stock/StockMovementForm'
import BulkStockEntry from '../components/stock/BulkStockEntry'
import ProductTimeline from '../components/stock/ProductTimeline'
import ReservationsSection from '../components/stock/ReservationsSection'
import InventoryCount from '../components/stock/InventoryCount'
import EventLoadPlanner from '../components/stock/EventLoadPlanner'
import ProductCatalog from '../components/stock/ProductCatalog'
import PartyClosingList from '../components/stock/PartyClosingList'
import { lerContagem } from '../lib/contagem'
import { dayInFortaleza, daysBetween, getBalancesNow, getLastInventoryAt, getPartySales, listPendingParties, summarizeEventStocks, type PartySales } from '../lib/partyClosing'
import { useAuth } from '../contexts/AuthContext'
import { canEditOwnStock, canEditStock, canManageStockCatalog, canManageUsers, canViewStockTab } from '../lib/permissions'

const inputClass = 'flex-1 border border-beetz-dark/15 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-beetz-yellow'
const LOW_STOCK_THRESHOLD = 5
// Unidade que é só número (alguém digitou a contagem no campo errado) não é
// unidade: mostrar "626 2526" fazia o saldo parecer dois números.
const unitLabel = (u: string | null | undefined) => (u && !/^[\d.,\s]+$/.test(u) ? u : 'un')
const MOVEMENTS_PAGE_SIZE = 20

// Mesma lógica de paginação "inteligente" usada na Turma — primeira, última
// e vizinhança da página atual, com "..." nos intervalos.
function getPageNumbers(current: number, total: number): (number | 'ellipsis')[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1)
  const pages: (number | 'ellipsis')[] = [1]
  if (current > 3) pages.push('ellipsis')
  const start = Math.max(2, current - 1)
  const end = Math.min(total - 1, current + 1)
  for (let i = start; i <= end; i++) pages.push(i)
  if (current < total - 2) pages.push('ellipsis')
  pages.push(total)
  return pages
}

// Abas no mesmo padrão das Configurações: uma página, um assunto por vez.
// A tela única anterior empilhava 8 seções — no celular era um pergaminho.
// "Resumo" é a porta de entrada: números + botões grandes que levam pra aba
// certa, pensados pro dedo (a operação usa o estoque do celular, no evento).
type StockTabKey = 'resumo' | 'movimentacoes' | 'transferencias' | 'reservas' | 'inventario' | 'cadastros'

const STOCK_TABS: { key: StockTabKey; label: string; icon: typeof Wallet; managerOnly?: boolean; hint: string }[] = [
  // Na ordem em que a operação acontece: ver o que tem → mandar pro evento e
  // trazer a sobra → conferir o histórico → contar → cadastro por último.
  // `hint` é a frase que aparece embaixo das abas explicando a aba aberta.
  { key: 'resumo', label: 'Resumo', icon: Wallet, hint: 'Quanto tem, onde está e quanto vale.' },
  { key: 'transferencias', label: 'Envios e virada', icon: ArrowLeftRight, hint: 'Mandar produto da central pro evento e trazer a sobra de volta depois da festa (virada).' },
  { key: 'movimentacoes', label: 'Histórico', icon: Clock3, hint: 'Tudo que entrou e saiu, linha por linha. É aqui que se lança compra, perda ou ajuste e se corrige um lançamento.' },
  { key: 'reservas', label: 'Reservas', icon: CalendarDays, hint: 'Separar produto pra um evento futuro sem tirar do estoque ainda.' },
  { key: 'inventario', label: 'Contagem', icon: ListChecks, managerOnly: true, hint: 'Contar o que existe de verdade e acertar o sistema pela contagem.' },
  { key: 'cadastros', label: 'Produtos e locais', icon: Package, hint: 'Lista de produtos, custos e os locais de estoque.' }
]

const transferStatuses: TransferRequestStatus[] = ['Pendente', 'Aprovado', 'Negado']
const transferStatusColors: Record<TransferRequestStatus, string> = {
  Pendente: 'bg-beetz-yellow/30 text-beetz-dark',
  Aprovado: 'bg-green-100 text-green-700',
  Negado: 'bg-red-100 text-red-700'
}

// A trava de acesso fica num componente PRÓPRIO, por fora. Antes ela era um
// `return` no meio do StockContent, com hooks declarados depois dele: quando o
// perfil chegava (ou mudava) com a tela já aberta, o React via um número
// diferente de hooks entre um render e outro e a página caía em tela branca.
// Aqui fora, mudar o perfil só monta ou desmonta o conteúdo — e quem não tem
// permissão nem chega a baixar os dados do estoque.
export default function Stock() {
  const { accessRole } = useAuth()
  if (!canViewStockTab(accessRole)) {
    return (
      <div className="bg-white rounded-2xl p-8 shadow-soft border border-beetz-dark/5 text-center">
        <p className="text-4xl mb-3">🔒</p>
        <h1 className="text-xl font-bold mb-1">Acesso restrito</h1>
        <p className="text-sm text-beetz-dark/60">Seu perfil de acesso não tem permissão pra ver o Estoque.</p>
      </div>
    )
  }
  return <StockContent />
}

function StockContent() {
  const { userId, accessRole } = useAuth()
  const [balances, setBalances] = useState<StockBalance[]>([])
  const [avgCosts, setAvgCosts] = useState<ProductAvgCost[]>([])
  const [availability, setAvailability] = useState<StockAvailable[]>([])
  const [locations, setLocations] = useState<StockLocation[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [movements, setMovements] = useState<StockMovement[]>([])
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState<StockTabKey>('resumo')
  // Submenu do Estoque na sidebar: /estoque?aba=... abre direto na aba
  // certa (e trocar de subitem com a tela aberta também troca a aba).
  const [searchParams] = useSearchParams()
  useEffect(() => {
    const aba = searchParams.get('aba')
    const validas: StockTabKey[] = ['resumo', 'movimentacoes', 'transferencias', 'reservas', 'inventario', 'cadastros']
    if (aba && (validas as string[]).includes(aba)) setTab(aba as StockTabKey)
    else if (!aba) setTab('resumo')
  }, [searchParams])
  const [showMovementForm, setShowMovementForm] = useState(false)
  const [showBulkEntry, setShowBulkEntry] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editQuantity, setEditQuantity] = useState(0)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [timelineProduct, setTimelineProduct] = useState<Product | null>(null)

  // Filtros + paginação do histórico de movimentações — necessário assim que
  // o volume passa de umas duas dezenas de lançamentos.
  const [showMovementFilters, setShowMovementFilters] = useState(false)
  const [movementFilterProduct, setMovementFilterProduct] = useState('')
  const [movementFilterLocation, setMovementFilterLocation] = useState('')
  const [movementFilterType, setMovementFilterType] = useState('')
  const [movementFilterFrom, setMovementFilterFrom] = useState('')
  const [movementFilterTo, setMovementFilterTo] = useState('')
  const [movementPage, setMovementPage] = useState(1)

  const [newLocationName, setNewLocationName] = useState('')

  const canManageCatalog = canManageStockCatalog(accessRole)
  const canApproveTransfers = canManageUsers(accessRole)

  // Transferências entre estoques — mesma tabela usada dentro do evento
  // (aba "Transferências solicitadas pela produção"), aqui numa visão global
  // pra quem cuida do estoque não precisar entrar em cada evento pra ver/aprovar.
  const [events, setEvents] = useState<EventItem[]>([])
  const [transfers, setTransfers] = useState<TransferRequest[]>([])
  const [showTransferForm, setShowTransferForm] = useState(false)
  const [savingTransfer, setSavingTransfer] = useState(false)
  const [transferEventId, setTransferEventId] = useState('')
  const [transferProductId, setTransferProductId] = useState('')
  const [transferQuantity, setTransferQuantity] = useState(1)
  const [transferFromId, setTransferFromId] = useState('')
  const [transferToId, setTransferToId] = useState('')
  const [transferRequestedBy, setTransferRequestedBy] = useState('')
  const [transferNotes, setTransferNotes] = useState('')

  // Virada de evento: sobra COMPLETA do almoxarifado de um evento → destino
  // (outro almoxarifado ou a festa seguinte). Destino codificado no value:
  // 'loc:{id}' ou 'event:{id}' — evento destino pode nem ter almoxarifado
  // ainda (a RPC cria).
  const [turnFromEventId, setTurnFromEventId] = useState('')
  const [turnDest, setTurnDest] = useState('')
  const [turnArmed, setTurnArmed] = useState(false)
  const [turnSaving, setTurnSaving] = useState(false)
  const [turnResult, setTurnResult] = useState<string | null>(null)
  // Conferência da sobra: os números JÁ VÊM do saldo do evento (automático) —
  // a pessoa só mexe no que a contagem física disser diferente. Chave
  // "produto:local" → valor digitado; vazio = usa o saldo do sistema.
  const [resumoBusca, setResumoBusca] = useState('')
  const [turnCounts, setTurnCounts] = useState<Record<string, string>>({})
  // "Quero virar mesmo sem o vendido": vale só pro evento escolhido.
  const [turnNoSalesOk, setTurnNoSalesOk] = useState(false)
  // Vendido das festas com saldo (null = a consulta falhou) e o último ajuste
  // de contagem da central (null = nunca, undefined = não deu pra saber).
  const [partySales, setPartySales] = useState<PartySales | null>(null)
  const [lastCentralCountAt, setLastCentralCountAt] = useState<string | null | undefined>(undefined)
  // Estoque que a Contagem abre já escolhido (atalho do "acertar negativo").
  const [inventoryLocationId, setInventoryLocationId] = useState('')
  useEffect(() => { if (tab !== 'inventario') setInventoryLocationId('') }, [tab])

  // Produto/estoque em edição inline (cadastro rápido)
  // Erros do cadastro de estoques (o de produtos vive no ProductCatalog).
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const [editingLocationId, setEditingLocationId] = useState<string | null>(null)
  const [editLocationName, setEditLocationName] = useState('')

  // quieto: atualiza os números sem desmontar a tela (quem está na Contagem
  // não perde o estoque escolhido nem o aviso do que foi gravado).
  async function load(quieto = false) {
    if (!quieto) setLoading(true)
    // Perfis LITE (só nome/foto): a tela usa perfil apenas pra dizer QUEM
    // lançou — baixar a ficha completa de 344 pessoas era o maior peso da
    // abertura desta página.
    const [b, l, p, m, pr, ev, tr, costs, avail] = await Promise.all([
      getStockBalances(), listStockLocations(), listProducts(), listStockMovements(), listProfilesLite(),
      listEvents(), listTransferRequests(), listProductAvgCosts(), listStockAvailability()
    ])
    setBalances(b)
    setLocations(l)
    setProducts(p)
    setMovements(m)
    setProfiles(pr)
    setEvents(ev)
    setTransfers(tr)
    setAvgCosts(costs)
    setAvailability(avail)
    // Segunda leva, pequena: só os eventos com saldo no próprio estoque. Se
    // falhar, a tela abre igual e avisa que não deu pra conferir.
    const comSaldo = new Set(b.filter((x) => x.balance !== 0).map((x) => x.stock_location_id))
    const central = l.find((x) => x.is_central)
    const [vendas, contagem] = await Promise.all([
      getPartySales(l.filter((x) => x.event_id && comSaldo.has(x.id)).map((x) => x.event_id as string)).catch(() => null),
      central ? getLastInventoryAt(central.id).catch(() => undefined) : undefined
    ])
    setPartySales(vendas)
    setLastCentralCountAt(contagem)
    setLoading(false)
  }

  // Valor em R$ = saldo físico × custo médio das compras daquele produto.
  // Produto sem compra com preço não entra na soma (não tem como valer algo
  // que nunca teve preço) — por isso o rótulo diz "produtos com custo".
  const avgCostById = useMemo(() => new Map(avgCosts.map((c) => [c.product_id, c.avg_cost])), [avgCosts])
  const reservedUnits = useMemo(() => availability.reduce((s, a) => s + a.reserved, 0), [availability])
  const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

  useEffect(() => { load() }, [])

  // (A trava de quem pode ver esta página está no componente Stock, acima.)

  const productName = (id: string) => products.find((p) => p.id === id)?.name ?? '—'
  const locationName = (id: string) => locations.find((l) => l.id === id)?.name ?? '—'
  const locationNameOrDash = (id: string | null) => (id ? locationName(id) : '—')
  const eventName = (id: string) => events.find((e) => e.id === id)?.name ?? '—'
  const creatorName = (id: string | null) => {
    const p = profiles.find((pr) => pr.id === id)
    return p ? `${p.first_name} ${p.last_name}` : 'Desconhecido(a)'
  }

  async function handleAddTransfer(e: React.FormEvent) {
    e.preventDefault()
    if (!transferEventId || !transferProductId) return
    setSavingTransfer(true)
    await createTransferRequest({
      event_id: transferEventId, product_id: transferProductId, quantity: transferQuantity,
      from_location_id: transferFromId || null, to_location_id: transferToId || null,
      requested_by: transferRequestedBy || null, notes: transferNotes || null
    })
    setSavingTransfer(false)
    setTransferEventId(''); setTransferProductId(''); setTransferQuantity(1)
    setTransferFromId(''); setTransferToId(''); setTransferRequestedBy(''); setTransferNotes('')
    setShowTransferForm(false)
    load()
  }

  // Aprovar gera a movimentação real de saída do estoque central (ver
  // approveTransferRequest) — negar só muda o status, sem mexer no saldo.
  async function handleTransferStatusChange(t: TransferRequest, status: TransferRequestStatus) {
    try {
      if (status === 'Aprovado') {
        await approveTransferRequest(t, userId)
      } else {
        await updateTransferRequestStatus(t.id, status)
      }
    } catch (err) {
      // Sem isso o erro (inclusive "já foi aprovado") sumia em silêncio.
      alert(err instanceof Error ? err.message : 'Não foi possível atualizar o pedido.')
    }
    load()
  }

  const [returnQtyById, setReturnQtyById] = useState<Record<string, number>>({})
  const [savingReturnId, setSavingReturnId] = useState<string | null>(null)

  async function handleRegisterReturn(t: TransferRequest) {
    const qty = returnQtyById[t.id] ?? 0
    if (qty <= 0) return
    setSavingReturnId(t.id)
    await registerTransferReturn(t, qty, userId)
    setSavingReturnId(null)
    setReturnQtyById((prev) => ({ ...prev, [t.id]: 0 }))
    load()
  }

  function formatDateTime(iso: string) {
    return new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })
  }


  // Cada produto pode ter seu próprio limite de "saldo baixo" — null usa o
  // padrão (LOW_STOCK_THRESHOLD). Latas de cerveja e pacotes de guardanapo
  // não deveriam alertar no mesmo número.
  function effectiveThreshold(productId: string): number {
    return products.find((p) => p.id === productId)?.low_stock_threshold ?? LOW_STOCK_THRESHOLD
  }

  async function handleAddLocation(e: React.FormEvent) {
    e.preventDefault()
    if (!newLocationName.trim()) return
    await createStockLocation(newLocationName.trim(), null)
    setNewLocationName('')
    load()
  }

  // Eventos vivos que (ainda) não têm o próprio almoxarifado. Com o trigger no
  // banco, evento novo já nasce com estoque — esta lista é a autocura pros
  // antigos: um clique e o estoque temporário existe, com o nome do evento.
  const eventsWithoutStock = useMemo(() => {
    const withStock = new Set(locations.filter((l) => l.event_id).map((l) => l.event_id))
    return events.filter((e) => e.status !== 'Cancelado' && e.status !== 'Concluído' && !withStock.has(e.id))
  }, [events, locations])
  const [creatingStockForEvent, setCreatingStockForEvent] = useState<string | null>(null)

  async function handleCreateEventStock(eventId: string) {
    setCreatingStockForEvent(eventId)
    setCatalogError(null)
    try {
      await ensureEventStockLocation(eventId)
      await load()
    } catch (err) {
      setCatalogError(err instanceof Error ? err.message : 'Erro ao criar o estoque do evento.')
    } finally {
      setCreatingStockForEvent(null)
    }
  }

  const balancesByLocation = locations.map((loc) => ({
    location: loc,
    items: balances.filter((b) => b.stock_location_id === loc.id && b.balance !== 0)
  }))

  // Saldo baixo só vale pro ALMOXARIFADO: 3 unidades num local de evento não é
  // estoque acabando, é a festa recebendo o que pediu. Sem esse filtro, todo
  // envio pequeno viraria alarme vermelho.
  const eventLocationIds = useMemo(
    () => new Set(locations.filter((l) => l.event_id).map((l) => l.id)),
    [locations]
  )
  // Negativos fora dos estoques de evento: o card do topo dizia "0 produtos
  // com saldo baixo" com 39 negativos logo abaixo — negativo é o caso mais
  // grave de saldo baixo e precisa entrar na conta.
  const negativeItemsCount = useMemo(
    () => balances.filter((b) => !eventLocationIds.has(b.stock_location_id) && b.balance < 0).length,
    [balances, eventLocationIds]
  )
  const lowStockItems = useMemo(
    () => balances.filter((b) =>
      !eventLocationIds.has(b.stock_location_id) &&
      b.balance > 0 && b.balance <= effectiveThreshold(b.product_id)),
    [balances, products, eventLocationIds]
  )

  // Badge do botão de Transferências no Resumo: pendência é o que pede clique.
  const pendingTransfers = useMemo(() => transfers.filter((t) => t.status === 'Pendente').length, [transfers])

  // ---- Dinheiro em CADA estoque: a pergunta da operação. ----
  // Saldo físico × custo efetivo (média das Compras com preço, ou o custo de
  // referência do produto). Central primeiro, depois quem tem mais dinheiro.
  const valorPorLocal = useMemo(() => {
    const porLocal = new Map<string, number>()
    for (const b of balances) {
      const cost = avgCostById.get(b.product_id)
      if (!cost || b.balance <= 0) continue
      porLocal.set(b.stock_location_id, (porLocal.get(b.stock_location_id) ?? 0) + b.balance * cost)
    }
    return locations
      .map((loc) => ({ loc, valor: porLocal.get(loc.id) ?? 0 }))
      .filter((x) => x.valor > 0.004)
      .sort((a, b) => (Number(b.loc.is_central ?? false) - Number(a.loc.is_central ?? false)) || b.valor - a.valor)
  }, [balances, avgCostById, locations])

  // ---- O que evaporou em dinheiro NESTE mês: Perda, Quebra e Consumo
  // Interno valorizados (custo gravado no lançamento; sem ele, o custo
  // efetivo do produto). ----
  const perdasMes = useMemo(() => {
    const agora = new Date()
    const tipos = new Map<string, number>()
    let total = 0
    for (const m of movements) {
      if (m.status !== 'Ativo') continue
      if (m.movement_type !== 'Perda' && m.movement_type !== 'Quebra' && m.movement_type !== 'Consumo Interno') continue
      const d = new Date(m.created_at)
      if (d.getFullYear() !== agora.getFullYear() || d.getMonth() !== agora.getMonth()) continue
      const cost = (m.unit_cost ?? 0) > 0 ? (m.unit_cost as number) : (avgCostById.get(m.product_id) ?? 0)
      if (!cost) continue
      const v = m.quantity * cost
      tipos.set(m.movement_type, (tipos.get(m.movement_type) ?? 0) + v)
      total += v
    }
    return { total, tipos }
  }, [movements, avgCostById])

  // ---- Números do topo do Resumo: dinheiro na central × parado em evento.
  const resumoNumeros = useMemo(() => {
    let centralValor = 0; let eventosValor = 0
    for (const { loc, valor } of valorPorLocal) { if (loc.event_id) eventosValor += valor; else centralValor += valor }
    const centralItens = new Set(balances.filter((b) => !eventLocationIds.has(b.stock_location_id) && b.balance > 0).map((b) => b.product_id)).size
    const eventosComSaldo = new Set(balances.filter((b) => eventLocationIds.has(b.stock_location_id) && b.balance > 0).map((b) => b.stock_location_id)).size
    return { centralValor, eventosValor, centralItens, eventosComSaldo }
  }, [valorPorLocal, balances, eventLocationIds])

  // Produto sem custo = dinheiro invisível. O banner leva pro catálogo.
  const produtosSemCusto = useMemo(
    () => products.filter((p) => !(avgCostById.get(p.id) ?? 0)),
    [products, avgCostById]
  )

  // ---- Festas que já passaram e ainda têm saldo, com o passo de cada uma.
  const eventStocks = useMemo(() => summarizeEventStocks(locations, balances, partySales), [locations, balances, partySales])
  const pendingParties = useMemo(
    () => listPendingParties(events, locations, eventStocks),
    [events, locations, eventStocks]
  )

  // ---- "Precisa de atenção": só o que pede ação, do mais grave pro menos.
  const resumoPendencias = useMemo(() => {
    const lista: { n: number; texto: string; comoResolver: string; aba: StockTabKey; grave: boolean }[] = []
    if (negativeItemsCount > 0) lista.push({ n: negativeItemsCount, grave: true, aba: 'movimentacoes',
      texto: `produto${negativeItemsCount > 1 ? 's' : ''} com saldo negativo`, comoResolver: 'Saiu mais do que entrou: lance a compra ou faça a contagem.' })
    if (pendingTransfers > 0) lista.push({ n: pendingTransfers, grave: false, aba: 'transferencias',
      texto: `pedido${pendingTransfers > 1 ? 's' : ''} de envio esperando aprovação`, comoResolver: 'Aprovar ou negar em Envios e virada.' })
    // Lembrete de contagem, só pra quem conta: depois de duas semanas, ou nunca.
    const diasSemContar = lastCentralCountAt ? daysBetween(dayInFortaleza(lastCentralCountAt), dayInFortaleza()) : null
    if (canManageCatalog && lastCentralCountAt !== undefined && (diasSemContar === null || diasSemContar > 14)) lista.push({
      n: diasSemContar ?? 0, grave: false, aba: 'inventario',
      texto: diasSemContar === null ? 'ajustes de contagem na central até hoje' : 'dias desde o último ajuste de contagem da central',
      comoResolver: 'Feche as festas primeiro e depois conte a central.' })
    if (lowStockItems.length > 0) lista.push({ n: lowStockItems.length, grave: false, aba: 'cadastros',
      texto: `produto${lowStockItems.length > 1 ? 's' : ''} acabando na central`, comoResolver: 'Abaixo do alerta definido no produto.' })
    if (reservedUnits > 0) lista.push({ n: reservedUnits, grave: false, aba: 'reservas',
      texto: 'unidades reservadas pra eventos futuros', comoResolver: 'Ainda estão no estoque, mas já têm destino.' })
    if (produtosSemCusto.length > 0) lista.push({ n: produtosSemCusto.length, grave: false, aba: 'cadastros',
      texto: `produto${produtosSemCusto.length > 1 ? 's' : ''} sem custo cadastrado`, comoResolver: 'Ficam fora do valor em R$ até alguém preencher o custo.' })
    return lista
  }, [negativeItemsCount, pendingTransfers, lastCentralCountAt, canManageCatalog, lowStockItems, reservedUnits, produtosSemCusto])

  // Eventos que têm sobra (saldo positivo no próprio almoxarifado) — são as
  // origens possíveis de uma virada.
  const eventLeftovers = useMemo(() => {
    const byEvent = new Map<string, StockBalance[]>()
    for (const l of locations) {
      if (!l.event_id) continue
      const items = balances.filter((b) => b.stock_location_id === l.id && b.balance > 0)
      if (items.length > 0) byEvent.set(l.event_id, [...(byEvent.get(l.event_id) ?? []), ...items])
    }
    return byEvent
  }, [locations, balances])

  // Valor conferido de um item: o que a pessoa digitou, ou o saldo do sistema.
  const turnKey = (b: StockBalance) => `${b.product_id}:${b.stock_location_id}`
  const countedOf = (b: StockBalance) => {
    const raw = (turnCounts[turnKey(b)] ?? '').trim()
    if (raw === '') return b.balance
    return lerContagem(raw) ?? b.balance
  }

  // A venda já foi baixada do estoque deste evento? Sem isso a "sobra" ainda
  // inclui o que foi vendido, e a virada só anda com a pessoa dizendo que sabe.
  const turnStock = eventStocks.get(turnFromEventId)
  const turnNeedsOk = !!turnStock && turnStock.sold !== 'feito'
  const turnReady = !!turnFromEventId && !!turnDest && turnDest !== `event:${turnFromEventId}` && (!turnNeedsOk || turnNoSalesOk)

  // paraCentral: o atalho do Resumo promete a central, então não herda o destino
  // de uma escolha anterior. Destino igual à origem também não fica.
  function pickTurnEvent(eventId: string, paraCentral = false) {
    setTurnFromEventId(eventId); setTurnArmed(false); setTurnResult(null); setTurnCounts({}); setTurnNoSalesOk(false)
    // Destino sugerido: o estoque CENTRAL (Privilege) — o caso
    // de longe mais comum. Dá pra trocar no select do lado.
    if (eventId && (paraCentral || !turnDest || turnDest === `event:${eventId}`)) {
      const central = locations.find((l) => l.is_central)
      setTurnDest(central ? `loc:${central.id}` : '')
    }
  }

  // Troca de aba e rola até o bloco certo (ele só existe depois do render).
  function goTo(aba: StockTabKey, elementId?: string) {
    setTab(aba)
    setTimeout(() => {
      const el = elementId ? document.getElementById(elementId) : null
      if (el) el.scrollIntoView({ block: 'start' })
      else window.scrollTo({ top: 0 })
    }, 0)
  }

  async function handleTurnover() {
    if (!turnReady) return
    if (!turnArmed) { setTurnArmed(true); return }
    setTurnSaving(true)
    setTurnResult(null)
    try {
      const items = eventLeftovers.get(turnFromEventId) ?? []
      const editados = items.filter((b) => countedOf(b) !== b.balance)

      if (editados.length === 0) {
        // Contagem bateu com o sistema: caminho rápido — a RPC atômica
        // transfere a sobra inteira de uma vez (pares ligados).
        const dest = turnDest.startsWith('event:')
          ? { toEventId: turnDest.slice(6) }
          : { toLocationId: turnDest.slice(4) }
        const moved = await transferEventLeftover(turnFromEventId, dest, `Virada: ${eventName(turnFromEventId)}`)
        const units = moved.reduce((s, r) => s + Number(r.quantity), 0)
        setTurnResult(`Virada feita: ${moved.length} produto(s), ${units} un transferidas.`)
      } else {
        // Contagem física DIFERENTE do sistema, em dois tempos:
        //  1) a diferença vira Ajuste no almoxarifado do evento (com os dois
        //     números na nota) — SEM event_id: o banco recusa ajuste ligado a
        //     evento, e era isso que fazia a virada conferida falhar sempre;
        //  2) com o saldo já igual ao contado, a MESMA RPC atômica do caminho
        //     rápido leva a sobra inteira de uma vez.
        // Se um ajuste falhar, nada foi transferido ainda — é só tentar de novo.
        // Saldo da tela velho (repetição sem recarregar, alguém lançou junto)
        // faria a diferença entrar em dobro: aí para antes de gravar.
        const agora = await getBalancesNow([...new Set(items.map((b) => b.stock_location_id))])
        if (items.some((b) => (agora.get(turnKey(b)) ?? 0) !== b.balance)) {
          throw new Error('O saldo desta festa mudou depois que a tela carregou. Nada foi gravado agora. Confira os números de novo e confirme.')
        }
        let ajustes = 0
        for (const b of items) {
          const conferido = countedOf(b)
          const diff = Math.round((b.balance - conferido) * 100) / 100
          if (diff === 0) continue
          await createStockMovement({
            product_id: b.product_id,
            stock_location_id: b.stock_location_id,
            event_id: null,
            movement_type: diff > 0 ? 'Ajuste (saída)' : 'Ajuste (entrada)',
            quantity: Math.abs(diff),
            notes: `Conferência da sobra na virada (${eventName(turnFromEventId)}) — sistema ${b.balance}, contado ${conferido}`,
            created_by: userId
          })
          ajustes++
        }
        const dest = turnDest.startsWith('event:')
          ? { toEventId: turnDest.slice(6) }
          : { toLocationId: turnDest.slice(4) }
        const moved = await transferEventLeftover(turnFromEventId, dest, `Virada: ${eventName(turnFromEventId)} (sobra conferida)`)
        const unidades = moved.reduce((s, r) => s + Number(r.quantity), 0)
        setTurnResult(`Virada feita: ${moved.length} produto(s), ${unidades} un transferidas · ${ajustes} ajuste(s) de conferência registrados no histórico.`)
      }
      setTurnFromEventId(''); setTurnDest(''); setTurnCounts({})
    } catch (err) {
      // O erro do banco não é um Error, mas traz a mensagem que explica o motivo.
      const motivo = (err as { message?: string } | null)?.message
      setTurnResult(`A virada não terminou${motivo ? `: ${motivo}` : ''}. Confira os números e tente de novo.`)
    }
    // Recarrega mesmo no erro: se algum ajuste entrou, a tela precisa mostrar o
    // saldo de agora pra próxima tentativa partir do número certo. O botão só
    // volta depois disso.
    try { await load(true) } catch {
      setTurnResult((r) => `${r ?? ''} Não consegui atualizar os números da tela, abra o Estoque de novo antes de continuar.`)
    }
    setTurnSaving(false)
    setTurnArmed(false)
  }

  const movementTypeOptions = useMemo(
    () => Array.from(new Set(movements.map((m) => m.movement_type))).sort(),
    [movements]
  )

  // originId -> perna espelhada. É o que permite mostrar o par (Saída+Entrada
  // de uma transferência, ou Envio/Devolução de evento) como UMA linha "A → B"
  // em vez de duas linhas soltas que ninguém liga uma na outra.
  const mirrorByOrigin = useMemo(() => {
    const map = new Map<string, StockMovement>()
    for (const m of movements) if (m.mirror_of) map.set(m.mirror_of, m)
    return map
  }, [movements])

  const filteredMovements = useMemo(() => {
    const base = movements.filter((m) => {
      if (movementFilterProduct && m.product_id !== movementFilterProduct) return false
      if (movementFilterLocation && m.stock_location_id !== movementFilterLocation) return false
      if (movementFilterType && m.movement_type !== movementFilterType) return false
      const day = m.created_at.slice(0, 10)
      if (movementFilterFrom && day < movementFilterFrom) return false
      if (movementFilterTo && day > movementFilterTo) return false
      return true
    })
    // Espelho some quando a original também está na lista (viram uma linha).
    // Se o filtro deixou SÓ o espelho (ex: filtrando pelo estoque de destino),
    // ele fica — senão a transferência sumiria da busca.
    const ids = new Set(base.map((m) => m.id))
    return base.filter((m) => !(m.mirror_of && ids.has(m.mirror_of)))
  }, [movements, movementFilterProduct, movementFilterLocation, movementFilterType, movementFilterFrom, movementFilterTo])

  useEffect(() => {
    setMovementPage(1)
  }, [movementFilterProduct, movementFilterLocation, movementFilterType, movementFilterFrom, movementFilterTo])

  const movementTotalPages = Math.max(1, Math.ceil(filteredMovements.length / MOVEMENTS_PAGE_SIZE))
  const movementPageSafe = Math.min(movementPage, movementTotalPages)
  const movementPageStart = (movementPageSafe - 1) * MOVEMENTS_PAGE_SIZE
  const movementPageItems = filteredMovements.slice(movementPageStart, movementPageStart + MOVEMENTS_PAGE_SIZE)
  const movementFiltersActive = !!(movementFilterProduct || movementFilterLocation || movementFilterType || movementFilterFrom || movementFilterTo)

  function clearMovementFilters() {
    setMovementFilterProduct(''); setMovementFilterLocation(''); setMovementFilterType('')
    setMovementFilterFrom(''); setMovementFilterTo('')
  }

  const [editCost, setEditCost] = useState('')

  function startEdit(m: StockMovement) {
    setEditingId(m.id)
    setEditQuantity(m.quantity)
    setEditCost(m.unit_cost != null ? String(m.unit_cost) : '')
  }

  // Compra edita quantidade E preço; a despesa Pendente vinculada acompanha.
  async function saveEdit(m: StockMovement) {
    if (m.movement_type === 'Compra') {
      const cost = editCost.trim() ? Number(editCost.replace(',', '.')) || null : null
      const sync = await updateCompraMovement(m.id, { quantity: editQuantity, unit_cost: cost })
      if (sync === 'locked') {
        alert('A despesa vinculada a esta compra já saiu de Pendente — ajuste o valor no Financeiro manualmente.')
      }
    } else {
      await updateStockMovement(m.id, { quantity: editQuantity })
    }
    setEditingId(null)
    load()
  }

  async function toggleStatus(m: StockMovement) {
    await updateStockMovement(m.id, { status: m.status === 'Cancelado' ? 'Ativo' : 'Cancelado' })
    load()
  }

  function canEditMovement(m: StockMovement) {
    return canEditStock(accessRole) || (canEditOwnStock(accessRole) && m.created_by === userId)
  }




  function startEditLocation(l: StockLocation) {
    setEditingLocationId(l.id); setEditLocationName(l.name); setCatalogError(null)
  }

  async function saveLocationEdit(id: string) {
    if (!editLocationName.trim()) return
    await updateStockLocation(id, { name: editLocationName.trim() })
    setEditingLocationId(null)
    load()
  }

  async function removeLocation(id: string) {
    setCatalogError(null)
    try {
      await deleteStockLocation(id)
      load()
    } catch (err) {
      setCatalogError(err instanceof Error ? err.message : 'Erro ao excluir estoque.')
    }
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl md:text-3xl font-extrabold">Estoque da colmeia</h1>
          <p className="text-beetz-dark/60 mt-1">Sai da central pro evento, e a sobra volta pra central.</p>
        </div>
        <button
          onClick={() => { setTab('movimentacoes'); setShowMovementForm(true) }}
          className="flex items-center gap-2 honey-gradient text-beetz-dark font-bold px-4 py-2.5 rounded-xl hover:brightness-105 transition"
        >
          <Plus size={18} /> Nova movimentação
        </button>
      </div>

      {/* No celular as abas viram UMA faixa que desliza de lado (seis botões
          quebrando em três linhas empurravam o conteúdo pra fora da tela);
          do tablet pra cima quebram linha normalmente. */}
      <div className="flex gap-2 border-b border-beetz-dark/10 pb-3 overflow-x-auto -mx-4 px-4 md:mx-0 md:px-0 md:flex-wrap md:overflow-visible">
        {STOCK_TABS.filter((t) => !t.managerOnly || canManageCatalog).map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`shrink-0 whitespace-nowrap flex items-center gap-1.5 text-sm font-semibold px-3.5 py-2.5 md:py-2 rounded-xl transition-colors ${
              tab === key ? 'bg-beetz-dark text-white' : 'bg-beetz-gray text-beetz-dark/70 hover:bg-beetz-dark/10'
            }`}
          >
            <Icon size={15} /> {label}
            {key === 'transferencias' && pendingTransfers > 0 && (
              <span className="bg-red-500 text-white text-[10px] font-bold min-w-[18px] h-[18px] px-1 rounded-full flex items-center justify-center">{pendingTransfers}</span>
            )}
          </button>
        ))}
      </div>
      <p className="text-sm text-beetz-dark/55 -mt-4">{STOCK_TABS.find((t) => t.key === tab)?.hint}</p>

      {timelineProduct && (
        <ProductTimeline
          product={timelineProduct} movements={movements} locations={locations}
          events={events} profiles={profiles} onClose={() => setTimelineProduct(null)}
        />
      )}

      {/* Fora do "Carregando": recarregar a página ou trocar de aba não pode apagar a lista. */}
      <EventLoadPlanner hidden={tab !== 'transferencias'} atualizar={balances} onSaved={load} />

      {loading ? (
        <p className="text-beetz-dark/50">Carregando...</p>
      ) : (
        <>
          {tab === 'resumo' && (<>
          {/* RESUMO em três perguntas, nesta ordem: quanto dinheiro tem e onde
              está → o que precisa de mim agora → o que tem na central. Tudo
              que era contagem solta (nº de produtos, nº de locais, movimentos
              do dia) saiu: não ajudava a decidir nada. */}
          <section className="bg-beetz-dark text-white rounded-2xl p-5 shadow-soft">
            <p className="text-xs font-bold uppercase tracking-wide text-white/50">Na central agora</p>
            <p className="text-3xl md:text-4xl font-extrabold mt-1">{brl(resumoNumeros.centralValor)}</p>
            <p className="text-sm text-white/60 mt-1">
              {resumoNumeros.centralItens} produto{resumoNumeros.centralItens === 1 ? '' : 's'} com saldo
              {produtosSemCusto.length > 0 && ' · só entra no valor o que tem custo cadastrado'}
            </p>
            <div className="grid grid-cols-2 gap-3 mt-4">
              <button onClick={() => setTab('transferencias')} className="bg-white/10 rounded-xl px-3.5 py-3 text-left active:scale-[0.98] transition">
                <p className="text-lg font-extrabold leading-none">{brl(resumoNumeros.eventosValor)}</p>
                <p className="text-xs text-white/60 mt-1.5">
                  {resumoNumeros.eventosComSaldo === 0 ? 'Nada parado em evento' : `Em ${resumoNumeros.eventosComSaldo} evento${resumoNumeros.eventosComSaldo > 1 ? 's' : ''} →`}
                </p>
              </button>
              <button onClick={() => setTab('movimentacoes')} className="bg-white/10 rounded-xl px-3.5 py-3 text-left active:scale-[0.98] transition">
                <p className="text-lg font-extrabold leading-none">{brl(perdasMes.total)}</p>
                <p className="text-xs text-white/60 mt-1.5">Perdas e consumo do mês →</p>
              </button>
            </div>
          </section>

          <PartyClosingList
            parties={pendingParties} canManage={canManageCatalog}
            onTurnover={(eventId) => { pickTurnEvent(eventId, true); goTo('transferencias', 'virada') }}
            onFixNegatives={(locationId) => { setInventoryLocationId(locationId); goTo('inventario') }}
          />

          {/* O que pede ação. Cada linha leva pra onde se resolve; sem
              pendência, uma linha só dizendo que está tudo certo. */}
          {(resumoPendencias.length > 0 || pendingParties.length === 0) && (
          <section>
            <h2 className="text-lg font-bold mb-3">Precisa de atenção</h2>
            {resumoPendencias.length === 0 ? (
              <p className="bg-green-50 border border-green-100 text-green-800 text-sm font-semibold rounded-2xl px-4 py-3.5">
                ✅ Tudo em ordem: nada negativo, nenhuma festa pra fechar e nenhum pedido esperando.
              </p>
            ) : (
              <div className="space-y-2">
                {resumoPendencias.map((p) => (
                  <button
                    key={p.texto}
                    onClick={() => setTab(p.aba)}
                    className={`w-full flex items-center gap-3 text-left rounded-2xl px-4 py-3.5 border active:scale-[0.99] transition ${
                      p.grave ? 'bg-red-50 border-red-100 text-red-800' : 'bg-amber-50 border-amber-200 text-amber-900'
                    }`}
                  >
                    <span className="text-xl font-extrabold min-w-[2ch] text-center">{p.n}</span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm font-bold leading-tight">{p.texto}</span>
                      <span className="block text-xs opacity-75 mt-0.5">{p.comoResolver}</span>
                    </span>
                    <ChevronRight size={18} className="shrink-0 opacity-60" />
                  </button>
                ))}
              </div>
            )}
          </section>
          )}

          {/* Só no celular: botões grandes pro polegar, na ordem da operação.
              No computador as abas do topo já fazem esse papel. */}
          <section className="md:hidden">
            <h2 className="text-lg font-bold mb-3">O que você quer fazer?</h2>
            <div className="grid grid-cols-2 gap-3">
              <button
                onClick={() => { setTab('movimentacoes'); setShowMovementForm(true) }}
                className="honey-gradient text-beetz-dark rounded-2xl p-4 shadow-soft flex flex-col items-start gap-2.5 min-h-[96px] active:scale-[0.98] transition"
              >
                <span className="bg-beetz-dark/10 rounded-xl p-2"><Plus size={20} /></span>
                <span className="font-bold text-sm text-left leading-tight">Lançar entrada ou saída</span>
              </button>
              {STOCK_TABS.filter((t) => t.key !== 'resumo' && (!t.managerOnly || canManageCatalog)).map(({ key, label, icon: Icon }) => (
                <button
                  key={key}
                  onClick={() => { setTab(key); window.scrollTo({ top: 0 }) }}
                  className="bg-white border border-beetz-dark/5 rounded-2xl p-4 shadow-soft flex flex-col items-start gap-2.5 min-h-[96px] active:scale-[0.98] transition"
                >
                  <span className="relative bg-beetz-yellow/25 rounded-xl p-2">
                    <Icon size={20} />
                    {key === 'transferencias' && pendingTransfers > 0 && (
                      <span className="absolute -top-1.5 -right-1.5 bg-red-500 text-white text-[10px] font-bold min-w-[18px] h-[18px] px-1 rounded-full flex items-center justify-center">{pendingTransfers}</span>
                    )}
                  </span>
                  <span className="font-bold text-sm text-left leading-tight">{label}</span>
                </button>
              ))}
            </div>
          </section>

          {/* O que tem em cada lugar. Central (e estoques fixos) abertos, com
              busca; estoque de evento recolhido numa linha. */}
          <section>
            <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
              <h2 className="text-lg font-bold">O que tem em cada estoque</h2>
              <input
                type="search" inputMode="search" placeholder="Buscar produto…"
                value={resumoBusca} onChange={(e) => setResumoBusca(e.target.value)}
                className="w-full sm:w-64 border border-beetz-dark/15 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-beetz-yellow"
              />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
              {balancesByLocation
                .map(({ location, items }) => ({
                  location,
                  items: items.filter((i) => !resumoBusca.trim() || i.product_name.toLowerCase().includes(resumoBusca.trim().toLowerCase()))
                }))
                .filter(({ items }) => items.length > 0)
                .sort((a, b) =>
                  (Number(b.location.is_central ?? false) - Number(a.location.is_central ?? false)) ||
                  (Number(!!a.location.event_id) - Number(!!b.location.event_id)) ||
                  b.items.length - a.items.length)
                .map(({ location, items }) => {
                  const negativos = items.filter((i) => i.balance < 0).length
                  const deEvento = !!location.event_id
                  const valor = valorPorLocal.find((v) => v.loc.id === location.id)?.valor ?? 0
                  const lista = (
                    <ul className={`mt-3 ${deEvento ? 'space-y-2' : 'md:columns-3 gap-x-8 [&>li]:mb-2 [&>li]:break-inside-avoid'}`}>
                      {items
                        .slice()
                        .sort((a, b) => a.product_name.localeCompare(b.product_name, 'pt-BR'))
                        .map((item) => (
                          <li key={item.product_id} className="flex justify-between gap-3 text-sm">
                            <span className="text-beetz-dark/70">{item.product_name}</span>
                            <span className={`font-semibold whitespace-nowrap ${item.balance < 0 || item.balance <= effectiveThreshold(item.product_id) ? 'text-red-600' : ''}`}>{item.balance} {unitLabel(item.product_unit)}</span>
                          </li>
                        ))}
                    </ul>
                  )
                  if (deEvento) {
                    return (
                      <details key={location.id} open={!!resumoBusca.trim()} className="bg-white rounded-2xl p-4 shadow-soft border border-beetz-dark/5">
                        <summary className="cursor-pointer select-none flex items-center justify-between gap-3">
                          <span className="min-w-0">
                            <span className="block font-bold truncate">🎪 {location.name}</span>
                            <span className="block text-[11px] text-beetz-dark/50 mt-0.5">
                              {items.length} produto{items.length > 1 ? 's' : ''}
                              {negativos > 0 && <span className="text-red-600 font-semibold"> · {negativos} negativo{negativos > 1 ? 's' : ''}</span>}
                            </span>
                          </span>
                          <span className="text-sm font-extrabold shrink-0">{brl(valor)}</span>
                        </summary>
                        {lista}
                      </details>
                    )
                  }
                  return (
                    <div key={location.id} className="md:col-span-3 bg-white rounded-2xl p-5 shadow-soft border border-beetz-dark/5">
                      <div className="flex items-center justify-between gap-3">
                        <h3 className="font-bold">
                          {location.is_central ? '🏠 ' : ''}{location.name}
                          {location.is_central && <span className="text-[10px] font-bold text-beetz-dark/40 ml-1.5 uppercase tracking-wide">central</span>}
                        </h3>
                        <span className="text-sm font-extrabold shrink-0">{brl(valor)}</span>
                      </div>
                      {lista}
                    </div>
                  )
                })}
              {balancesByLocation.every(({ items }) => items.length === 0) && (
                <p className="text-sm text-beetz-dark/40">Nenhum estoque com saldo no momento.</p>
              )}
            </div>
            <p className="text-xs text-beetz-dark/45 mt-3">
              Estoque zerado não aparece. <span className="text-red-600 font-semibold">Vermelho</span> = negativo ou abaixo do alerta do produto.
            </p>
          </section>
          </>)}

          {tab === 'reservas' && (
            <ReservationsSection
              products={products} locations={locations} events={events} availability={availability}
              userId={userId} canManage={canManageCatalog} onChanged={load}
            />
          )}

          {tab === 'inventario' && canManageCatalog && (
            <InventoryCount
              products={products} locations={locations} balances={balances}
              userId={userId} onDone={() => load(true)}
              initialLocationId={inventoryLocationId} pendingParties={pendingParties}
              onGoToParties={() => goTo('resumo', 'festas-pra-fechar')} lastCentralCountAt={lastCentralCountAt}
            />
          )}

          {/* lg (não md): em tablet, duas colunas ficavam apertadas a ponto
              de formulário vazar de um card pro outro. Melhor empilhar. */}
          {tab === 'cadastros' && (
          <section className="grid lg:grid-cols-2 gap-6">
            <ProductCatalog
              locations={locations}
              products={products} balances={balances} avgCosts={avgCosts}
              defaultThreshold={LOW_STOCK_THRESHOLD} canManage={canManageCatalog}
              onChanged={load} onOpenTimeline={setTimelineProduct}
            />

            <div className="bg-white rounded-2xl p-5 shadow-soft border border-beetz-dark/5">
              <h2 className="font-bold mb-3">Estoques / Almoxarifados</h2>
              {/* O erro de exclusão (ex: estoque com movimentações) era gravado
                  no estado e nunca renderizado — falhava em silêncio. */}
              {catalogError && (
                <p className="text-xs text-red-700 bg-red-50 border border-red-100 rounded-lg px-3 py-2 mb-3">{catalogError}</p>
              )}
              {canManageCatalog && (
                <form onSubmit={handleAddLocation} className="flex gap-2 mb-4">
                  <input className={`${inputClass} min-w-0`} placeholder="Nome do estoque" value={newLocationName} onChange={(e) => setNewLocationName(e.target.value)} />
                  <button className="bg-beetz-dark text-white text-sm font-semibold px-4 rounded-xl shrink-0 hover:bg-black transition-colors">
                    <Plus size={16} />
                  </button>
                </form>
              )}
              <div className="space-y-1.5">
                {/* Só almoxarifados: local de evento nasce e morre com o evento
                    (e o nome acompanha o evento sozinho) — lápis e lixeira aqui
                    seriam convite pra quebrar isso sem querer. */}
                {locations.filter((l) => !l.event_id).map((l) => (
                  <div key={l.id} className="flex items-center gap-2">
                    {editingLocationId === l.id ? (
                      <>
                        <input className="flex-1 border border-beetz-dark/15 rounded-lg px-2 py-1 text-xs" value={editLocationName} onChange={(e) => setEditLocationName(e.target.value)} />
                        <button onClick={() => saveLocationEdit(l.id)} className="text-green-600 p-1 rounded hover:bg-green-50"><Check size={14} /></button>
                        <button onClick={() => setEditingLocationId(null)} className="text-beetz-dark/40 p-1 rounded hover:bg-beetz-gray"><X size={14} /></button>
                      </>
                    ) : (
                      <>
                        <span className="text-xs font-medium bg-beetz-gray px-3 py-1.5 rounded-full flex-1">{l.name}</span>
                        {canManageCatalog && (
                          <>
                            <button onClick={() => startEditLocation(l)} className="text-beetz-dark/40 hover:text-beetz-dark p-1 rounded hover:bg-beetz-gray"><Pencil size={13} /></button>
                            <button onClick={() => removeLocation(l.id)} className="text-beetz-dark/40 hover:text-red-600 p-1 rounded hover:bg-beetz-gray"><Trash2 size={13} /></button>
                          </>
                        )}
                      </>
                    )}
                  </div>
                ))}
                {locations.length === 0 && <p className="text-sm text-beetz-dark/40">Nenhum estoque cadastrado.</p>}
              </div>

              {/* Estoques que pertencem a eventos: visíveis (era impossível
                  enxergar o da Vaquejada), mas sem lápis/lixeira — nascem e
                  morrem com o evento. O saldo detalhado está no filtro do
                  catálogo ao lado e na aba Estoque do próprio evento. */}
              {locations.some((l) => l.event_id) && (
                <div className="mt-4 pt-4 border-t border-beetz-dark/5">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-beetz-dark/35 mb-2">Estoques de eventos</p>
                  <div className="space-y-1.5">
                    {locations.filter((l) => l.event_id).map((l) => {
                      const units = balances.filter((b) => b.stock_location_id === l.id).reduce((s2, b) => s2 + b.balance, 0)
                      return (
                        <Link
                          key={l.id}
                          to={`/eventos/${l.event_id}`}
                          className="flex items-center gap-2 text-xs font-medium bg-beetz-yellow/15 hover:bg-beetz-yellow/30 px-3 py-2 rounded-full transition-colors"
                        >
                          <span className="flex-1 min-w-0 truncate">🎪 {l.name}</span>
                          <span className="text-beetz-dark/50 shrink-0">{units} un · abrir evento →</span>
                        </Link>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* Todo evento é um estoque temporário — evento novo já nasce com
                  o seu (trigger no banco). Se algum antigo ficou sem, um clique
                  resolve: o almoxarifado nasce com o nome do evento e passa a
                  receber envios, compras de porta e a virada da festa anterior. */}
              {canManageCatalog && eventsWithoutStock.length > 0 && (
                <div className="mt-4 pt-4 border-t border-beetz-dark/5">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-beetz-dark/35 mb-2">Eventos sem estoque</p>
                  <div className="space-y-1.5">
                    {eventsWithoutStock.map((e) => (
                      <div key={e.id} className="flex items-center gap-2 text-xs font-medium bg-beetz-gray px-3 py-1.5 rounded-full">
                        <span className="flex-1 min-w-0 truncate">{e.name}</span>
                        <button
                          onClick={() => handleCreateEventStock(e.id)}
                          disabled={creatingStockForEvent === e.id}
                          className="bg-beetz-dark text-white font-semibold px-3 py-1 rounded-full shrink-0 hover:bg-black transition-colors disabled:opacity-60"
                        >
                          {creatingStockForEvent === e.id ? 'Criando...' : '+ Criar estoque'}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </section>
          )}

          {tab === 'movimentacoes' && (<>
          {showMovementForm && <StockMovementForm onSaved={() => { setShowMovementForm(false); load() }} />}
          {showBulkEntry && (
            <BulkStockEntry
              products={products} locations={locations} userId={userId}
              onDone={load}
            />
          )}

          <section>
            <div className="flex items-center justify-between flex-wrap gap-2 mb-4">
              <h2 className="text-lg font-bold">Movimentações recentes</h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowBulkEntry((v) => !v)}
                  className={`flex items-center gap-1.5 text-sm font-semibold px-3 py-2 rounded-xl border transition-colors ${
                    showBulkEntry ? 'bg-beetz-dark text-white border-beetz-dark' : 'border-beetz-dark/15 text-beetz-dark/70 hover:bg-beetz-gray'
                  }`}
                >
                  <ListChecks size={15} /> Carga em lote
                </button>
                <button
                  type="button"
                  onClick={() => setShowMovementFilters((v) => !v)}
                  className={`flex items-center gap-1.5 text-sm font-semibold px-3 py-2 rounded-xl border transition-colors ${
                    showMovementFilters || movementFiltersActive
                      ? 'bg-beetz-dark text-white border-beetz-dark' : 'border-beetz-dark/15 text-beetz-dark/70 hover:bg-beetz-gray'
                  }`}
                >
                  <Filter size={15} /> Filtros
                </button>
                {movementFiltersActive && (
                  <button
                    type="button" onClick={clearMovementFilters}
                    className="flex items-center justify-center px-3 py-2 rounded-xl border border-beetz-dark/15 text-beetz-dark/50 hover:text-red-600 hover:border-red-200 hover:bg-red-50 transition-colors"
                  >
                    <X size={15} />
                  </button>
                )}
              </div>
            </div>

            {showMovementFilters && (
              <div className="bg-white rounded-2xl p-4 shadow-soft border border-beetz-dark/5 grid grid-cols-2 md:grid-cols-5 gap-3 mb-4">
                <select value={movementFilterProduct} onChange={(e) => setMovementFilterProduct(e.target.value)} className="rounded-xl border border-beetz-dark/15 text-sm px-3 py-2">
                  <option value="">Todos os produtos</option>
                  {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                <select value={movementFilterLocation} onChange={(e) => setMovementFilterLocation(e.target.value)} className="rounded-xl border border-beetz-dark/15 text-sm px-3 py-2">
                  <option value="">Todos os estoques</option>
                  {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>
                <select value={movementFilterType} onChange={(e) => setMovementFilterType(e.target.value)} className="rounded-xl border border-beetz-dark/15 text-sm px-3 py-2">
                  <option value="">Todos os tipos</option>
                  {movementTypeOptions.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
                <input
                  type="date" value={movementFilterFrom} onChange={(e) => setMovementFilterFrom(e.target.value)}
                  className="rounded-xl border border-beetz-dark/15 text-sm px-3 py-2"
                />
                <input
                  type="date" value={movementFilterTo} onChange={(e) => setMovementFilterTo(e.target.value)}
                  className="rounded-xl border border-beetz-dark/15 text-sm px-3 py-2"
                />
              </div>
            )}

            <p className="text-sm text-beetz-dark/50 mb-2">
              Mostrando {filteredMovements.length === 0 ? 0 : movementPageStart + 1}–{Math.min(movementPageStart + MOVEMENTS_PAGE_SIZE, filteredMovements.length)} de {filteredMovements.length}
            </p>

            <div className="bg-white rounded-2xl shadow-soft border border-beetz-dark/5 divide-y divide-beetz-dark/5">
              {movementPageItems.map((m) => {
                // Par espelhado: a linha vira "origem → destino". A direção
                // depende do tipo da original — Devolução do Evento é ENTRADA
                // no almoxarifado, então o fluxo veio do espelho pra cá.
                const mirror = mirrorByOrigin.get(m.id)
                const flow = mirror
                  ? (isPositiveMovementType(m.movement_type)
                      ? `${locationName(mirror.stock_location_id)} → ${locationName(m.stock_location_id)}`
                      : `${locationName(m.stock_location_id)} → ${locationName(mirror.stock_location_id)}`)
                  : null
                return (
                <div key={m.id} className={m.status === 'Cancelado' ? 'opacity-50' : ''}>
                  <div
                    className="flex items-center gap-3 p-4 cursor-pointer hover:bg-beetz-gray/40 transition-colors"
                    onClick={() => setExpandedId((cur) => (cur === m.id ? null : m.id))}
                  >
                    {mirror ? (
                      <span className="flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-full bg-sky-100 text-sky-700 shrink-0">
                        <ArrowLeftRight size={11} /> {m.movement_type === 'Saída' ? 'Transferência' : m.movement_type}
                      </span>
                    ) : (
                      <span className={`text-xs font-semibold px-2.5 py-1 rounded-full shrink-0 ${isPositiveMovementType(m.movement_type) ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                        {m.movement_type}
                      </span>
                    )}
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold truncate">{productName(m.product_id)}</p>
                      <p className="text-xs text-beetz-dark/50 truncate">
                        {flow ?? locationName(m.stock_location_id)}
                        {' · '}{formatDateTime(m.created_at)}
                        {' · '}{creatorName(m.created_by)}
                        {m.event_id && (
                          <>
                            {' · '}
                            <Link
                              to={`/eventos/${m.event_id}`} onClick={(e) => e.stopPropagation()}
                              className="underline decoration-beetz-dark/20 hover:text-beetz-dark"
                            >
                              🎪 {eventName(m.event_id)}
                            </Link>
                          </>
                        )}
                        {m.status === 'Cancelado' ? ' · Cancelado' : ''}
                      </p>
                    </div>
                    {editingId === m.id ? (
                      <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="number" min={0} value={editQuantity} onChange={(e) => setEditQuantity(Number(e.target.value))}
                          className="w-20 border border-beetz-dark/15 rounded-lg px-2 py-1 text-sm"
                          title="Quantidade"
                        />
                        {m.movement_type === 'Compra' && (
                          <input
                            type="text" inputMode="decimal" placeholder="R$/un"
                            value={editCost} onChange={(e) => setEditCost(e.target.value)}
                            className="w-20 border border-beetz-dark/15 rounded-lg px-2 py-1 text-sm"
                            title="Preço unitário (R$) — a despesa Pendente vinculada acompanha"
                          />
                        )}
                        <button onClick={() => saveEdit(m)} className="text-green-600 p-1.5 rounded-lg hover:bg-green-50"><Check size={14} /></button>
                      </div>
                    ) : (
                      <div className="text-right shrink-0">
                        <span className="font-bold text-sm">{m.quantity}</span>
                        {m.unit_cost != null && (
                          <p className="text-[10px] text-beetz-dark/40 leading-tight">{brl(m.unit_cost)}/un</p>
                        )}
                      </div>
                    )}
                    {/* Espelho não se edita nem cancela direto — a original
                        manda e o banco recusa. Botão que só dá erro é armadilha. */}
                    {!m.mirror_of && canEditMovement(m) && editingId !== m.id && (
                      <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                        <button onClick={() => startEdit(m)} className="text-beetz-dark/40 hover:text-beetz-dark p-1.5 rounded-lg hover:bg-beetz-gray">
                          <Pencil size={14} />
                        </button>
                        <button
                          onClick={() => toggleStatus(m)}
                          className="text-beetz-dark/40 hover:text-beetz-dark p-1.5 rounded-lg hover:bg-beetz-gray"
                          title={m.status === 'Cancelado' ? 'Reativar' : 'Cancelar'}
                        >
                          {m.status === 'Cancelado' ? <RotateCcw size={14} /> : <Ban size={14} />}
                        </button>
                      </div>
                    )}
                    {expandedId === m.id ? <ChevronUp size={16} className="text-beetz-dark/30" /> : <ChevronDown size={16} className="text-beetz-dark/30" />}
                  </div>
                  {expandedId === m.id && (
                    <div className="px-4 pb-4 -mt-1 text-xs text-beetz-dark/60 space-y-1 bg-beetz-gray/30">
                      <p><span className="font-semibold">Registrado por:</span> {creatorName(m.created_by)}</p>
                      <p><span className="font-semibold">Data:</span> {formatDateTime(m.created_at)}</p>
                      {m.unit_cost != null && (
                        <p><span className="font-semibold">Custo:</span> {brl(m.unit_cost)}/un · total {brl(m.unit_cost * m.quantity)}</p>
                      )}
                      {mirror && (
                        <p>
                          <span className="font-semibold">Par ligado:</span> {mirror.movement_type} em {locationName(mirror.stock_location_id)} — editar ou cancelar aqui ajusta lá sozinho.
                        </p>
                      )}
                      {m.mirror_of && (
                        <p>
                          <span className="font-semibold">Espelho:</span> esta linha é a outra perna de uma transferência — quem manda é a original.
                        </p>
                      )}
                      {m.notes && <p><span className="font-semibold">Observações:</span> {m.notes}</p>}
                    </div>
                  )}
                </div>
              )})}
              {filteredMovements.length === 0 && (
                <p className="text-sm text-beetz-dark/50 p-4">
                  {movements.length === 0 ? 'Nenhuma movimentação ainda.' : 'Nenhuma movimentação encontrada com esses filtros.'}
                </p>
              )}
            </div>

            {movementTotalPages > 1 && (
              <div className="flex items-center justify-center gap-1.5 pt-4">
                <button
                  onClick={() => setMovementPage((p) => Math.max(1, p - 1))}
                  disabled={movementPageSafe === 1}
                  className="p-2 rounded-xl border border-beetz-dark/15 text-beetz-dark/60 hover:bg-beetz-gray disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
                >
                  <ChevronLeft size={16} />
                </button>
                {getPageNumbers(movementPageSafe, movementTotalPages).map((p, i) =>
                  p === 'ellipsis' ? (
                    <span key={`e-${i}`} className="px-2 text-beetz-dark/30 text-sm">…</span>
                  ) : (
                    <button
                      key={p}
                      onClick={() => setMovementPage(p)}
                      className={`min-w-[2.25rem] h-9 px-2 rounded-xl text-sm font-semibold transition-colors ${
                        p === movementPageSafe ? 'bg-beetz-dark text-white' : 'text-beetz-dark/60 hover:bg-beetz-gray'
                      }`}
                    >
                      {p}
                    </button>
                  )
                )}
                <button
                  onClick={() => setMovementPage((p) => Math.min(movementTotalPages, p + 1))}
                  disabled={movementPageSafe === movementTotalPages}
                  className="p-2 rounded-xl border border-beetz-dark/15 text-beetz-dark/60 hover:bg-beetz-gray disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            )}
          </section>
          </>)}

          {tab === 'transferencias' && (
          <section>
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="text-lg font-bold flex items-center gap-2"><ArrowLeftRight size={18} /> Transferências entre estoques</h2>
                <p className="text-sm text-beetz-dark/50 mt-0.5">Mudança de produto entre almoxarifados e eventos — inclusive de uma festa direto pra outra, sem passar pelo depósito.</p>
              </div>
              <button
                onClick={() => setShowTransferForm((v) => !v)}
                className="flex items-center gap-1.5 text-sm font-semibold bg-beetz-dark text-white px-3 py-2 rounded-xl hover:bg-black transition-colors shrink-0"
              >
                <Plus size={16} /> Nova solicitação
              </button>
            </div>

            {/* Virada de evento: o caminho de 1 botão pro "acabou a festa,
                amanhã tem outra" — toda a sobra vai junto, em pares ligados. */}
            {canManageCatalog && (eventLeftovers.size > 0 || turnResult) && (
              <div id="virada" className="bg-beetz-dark text-white rounded-2xl p-4 mb-4 scroll-mt-16">
                <p className="text-xs font-bold uppercase tracking-wide text-beetz-yellow mb-1">Virada de evento · conferência da sobra</p>
                <p className="text-xs text-white/50 mb-3">
                  Os números <span className="font-semibold text-white/80">já vêm prontos do sistema</span> (o que entrou
                  − o que o PDV vendeu − perdas). Se a contagem física bateu, é só confirmar: tudo vai pro destino de uma
                  vez. Se algum número veio diferente na contagem, corrija NO CAMPO do produto — a diferença vira um
                  Ajuste no histórico e o destino recebe exatamente o que foi contado.
                </p>
                <div className="grid sm:grid-cols-2 gap-3">
                  <select
                    value={turnFromEventId}
                    onChange={(e) => pickTurnEvent(e.target.value)}
                    className="rounded-xl border-0 bg-white text-beetz-dark text-sm px-3 py-2 w-full"
                  >
                    <option value="">Evento de origem...</option>
                    {Array.from(eventLeftovers.entries()).map(([evId, items]) => (
                      <option key={evId} value={evId}>
                        🎪 {eventName(evId)} · {items.reduce((s, b) => s + b.balance, 0)} un
                      </option>
                    ))}
                  </select>
                  <select
                    value={turnDest}
                    onChange={(e) => { setTurnDest(e.target.value); setTurnArmed(false); setTurnResult(null) }}
                    className="rounded-xl border-0 bg-white text-beetz-dark text-sm px-3 py-2 w-full"
                  >
                    <option value="">Destino...</option>
                    <optgroup label="Almoxarifados">
                      {locations.filter((l) => !l.event_id).map((l) => (
                        <option key={l.id} value={`loc:${l.id}`}>{l.name}</option>
                      ))}
                    </optgroup>
                    <optgroup label="Eventos (a festa seguinte)">
                      {events.filter((ev) => ev.id !== turnFromEventId).map((ev) => (
                        <option key={ev.id} value={`event:${ev.id}`}>🎪 {ev.name}</option>
                      ))}
                    </optgroup>
                  </select>
                </div>
                {turnStock && turnNeedsOk && (
                  <div className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2.5 mt-3 space-y-1.5">
                    {turnStock.sold === 'nada' && <p>⚠️ Nenhum produto desta festa tem venda lançada. Os números abaixo ainda <b>incluem o que foi vendido</b>.</p>}
                    {turnStock.sold === 'sem-resposta' && <p>⚠️ Não consegui conferir se o vendido deste evento já foi lançado.</p>}
                    {turnStock.notDeducted.length > 0 && (
                      <p>⚠️ O vendido foi digitado, mas não saiu do estoque desta festa: <b>{turnStock.notDeducted.join(', ')}</b>. Os números abaixo podem estar maiores que a sobra de verdade.</p>
                    )}
                    {turnStock.sold !== 'nada' && turnStock.missing.length > 0 && turnStock.sold !== 'sem-resposta' && (
                      <p>⚠️ Sem venda lançada ({turnStock.missing.length}): <b>{turnStock.missing.join(', ')}</b>.</p>
                    )}
                    <p>
                      {turnStock.sold === 'sem-baixa' && turnStock.missing.length === 0 ? 'Digite' : 'Se algum vendeu, lance antes de virar, ou digite'} aqui a contagem física de cada produto.
                    </p>
                    <Link to={`/eventos/${turnFromEventId}?aba=produtos`} className="inline-flex items-center min-h-[40px] text-sm font-bold underline underline-offset-2">
                      {turnStock.missing.length > 0 ? 'Lançar o vendido' : 'Ver o vendido'}
                    </Link>
                    <label className="flex items-center gap-3 min-h-[44px] text-sm font-semibold cursor-pointer">
                      <input
                        type="checkbox" className="w-5 h-5 shrink-0 accent-beetz-dark" checked={turnNoSalesOk}
                        onChange={(e) => { setTurnNoSalesOk(e.target.checked); setTurnArmed(false) }}
                      />
                      {turnStock.sold === 'nada' ? 'Nada foi vendido nesta festa, ou já contei. Pode fazer a virada'
                        : turnStock.sold === 'sem-resposta' || turnStock.notDeducted.length > 0 ? 'Já conferi a sobra, pode fazer a virada'
                        : 'Esses não venderam nada, ou já contei. Pode fazer a virada'}
                    </label>
                  </div>
                )}
                {turnFromEventId && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 mt-3">
                    {(eventLeftovers.get(turnFromEventId) ?? []).map((b) => {
                      const k = `${b.product_id}:${b.stock_location_id}`
                      const digitado = (turnCounts[k] ?? '').trim()
                      const difere = digitado !== '' && countedOf(b) !== b.balance
                      return (
                        <div
                          key={k}
                          className={`flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 ${
                            difere ? 'bg-amber-400/20 ring-1 ring-amber-400/60' : 'bg-white/10'
                          }`}
                        >
                          <span className="text-[11px] font-medium truncate" title={b.product_name}>{b.product_name}</span>
                          <div className="flex items-center gap-1 shrink-0">
                            <input
                              type="text"
                              inputMode="decimal"
                              value={digitado === '' ? String(b.balance) : digitado}
                              onChange={(e) => {
                                setTurnArmed(false)
                                setTurnCounts((prev) => ({ ...prev, [k]: e.target.value }))
                              }}
                              className={`w-16 text-right text-xs font-bold rounded-lg px-1.5 py-1 border-0 ${
                                difere ? 'bg-amber-100 text-amber-900' : 'bg-white text-beetz-dark'
                              }`}
                              title={`Sistema diz ${b.balance} — corrija se a contagem física deu outro número`}
                            />
                            {difere && (
                              <span className="text-[10px] font-bold text-amber-300" title={`Sistema: ${b.balance}`}>
                                ≠{b.balance}
                              </span>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
                {turnFromEventId && (() => {
                  const itens = eventLeftovers.get(turnFromEventId) ?? []
                  const totalConferido = itens.reduce((s, b) => s + countedOf(b), 0)
                  const nAjustes = itens.filter((b) => countedOf(b) !== b.balance).length
                  return (
                    <p className="text-xs text-white/60 mt-2">
                      Vai pro destino: <span className="font-bold text-white">{Math.round(totalConferido * 100) / 100} un</span>
                      {nAjustes > 0 && (
                        <span className="text-amber-300 font-semibold"> · {nAjustes} produto(s) com contagem diferente do sistema — a diferença entra como Ajuste</span>
                      )}
                    </p>
                  )
                })()}
                <div className="flex flex-wrap items-center gap-3 mt-3">
                  <button
                    onClick={handleTurnover}
                    disabled={turnSaving || !turnReady}
                    className={`text-sm font-bold px-4 py-2 rounded-xl transition-colors disabled:opacity-50 ${
                      turnArmed ? 'bg-red-500 text-white hover:bg-red-600' : 'honey-gradient text-beetz-dark'
                    }`}
                  >
                    {turnSaving
                      ? 'Transferindo...'
                      : turnArmed
                        ? 'Confirmar: transferir a sobra conferida'
                        : `Transferir sobra conferida${turnFromEventId ? ` (${(eventLeftovers.get(turnFromEventId) ?? []).length} produtos)` : ''}`}
                  </button>
                  {turnArmed && !turnSaving && (
                    <button onClick={() => setTurnArmed(false)} className="text-xs font-semibold text-white/50 hover:text-white">
                      Deixa pra depois
                    </button>
                  )}
                  {turnResult && <p className="text-xs font-semibold text-beetz-yellow">{turnResult}</p>}
                </div>
              </div>
            )}

            {showTransferForm && (
              <form onSubmit={handleAddTransfer} className="bg-beetz-gray rounded-2xl p-5 space-y-4 mb-4">
                <div>
                  <label className="text-sm font-medium block mb-1">Evento</label>
                  <select required className={inputClass + ' w-full'} value={transferEventId} onChange={(e) => setTransferEventId(e.target.value)}>
                    <option value="">Selecionar...</option>
                    {events.map((ev) => <option key={ev.id} value={ev.id}>{eventLabel(ev)}</option>)}
                  </select>
                </div>
                <div className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <label className="text-sm font-medium block mb-1">Produto</label>
                    <select required className={inputClass + ' w-full'} value={transferProductId} onChange={(e) => setTransferProductId(e.target.value)}>
                      <option value="">Selecionar...</option>
                      {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="text-sm font-medium block mb-1">Quantidade</label>
                    <input type="number" min={0} step="1" className={inputClass + ' w-full'} value={transferQuantity} onChange={(e) => setTransferQuantity(Number(e.target.value))} />
                  </div>
                </div>
                <div className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <label className="text-sm font-medium block mb-1">De (estoque de origem)</label>
                    <select className={inputClass + ' w-full'} value={transferFromId} onChange={(e) => setTransferFromId(e.target.value)}>
                      <option value="">Selecionar...</option>
                      <optgroup label="Almoxarifados">
                        {locations.filter((l) => !l.event_id).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                      </optgroup>
                      {locations.some((l) => l.event_id) && (
                        <optgroup label="Eventos (estoque na festa)">
                          {locations.filter((l) => l.event_id).map((l) => <option key={l.id} value={l.id}>🎪 {l.name}</option>)}
                        </optgroup>
                      )}
                    </select>
                  </div>
                  <div>
                    <label className="text-sm font-medium block mb-1">Para (estoque de destino)</label>
                    <select className={inputClass + ' w-full'} value={transferToId} onChange={(e) => setTransferToId(e.target.value)}>
                      <option value="">Selecionar...</option>
                      <optgroup label="Almoxarifados">
                        {locations.filter((l) => !l.event_id).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                      </optgroup>
                      {locations.some((l) => l.event_id) && (
                        <optgroup label="Eventos (estoque na festa)">
                          {locations.filter((l) => l.event_id).map((l) => <option key={l.id} value={l.id}>🎪 {l.name}</option>)}
                        </optgroup>
                      )}
                    </select>
                  </div>
                </div>
                <div>
                  <label className="text-sm font-medium block mb-1">Solicitado por</label>
                  <input className={inputClass + ' w-full'} placeholder="Nome de quem está pedindo" value={transferRequestedBy} onChange={(e) => setTransferRequestedBy(e.target.value)} />
                </div>
                <div>
                  <label className="text-sm font-medium block mb-1">Observações</label>
                  <input className={inputClass + ' w-full'} value={transferNotes} onChange={(e) => setTransferNotes(e.target.value)} />
                </div>
                <div className="flex justify-end gap-2 pt-1">
                  <button type="button" onClick={() => setShowTransferForm(false)} className="text-sm font-semibold text-beetz-dark/50 px-4 py-2">Cancelar</button>
                  <button type="submit" disabled={savingTransfer || !transferEventId || !transferProductId} className="honey-gradient text-beetz-dark font-bold px-5 py-2 rounded-xl text-sm disabled:opacity-60">
                    {savingTransfer ? 'Salvando...' : 'Enviar solicitação'}
                  </button>
                </div>
              </form>
            )}

            <div className="bg-white rounded-2xl shadow-soft border border-beetz-dark/5 divide-y divide-beetz-dark/5">
              {transfers.map((t) => (
                <div key={t.id} className="flex flex-wrap items-center gap-3 p-4">
                  {canApproveTransfers ? (
                    <select
                      value={t.status}
                      onChange={(e) => handleTransferStatusChange(t, e.target.value as TransferRequestStatus)}
                      className={`text-xs font-semibold px-2.5 py-1 rounded-full border-0 ${transferStatusColors[t.status]}`}
                    >
                      {transferStatuses.map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                  ) : (
                    <span className={`text-xs font-semibold px-2.5 py-1 rounded-full ${transferStatusColors[t.status]}`}>{t.status}</span>
                  )}
                  <div className="flex-1 min-w-[200px]">
                    <p className="font-semibold text-sm">{productName(t.product_id)} · {t.quantity}</p>
                    <p className="text-xs text-beetz-dark/50">
                      {locationNameOrDash(t.from_location_id)} → {locationNameOrDash(t.to_location_id)} · {eventName(t.event_id)}
                      {t.requested_by ? ` · Pedido por: ${t.requested_by}` : ''}
                      {t.notes ? ` · ${t.notes}` : ''}
                    </p>
                  </div>
                  {t.status === 'Aprovado' && canApproveTransfers && (
                    t.returned_quantity != null ? (
                      <span className="text-xs font-semibold text-green-700 bg-green-50 px-2.5 py-1.5 rounded-lg shrink-0">
                        Devolvido: {t.returned_quantity}
                      </span>
                    ) : (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <input
                          type="number" min={0} step="0.01" placeholder="Sobra"
                          className="w-20 border border-beetz-dark/15 rounded-lg px-2 py-1.5 text-xs"
                          value={returnQtyById[t.id] || ''}
                          onChange={(e) => setReturnQtyById((prev) => ({ ...prev, [t.id]: Number(e.target.value) }))}
                        />
                        <button
                          onClick={() => handleRegisterReturn(t)}
                          disabled={savingReturnId === t.id || !(returnQtyById[t.id] > 0)}
                          className="text-xs font-semibold px-2.5 py-1.5 rounded-lg bg-beetz-dark text-white hover:bg-black transition-colors disabled:opacity-50"
                        >
                          {savingReturnId === t.id ? 'Salvando...' : 'Registrar devolução'}
                        </button>
                      </div>
                    )
                  )}
                </div>
              ))}
              {transfers.length === 0 && <p className="text-sm text-beetz-dark/50 p-4">Nenhuma transferência solicitada ainda.</p>}
            </div>
          </section>
          )}
        </>
      )}
    </div>
  )
}
