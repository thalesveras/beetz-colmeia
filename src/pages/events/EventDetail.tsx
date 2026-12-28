import { useEffect, useState } from 'react'
import { useParams, useSearchParams, Link } from 'react-router-dom'
import {
  addEventMember, countPendingExpenses, getEventById, listEventMembers,
  listEventStaffingApplications, listEventStaffingRequirements, listProfilesLite,
  requestEventParticipation, updateEventMemberStatus
} from '../../lib/dataService'
import type { EventItem, EventMember, Profile } from '../../lib/types'
import Avatar from '../../components/ui/Avatar'
import { Check, Clock, X } from 'lucide-react'
import ExpensesTab from './ExpensesTab'
import CashierTab from './CashierTab'
import ProductsTab from './ProductsTab'
import ProductionConsumptionTab from './ProductionConsumptionTab'
import RepassesTab from './RepassesTab'
import StaffingTab from './StaffingTab'
import EventStockSection from './EventStockSection'
import EventSummaryCard from './EventSummaryCard'
import FinancialSummaryCard from './FinancialSummaryCard'
import EventResumoTab from './EventResumoTab'
import ContractCard from './ContractCard'
import { useAuth } from '../../contexts/AuthContext'
import {
  canApproveEventRequests, canManageUsers, canViewCashierTab, canViewExpensesTab,
  canViewFinancialSummary, canViewStockTab
} from '../../lib/permissions'

// "Escala" já foi uma aba separada de "Equipe" — as duas montavam o time do
// evento por caminhos paralelos, com duas filas de aprovação, e confirmar numa
// criava membro na outra. Agora Equipe é o único lugar: vagas, candidatos e
// time confirmado juntos.
type TabKey = 'resumo' | 'equipe' | 'despesas' | 'recebimentos' | 'estoque' | 'produtos' | 'consumo' | 'repasses' | 'fechamentos'

export default function EventDetail() {
  const { id } = useParams()
  const { accessRole, userId } = useAuth()

  // Resumo primeiro (a porta de entrada), resto em ORDEM ALFABÉTICA — pedido
  // do dono: no celular, ordem previsível vale mais que ordem "lógica".
  const tabs: { key: TabKey; label: string }[] = [
    { key: 'resumo', label: 'Resumo' },
    ...(canViewStockTab(accessRole) ? [{ key: 'consumo' as TabKey, label: 'Consumo da produção' }] : []),
    ...(canViewExpensesTab(accessRole) ? [{ key: 'despesas' as TabKey, label: 'Despesas' }] : []),
    { key: 'equipe', label: 'Equipe' },
    ...(canViewStockTab(accessRole) ? [{ key: 'estoque' as TabKey, label: 'Estoque' }] : []),
    ...(canViewFinancialSummary(accessRole) ? [{ key: 'fechamentos' as TabKey, label: 'Fechamento' }] : []),
    ...(canViewStockTab(accessRole) ? [{ key: 'produtos' as TabKey, label: 'Produtos' }] : []),
    ...(canViewCashierTab(accessRole) ? [{ key: 'recebimentos' as TabKey, label: 'Recebimentos' }] : []),
    // Repasses = pagamentos à produtora do evento (financeiro), não confundir
    // com transferência de estoque (que mora dentro da aba Estoque).
    ...(canViewFinancialSummary(accessRole) ? [{ key: 'repasses' as TabKey, label: 'Repasses' }] : [])
  ]
  const [event, setEvent] = useState<EventItem | null>(null)
  const [members, setMembers] = useState<(EventMember & { profile: Profile | null })[]>([])
  const [leader, setLeader] = useState<Profile | null>(null)
  const [loading, setLoading] = useState(true)

  const [allProfiles, setAllProfiles] = useState<Profile[]>([])
  const [pickedProfile, setPickedProfile] = useState('')
  const [roleInput, setRoleInput] = useState('')
  const [requestRole, setRequestRole] = useState('')
  const [requesting, setRequesting] = useState(false)
  // /eventos/{id}?aba=produtos abre direto na aba (atalho que vem do Estoque).
  const [searchParams] = useSearchParams()
  // Aba que não existe ou que a pessoa não pode ver cai na primeira.
  const [pickedTab, setActiveTab] = useState<string | null>(() => searchParams.get('aba'))
  const activeTab: TabKey = tabs.find((t) => t.key === pickedTab)?.key ?? tabs[0].key
  const [pendingStaffing, setPendingStaffing] = useState(0)
  const [pendingExpenses, setPendingExpenses] = useState(0)
  // Se o evento tem vagas, o caminho é se candidatar a uma delas; o campo de
  // interesse em texto livre só aparece quando não há vaga nenhuma.
  const [hasRequirements, setHasRequirements] = useState(false)

  async function load() {
    if (!id) return
    setLoading(true)
    // TUDO em paralelo, numa leva só. A versão antiga era uma escadaria:
    // evento → perfil do líder → membros → UM getProfileById POR MEMBRO
    // (30+ perfis COMPLETOS, com foto base64 de até 3 MB) → listProfiles
    // cheio (7,8 MB) → vagas → candidaturas. Abrir um evento custava ~10 MB
    // e dezenas de idas ao banco em série. Agora: 5 chamadas paralelas, e
    // líder + membros + seletor bebem da MESMA lista leve.
    const [ev, rawMembers, all, reqs, apps, pendExp] = await Promise.all([
      getEventById(id),
      listEventMembers(id),
      listProfilesLite(),
      listEventStaffingRequirements(id),
      // Bolinha da aba Equipe: candidaturas aguardando decisão. Só pra quem
      // aprova — pro resto seria alarme sem botão. Falha vira lista vazia.
      canApproveEventRequests(accessRole)
        ? listEventStaffingApplications(id).catch(() => [])
        : Promise.resolve([]),
      // Bolinha da aba Despesas: quantas Pendentes (count leve). Só pra
      // quem enxerga a aba — e falha vira zero, nunca derruba a página.
      canViewExpensesTab(accessRole)
        ? countPendingExpenses(id).catch(() => 0)
        : Promise.resolve(0)
    ])
    setEvent(ev)
    const byId = new Map(all.map((p) => [p.id, p]))
    setLeader(ev?.leader_id ? byId.get(ev.leader_id) ?? null : null)
    setMembers(rawMembers.map((m) => ({ ...m, profile: byId.get(m.profile_id) ?? null })))
    setAllProfiles(all)
    setHasRequirements(reqs.length > 0)
    setPendingStaffing(apps.filter((a) => a.status === 'Candidatado').length)
    setPendingExpenses(pendExp)
    setLoading(false)
  }

  useEffect(() => { load() }, [id])

  async function handleAddMember() {
    if (!id || !pickedProfile) return
    await addEventMember(id, pickedProfile, roleInput || 'Equipe')
    setPickedProfile('')
    setRoleInput('')
    load()
  }

  async function handleRequestParticipation() {
    if (!id || !userId) return
    setRequesting(true)
    await requestEventParticipation(id, userId, requestRole || 'Equipe')
    setRequestRole('')
    setRequesting(false)
    load()
  }

  async function handleReviewRequest(memberId: string, status: EventMember['status']) {
    await updateEventMemberStatus(memberId, status)
    load()
  }

  if (!id) return null
  if (loading || !event) return <p className="p-8 text-beetz-dark/50">Carregando evento...</p>

  const approvedMembers = members.filter((m) => m.status === 'Aprovado')
  const pendingMembers = members.filter((m) => m.status === 'Pendente')
  const myMembership = members.find((m) => m.profile_id === userId)
  const availableProfiles = allProfiles.filter((p) => !members.some((m) => m.profile_id === p.id))

  return (
    <div className="space-y-6 max-w-4xl">
      <Link to="/eventos" className="text-sm text-beetz-dark/50 hover:text-beetz-dark">← Voltar para eventos</Link>

      {/* Tira de identidade GRUDADA no topo: deslizou por qualquer aba, o
          nome do evento segue à vista — sem ela, três abas depois ninguém
          sabia mais de qual festa era a tela. Fina de propósito (uma linha):
          as abas continuam em fluxo normal com o flex-wrap de sempre.
          Sangria -mx-4 = p-4 do container no mobile: cola sem vazar. */}
      {event && (
        <div className="sticky top-12 z-20 bg-beetz-gray/95 backdrop-blur-sm -mx-4 px-4 md:mx-0 md:px-0 py-1.5">
          <div className="flex items-center gap-2.5 min-w-0">
            {event.flyer_url ? (
              <img src={event.flyer_url} alt="" className="w-8 h-10 rounded-md object-cover shrink-0 border border-beetz-dark/10" />
            ) : (
              <div className="w-8 h-10 rounded-md dark-gradient flex items-center justify-center text-white text-xs font-extrabold shrink-0">
                {event.event_date.split('-')[2]}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <p className="font-extrabold leading-tight truncate">{event.name}</p>
              <p className="text-[11px] text-beetz-dark/50 truncate">
                {new Date(event.event_date + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: 'short' }).replace('.', '')}
                {event.location ? ` · ${event.location}` : ''} · {event.status}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Barra de abas no TOPO da página (pedido do dono: embaixo do cartão
          gigante do evento ela ficava invisível sem rolar). O cartão do evento,
          o líder e o contrato moraram pra dentro da aba Resumo — que agora é
          a capa completa do evento. */}
      <div className="bg-white rounded-2xl p-1.5 shadow-soft border border-beetz-dark/5">
        {/* flex-wrap: todas as abas visíveis de uma vez, inclusive no celular —
            a rolagem horizontal escondida cortava "Fechamento" pra fora da
            tela e a aba simplesmente não existia pra quem não rolasse. */}
        <div className="flex flex-wrap gap-1">
          {tabs.map((t) => (
            <button
              key={t.key}
              onClick={() => setActiveTab(t.key)}
              className={`relative whitespace-nowrap px-3.5 py-2 rounded-xl text-sm font-semibold transition-colors ${
                activeTab === t.key ? 'bg-beetz-dark text-white' : 'text-beetz-dark/60 hover:bg-beetz-gray'
              }`}
            >
              {t.label}
              {/* Bolinha vermelha: candidaturas esperando decisão da Diretoria. */}
              {t.key === 'equipe' && pendingStaffing > 0 && (
                <span className="absolute -top-1 -right-1 bg-red-500 text-white text-[10px] font-bold min-w-[17px] h-[17px] px-1 rounded-full flex items-center justify-center">
                  {pendingStaffing > 9 ? '9+' : pendingStaffing}
                </span>
              )}
              {/* Bolinha vermelha: despesas Pendentes esperando pagamento. */}
              {t.key === 'despesas' && pendingExpenses > 0 && (
                <span className="absolute -top-1 -right-1 bg-red-500 text-white text-[10px] font-bold min-w-[17px] h-[17px] px-1 rounded-full flex items-center justify-center">
                  {pendingExpenses > 9 ? '9+' : pendingExpenses}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {activeTab === 'resumo' && (
        <div className="space-y-6">
          <EventSummaryCard event={event} canEdit={canManageUsers(accessRole)} onSaved={setEvent} onStaffingChanged={load} />

          {leader && (
            <div className="bg-white rounded-2xl shadow-soft border border-beetz-dark/5 p-5 flex items-center gap-3">
              <Avatar src={leader.avatar_url} name={`${leader.first_name} ${leader.last_name}`} size="md" />
              <div>
                <p className="text-xs text-beetz-dark/50">Líder responsável</p>
                <Link to={`/perfil/${leader.id}`} className="font-semibold hover:underline">{leader.first_name} {leader.last_name}</Link>
              </div>
            </div>
          )}

          <EventResumoTab
            eventId={id}
            canExpenses={canViewExpensesTab(accessRole)}
            canCashier={canViewCashierTab(accessRole)}
            canStock={canViewStockTab(accessRole)}
            canFinance={canViewFinancialSummary(accessRole)}
            onNavigate={setActiveTab}
          />

          {canViewFinancialSummary(accessRole) && (
            <ContractCard event={event} onEventUpdated={setEvent} />
          )}
        </div>
      )}

      {activeTab === 'equipe' && (
        <div className="space-y-4">
          {/* Vagas + candidatos. É aqui que a equipe se monta quando o evento
              tem vagas definidas. */}
          <StaffingTab
            eventId={id}
            canManage={canApproveEventRequests(accessRole)}
            canFinance={canViewFinancialSummary(accessRole)}
            onTeamChanged={load}
          />

          {/* Interesse em texto livre: só faz sentido quando não há vaga
              cadastrada. Com vagas no ar, ter dois caminhos pra mesma coisa é
              justamente o que confundia antes. */}
          {!myMembership && !hasRequirements && (
            <div className="bg-white rounded-2xl p-5 shadow-soft border border-beetz-dark/5">
              <p className="font-semibold text-sm mb-1">Quer participar deste evento?</p>
              <p className="text-xs text-beetz-dark/50 mb-3">
                Esse evento ainda não tem vagas abertas. Deixe seu interesse que a Diretoria avalia.
              </p>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  value={requestRole} onChange={(e) => setRequestRole(e.target.value)} placeholder="Função desejada (ex: Garçom, Bar...)"
                  className="flex-1 rounded-xl border border-beetz-dark/15 text-sm px-3 py-2"
                />
                <button
                  onClick={handleRequestParticipation} disabled={requesting}
                  className="honey-gradient text-beetz-dark font-bold text-sm px-4 py-2 rounded-xl disabled:opacity-60"
                >
                  {requesting ? 'Enviando...' : 'Tenho interesse'}
                </button>
              </div>
            </div>
          )}

          {myMembership?.status === 'Pendente' && (
            <div className="flex items-center gap-2 bg-beetz-yellow/20 border border-beetz-yellow/40 rounded-2xl p-4 text-sm">
              <Clock size={16} className="text-beetz-dark/70 shrink-0" />
              Seu pedido para participar está aguardando aprovação da Diretoria.
            </div>
          )}

          {myMembership?.status === 'Recusado' && (
            <div className="flex items-center gap-2 bg-red-50 border border-red-100 rounded-2xl p-4 text-sm text-red-700">
              <X size={16} className="shrink-0" />
              Seu pedido para participar deste evento foi recusado.
            </div>
          )}

          {canApproveEventRequests(accessRole) && pendingMembers.length > 0 && (
            <div className="bg-white rounded-2xl p-6 shadow-soft border border-beetz-dark/5">
              <h2 className="font-bold mb-4">Pedidos de participação pendentes</h2>
              <div className="space-y-2">
                {pendingMembers.map((m) => m.profile && (
                  <div key={m.id} className="flex flex-wrap items-center gap-3 bg-beetz-gray rounded-xl p-3">
                    <Avatar src={m.profile.avatar_url} name={`${m.profile.first_name} ${m.profile.last_name}`} size="sm" />
                    <div className="flex-1 min-w-[140px]">
                      <p className="font-semibold text-sm">{m.profile.first_name} {m.profile.last_name}</p>
                      <p className="text-xs text-beetz-dark/50">{m.role_in_event}</p>
                    </div>
                    <button
                      onClick={() => handleReviewRequest(m.id, 'Aprovado')}
                      className="flex items-center gap-1.5 text-xs font-semibold bg-green-600 text-white px-3 py-2 rounded-lg hover:bg-green-700 transition-colors"
                    >
                      <Check size={13} /> Aprovar
                    </button>
                    <button
                      onClick={() => handleReviewRequest(m.id, 'Recusado')}
                      className="flex items-center gap-1.5 text-xs font-semibold bg-red-50 text-red-600 px-3 py-2 rounded-lg hover:bg-red-100 transition-colors"
                    >
                      <X size={13} /> Recusar
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="bg-white rounded-2xl p-6 shadow-soft border border-beetz-dark/5">
            <h2 className="font-bold mb-1">Quem vai trabalhar junto</h2>
            <p className="text-xs text-beetz-dark/50 mb-4">
              Time confirmado do evento — entra automaticamente quem é confirmado numa vaga acima,
              mais quem for escalado na mão.
            </p>
            {approvedMembers.length === 0 ? (
              <p className="text-sm text-beetz-dark/50">Equipe ainda não escalada.</p>
            ) : (
              <div className="grid sm:grid-cols-2 gap-3">
                {approvedMembers.map((m) => m.profile && (
                  <Link key={m.id} to={`/perfil/${m.profile.id}`} className="flex items-center gap-3 p-3 rounded-xl hover:bg-beetz-gray transition-colors">
                    <Avatar src={m.profile.avatar_url} name={`${m.profile.first_name} ${m.profile.last_name}`} size="md" />
                    <div>
                      <p className="font-semibold text-sm">{m.profile.first_name} {m.profile.last_name}</p>
                      <p className="text-xs text-beetz-dark/50">{m.role_in_event}</p>
                    </div>
                  </Link>
                ))}
              </div>
            )}

            {canManageUsers(accessRole) && (
              <div className="border-t border-beetz-dark/5 mt-5 pt-5 flex flex-col sm:flex-row gap-2">
                <select value={pickedProfile} onChange={(e) => setPickedProfile(e.target.value)} className="flex-1 rounded-xl border border-beetz-dark/15 text-sm px-3 py-2">
                  <option value="">Escalar colaborador(a)...</option>
                  {availableProfiles.map((p) => <option key={p.id} value={p.id}>{p.first_name} {p.last_name}</option>)}
                </select>
                <input
                  value={roleInput} onChange={(e) => setRoleInput(e.target.value)} placeholder="Função no evento"
                  className="sm:w-48 rounded-xl border border-beetz-dark/15 text-sm px-3 py-2"
                />
                <button onClick={handleAddMember} disabled={!pickedProfile} className="bg-beetz-dark text-white font-semibold text-sm px-4 py-2 rounded-xl disabled:opacity-40">
                  Adicionar
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'despesas' && canViewExpensesTab(accessRole) && (
        <div className="bg-white rounded-2xl p-6 shadow-soft border border-beetz-dark/5">
          <ExpensesTab eventId={id} />
        </div>
      )}

      {activeTab === 'recebimentos' && canViewCashierTab(accessRole) && (
        <div className="bg-white rounded-2xl p-6 shadow-soft border border-beetz-dark/5">
          <CashierTab eventId={id} canViewAll={canManageUsers(accessRole)} isApprovedMember={myMembership?.status === 'Aprovado'} />
        </div>
      )}

      {activeTab === 'produtos' && canViewStockTab(accessRole) && (
        <div className="bg-white rounded-2xl p-6 shadow-soft border border-beetz-dark/5">
          {/* % do produtor padrão = 100 − comissão Beetz do evento (o campo
              "Percentual Beetz" do fechamento). Cada produto pode sobrescrever. */}
          <ProductsTab
            eventId={id}
            defaultProducerPercent={event?.commission_percentage != null ? Math.max(0, 100 - event.commission_percentage) : null}
          />
        </div>
      )}

      {/* Uma conta só, sem informação solta: Sobra = Entrou − Consumo − Vendido.
          PDV, movimentações e transferências viraram sub-abas dentro da seção. */}
      {activeTab === 'estoque' && canViewStockTab(accessRole) && (
        <EventStockSection eventId={id} canApprove={canManageUsers(accessRole)} />
      )}

      {activeTab === 'consumo' && canViewStockTab(accessRole) && (
        <div className="bg-white rounded-2xl p-6 shadow-soft border border-beetz-dark/5">
          <ProductionConsumptionTab eventId={id} />
        </div>
      )}

      {activeTab === 'repasses' && canViewFinancialSummary(accessRole) && (
        <div className="bg-white rounded-2xl p-6 shadow-soft border border-beetz-dark/5">
          <RepassesTab eventId={id} canManage={canManageUsers(accessRole)} />
        </div>
      )}

      {activeTab === 'fechamentos' && canViewFinancialSummary(accessRole) && (
        <FinancialSummaryCard event={event} onEventUpdated={setEvent} />
      )}
    </div>
  )
}
