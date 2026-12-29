import { eventLabel } from '../../lib/eventLabel'
import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Minus, Plus, Search, X } from 'lucide-react'
import { useAuth } from '../../contexts/AuthContext'
import { canAddExpense } from '../../lib/permissions'
import { createExpense, createStockMovement, isPositiveMovementType, listEvents, listProducts, listStockLocations, transferStock } from '../../lib/dataService'
import { converterPrecoFardo, numeroParaCampo, parseNumeroBR, precoLongeDaReferencia } from '../../lib/numeroBR'
import { enviosRepetidos, quandoFoi, saidasNegativas, saldosDoEstoque, type EnvioRepetido, type SaldoPorProduto } from '../../lib/saidaEstoque'
import type { EventItem, MovementType, Product, StockLocation } from '../../lib/types'

const inputClass = 'w-full border border-beetz-dark/15 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-beetz-yellow'
// 'Entrada'/'Saída' genéricos seguem válidos no banco (dados antigos), mas o
// formulário de nova movimentação só oferece os tipos que refletem o fluxo
// real: compra entra, ajuste pode ir pros dois lados, perda sai. "Envio pro
// evento" e "Devolução do evento" não aparecem aqui de propósito — nascem
// automaticamente ao aprovar/devolver uma transferência (aba Transferências).
// Consumo Interno e Quebra entraram na Fase 1 da inteligência de estoque:
// separam "a equipe bebeu/usou" de "quebrou no transporte" — dois números que
// a Perda genérica misturava e que contam histórias diferentes no fechamento.
const movementTypes: MovementType[] = ['Compra', 'Ajuste (entrada)', 'Ajuste (saída)', 'Consumo Interno', 'Quebra', 'Perda']
// 'Transferência' não é um tipo do banco: é o atalho de 1 passo que vira um
// par Saída (origem) + Entrada (destino) espelhado, gravado atomicamente pela
// RPC transfer_stock. Antes, mover entre estoques exigia pedido + aprovação
// (com evento obrigatório) ou dois lançamentos soltos na mão.
type FormType = MovementType | 'Transferência'
const formTypes: FormType[] = [...movementTypes, 'Transferência']

// Motivos prontos do ajuste, pra tocar e seguir. Nenhum pode começar com
// "Inventário físico": nota assim num ajuste dispara o alerta de divergência.
const motivosAjuste: Partial<Record<FormType, string[]>> = {
  'Ajuste (entrada)': ['Correção de lançamento errado', 'Contagem', 'Bonificação do fornecedor'],
  'Ajuste (saída)': ['Correção de lançamento errado', 'Contagem', 'Devolução ao fornecedor']
}
const todosOsMotivos = Object.values(motivosAjuste).flat()

const formatarQtd = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 2 })
const formatarPreco = (n: number) => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 4 })

// Modelo de CESTA: a caminhonete chega com 15 produtos e a pessoa lança tudo
// numa sessão só — o contexto (tipo, estoque, evento, observação) é definido
// uma vez e cada produto vira um item da lista. O caminho de 1 item continua
// de 1 passo: preencher e registrar direto, sem obrigar o "adicionar à lista".
interface ItemCesta {
  productId: string
  quantity: number
  unitCost: string
}

interface Props {
  fixedEventId?: string
  onSaved: () => void
}

export default function StockMovementForm({ fixedEventId, onSaved }: Props) {
  const { userId, accessRole } = useAuth()
  const [products, setProducts] = useState<Product[]>([])
  const [locations, setLocations] = useState<StockLocation[]>([])
  const [events, setEvents] = useState<EventItem[]>([])
  // null = ainda não deu pra ler o saldo do estoque escolhido (não é zero).
  const [saldos, setSaldos] = useState<SaldoPorProduto | null>(null)
  const [saving, setSaving] = useState(false)

  const [busca, setBusca] = useState('')
  const buscaRef = useRef<HTMLInputElement | null>(null)
  const [productId, setProductId] = useState('')
  const [locationId, setLocationId] = useState('')
  const [toLocationId, setToLocationId] = useState('')
  const [eventId, setEventId] = useState(fixedEventId || '')
  const [movementType, setMovementType] = useState<FormType>('Compra')
  // Quantidade fica como texto, igual ao preço: num campo numérico o navegador
  // lia "1.250" como um e vinte e cinco.
  const [qtdTexto, setQtdTexto] = useState('1')
  const quantity = Math.round(parseNumeroBR(qtdTexto) * 100) / 100
  const somarQtd = (n: number) => setQtdTexto((t) => numeroParaCampo(Math.max(1, Math.round(parseNumeroBR(t) + n))))
  const [unitCost, setUnitCost] = useState('')
  // true = a pessoa digitou o preço; false = foi o app que preencheu.
  const [precoDigitado, setPrecoDigitado] = useState(false)
  function preencherPreco(preco: string) { setUnitCost(preco); setPrecoDigitado(false) }
  const [cesta, setCesta] = useState<ItemCesta[]>([])
  // Ligado por padrão: o vínculo estoque↔financeiro é opcional no modelo, mas
  // opcional-desligado é o campo que ninguém preenche. Quem NÃO quiser a
  // despesa desmarca — o caminho comum vira o caminho fácil.
  const [generateExpense, setGenerateExpense] = useState(true)
  // Quem não pode lançar despesa (ex: Operacional) não gera despesa por
  // tabela: a Compra entra no estoque e a tela avisa que falta o financeiro.
  // Sem isso, a flag can_add_expense diria uma coisa e o sistema faria outra.
  const allowExpense = canAddExpense(accessRole)
  const [notes, setNotes] = useState('')

  useEffect(() => {
    listProducts().then(setProducts)
    listStockLocations().then(setLocations)
    if (!fixedEventId) listEvents().then(setEvents)
  }, [fixedEventId])

  useEffect(() => {
    setSaldos(null)
    if (!locationId) return
    let atual = true
    saldosDoEstoque(locationId).then((s) => { if (atual) setSaldos(s) }, () => undefined)
    return () => { atual = false }
  }, [locationId])

  const isTransfer = movementType === 'Transferência'
  // Compra e Ajuste são patrimônio da empresa: o banco RECUSA vínculo com
  // evento (trigger check_movement_event_coherence). O form escondia o erro e
  // ficava "Salvando..." eterno — agora esconde o campo e não manda o vínculo.
  // Compra no almoxarifado DO evento continua valendo (gelo comprado na porta
  // da festa): o local já diz de quem é, sem precisar do vínculo.
  const isWarehouseOnly = movementType === 'Compra' || movementType === 'Ajuste (entrada)' || movementType === 'Ajuste (saída)'
  const isOutgoing = isTransfer || !isPositiveMovementType(movementType as MovementType)

  const nomeProduto = (id: string) => products.find((p) => p.id === id)?.name ?? 'produto'

  // Busca doma o dropdown gigante: digitou "vodka" acha as vodkas, e BIPOU o
  // código de barras (leitor ou dedo) acha o produto na hora. O produto já
  // escolhido nunca some das opções — senão o select mentiria.
  const produtosFiltrados = useMemo(() => {
    const q = busca.trim().toLowerCase()
    const base = q
      ? products.filter((p) => p.name.toLowerCase().includes(q) || (p.barcode ?? '').includes(busca.trim()))
      : products
    const selecionado = productId ? products.find((p) => p.id === productId) : null
    return selecionado && !base.some((p) => p.id === selecionado.id) ? [selecionado, ...base] : base
  }, [products, busca, productId])

  // MODO FARDO: produto com units_per_pack cadastrado pode ser lançado em
  // fardos — o sistema DESMEMBRA na hora (3 fardos × 12 = 36 unidades) e,
  // na Compra, divide o preço do fardo pelo pack (custo médio fica por
  // unidade, como o estoque inteiro conta).
  const [emFardos, setEmFardos] = useState(false)
  const produtoAtual = products.find((p) => p.id === productId)
  const upp = produtoAtual?.units_per_pack ?? 0
  const fatorFardo = emFardos && upp > 1 ? upp : 1
  const itemAtualEfetivo = (): ItemCesta => ({
    productId,
    quantity: Math.round(quantity * fatorFardo * 100) / 100,
    unitCost: fatorFardo > 1 ? converterPrecoFardo(unitCost, upp, false) : unitCost
  })
  // O preço que o app preencheu acompanha a troca: o custo de referência vem
  // por unidade, e sem converter ele era dividido pelo fardo de novo na hora de
  // gravar. O que a pessoa digitou fica como está (muita gente põe o preço do
  // fardo antes de tocar em "Fardos").
  function trocarFardo(paraFardos: boolean) {
    if (paraFardos === emFardos) return
    setEmFardos(paraFardos)
    if (!precoDigitado) preencherPreco(converterPrecoFardo(unitCost, upp, paraFardos))
  }

  // Motivo pronto é do ajuste em que foi tocado: não pode ir junto pra Perda.
  function trocarTipo(t: FormType) {
    if (t !== movementType && todosOsMotivos.includes(notes)) setNotes('')
    setMovementType(t)
  }

  // Compra sem preço não existe mais: sem preço o estoque não vale dinheiro.
  // O campo chega pré-preenchido com o custo de referência do produto.
  const itemAtualValido = !!productId && quantity > 0 && (movementType !== 'Compra' || parseNumeroBR(unitCost) > 0)
  // A sessão soma a cesta + o que está preenchido agora ("esqueci de apertar
  // adicionar" não pode engolir o último item na hora de registrar).
  const itensDaSessao = useMemo(() => {
    const lista = [...cesta]
    if (itemAtualValido) lista.push(itemAtualEfetivo())
    return lista
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cesta, productId, quantity, unitCost, itemAtualValido, emFardos])

  // Saída que deixa o estoque negativo: não impede (às vezes o papel é que
  // está errado), mas pede um "eu conferi" de quem está mandando. A marcação
  // vale pra exatamente o que foi conferido: mudou item, estoque, tipo ou
  // saldo, a chave muda e a caixinha volta desmarcada.
  const calcularNegativos = (s: SaldoPorProduto | null) => (locationId && isOutgoing && s ? saidasNegativas(itensDaSessao, s) : [])
  const chaveSessao = JSON.stringify([movementType, locationId, isTransfer ? toLocationId : '', itensDaSessao.map((i) => [i.productId, i.quantity])])
  const chaveDe = (achados: unknown[]) => chaveSessao + JSON.stringify(achados)
  const negativos = calcularNegativos(saldos)
  const chaveNegativos = chaveDe(negativos)
  const [conferidoEm, setConferidoEm] = useState('')
  const [saldoMudouEm, setSaldoMudouEm] = useState('')
  const faltaConferir = negativos.length > 0 && conferidoEm !== chaveNegativos

  // Mesma carga duas vezes: a busca acontece na hora de transferir, e o
  // resultado só vale enquanto a transferência for a mesma.
  const [envioRepetido, setEnvioRepetido] = useState<{ sessao: string; itens: EnvioRepetido[] } | null>(null)
  const repetidos = envioRepetido?.sessao === chaveSessao ? envioRepetido.itens : []
  const chaveRepetidos = chaveDe(repetidos)
  const [outroEnvioEm, setOutroEnvioEm] = useState('')
  const faltaConfirmarEnvio = repetidos.length > 0 && outroEnvioEm !== chaveRepetidos
  const repetidosPorHora = new Map<string, string[]>()
  repetidos.forEach((r) => {
    const quando = quandoFoi(r.enviadoEm)
    repetidosPorHora.set(quando, [...(repetidosPorHora.get(quando) ?? []), `${nomeProduto(r.productId)} (${formatarQtd(r.quantity)})`])
  })

  useEffect(() => { setConferidoEm(''); setOutroEnvioEm('') }, [chaveSessao])

  // Preço muito longe do custo de referência costuma ser vírgula trocada por
  // ponto ("4.167" vira quatro mil) ou preço do fardo lançado como unidade.
  const precosEstranhos = movementType !== 'Compra' ? [] : itensDaSessao.flatMap((i) => {
    const preco = parseNumeroBR(i.unitCost)
    const ref = products.find((p) => p.id === i.productId)?.reference_cost ?? 0
    return precoLongeDaReferencia(preco, ref) ? [{ productId: i.productId, preco, ref }] : []
  })
  const chavePrecos = JSON.stringify(precosEstranhos)
  const [precoConferidoEm, setPrecoConferidoEm] = useState('')
  const faltaConferirPreco = precosEstranhos.length > 0 && precoConferidoEm !== chavePrecos
  useEffect(() => { setPrecoConferidoEm('') }, [chavePrecos])

  const motivos = motivosAjuste[movementType]

  // Relê o saldo e procura envio igual logo antes de gravar: a tela pode estar
  // aberta há um tempão. Devolve false quando apareceu algo que a pessoa ainda
  // não viu. Se a leitura falhar, segue com o que já estava na tela.
  async function conferirAntesDeGravar(): Promise<boolean> {
    const [saldosAgora, repetidosAgora] = await Promise.all([
      isOutgoing ? saldosDoEstoque(locationId).catch(() => saldos) : null,
      isTransfer ? enviosRepetidos(itensDaSessao, locationId, toLocationId).catch(() => []) : []
    ])
    if (saldosAgora) setSaldos(saldosAgora)
    setEnvioRepetido({ sessao: chaveSessao, itens: repetidosAgora })
    const negativosAgora = calcularNegativos(saldosAgora)
    const chaveAgora = chaveDe(negativosAgora)
    const saldoOk = negativosAgora.length === 0 || chaveAgora === conferidoEm
    if (!saldoOk && saldos) setSaldoMudouEm(chaveAgora)
    return saldoOk && (repetidosAgora.length === 0 || chaveDe(repetidosAgora) === outroEnvioEm)
  }

  const totalCompraSessao = itensDaSessao.reduce((s, i) => s + i.quantity * parseNumeroBR(i.unitCost), 0)
  const algumPrecoNaSessao = itensDaSessao.some((i) => i.unitCost.trim())

  function adicionarItem() {
    if (!itemAtualValido) return
    // Cesta guarda SEMPRE unidades e custo por unidade — o fardo já foi
    // desmembrado aqui.
    const efetivo = itemAtualEfetivo()
    setCesta((prev) => {
      // Mesmo produto com o mesmo preço? Soma na linha que já existe.
      const ix = prev.findIndex((i) => i.productId === efetivo.productId && i.unitCost.trim() === efetivo.unitCost.trim())
      if (ix >= 0) {
        const copia = [...prev]
        copia[ix] = { ...copia[ix], quantity: copia[ix].quantity + efetivo.quantity }
        return copia
      }
      return [...prev, efetivo]
    })
    setProductId(''); setQtdTexto('1'); preencherPreco(''); setBusca(''); setEmFardos(false)
    buscaRef.current?.focus()
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const itens = itensDaSessao
    if (!locationId || !userId || itens.length === 0) return
    if (isTransfer && (!toLocationId || toLocationId === locationId)) return
    // Trava da Compra sem preço (vale pra cesta inteira, inclusive itens
    // adicionados antes da regra existir na sessão).
    if (movementType === 'Compra') {
      const semPreco = itens.filter((i) => !(parseNumeroBR(i.unitCost) > 0))
      if (semPreco.length > 0) {
        alert(`Compra precisa de preço em todos os itens — sem preço o estoque não vale dinheiro. Falta preço em: ${semPreco.map((i) => nomeProduto(i.productId)).join(', ')}.`)
        return
      }
    }
    const nota = notes.trim()
    if (motivos && !nota) return
    setSaving(true)
    if (!(await conferirAntesDeGravar())) {
      setSaving(false)
      return
    }

    // Registra item a item e reporta o que falhou SEM desfazer o que entrou —
    // meio caminho andado é melhor que recomeçar a lista dos 15 produtos.
    const falhas: string[] = []
    const itensComFalha: typeof itens = []
    let sucessos = 0
    for (const item of itens) {
      try {
        if (isTransfer) {
          await transferStock({
            product_id: item.productId, from_location_id: locationId,
            to_location_id: toLocationId, quantity: item.quantity, notes: nota || null
          })
        } else {
          // Preço só em Compra: alimenta o custo médio (product_avg_costs) e o
          // valor do estoque em R$.
          const parsedCost = movementType === 'Compra' && item.unitCost.trim() ? parseNumeroBR(item.unitCost) || null : null
          const movement = await createStockMovement({
            product_id: item.productId,
            stock_location_id: locationId,
            event_id: isWarehouseOnly ? null : (fixedEventId || eventId || null),
            movement_type: movementType as MovementType,
            quantity: item.quantity,
            unit_cost: parsedCost,
            notes: nota || null,
            created_by: userId
          })
          // Compra com preço gera a despesa vinculada à movimentação (uma por
          // item, cada uma amarrada no seu lançamento — editar/cancelar a
          // Compra acompanha a despesa certa). Se a despesa falhar, a Compra
          // fica e o aviso diz o que faltou.
          if (movementType === 'Compra' && generateExpense && allowExpense && parsedCost) {
            const locationEventId = locations.find((l) => l.id === locationId)?.event_id ?? null
            try {
              await createExpense({
                event_id: locationEventId,
                status: 'Pendente',
                category: 'Estoque',
                description: `Compra de estoque: ${nomeProduto(item.productId)} (${item.quantity} un)`,
                quantity: item.quantity,
                unit_value: parsedCost,
                dex_fee: 0,
                receipt_data: null, payment_method: null, signature_data: null, repasse_data: null,
                created_by: userId, team_member_id: null, supplier_id: null,
                pending_team_member_id: null,
                stock_movement_id: movement.id
              })
            } catch {
              falhas.push(`despesa de ${nomeProduto(item.productId)} (a compra entrou; lance o gasto no Financeiro)`)
            }
          }
        }
        sucessos++
      } catch (err) {
        falhas.push(`${nomeProduto(item.productId)}${err instanceof Error ? ` — ${err.message}` : ''}`)
        itensComFalha.push(item)
      }
    }

    setSaving(false)
    if (falhas.length > 0) {
      alert(`${sucessos > 0 ? `${sucessos} de ${itens.length} itens entraram. ` : ''}Não consegui registrar: ${falhas.join('; ')}.`)
    }
    if (itensComFalha.length > 0) {
      // Deixa na cesta SÓ o que não entrou (o que entrou não pode ir de novo)
      // e mantém estoque/observações: é só corrigir e registrar outra vez.
      // Antes a cesta inteira era limpa e os itens que falharam sumiam.
      setCesta(itensComFalha)
      setProductId(''); setBusca(''); setQtdTexto('1'); preencherPreco(''); setEmFardos(false)
      // O que entrou já mexeu no saldo: a conferência do que sobrou parte dele.
      if (isOutgoing) saldosDoEstoque(locationId).then(setSaldos, () => undefined)
      return
    }
    if (sucessos > 0) {
      setCesta([]); setProductId(''); setBusca(''); setLocationId(''); setToLocationId(''); setQtdTexto('1'); preencherPreco(''); setNotes('')
      if (!fixedEventId) setEventId('')
      onSaved()
    }
  }

  const totalItens = itensDaSessao.length
  return (
    <form onSubmit={handleSubmit} className="bg-beetz-gray rounded-2xl p-4 sm:p-5 space-y-4">
      {/* Tipo primeiro: é ele que decide quais campos existem embaixo. */}
      <div>
        <label className="text-sm font-medium block mb-1">Tipo</label>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {formTypes.map((t) => (
            <button
              type="button" key={t} onClick={() => trocarTipo(t)}
              className={`text-sm font-medium px-3 py-2.5 rounded-xl border transition-colors ${
                movementType === t ? 'bg-beetz-yellow border-beetz-yellow text-beetz-dark' : 'border-beetz-dark/15 text-beetz-dark/70 bg-white'
              }`}
            >
              {t === 'Transferência' ? '⇄ Transferência' : t}
            </button>
          ))}
        </div>
      </div>

      <div className={isTransfer ? 'grid sm:grid-cols-2 gap-4' : ''}>
        <div>
          <label className="text-sm font-medium block mb-1">{isTransfer ? 'De (estoque de origem)' : 'Estoque'}</label>
          <select required className={inputClass + ' min-w-0'} value={locationId} onChange={(e) => setLocationId(e.target.value)}>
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
        {isTransfer && (
          <div>
            <label className="text-sm font-medium block mb-1">Para (estoque de destino)</label>
            <select required className={inputClass + ' min-w-0'} value={toLocationId} onChange={(e) => setToLocationId(e.target.value)}>
              <option value="">Selecionar...</option>
              <optgroup label="Almoxarifados">
                {locations.filter((l) => !l.event_id && l.id !== locationId).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </optgroup>
              {locations.some((l) => l.event_id && l.id !== locationId) && (
                <optgroup label="Eventos (estoque na festa)">
                  {locations.filter((l) => l.event_id && l.id !== locationId).map((l) => <option key={l.id} value={l.id}>🎪 {l.name}</option>)}
                </optgroup>
              )}
            </select>
            <p className="text-xs text-beetz-dark/40 mt-1">
              Sai da origem e entra no destino na mesma hora, como um par ligado. No histórico aparece como uma linha só.
            </p>
          </div>
        )}
      </div>

      {!fixedEventId && !isTransfer && !isWarehouseOnly && (
        <div>
          <label className="text-sm font-medium block mb-1">Evento (opcional)</label>
          <select className={inputClass + ' min-w-0'} value={eventId} onChange={(e) => setEventId(e.target.value)}>
            <option value="">Nenhum (movimentação avulsa)</option>
            {events.map((ev) => <option key={ev.id} value={ev.id}>{eventLabel(ev)}</option>)}
          </select>
        </div>
      )}

      {/* Itens: busca doma a lista, o stepper serve o polegar e "Adicionar à
          lista" abre a cesta pra lançar a chegada inteira numa sessão só. */}
      <div className="bg-white rounded-xl p-3.5 sm:p-4 space-y-3 border border-beetz-dark/5">
        <div className="flex items-center justify-between">
          <label className="text-sm font-bold">{cesta.length > 0 ? `Itens (${cesta.length} na lista)` : 'Item'}</label>
          {cesta.length > 0 && (
            <button type="button" onClick={() => setCesta([])} className="text-xs font-semibold text-beetz-dark/40 hover:text-red-600">
              Limpar lista
            </button>
          )}
        </div>

        {cesta.length > 0 && (
          <div className="space-y-1.5">
            {cesta.map((i, ix) => (
              <div key={`${i.productId}-${ix}`} className="flex items-center gap-2 bg-beetz-gray rounded-lg px-3 py-2">
                <span className="flex-1 min-w-0 truncate text-sm font-medium">{nomeProduto(i.productId)}</span>
                <span className="text-xs font-bold bg-beetz-yellow/60 text-beetz-dark px-2 py-0.5 rounded-full shrink-0">{formatarQtd(i.quantity)}</span>
                {movementType === 'Compra' && i.unitCost.trim() && (
                  <span className="text-xs text-beetz-dark/50 shrink-0 hidden sm:inline">
                    × {parseNumeroBR(i.unitCost).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                  </span>
                )}
                <button type="button" onClick={() => setCesta((prev) => prev.filter((_, j) => j !== ix))}
                  className="text-beetz-dark/35 hover:text-red-600 p-1 shrink-0" title="Tirar da lista">
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="relative">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-beetz-dark/30" />
          <input
            ref={buscaRef}
            className={inputClass + ' pl-9'}
            placeholder="Buscar produto pelo nome..."
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
          />
        </div>
        <select required={cesta.length === 0} className={inputClass + ' min-w-0'} value={productId} onChange={(e) => {
          setProductId(e.target.value); setEmFardos(false)
          // Compra: pré-preenche o preço com o custo de referência do produto
          // (ajustável) — a pessoa só digita quando o preço mudou de verdade.
          // Nos outros tipos limpa, pra o preço do produto anterior não voltar.
          const ref = movementType === 'Compra' ? products.find((p) => p.id === e.target.value)?.reference_cost : null
          preencherPreco(ref != null && ref > 0 ? numeroParaCampo(ref) : '')
        }}>
          <option value="">{busca.trim() ? `Selecionar (${produtosFiltrados.length} na busca)...` : 'Selecionar produto...'}</option>
          {produtosFiltrados.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.unit})</option>)}
        </select>

        {/* Fardo cadastrado no produto → dá pra lançar em fardos, com a
            conversão explícita na tela (nada de conta de cabeça na carga). */}
        {upp > 1 && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-beetz-dark/15 overflow-hidden text-xs">
              <button type="button" onClick={() => trocarFardo(false)}
                className={`px-3 min-h-[40px] font-bold ${!emFardos ? 'bg-beetz-dark text-white' : 'text-beetz-dark/50'}`}>
                Unidades
              </button>
              <button type="button" onClick={() => trocarFardo(true)}
                className={`px-3 min-h-[40px] font-bold ${emFardos ? 'bg-beetz-dark text-white' : 'text-beetz-dark/50'}`}>
                Fardos de {upp}
              </button>
            </div>
            {emFardos && quantity > 0 && (
              <span className="text-xs font-semibold text-beetz-dark/60">
                = {formatarQtd(quantity * upp)} unidades
                {movementType === 'Compra' && unitCost.trim()
                  ? ` · ${(parseNumeroBR(unitCost) / upp).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}/un`
                  : ''}
              </span>
            )}
          </div>
        )}

        {/* No celular um embaixo do outro: lado a lado não cabia nem ver a
            quantidade digitada entre o menos e o mais. */}
        <div className={movementType === 'Compra' ? 'grid sm:grid-cols-2 gap-3' : ''}>
          <div>
            <label className="text-xs font-medium text-beetz-dark/60 block mb-1">{emFardos && upp > 1 ? 'Fardos' : 'Quantidade'}</label>
            <div className="flex items-stretch gap-1.5">
              <button type="button" onClick={() => somarQtd(-1)}
                className="px-3 rounded-xl border border-beetz-dark/15 bg-beetz-gray text-beetz-dark shrink-0 active:scale-95 transition">
                <Minus size={15} />
              </button>
              {/* Produto escolhido com quantidade ilegível trava o envio: com a
                  lista cheia, esse item sumiria calado. O preço faz igual. */}
              <input type="text" inputMode="decimal" required={cesta.length === 0}
                ref={(el) => el?.setCustomValidity(productId && !(quantity > 0) ? 'Digite uma quantidade maior que zero' : '')}
                className={inputClass + ' min-w-0 text-center'} value={qtdTexto}
                onChange={(e) => setQtdTexto(e.target.value)} />
              <button type="button" onClick={() => somarQtd(1)}
                className="px-3 rounded-xl border border-beetz-dark/15 bg-beetz-gray text-beetz-dark shrink-0 active:scale-95 transition">
                <Plus size={15} />
              </button>
            </div>
            {/* Só aparece quando o app leu diferente do que está escrito. */}
            {fatorFardo === 1 && quantity > 0 && quantity !== Number(qtdTexto.replace(',', '.')) && (
              <p className="text-xs font-semibold text-beetz-dark/60 mt-1 text-center">= {formatarQtd(quantity)} un</p>
            )}
          </div>
          {movementType === 'Compra' && (
            <div>
              <label className="text-xs font-medium text-beetz-dark/60 block mb-1">{emFardos && upp > 1 ? 'Preço do fardo (R$)' : 'Preço unitário (R$)'}</label>
              <input type="text" inputMode="decimal" placeholder="Ex: 4,50" required={cesta.length === 0} className={inputClass + ' min-w-0'}
                ref={(el) => el?.setCustomValidity(productId && !(parseNumeroBR(unitCost) > 0) ? 'Digite o preço' : '')}
                value={unitCost} onChange={(e) => { setUnitCost(e.target.value); setPrecoDigitado(true) }} />
            </div>
          )}
        </div>
        {movementType === 'Compra' && (
          <p className="text-xs text-beetz-dark/40">
            Preço obrigatório: é ele que faz o estoque valer dinheiro (custo médio + valor em R$). Vem pré-preenchido com o custo de referência — ajuste se o preço mudou.
          </p>
        )}

        <button
          type="button"
          onClick={adicionarItem}
          disabled={!itemAtualValido}
          className="w-full sm:w-auto flex items-center justify-center gap-1.5 text-sm font-semibold px-4 py-2.5 rounded-xl border border-dashed border-beetz-dark/25 text-beetz-dark/70 hover:bg-beetz-gray disabled:opacity-40 transition-colors"
        >
          <Plus size={15} /> Adicionar à lista e lançar outro
        </button>
      </div>

      {movementType === 'Compra' && algumPrecoNaSessao && !allowExpense && (
        <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          Seu perfil não lança despesas: a compra entra no estoque e alguém do Financeiro registra o gasto.
        </p>
      )}
      {movementType === 'Compra' && algumPrecoNaSessao && allowExpense && (
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={generateExpense} onChange={(e) => setGenerateExpense(e.target.checked)}
            className="rounded border-beetz-dark/20" />
          <span className="text-xs text-beetz-dark/60">
            Gerar despesa{totalItens > 1 ? 's' : ''} no Financeiro ({totalCompraSessao.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} no total, entra{totalItens > 1 ? 'm' : ''} como Pendente)
          </span>
        </label>
      )}

      <div>
        <label htmlFor="mov-notas" className="text-sm font-medium block mb-1">{motivos ? 'Motivo do ajuste' : 'Observações'}</label>
        {motivos && (
          <div className="flex flex-wrap gap-2 mb-2">
            {motivos.map((m) => (
              <button type="button" key={m} onClick={() => setNotes(m)}
                className={`text-xs font-semibold px-3 min-h-[40px] rounded-xl border transition-colors ${
                  notes === m ? 'bg-beetz-yellow border-beetz-yellow text-beetz-dark' : 'border-beetz-dark/15 text-beetz-dark/70 bg-white'
                }`}>
                {m}
              </button>
            ))}
          </div>
        )}
        <input id="mov-notas" className={inputClass} value={notes} onChange={(e) => setNotes(e.target.value)}
          required={!!motivos} pattern={motivos ? '.*\\S.*' : undefined} title={motivos ? 'Conte o motivo do ajuste' : undefined}
          placeholder={motivos ? 'Toque num motivo ou escreva o seu' : totalItens > 1 ? 'Vale pra todos os itens da lista' : ''} />
      </div>

      {precosEstranhos.length > 0 && (
        <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3.5 py-3 space-y-2">
          <p className="flex items-start gap-1.5 font-semibold">
            <AlertTriangle size={15} className="shrink-0 mt-0.5" /> Preço muito diferente do custo de referência:
          </p>
          <ul className="space-y-1 text-xs">
            {precosEstranhos.map((p, ix) => (
              <li key={ix}><b>{nomeProduto(p.productId)}</b>: {formatarPreco(p.preco)} por unidade, a referência é {formatarPreco(p.ref)}</li>
            ))}
          </ul>
          <label className="flex items-center gap-2.5 min-h-[40px] cursor-pointer font-semibold">
            <input type="checkbox" checked={!faltaConferirPreco} onChange={(e) => setPrecoConferidoEm(e.target.checked ? chavePrecos : '')}
              className="w-5 h-5 shrink-0 rounded border-beetz-dark/20" />
            Eu conferi: o preço está certo
          </label>
        </div>
      )}

      {negativos.length > 0 && (
        <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3.5 py-3 space-y-2">
          {saldoMudouEm === chaveNegativos && (
            <p role="alert" className="font-bold">O saldo mudou enquanto esta tela estava aberta. Confira de novo.</p>
          )}
          <p className="flex items-start gap-1.5 font-semibold">
            <AlertTriangle size={15} className="shrink-0 mt-0.5" />
            {negativos.length > 1 ? 'Estes produtos vão ficar negativos no estoque:' : 'Este produto vai ficar negativo no estoque:'}
          </p>
          <ul className="space-y-1 text-xs">
            {negativos.map((n) => (
              <li key={n.productId}><b>{nomeProduto(n.productId)}</b>: tem {formatarQtd(n.saldo)}, vai ficar em {formatarQtd(n.resulta)}</li>
            ))}
          </ul>
          <label className="flex items-center gap-2.5 min-h-[40px] cursor-pointer font-semibold">
            <input type="checkbox" checked={!faltaConferir} onChange={(e) => setConferidoEm(e.target.checked ? chaveNegativos : '')}
              className="w-5 h-5 shrink-0 rounded border-beetz-dark/20" />
            {isTransfer ? 'Eu conferi: essa mercadoria existe de verdade' : 'Eu conferi: a quantidade está certa'}
          </label>
          <p className="text-xs">O que costuma resolver: falta lançar a compra ou fazer a virada de uma festa que já passou.</p>
        </div>
      )}

      {repetidos.length > 0 && (
        <div role="alert" className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3.5 py-3 space-y-2">
          {[...repetidosPorHora].map(([quando, produtos]) => (
            <p key={quando}><b>Isto já foi enviado {quando}:</b> {produtos.join(', ')}</p>
          ))}
          <label className="flex items-center gap-2.5 min-h-[40px] cursor-pointer font-semibold">
            <input type="checkbox" checked={!faltaConfirmarEnvio} onChange={(e) => setOutroEnvioEm(e.target.checked ? chaveRepetidos : '')}
              className="w-5 h-5 shrink-0 rounded border-beetz-dark/20" />
            É outro envio, pode mandar
          </label>
        </div>
      )}

      <button
        type="submit"
        disabled={saving || totalItens === 0 || !locationId || faltaConferir || faltaConferirPreco || faltaConfirmarEnvio || (isTransfer && (!toLocationId || toLocationId === locationId))}
        className="w-full sm:w-auto honey-gradient text-beetz-dark font-bold px-6 py-3 rounded-xl text-sm disabled:opacity-60"
      >
        {saving
          ? 'Salvando...'
          : isTransfer
            ? (totalItens > 1 ? `Transferir ${totalItens} itens` : 'Transferir')
            : (totalItens > 1 ? `Registrar ${totalItens} itens` : 'Registrar movimentação')}
      </button>
    </form>
  )
}
