import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Check, ChevronLeft, Search, Truck, X } from 'lucide-react'
import { useAuth } from '../../contexts/AuthContext'
import { eventLabel } from '../../lib/eventLabel'
import { canAddStockMovement } from '../../lib/permissions'
import { ensureEventStockLocation, listEvents, listEventStockMovementsWide, listProducts, listStockLocations, transferStock } from '../../lib/dataService'
import type { EventItem, Product, StockBalance, StockLocation } from '../../lib/types'
import {
  chaveSaldo, faltaEnviar, festasBase, lerQuantidade, lerSaldos, paradoEmFestasPassadas, recebidoNasUltimas24h,
  separarDestinos, sugestaoInteira, usoDaFesta, type RecebidoAgora, type SituacaoBase, type UsoProduto
} from './eventLoad'

const inputClass = 'w-full min-w-0 border border-beetz-dark/15 rounded-xl px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-beetz-yellow'
const num = (n: number) => (Math.round(n * 100) / 100).toLocaleString('pt-BR')
const plural = (n: number, um: string, varios: string) => `${num(n)} ${n === 1 ? um : varios}`
const semAcento = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const mensagem = (err: unknown) => (err as { message?: string } | null)?.message ?? 'erro desconhecido'

interface Dados { products: Product[]; locations: StockLocation[]; events: EventItem[]; saldos: StockBalance[] }

// `uso` vazio = produto colocado à mão. `digitado` vazio = ninguém mexeu no
// número: vale a sugestão menos o que já está lá.
interface ItemCarga { productId: string; uso?: UsoProduto; digitado?: string; erro?: string }

interface Revisao {
  itens: { productId: string; quantidade: number }[]
  recebido: Map<string, RecebidoAgora>
}

const AVISO_BASE: Record<SituacaoBase, string | null> = {
  fechada: null,
  em_aberto: 'Falta fechar essa festa (o vendido ou a virada) nos produtos marcados com "sem fechar". Neles a sugestão é tudo que foi e não voltou, então está maior do que o que ela usou de verdade.',
  tudo_voltou: 'Nessa festa a carga voltou inteira e não tem venda lançada. A sugestão é o que foi enviado, então pode estar maior do que o necessário.',
  sem_envio: 'Nessa festa ninguém registrou o que foi enviado, então não dá pra usar como base. Escolha outra ou adicione os produtos abaixo.'
}

// Montar a carga da festa: em vez de lançar produto por produto de memória,
// parte do que uma festa parecida usou, desconta o que já está lá e manda tudo
// da central de uma vez. `atualizar` muda quando a tela de fora recarrega
// (uma virada feita logo abaixo muda o que a central tem).
export default function EventLoadPlanner({ hidden, atualizar, onSaved }: { hidden: boolean; atualizar: unknown; onSaved: () => void }) {
  const { accessRole } = useAuth()
  const [aberto, setAberto] = useState(false)
  const [dados, setDados] = useState<Dados | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [destinoId, setDestinoId] = useState('')
  const [baseId, setBaseId] = useState('')
  const [situacao, setSituacao] = useState<SituacaoBase>('fechada')
  const [lendoBase, setLendoBase] = useState(false)
  const [itens, setItens] = useState<ItemCarga[]>([])
  const [busca, setBusca] = useState('')
  const [revisao, setRevisao] = useState<Revisao | null>(null)
  const [conferindo, setConferindo] = useState(false)
  const [ciente, setCiente] = useState(false)
  const [progresso, setProgresso] = useState<number | null>(null)
  const [resultado, setResultado] = useState<string | null>(null)
  // Trava na hora do toque: o estado só chega no próximo render, e dois toques
  // rápidos passavam antes disso.
  const ocupado = useRef(false)
  const topoRef = useRef<HTMLElement | null>(null)

  async function carregar() {
    const [products, locations, events, saldos] = await Promise.all([listProducts(), listStockLocations(), listEvents(), lerSaldos()])
    setDados({ products, locations, events, saldos })
  }
  // Não limpa o erro que está na tela: quando a recarga vem depois de um envio,
  // é ele que diz o que não foi.
  function tentarCarregar() {
    carregar().catch((err) => setErro(`Não consegui carregar o estoque: ${mensagem(err)}`))
  }
  useEffect(() => {
    if (aberto) tentarCarregar()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aberto, atualizar])

  const agora = new Date()
  const localDoEvento = useMemo(
    () => new Map((dados?.locations ?? []).filter((l) => l.event_id).map((l) => [l.event_id as string, l.id])), [dados])
  const saldoDe = useMemo(
    () => new Map((dados?.saldos ?? []).map((s) => [chaveSaldo(s.product_id, s.stock_location_id), Number(s.balance)])), [dados])
  const parado = useMemo(() => {
    const porId = new Map((dados?.events ?? []).map((e) => [e.id, e]))
    const eventoDoLocal = new Map<string, EventItem>()
    localDoEvento.forEach((localId, eventoId) => { const e = porId.get(eventoId); if (e) eventoDoLocal.set(localId, e) })
    return paradoEmFestasPassadas(dados?.saldos ?? [], eventoDoLocal, destinoId, new Date())
  }, [dados, localDoEvento, destinoId])
  const produtoDe = useMemo(() => new Map((dados?.products ?? []).map((p) => [p.id, p])), [dados])
  const nome = (id: string) => produtoDe.get(id)?.name ?? 'Produto'

  const fixos = (dados?.locations ?? []).filter((l) => !l.event_id)
  const central = fixos.find((l) => l.is_central) ?? fixos[0]
  const destino = dados?.events.find((e) => e.id === destinoId)
  const localDestino = localDoEvento.get(destinoId) ?? ''

  // Trocar a base refaz a lista, mas não joga fora o que foi colocado à mão.
  useEffect(() => {
    const manuais = (lista: ItemCarga[]) => lista.filter((i) => !i.uso)
    setSituacao('fechada')
    const localBase = localDoEvento.get(baseId)
    if (!baseId || !localBase) { setItens(manuais); setLendoBase(false); return }
    let vale = true
    setLendoBase(true)
    setErro(null)
    listEventStockMovementsWide(baseId).then((movs) => {
      if (!vale) return
      const { situacao: s, porProduto } = usoDaFesta(movs, localBase)
      setSituacao(s)
      const daBase = Array.from(porProduto, ([productId, uso]) => ({ productId, uso }))
        // Quem não foi usado fica no fim; o resto por nome, que é como se procura.
        .sort((a, b) => Number(a.uso.usado === 0) - Number(b.uso.usado === 0) || nome(a.productId).localeCompare(nome(b.productId), 'pt-BR'))
      setItens((lista) => [...manuais(lista).filter((i) => !porProduto.has(i.productId)), ...daBase])
    }).catch((err) => {
      if (!vale) return
      setBaseId('')
      setErro(`Não consegui ler a festa parecida: ${mensagem(err)}`)
    }).finally(() => { if (vale) setLendoBase(false) })
    return () => { vale = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseId])

  const linhas = itens.map((i) => {
    const jaLa = saldoDe.get(chaveSaldo(i.productId, localDestino)) ?? 0
    const naCentral = saldoDe.get(chaveSaldo(i.productId, central?.id ?? '')) ?? 0
    const sugerido = i.uso ? sugestaoInteira(i.uso.usado) : null
    const texto = i.digitado ?? (sugerido === null ? '' : String(faltaEnviar(sugerido, jaLa)))
    return { ...i, jaLa, naCentral, sugerido, texto, quantidade: lerQuantidade(texto) }
  })
  const paraEnviar = linhas.filter((l) => (l.quantidade ?? 0) > 0)
  const invalidas = linhas.filter((l) => l.quantidade === null).length
  const unidades = paraEnviar.reduce((s, l) => s + (l.quantidade ?? 0), 0)

  const achados = useMemo(() => {
    const q = semAcento(busca.trim())
    if (!q) return []
    const naLista = new Set(itens.map((i) => i.productId))
    return (dados?.products ?? [])
      .filter((p) => !naLista.has(p.id) && (semAcento(p.name).includes(q) || (p.barcode ?? '') === busca.trim()))
      .slice(0, 6)
  }, [busca, dados, itens])

  const mudar = (productId: string, patch: Partial<ItemCarga>) =>
    setItens((lista) => lista.map((i) => (i.productId === productId ? { ...i, ...patch } : i)))

  const subir = () => setTimeout(() => topoRef.current?.scrollIntoView({ block: 'start' }), 0)

  // Antes de confirmar, olha DE NOVO o que chegou na festa: outra pessoa pode
  // ter mandado a mesma carga enquanto esta lista estava aberta.
  async function conferir() {
    if (ocupado.current || !destinoId || !central || paraEnviar.length === 0) return
    ocupado.current = true
    setConferindo(true); setErro(null); setResultado(null); setCiente(false)
    try {
      const lista = paraEnviar.map((l) => ({ productId: l.productId, quantidade: l.quantidade as number }))
      const [movs, saldos] = await Promise.all([localDestino ? listEventStockMovementsWide(destinoId) : [], lerSaldos()])
      setDados((d) => d && { ...d, saldos })
      setRevisao({
        itens: lista,
        recebido: recebidoNasUltimas24h(movs, localDestino, new Set(lista.map((i) => i.productId)), new Date())
      })
      subir()
    } catch (err) {
      setErro(`Não consegui conferir o que já foi pra festa: ${mensagem(err)}. Tente de novo.`)
    } finally {
      setConferindo(false)
      ocupado.current = false
    }
  }

  async function enviar() {
    if (ocupado.current || !revisao || !central) return
    if (revisao.recebido.size > 0 && !ciente) return
    ocupado.current = true
    setProgresso(0); setErro(null)
    const falhas: ItemCarga[] = []
    try {
      const para = localDestino || await ensureEventStockLocation(destinoId)
      // Um por vez, como na Nova movimentação: o que entrou fica, o que falhou
      // continua na lista pra tentar de novo.
      for (const [n, item] of revisao.itens.entries()) {
        try {
          await transferStock({
            product_id: item.productId, from_location_id: central.id, to_location_id: para,
            quantity: item.quantidade, notes: 'Carga da festa'
          })
        } catch (err) {
          falhas.push({
            productId: item.productId, uso: itens.find((i) => i.productId === item.productId)?.uso,
            digitado: num(item.quantidade), erro: mensagem(err)
          })
        }
        setProgresso(n + 1)
      }
      const enviados = revisao.itens.length - falhas.length
      setItens(falhas)
      setResultado(enviados > 0
        ? `${plural(enviados, 'produto enviado', 'produtos enviados')} pra ${destino ? eventLabel(destino) : 'festa'}.`
        : null)
      if (falhas.length > 0) {
        setErro(`${plural(falhas.length, 'produto não foi', 'produtos não foram')} e ${falhas.length === 1 ? 'ficou' : 'ficaram'} na lista. Confira e envie de novo.`)
      } else {
        setBaseId(''); setDestinoId('')
      }
      if (enviados > 0) onSaved()
    } catch (err) {
      setErro(`Nada foi enviado: ${mensagem(err)}`)
    } finally {
      setRevisao(null); setProgresso(null)
      ocupado.current = false
      subir()
    }
  }

  if (!canAddStockMovement(accessRole)) return null

  const { proximos, outros } = separarDestinos(dados?.events ?? [], agora)
  const bases = festasBase(dados?.events ?? [], localDoEvento, dados?.saldos ?? [], destinoId, agora)
  const enviando = progresso !== null
  const totalRevisao = revisao?.itens.reduce((s, i) => s + i.quantidade, 0) ?? 0
  const recebidos = Array.from(revisao?.recebido ?? [])
  const ultimoRecebido = recebidos.map(([, r]) => r.ultimo).sort().pop()

  return (
    <section ref={topoRef} hidden={hidden} className="bg-white rounded-2xl p-4 sm:p-5 shadow-soft border border-beetz-dark/5 scroll-mt-20">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-bold flex items-center gap-2"><Truck size={18} className="shrink-0" /> Montar a carga da festa</h2>
          <p className="text-sm text-beetz-dark/50 mt-0.5">A lista já vem pronta com o que uma festa parecida usou. Você ajusta e manda tudo de uma vez.</p>
        </div>
        {aberto && !enviando && (
          <button type="button" onClick={() => { setAberto(false); setRevisao(null) }} aria-label="Fechar"
            className="min-w-[40px] min-h-[40px] -mt-1 -mr-1 flex items-center justify-center text-beetz-dark/40 hover:text-beetz-dark shrink-0">
            <X size={18} />
          </button>
        )}
      </div>

      {!aberto && (
        <button type="button" onClick={() => setAberto(true)}
          className="mt-3 w-full sm:w-auto min-h-[44px] honey-gradient text-beetz-dark font-bold px-6 py-2.5 rounded-xl text-sm">
          Montar carga
        </button>
      )}

      {aberto && (
        <div className="mt-4 space-y-4">
          {resultado && (
            <p role="status" className="flex items-start gap-2 text-sm font-semibold text-green-800 bg-green-50 border border-green-200 rounded-xl px-3 py-2.5">
              <Check size={16} className="shrink-0 mt-0.5" /> {resultado}
            </p>
          )}
          {erro && (
            <div role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2.5">
              {erro}
              {!dados && <button type="button" onClick={() => { setErro(null); tentarCarregar() }} className="block min-h-[40px] font-bold underline">Tentar de novo</button>}
            </div>
          )}
          {!dados && !erro && <p className="text-sm text-beetz-dark/50">Carregando...</p>}
          {dados && !central && (
            <p className="text-sm text-beetz-dark/60">Cadastre o estoque central em Produtos e locais pra montar a carga.</p>
          )}

          {dados && central && !revisao && (<>
            <div className="grid sm:grid-cols-2 gap-3">
              <label className="block text-sm font-medium">
                Pra qual festa?
                <select className={inputClass + ' mt-1 font-normal'} value={destinoId}
                  onChange={(e) => {
                    setDestinoId(e.target.value); setResultado(null)
                    // A festa não pode ser base dela mesma.
                    if (e.target.value === baseId) setBaseId('')
                  }}>
                  <option value="">Escolher a festa...</option>
                  <optgroup label="Próximas">
                    {proximos.map((ev) => <option key={ev.id} value={ev.id}>{eventLabel(ev)}</option>)}
                  </optgroup>
                  <optgroup label="Outros">
                    {outros.map((ev) => <option key={ev.id} value={ev.id}>{eventLabel(ev)}</option>)}
                  </optgroup>
                </select>
              </label>
              <label className="block text-sm font-medium">
                Usar como base uma festa parecida
                <select className={inputClass + ' mt-1 font-normal'} value={baseId} disabled={!destinoId} onChange={(e) => setBaseId(e.target.value)}>
                  <option value="">Sem base, começar do zero</option>
                  {bases.map(({ evento, produtos }) => (
                    <option key={evento.id} value={evento.id}>{eventLabel(evento)} ({plural(produtos, 'produto', 'produtos')})</option>
                  ))}
                </select>
              </label>
            </div>

            {lendoBase && <p className="text-sm text-beetz-dark/50">Lendo o que essa festa usou...</p>}
            {!lendoBase && AVISO_BASE[situacao] && (
              <p className="flex items-start gap-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2.5">
                <AlertTriangle size={14} className="shrink-0 mt-0.5" /> {AVISO_BASE[situacao]}
              </p>
            )}

            {destinoId && (<>
              <div>
                <div className="relative">
                  <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-beetz-dark/30" />
                  <input type="search" className={inputClass + ' pl-9'} placeholder="Adicionar produto..." aria-label="Adicionar produto"
                    value={busca} onChange={(e) => setBusca(e.target.value)} />
                </div>
                {busca.trim() && (
                  <div className="mt-1.5 border border-beetz-dark/10 rounded-xl overflow-hidden divide-y divide-beetz-dark/5">
                    {achados.map((p) => (
                      <button key={p.id} type="button"
                        onClick={() => { setItens((lista) => [{ productId: p.id }, ...lista]); setBusca('') }}
                        className="w-full min-h-[44px] text-left text-sm font-medium px-3 py-2 hover:bg-beetz-gray">
                        + {p.name}
                      </button>
                    ))}
                    {achados.length === 0 && <p className="text-sm text-beetz-dark/50 px-3 py-2.5">Nada com esse nome fora da lista.</p>}
                  </div>
                )}
              </div>

              {linhas.length === 0 && !lendoBase && (
                <p className="text-sm text-beetz-dark/50">Lista vazia. Escolha uma festa parecida ou adicione os produtos pela busca.</p>
              )}

              <div className="grid md:grid-cols-2 gap-2.5">
                {linhas.map((l) => {
                  const falta = (l.quantidade ?? 0) > l.naCentral
                  const emFestas = parado.get(l.productId) ?? 0
                  return (
                    <div key={l.productId} className={`rounded-xl border p-3 ${l.erro || l.quantidade === null ? 'border-red-300 bg-red-50/50' : falta ? 'border-amber-300 bg-amber-50/50' : 'border-beetz-dark/10'}`}>
                      <div className="flex items-start justify-between gap-2">
                        <p className="font-semibold text-sm min-w-0 break-words pt-2">{nome(l.productId)}</p>
                        <button type="button" aria-label={`Tirar ${nome(l.productId)} da lista`}
                          onClick={() => setItens((lista) => lista.filter((i) => i.productId !== l.productId))}
                          className="min-w-[40px] min-h-[40px] -mr-2 -mt-0.5 flex items-center justify-center text-beetz-dark/35 hover:text-red-600 shrink-0">
                          <X size={16} />
                        </button>
                      </div>
                      <div className="flex items-end justify-between gap-3 mt-1">
                        <div className="text-xs text-beetz-dark/60 space-y-0.5 min-w-0">
                          {l.uso && l.sugerido !== null && (
                            <p>{!l.uso.estimado ? 'Usou na outra' : l.uso.voltou > 0 && situacao !== 'tudo_voltou' ? 'Foi e não voltou' : 'Foi pra outra'}: <b className="text-beetz-dark">{num(l.sugerido)}</b>
                              {!l.uso.estimado && l.uso.voltou > 0 && <> (voltou {num(l.uso.voltou)})</>}
                              {l.uso.estimado && situacao !== 'tudo_voltou' && <span className="text-amber-700 font-semibold"> · sem fechar</span>}</p>
                          )}
                          <p>Já está lá: <b className="text-beetz-dark">{num(l.jaLa)}</b></p>
                          <p>Na central: <b className={l.naCentral <= 0 ? 'text-red-600' : 'text-beetz-dark'}>{num(l.naCentral)}</b></p>
                        </div>
                        <label className="text-[11px] font-medium text-beetz-dark/60 text-right shrink-0">
                          Enviar agora
                          <input type="text" inputMode="decimal" autoComplete="off" placeholder="0" value={l.texto}
                            aria-label={`Enviar agora: ${nome(l.productId)}`}
                            onFocus={(e) => e.target.select()}
                            onChange={(e) => mudar(l.productId, { digitado: e.target.value, erro: undefined })}
                            className="block w-28 h-12 mt-1 scroll-mb-44 border border-beetz-dark/20 rounded-xl px-2 text-center text-xl font-bold text-beetz-dark bg-white focus:outline-none focus:ring-2 focus:ring-beetz-yellow" />
                        </label>
                      </div>
                      {l.quantidade === null && <p className="text-xs font-semibold text-red-700 mt-2">Não entendi esse número.</p>}
                      {l.erro && <p className="text-xs font-semibold text-red-700 mt-2">Não foi: {l.erro}</p>}
                      {falta && (
                        <p className="flex items-start gap-1.5 text-xs text-amber-800 mt-2">
                          <AlertTriangle size={13} className="shrink-0 mt-0.5" />
                          <span>Central tem {num(l.naCentral)} no sistema.{emFestas > 0 && <> Há {num(emFestas)} em festas que já passaram, faça a virada delas.</>}</span>
                        </p>
                      )}
                    </div>
                  )
                })}
              </div>

              {linhas.length > 0 && (
                // Acima do menu de baixo no celular.
                <div className="sticky bottom-[calc(4.75rem+env(safe-area-inset-bottom))] md:bottom-4 z-10 bg-white border border-beetz-dark/10 shadow-soft rounded-xl p-2.5 flex items-center justify-between gap-3">
                  <p className="text-xs sm:text-sm min-w-0">
                    <b>{plural(paraEnviar.length, 'produto', 'produtos')}</b><br className="sm:hidden" /><span className="hidden sm:inline">, </span>{plural(unidades, 'unidade', 'unidades')}
                    {invalidas > 0 && <span className="block text-red-700 font-semibold">{plural(invalidas, 'número errado', 'números errados')}</span>}
                  </p>
                  <button type="button" onClick={conferir} disabled={conferindo || lendoBase || invalidas > 0 || paraEnviar.length === 0}
                    className="min-h-[44px] honey-gradient text-beetz-dark font-bold px-5 rounded-xl text-sm disabled:opacity-50 shrink-0">
                    {conferindo ? 'Conferindo...' : 'Conferir carga'}
                  </button>
                </div>
              )}
            </>)}
          </>)}

          {central && revisao && (<>
            <p className="text-base font-bold">
              {plural(revisao.itens.length, 'produto', 'produtos')}, {plural(totalRevisao, 'unidade', 'unidades')}, de {central.name} para {destino ? eventLabel(destino) : 'a festa'}
            </p>

            {recebidos.length > 0 && (
              <div role="alert" className="bg-red-50 border-2 border-red-400 text-red-800 rounded-xl p-3.5 text-sm">
                <p className="font-bold flex items-start gap-2"><AlertTriangle size={18} className="shrink-0 mt-0.5" /> Essa carga pode já ter ido</p>
                <p className="mt-1">
                  A festa já recebeu {recebidos.length === revisao.itens.length ? 'esses mesmos produtos' : `${num(recebidos.length)} destes ${num(revisao.itens.length)} produtos`} nas
                  últimas 24 horas{ultimoRecebido && <> (o último em {new Date(ultimoRecebido).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })})</>}.
                  Se enviar, soma com o que já foi.
                </p>
                <label className="flex items-center gap-2.5 min-h-[44px] mt-1 font-semibold cursor-pointer">
                  <input type="checkbox" checked={ciente} disabled={enviando} onChange={(e) => setCiente(e.target.checked)} className="w-5 h-5 shrink-0" />
                  É carga a mais mesmo, pode enviar
                </label>
              </div>
            )}

            <ul className="divide-y divide-beetz-dark/5 border border-beetz-dark/10 rounded-xl px-3 text-sm">
              {revisao.itens.map((i) => {
                const r = revisao.recebido.get(i.productId)
                return (
                  <li key={i.productId} className="flex items-baseline justify-between gap-3 py-2">
                    <span className="min-w-0 break-words">{nome(i.productId)}
                      {r && <span className="block text-xs font-semibold text-red-700">já recebeu {num(r.quantidade)} nas últimas 24 horas</span>}
                    </span>
                    <b className="text-base shrink-0">{num(i.quantidade)}</b>
                  </li>
                )
              })}
            </ul>

            <div className="sticky bottom-[calc(4.75rem+env(safe-area-inset-bottom))] md:bottom-4 z-10 bg-white border border-beetz-dark/10 shadow-soft rounded-xl p-2.5 flex gap-2.5">
              <button type="button" onClick={() => setRevisao(null)} disabled={enviando}
                className="min-h-[44px] flex items-center gap-1 px-3 rounded-xl border border-beetz-dark/15 text-sm font-semibold disabled:opacity-50">
                <ChevronLeft size={16} /> Voltar
              </button>
              <button type="button" onClick={enviar} disabled={enviando || (recebidos.length > 0 && !ciente)}
                className="min-h-[44px] flex-1 honey-gradient text-beetz-dark font-bold px-4 rounded-xl text-sm disabled:opacity-50">
                {enviando ? `Enviando ${progresso} de ${revisao.itens.length}...` : `Enviar ${plural(revisao.itens.length, 'produto', 'produtos')}`}
              </button>
            </div>
          </>)}
        </div>
      )}
    </section>
  )
}
