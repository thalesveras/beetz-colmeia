import { useEffect, useMemo, useState } from 'react'
import { ClipboardList, X } from 'lucide-react'
import { createStockMovement } from '../../lib/dataService'
import { dayInFortaleza, daysBetween, getBalancesNow, INVENTORY_NOTE_PREFIX, type PendingParty } from '../../lib/partyClosing'
import { eventLabel } from '../../lib/eventLabel'
import { lerContagem } from '../../lib/contagem'
import type { Product, StockBalance, StockLocation } from '../../lib/types'

interface Props {
  products: Product[]
  locations: StockLocation[]
  balances: StockBalance[]
  userId: string | null
  onDone: () => void | Promise<void> // recarrega os saldos
  initialLocationId?: string
  // Festas passadas com saldo no próprio estoque: contar a central antes da
  // virada delas faz a sobra entrar duas vezes.
  pendingParties: PendingParty[]
  onGoToParties: () => void
  lastCentralCountAt: string | null | undefined // null = nunca · undefined = não deu pra saber
}

const inputClass = 'border border-beetz-dark/15 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-beetz-yellow'

// Inventário físico sem tabela nova, de propósito: a contagem em si é
// descartável — o que precisa sobreviver são os AJUSTES que ela gera, e esses
// viram movimentações normais ('Ajuste entrada/saída') com a nota
// "Inventário físico DD/MM". O histórico de contagens É o histórico de
// movimentações filtrado por essa nota — um lugar só pra auditar, não dois.
export default function InventoryCount({ products, locations, balances, userId, onDone, initialLocationId = '', pendingParties, onGoToParties, lastCentralCountAt }: Props) {
  const [locationId, setLocationId] = useState(initialLocationId)
  useEffect(() => { if (initialLocationId) setLocationId(initialLocationId) }, [initialLocationId])
  const [countAnyway, setCountAnyway] = useState(false)
  const [counts, setCounts] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const systemOf = (productId: string) =>
    balances.find((b) => b.product_id === productId && b.stock_location_id === locationId)?.balance ?? 0

  const location = locations.find((l) => l.id === locationId)
  const leftovers = location?.is_central ? pendingParties.filter((p) => p.units > 0) : []
  const blockedByParties = leftovers.length > 0 && !countAnyway
  // No estoque de uma festa interessa o que mexeu nela, não o catálogo todo:
  // quem tem saldo vem primeiro.
  const rows = location?.event_id
    ? [...products].sort((a, b) => Number(systemOf(b.id) !== 0) - Number(systemOf(a.id) !== 0))
    : products
  const lastDay = lastCentralCountAt ? dayInFortaleza(lastCentralCountAt) : null
  const lastDaysAgo = lastDay ? daysBetween(lastDay, dayInFortaleza()) : 0

  // Só produtos efetivamente contados entram; campo vazio = "não conferi esse",
  // que é diferente de "contei zero" — confundir os dois geraria ajuste
  // zerando produto que ninguém olhou.
  const diffs = useMemo(() => {
    if (!locationId) return []
    return products
      .map((p) => {
        const raw = counts[p.id]
        if (raw === undefined || raw.trim() === '') return null
        const counted = lerContagem(raw)
        if (counted === null) return null
        const system = systemOf(p.id)
        return { product: p, system, counted, diff: counted - system }
      })
      .filter((d): d is NonNullable<typeof d> => d !== null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [counts, locationId, products, balances])

  const divergent = diffs.filter((d) => d.diff !== 0)

  async function handleConfirm() {
    if (!locationId || divergent.length === 0) return
    setSaving(true); setError(null)
    const tag = `${INVENTORY_NOTE_PREFIX} ${new Date().toLocaleDateString('pt-BR')}`
    let gravados = 0
    try {
      // A diferença sai do saldo de AGORA, não do que a tela mostra: repetindo
      // depois de uma falha, o que já entrou bate com o contado e fica de fora.
      const agora = await getBalancesNow([locationId])
      // Sequencial, não Promise.all: se um ajuste falhar no meio, os já
      // gravados são válidos e a mensagem diz onde parou — melhor que uma
      // rajada paralela onde não se sabe o que entrou.
      for (const d of divergent) {
        const system = agora.get(`${d.product.id}:${locationId}`) ?? 0
        const diff = Math.round((d.counted - system) * 10000) / 10000
        if (diff === 0) continue
        await createStockMovement({
          product_id: d.product.id, stock_location_id: locationId, event_id: null,
          movement_type: diff > 0 ? 'Ajuste (entrada)' : 'Ajuste (saída)',
          quantity: Math.abs(diff),
          notes: `${tag} — sistema ${system}, contado ${d.counted}`,
          created_by: userId
        })
        gravados++
      }
      setDone(gravados === 0 ? 'O saldo já batia com a contagem. Nenhum ajuste novo.'
        : `${gravados} ajuste${gravados === 1 ? '' : 's'} gerado${gravados === 1 ? '' : 's'}.`)
      setCounts({})
    } catch (e: any) {
      setError(`Parou no meio: ${e?.message ?? 'erro'}. O que você digitou continua aqui. Pode gerar de novo: só entra o que faltou.`)
    }
    // O botão só volta com os saldos novos na tela.
    try { await onDone() } catch {
      setError('Não consegui atualizar os saldos da tela, então eles podem estar velhos. Se faltou algum ajuste, pode gerar de novo: só entra o que faltou.')
    }
    setSaving(false)
  }

  return (
    <section className="bg-white rounded-2xl p-5 shadow-soft border border-beetz-dark/5">
      <h3 className="font-bold flex items-center gap-2 mb-1"><ClipboardList size={17} /> Inventário físico</h3>
      <p className="text-sm text-beetz-dark/50 mb-4">
        Conte o que está na prateleira e digite aqui. Divergência vira ajuste automático — campo vazio significa "não conferi", não "zero".
      </p>
      {lastCentralCountAt !== undefined && (
        <p className="text-sm bg-beetz-gray rounded-xl px-3 py-2 mb-4">
          Último ajuste de contagem da central:{' '}
          <b>{lastDay
            ? `${lastDay.slice(8, 10)}/${lastDay.slice(5, 7)} (${lastDaysAgo === 0 ? 'hoje' : lastDaysAgo === 1 ? 'ontem' : `há ${lastDaysAgo} dias`})`
            : 'nenhum por esta tela'}</b>
          <span className="block text-xs text-beetz-dark/50 mt-0.5">Contagem que bate com o sistema não gera ajuste e não aparece aqui.</span>
        </p>
      )}

      {error && <p className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-xl px-3 py-2 mb-3">{error}</p>}
      {done && <p className="text-sm text-green-700 bg-green-50 border border-green-100 rounded-xl px-3 py-2 mb-3">{done}</p>}

      <select className={`${inputClass} mb-4 w-full sm:w-auto max-w-full`} value={locationId} disabled={saving}
        onChange={(e) => { setLocationId(e.target.value); setCounts({}); setDone(null); setCountAnyway(false) }}>
        <option value="">Conferir qual estoque...</option>
        {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
      </select>

      {leftovers.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-2xl p-4 mb-4 text-sm">
          <p className="font-bold">Antes de contar: {leftovers.length === 1 ? 'uma festa ainda não foi fechada' : `${leftovers.length} festas ainda não foram fechadas`}</p>
          <ul className="mt-2 space-y-1">
            {leftovers.map((p) => (
              <li key={p.eventId} className="flex justify-between gap-3">
                <span className="min-w-0 break-words">{eventLabel(p.event)}</span>
                <span className="font-semibold shrink-0">{p.units.toLocaleString('pt-BR')} un</span>
              </li>
            ))}
          </ul>
          <p className="mt-2">
            Se essa sobra já voltou pra prateleira, você vai contar ela agora, e depois a virada vai somar essa sobra em cima da sua contagem.
            O certo é fazer a virada primeiro e contar depois.
          </p>
          <button type="button" onClick={onGoToParties} className="mt-3 min-h-[44px] w-full sm:w-auto honey-gradient text-beetz-dark font-bold px-4 py-2.5 rounded-xl">
            Fechar as festas primeiro
          </button>
          <label className="flex items-center gap-3 mt-2 min-h-[44px] cursor-pointer">
            <input type="checkbox" className="w-5 h-5 shrink-0 accent-beetz-dark" checked={countAnyway} onChange={(e) => setCountAnyway(e.target.checked)} />
            <span>Quero contar mesmo assim. Não vou contar o que voltou dessas festas.</span>
          </label>
        </div>
      )}

      {locationId && !blockedByParties && (
        <>
          <div className="space-y-2 mb-4">
            {rows.map((p) => {
              const system = systemOf(p.id)
              const d = diffs.find((x) => x.product.id === p.id)
              return (
                <div key={p.id} className="flex items-center gap-3">
                  <span className="text-sm font-medium flex-1 min-w-0 truncate">{p.name}</span>
                  <span className="text-xs text-beetz-dark/40 whitespace-nowrap">sistema: {system} {p.unit}</span>
                  <input
                    type="text" inputMode="decimal" placeholder="contado"
                    className={`${inputClass} w-24 text-right`}
                    value={counts[p.id] ?? ''}
                    onChange={(e) => setCounts((c) => ({ ...c, [p.id]: e.target.value }))}
                  />
                  {d && d.diff !== 0 && (
                    <span className={`text-xs font-bold whitespace-nowrap ${d.diff > 0 ? 'text-green-600' : 'text-red-600'}`}>
                      {d.diff > 0 ? '+' : ''}{d.diff}
                    </span>
                  )}
                  {d && d.diff === 0 && <span className="text-xs text-beetz-dark/30">ok</span>}
                </div>
              )
            })}
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={handleConfirm} disabled={saving || divergent.length === 0}
              className="honey-gradient text-beetz-dark font-bold px-5 py-2.5 rounded-xl text-sm disabled:opacity-50"
            >
              {saving ? 'Ajustando...' : divergent.length === 0
                ? 'Nenhuma divergência'
                : `Gerar ${divergent.length} ajuste${divergent.length === 1 ? '' : 's'}`}
            </button>
            {Object.keys(counts).length > 0 && (
              <button onClick={() => setCounts({})} className="text-sm text-beetz-dark/50 hover:text-beetz-dark flex items-center gap-1">
                <X size={14} /> Limpar
              </button>
            )}
          </div>
        </>
      )}
    </section>
  )
}
