import { isDemoMode, supabase } from './supabaseClient'
import {
  mockAppSettings, mockBadgeDefConfigs, mockBadges, mockCashierSettlements, mockCompliments,
  mockDepartments, mockEventMembers, mockEventModalities, mockEventProducts, mockEventRepasses, mockEvents,
  mockEventStaffingRequirements, mockExpenseCategories, mockExpenses, mockHiveLevelConfigs,
  mockHoneyPoints, mockPaymentMethods, mockProducers, mockProductionConsumption, mockProducts,
  mockProfiles, mockRolePermissions, mockServiceModalities, mockStockLocations, mockStockMovements,
  mockSuppliers, mockTransferRequests
} from './mockData'
import { badgesFromStats, getHiveLevel, isProfileComplete } from './levels'
import type {
  AlertChannelSetting, AlertPref, AppNotification, AppSettings, CashierSettlementInternal, Badge, BadgeDefConfig, CashierSettlement, Compliment, Department, DnsSubdomain, DnsRecordType,
  EventFinancialSummary,
  EventChangeLogEntry, EventItem, EventMember, EventModality, EventProduct, EventRepasse, EventSalesImport, EventSalesLine, EventStaffingApplication, EventStaffingRequirement, Expense, PosProductAlias,
  ExpenseCategory, ExpenseStatus, HiveLevelConfig, HoneyPoint, LinkRedirect, MovementType, OpenStaffingSlot, PaymentMethodOption, Product,
  ProductionConsumption, Producer, Profile, ProfileStats, RolePermissions, ServiceModality,
  PendingProfileDirectoryItem, PendingProfilePickerItem, PendingProfileSensitive, StaffingApplicationStatus, StaffingRole, StockAvailable, StockBalance, StockReservation, ReservationStatus, ProductAvgCost, StockLocation, StockMovement,
  Supplier, TransferRequest, TransferRequestStatus, ZohoPendingProfile, EmailKind, EmailLogEntry
} from './types'

// ---------- Estado em memória para o modo demonstração ----------
import { ALERT_FLAG_KEYS } from './alerts'

const demoState = {
  alertChannels: ALERT_FLAG_KEYS.map((k) => ({
    alert_key: k, send_push: false, send_email: false, updated_at: new Date().toISOString()
  })) as AlertChannelSetting[],
  departments: [...mockDepartments],
  profiles: [...mockProfiles],
  events: [...mockEvents],
  eventMembers: [...mockEventMembers],
  honeyPoints: [...mockHoneyPoints],
  compliments: [...mockCompliments],
  badges: [...mockBadges],
  expenses: [...mockExpenses],
  cashierSettlements: [...mockCashierSettlements],
  stockLocations: [...mockStockLocations],
  products: [...mockProducts],
  stockMovements: [...mockStockMovements],
  rolePermissions: [...mockRolePermissions],
  expenseCategories: [...mockExpenseCategories],
  paymentMethods: [...mockPaymentMethods],
  hiveLevels: [...mockHiveLevelConfigs],
  badgeDefs: [...mockBadgeDefConfigs],
  appSettings: { ...mockAppSettings },
  suppliers: [...mockSuppliers],
  eventProducts: [...mockEventProducts],
  productionConsumption: [...mockProductionConsumption],
  transferRequests: [...mockTransferRequests],
  producers: [...mockProducers],
  serviceModalities: [...mockServiceModalities],
  eventModalities: [...mockEventModalities],
  eventStaffingRequirements: [...mockEventStaffingRequirements],
  eventRepasses: [...mockEventRepasses],
  linkRedirects: [] as LinkRedirect[],
  dnsSubdomains: [] as DnsSubdomain[],
  staffingApplications: [] as EventStaffingApplication[],
  notifications: [] as AppNotification[]
}

function uid(prefix: string) {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`
}

// ---------- Departamentos ----------
export async function listDepartments(): Promise<Department[]> {
  if (isDemoMode) return demoState.departments
  const { data, error } = await supabase.from('departments').select('*').order('name')
  if (error) throw error
  return data as Department[]
}

// Editável pela Diretoria em /configuracoes — troca a que perfil de acesso
// (Diretoria/Garçom/Caixa/Operacional/Colaborador) um departamento aponta.
export async function updateDepartmentAccessRole(departmentId: string, accessRole: string): Promise<void> {
  if (isDemoMode) {
    const idx = demoState.departments.findIndex((d) => d.id === departmentId)
    if (idx >= 0) demoState.departments[idx] = { ...demoState.departments[idx], access_role: accessRole }
    return
  }
  const { error } = await supabase.from('departments').update({ access_role: accessRole }).eq('id', departmentId)
  if (error) throw error
}

// Editar nome/ícone/descrição de um departamento no Mapa da Colmeia — via
// função no banco (update_department_details) em vez de update direto na
// tabela, de propósito: quem só tem a permissão "editar mapa" nunca consegue
// mexer no access_role por aqui (isso continua exclusivo da Diretoria).
export async function updateDepartmentDetails(
  departmentId: string, patch: { name: string; icon: string; description: string }
): Promise<void> {
  if (isDemoMode) {
    const idx = demoState.departments.findIndex((d) => d.id === departmentId)
    if (idx >= 0) demoState.departments[idx] = { ...demoState.departments[idx], ...patch }
    return
  }
  const { error } = await supabase.rpc('update_department_details', {
    dept_id: departmentId, p_name: patch.name, p_icon: patch.icon, p_description: patch.description
  })
  if (error) throw error
}

// ---------- Perfis ----------
// A Turma e os seletores de escalação só mostram gente com o perfil completo
// E já aprovada pela Diretoria — quem está pendente ainda não aparece pra equipe.
// Ordena por nome no banco: sem .order() o Postgres devolve na ordem que for
// mais barata pra ele, que muda sozinha conforme a tabela é escrita. Como 18
// telas leem daqui (e várias viram <select> de gente), ordenar aqui conserta
// todas de uma vez — ordenar em cada tela seria a mesma regra escrita 18 vezes.
export async function listProfiles(): Promise<Profile[]> {
  if (isDemoMode) return demoState.profiles
    .filter((p) => p.onboarding_completed && p.approval_status === 'Aprovado')
    .sort(byProfileName)
  return fetchAllPages(async (from, to) => {
    const { data, error } = await supabase.from('profiles').select('*')
      .eq('onboarding_completed', true).eq('approval_status', 'Aprovado')
      .order('first_name', { ascending: true }).order('last_name', { ascending: true })
      .range(from, to)
    if (error) throw error
    return data as Profile[]
  })
}

// pt-BR pra "Álvaro" vir antes de "Bruno" em vez de depois de "Zeca".
function byProfileName(a: { first_name?: string | null; last_name?: string | null }, b: { first_name?: string | null; last_name?: string | null }) {
  const name = (p: { first_name?: string | null; last_name?: string | null }) =>
    `${p.first_name ?? ''} ${p.last_name ?? ''}`.trim()
  return name(a).localeCompare(name(b), 'pt-BR')
}

export async function listPendingProfiles(): Promise<Profile[]> {
  if (isDemoMode) return demoState.profiles.filter((p) => p.onboarding_completed && p.approval_status === 'Pendente')
  const { data, error } = await supabase.from('profiles').select('*')
    .eq('onboarding_completed', true).eq('approval_status', 'Pendente')
  if (error) throw error
  return data as Profile[]
}

export async function setProfileApproval(profileId: string, status: 'Aprovado' | 'Rejeitado'): Promise<void> {
  if (isDemoMode) {
    const idx = demoState.profiles.findIndex((p) => p.id === profileId)
    if (idx >= 0) demoState.profiles[idx] = { ...demoState.profiles[idx], approval_status: status }
    return
  }
  const { error } = await supabase.from('profiles').update({ approval_status: status }).eq('id', profileId)
  if (error) throw error
}

export async function getProfileById(id: string): Promise<Profile | null> {
  if (isDemoMode) return demoState.profiles.find((p) => p.id === id) ?? null
  const { data, error } = await supabase.from('profiles').select('*').eq('id', id).maybeSingle()
  if (error) throw error
  return data as Profile | null
}

// ---------- Fundo (capa) do perfil ----------
// Vai pro Storage e guardamos só a URL — diferente do avatar, que hoje é salvo
// em base64 direto na coluna. Capa é imagem grande, e listProfiles() faz
// select('*') alimentando Turma/Dashboard/Ranking/Mapa: base64 aqui faria cada
// uma dessas telas baixar megabytes por pessoa.
const COVER_MAX_BYTES = 5 * 1024 * 1024 // o bucket avatars recusa acima disso
const COVER_MIME = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

export async function uploadProfileCover(userId: string, file: File): Promise<string> {
  if (!COVER_MIME.includes(file.type)) {
    throw new Error('Formato não aceito. Use JPG, PNG, WEBP ou GIF.')
  }
  if (file.size > COVER_MAX_BYTES) {
    throw new Error(`Imagem muito grande (${(file.size / 1024 / 1024).toFixed(1)} MB). O limite é 5 MB.`)
  }

  if (isDemoMode) {
    const idx = demoState.profiles.findIndex((p) => p.id === userId)
    const fakeUrl = URL.createObjectURL(file)
    if (idx >= 0) demoState.profiles[idx] = { ...demoState.profiles[idx], cover_url: fakeUrl }
    return fakeUrl
  }

  // Caminho fixo + upsert: trocar o fundo sobrescreve o anterior em vez de
  // acumular arquivo órfão a cada troca. Como a URL não muda, o navegador
  // serviria a imagem velha do cache — daí o ?v= no final.
  const path = `${userId}/cover`
  const { error: uploadError } = await supabase.storage
    .from('avatars')
    .upload(path, file, { upsert: true, contentType: file.type, cacheControl: '3600' })
  if (uploadError) throw uploadError

  const { data: pub } = supabase.storage.from('avatars').getPublicUrl(path)
  const url = `${pub.publicUrl}?v=${Date.now()}`

  const { error } = await supabase.from('profiles').update({ cover_url: url }).eq('id', userId)
  if (error) throw error
  return url
}

export async function removeProfileCover(userId: string): Promise<void> {
  if (isDemoMode) {
    const idx = demoState.profiles.findIndex((p) => p.id === userId)
    if (idx >= 0) demoState.profiles[idx] = { ...demoState.profiles[idx], cover_url: null }
    return
  }
  // Apaga o arquivo primeiro; se falhar, ainda assim limpamos a referência pra
  // a pessoa não ficar presa com um fundo que não consegue tirar.
  await supabase.storage.from('avatars').remove([`${userId}/cover`])
  const { error } = await supabase.from('profiles').update({ cover_url: null }).eq('id', userId)
  if (error) throw error
}

export async function updateProfileDepartment(profileId: string, departmentId: string): Promise<void> {
  if (isDemoMode) {
    const idx = demoState.profiles.findIndex((p) => p.id === profileId)
    const dept = demoState.departments.find((d) => d.id === departmentId)
    if (idx >= 0) {
      demoState.profiles[idx] = {
        ...demoState.profiles[idx],
        department_id: departmentId,
        // Promover alguém pra Diretoria já aprova a pessoa automaticamente.
        approval_status: dept?.slug === 'diretoria' ? 'Aprovado' : demoState.profiles[idx].approval_status
      }
    }
    return
  }
  const { data: dept } = await supabase.from('departments').select('slug').eq('id', departmentId).maybeSingle()
  const patch: Partial<Profile> = { department_id: departmentId }
  if (dept?.slug === 'diretoria') patch.approval_status = 'Aprovado'
  const { error } = await supabase.from('profiles').update(patch).eq('id', profileId)
  if (error) throw error
}

// Edição de perfil feita pela Diretoria (tela de Administração) — igual à
// edição que a própria pessoa faz no /cadastro, só que qualquer campo pode
// ser corrigido por quem administra o time, não só o dono do perfil.
export async function adminUpdateProfile(profileId: string, patch: Partial<Profile>): Promise<void> {
  if (isDemoMode) {
    const idx = demoState.profiles.findIndex((p) => p.id === profileId)
    if (idx >= 0) demoState.profiles[idx] = { ...demoState.profiles[idx], ...patch }
    return
  }
  const { error } = await supabase.from('profiles').update(patch).eq('id', profileId)
  if (error) throw error
}

// Apaga de vez a conta (auth + perfil, via Edge Function com service role).
// Não dá pra fazer isso com a chave anon direto no cliente — apagar uma conta
// de autenticação exige privilégio de admin, por isso passa pela function.
export async function adminDeleteProfile(profileId: string): Promise<void> {
  if (isDemoMode) {
    const idx = demoState.profiles.findIndex((p) => p.id === profileId)
    if (idx >= 0) demoState.profiles.splice(idx, 1)
    return
  }
  const { data, error } = await supabase.functions.invoke('admin-delete-profile', { body: { id: profileId } })
  if (error) throw new Error(await extractFunctionErrorMessage(error))
  if (data?.error) throw new Error(data.error)
}

export interface InviteTeamMemberInput {
  email: string
  first_name: string
  last_name: string
  role_hint?: string
  department_hint?: string
}

// "Convidar para o time" reaproveita a mesma engrenagem do importador de
// CSV/Zoho: cria um pré-cadastro (zoho_pending_profiles) pra essa pessoa.
// Não dispara nenhum e-mail — quando ela entrar no app com Google usando
// esse mesmo endereço, o cadastro dela já nasce preenchido e liberado.
export async function inviteTeamMember(input: InviteTeamMemberInput): Promise<void> {
  await importZohoPendingProfiles([{
    email: input.email.trim().toLowerCase(),
    first_name: input.first_name.trim() || null,
    last_name: input.last_name.trim() || null,
    role_hint: input.role_hint?.trim() || null,
    department_hint: input.department_hint?.trim() || null,
    cpf: null, phone: null, mother_name: null, father_name: null, city: null, state: null,
    avatar_url: null, about_me: null, fun_fact: null, favorite_events: null, instagram: null,
    personal_quote: null, skills: [], work_location: null, experience_level: null, entry_date: null,
    zoho_record_id: null
  }])
}

// Tenta casar o e-mail de quem está se cadastrando com um perfil pré-importado
// (hoje, do histórico do Zoho) e, se achar, pré-preenche o perfil recém-criado
// com esses dados — a pessoa só revisa e confirma no /cadastro, em vez de
// digitar tudo do zero. Não existe staging em modo demo, então isso é um no-op.
export async function claimPendingProfile(userId: string, email: string): Promise<void> {
  if (isDemoMode || !email) return
  const { error } = await supabase.rpc('claim_pending_profile', { p_user_id: userId, p_email: email })
  if (error) console.error('Falha ao casar perfil pendente:', error)
}

// Habilidades mais listadas na colmeia (perfis + pré-cadastros), pra virar
// chip de 1 toque no cadastro. A RPC roda como definer: quem está se
// cadastrando não enxerga os perfis todos — e não precisa.
export async function listTopSkills(limit = 12): Promise<string[]> {
  if (isDemoMode) return ['Atendimento', 'Coquetelaria', 'Caixa', 'Bartender', 'Vendas', 'Bilheteria']
  const { data, error } = await supabase.rpc('list_top_skills', { lim: limit })
  if (error) throw error
  return ((data ?? []) as { skill: string }[]).map((r) => r.skill)
}

export interface ImportZohoPendingResult {
  totalRows: number
  imported: number
  skippedNoEmail: number
  skippedAlreadyClaimed: number
}

// Usado pelo Importador de perfis (Configurações). Recebe linhas já mapeadas
// e limpas (ver ProfileImporterSection) e grava em zoho_pending_profiles —
// nunca mexe direto em `profiles`. Uma pessoa cujo e-mail já foi reivindicado
// (ela já se cadastrou e o cadastro dela já puxou esses dados uma vez) é
// pulada, pra não sobrescrever nada que a pessoa já tenha revisado/editado.
export async function importZohoPendingProfiles(rows: Partial<ZohoPendingProfile>[]): Promise<ImportZohoPendingResult> {
  const withEmail = rows.filter((r) => !!r.email)
  const skippedNoEmail = rows.length - withEmail.length

  if (isDemoMode) {
    return { totalRows: rows.length, imported: withEmail.length, skippedNoEmail, skippedAlreadyClaimed: 0 }
  }

  const emails = withEmail.map((r) => (r.email as string).toLowerCase())
  const { data: claimed, error: claimedError } = await supabase
    .from('zoho_pending_profiles')
    .select('email')
    .in('email', emails)
    .not('claimed_at', 'is', null)
  if (claimedError) throw claimedError

  const claimedSet = new Set((claimed ?? []).map((r: any) => r.email))
  const toUpsert = withEmail.filter((r) => !claimedSet.has((r.email as string).toLowerCase()))
    .map((r) => ({ ...r, email: (r.email as string).toLowerCase() }))

  if (toUpsert.length > 0) {
    const { error } = await supabase.from('zoho_pending_profiles').upsert(toUpsert, { onConflict: 'email' })
    if (error) throw error
  }

  return {
    totalRows: rows.length,
    imported: toUpsert.length,
    skippedNoEmail,
    skippedAlreadyClaimed: claimedSet.size
  }
}

export interface ZohoPendingProfilesStats {
  total: number
  claimed: number
  waiting: number
}

// Contagem "ao vivo" de zoho_pending_profiles, direto do banco — não depende
// do resultado da última sincronização/importação, que só mostra o que
// aconteceu naquela rodada específica. Serve pra Diretoria conferir a
// qualquer momento quantos pré-cadastros existem no total e quantos já
// viraram perfil de verdade (claimed_at preenchido).
export async function getZohoPendingProfilesStats(): Promise<ZohoPendingProfilesStats> {
  if (isDemoMode) {
    return { total: 0, claimed: 0, waiting: 0 }
  }
  const { count: total, error: totalError } = await supabase
    .from('zoho_pending_profiles')
    .select('*', { count: 'exact', head: true })
  if (totalError) throw totalError

  const { count: claimed, error: claimedError } = await supabase
    .from('zoho_pending_profiles')
    .select('*', { count: 'exact', head: true })
    .not('claimed_at', 'is', null)
  if (claimedError) throw claimedError

  const totalCount = total ?? 0
  const claimedCount = claimed ?? 0
  return { total: totalCount, claimed: claimedCount, waiting: totalCount - claimedCount }
}

export interface SyncZohoCreatorResult {
  totalFetched: number
  imported: number
  skippedNoEmail: number
  skippedAlreadyClaimed: number
}

// O cliente do supabase-js só lança "Edge Function returned a non-2xx status
// code" por padrão quando a function responde com erro — a mensagem de verdade
// (que a nossa function manda no corpo JSON) fica em error.context, que é o
// Response bruto e precisa ser lido à parte.
async function extractFunctionErrorMessage(error: any): Promise<string> {
  const ctx = error?.context
  if (ctx && typeof ctx.clone === 'function') {
    try {
      const body = await ctx.clone().json()
      if (body?.error) return body.error
    } catch {
      try {
        const text = await ctx.clone().text()
        if (text) return text
      } catch {
        // segue pro fallback abaixo
      }
    }
  }
  return error?.message ?? 'Erro desconhecido ao chamar a Edge Function.'
}

// Puxa direto da API do Zoho Creator (relatório Equipe) em vez de depender de
// export manual de CSV. A troca de token e a chamada à API do Zoho acontecem
// na Edge Function zoho-creator-sync (os secrets do Zoho não passam pelo navegador).
export async function syncZohoCreator(): Promise<SyncZohoCreatorResult> {
  if (isDemoMode) {
    return { totalFetched: 0, imported: 0, skippedNoEmail: 0, skippedAlreadyClaimed: 0 }
  }
  const { data, error } = await supabase.functions.invoke('zoho-creator-sync', { body: {} })
  if (error) throw new Error(await extractFunctionErrorMessage(error))
  if (data?.error) throw new Error(data.error)
  return data
}

export interface ZohoFieldInfo {
  link_name: string
  display_name: string
  type: number
}

// Modo diagnóstico: só lista os campos reais do formulário (ex: "Adicionar_equipe")
// no Zoho Creator, sem gravar nada — usado pra conferir/corrigir o mapeamento
// fixo no código da Edge Function antes de rodar a sincronização de verdade.
export async function inspectZohoCreatorFields(formLinkName?: string): Promise<{ formLinkName: string; fields: ZohoFieldInfo[] }> {
  if (isDemoMode) {
    return { formLinkName: formLinkName ?? 'Adicionar_equipe', fields: [] }
  }
  const { data, error } = await supabase.functions.invoke('zoho-creator-sync', {
    body: { inspect: true, form_link_name: formLinkName }
  })
  if (error) throw new Error(await extractFunctionErrorMessage(error))
  if (data?.error) throw new Error(data.error)
  return data
}

export interface ZohoMetaItem {
  display_name: string
  link_name: string
  type?: string
}

// Modo de descoberta: lista todos os formulários e relatórios que existem no
// app "controle" do Zoho Creator (só leitura, não grava nada). Serve pra
// descobrir os nomes certos de Eventos/Despesas/etc antes de configurar uma
// nova importação, sem precisar adivinhar ou pedir pro Zoho na mão.
export async function listZohoMeta(): Promise<{ forms: ZohoMetaItem[]; reports: ZohoMetaItem[] }> {
  if (isDemoMode) return { forms: [], reports: [] }
  const { data, error } = await supabase.functions.invoke('zoho-creator-sync', { body: { list_meta: true } })
  if (error) throw new Error(await extractFunctionErrorMessage(error))
  if (data?.error) throw new Error(data.error)
  return data
}

export interface ZohoReportPeek {
  reportLinkName: string
  records: Record<string, unknown>[]
  fieldNames: string[]
}

// Pré-visualização de um relatório qualquer do Zoho Creator (poucos registros,
// sem gravar nada) — usado pra entender o formato de um relatório novo antes
// de decidir se/como importar (ex: "Lista_de_transferencias").
export async function peekZohoReport(reportLinkName: string, maxRecords = 5): Promise<ZohoReportPeek> {
  if (isDemoMode) return { reportLinkName, records: [], fieldNames: [] }
  const { data, error } = await supabase.functions.invoke('zoho-creator-sync', {
    body: { peek: true, report_link_name: reportLinkName, max_records: maxRecords }
  })
  if (error) throw new Error(await extractFunctionErrorMessage(error))
  if (data?.error) throw new Error(data.error)
  return data
}

export interface ZohoAuthorizeResult {
  authorized: boolean
  scope_ok: boolean
  scope_detail: string | null
  granted_scope: string | null
}

// Reautorização sem terminal: manda o código gerado no api-console pra edge
// function, que troca por refresh token usando os secrets que já estão lá e
// guarda no cofre do banco (zoho_oauth_tokens, só service_role lê). O token
// não passa pelo navegador nem aparece pra ninguém — nasceu do dia em que
// renovar token exigia curl e o terminal venceu a briga.
export async function authorizeZohoWithCode(grantCode: string): Promise<ZohoAuthorizeResult> {
  if (isDemoMode) return { authorized: true, scope_ok: true, scope_detail: null, granted_scope: null }
  const { data, error } = await supabase.functions.invoke('zoho-creator-sync', {
    body: { authorize: true, grant_code: grantCode }
  })
  if (error) throw new Error(await extractFunctionErrorMessage(error))
  if (data?.error) throw new Error(data.error)
  return data
}

export interface ImportPendingPhotosBatchResult {
  mode: 'avatar' | 'document'
  processed: number
  succeeded: number
  failed: number
  remaining: number
}

// Processa um lote de fotos (de perfil ou de documento) do pré-cadastro:
// baixa da fonte externa e sobe pro nosso Storage (avatars é público,
// documents é privado — ver import-pending-photos). Chamar repetidas vezes
// até remaining chegar a 0 é o que dá o efeito "por etapas" na UI.
export async function importPendingPhotosBatch(
  mode: 'avatar' | 'document', batchSize = 50
): Promise<ImportPendingPhotosBatchResult> {
  if (isDemoMode) {
    return { mode, processed: 0, succeeded: 0, failed: 0, remaining: 0 }
  }
  const { data, error } = await supabase.functions.invoke('import-pending-photos', {
    body: { mode, batchSize }
  })
  if (error) throw new Error(await extractFunctionErrorMessage(error))
  if (data?.error) throw new Error(data.error)
  return data
}

// Link assinado de curta duração (5min) pra foto de documento de UMA pessoa
// — nunca fica salvo em lugar nenhum, é gerado sob demanda só quando a
// Diretoria pede pra ver aquela pessoa específica.
export async function getPendingDocumentSignedUrl(pendingProfileId: string): Promise<{ url: string; expiresInSeconds: number }> {
  const { data, error } = await supabase.functions.invoke('get-pending-document-url', {
    body: { id: pendingProfileId }
  })
  if (error) throw new Error(await extractFunctionErrorMessage(error))
  if (data?.error) throw new Error(data.error)
  return data
}

export async function upsertProfile(profile: Partial<Profile> & { id: string }): Promise<Profile> {
  if (isDemoMode) {
    const idx = demoState.profiles.findIndex((p) => p.id === profile.id)
    if (idx >= 0) {
      demoState.profiles[idx] = { ...demoState.profiles[idx], ...profile }
      return demoState.profiles[idx]
    }
    const blank: Profile = {
      id: profile.id, first_name: '', last_name: '', birth_date: null, cpf: null, phone: null,
      email: profile.email ?? '', city: null, state: null, mother_name: null, father_name: null,
      emergency_contact_name: null, emergency_contact_phone: null, department_id: null, role: null,
      experience_level: null, entry_date: null, work_location: null, skills: [], health_conditions: null,
      allergies: null, important_notes: null, about_me: null, fun_fact: null, favorite_events: null,
      instagram: null, personal_quote: null, avatar_url: null, onboarding_completed: false,
      approval_status: 'Aprovado', created_at: new Date().toISOString(), ...profile
    }
    demoState.profiles.push(blank)
    return blank
  }
  const { data, error } = await supabase.from('profiles').upsert(profile).select().single()
  if (error) throw error
  return data as Profile
}

// ---------- Eventos ----------
export async function listEvents(): Promise<EventItem[]> {
  if (isDemoMode) return [...demoState.events].sort((a, b) => a.event_date < b.event_date ? 1 : -1)
  const { data, error } = await supabase.from('events').select('*').order('event_date', { ascending: false })
  if (error) throw error
  return data as EventItem[]
}

export async function getEventById(id: string): Promise<EventItem | null> {
  if (isDemoMode) return demoState.events.find((e) => e.id === id) ?? null
  const { data, error } = await supabase.from('events').select('*').eq('id', id).maybeSingle()
  if (error) throw error
  return data as EventItem | null
}

// Clonar evento: copia a ficha (local, produtora, estilo, horários, flyer) e,
// se pedido, as VAGAS da escala. Não copia nada operacional/financeiro
// (despesas, recebimentos, candidaturas, produtos, repasses) — evento novo
// nasce limpo. Clonar vagas dispara o alerta de "Vaga aberta" (push!) pra
// colmeia — quem chama mostra o aviso antes.
export async function cloneEvent(source: EventItem, input: {
  name: string
  event_date: string
  copyStaffing: boolean
}): Promise<EventItem> {
  const created = await createEvent({
    name: input.name.trim(),
    event_date: input.event_date,
    location: source.location,
    city: source.city,
    status: 'Planejado',
    leader_id: source.leader_id,
    producer_id: source.producer_id,
    producer_name: source.producer_name,
    producer_auth_email: source.producer_auth_email,
    producer_auth_email_secondary: source.producer_auth_email_secondary,
    address: source.address,
    start_time: source.start_time,
    end_date: null,
    end_time: source.end_time,
    link: source.link,
    music_style: source.music_style,
    flyer_url: source.flyer_url,
    tax_percentage: source.tax_percentage
  } as NewEventInput)

  if (input.copyStaffing) {
    const reqs = await listEventStaffingRequirements(source.id)
    for (const r of reqs) {
      await createEventStaffingRequirement({
        event_id: created.id,
        role_label: r.role_label,
        quantity: r.quantity,
        unit_cost: r.unit_cost,
        notes: r.notes,
        role_id: r.role_id
      })
    }
  }
  return created
}

// Excluir evento (Diretoria): as FKs derrubam junto tudo que é do evento
// (despesas, recebimentos, escala, produtos, repasses, histórico); os
// movimentos de estoque ficam, desvinculados — história do almoxarifado.
export async function deleteEvent(id: string): Promise<void> {
  if (isDemoMode) {
    demoState.events = demoState.events.filter((e) => e.id !== id)
    return
  }
  const { error } = await supabase.from('events').delete().eq('id', id)
  if (error) throw error
}

// Flyer NUNCA mais mora dentro da tabela: imagem colada/enviada chega como
// data: URL (base64) e era gravada inteira em events.flyer_url — 64 flyers
// somavam 19 MB, baixados a CADA abertura de qualquer tela que lista eventos
// (foi o que deixou o app lento em nov/2026). Aqui ela sobe pro Storage
// (bucket público avatars, pasta do próprio usuário — mesma policy do flyer
// do portal do produtor) e o campo guarda só a URL. Se o upload falhar, o
// evento salva SEM trocar o flyer (melhor que entupir a tabela de novo).
async function flyerParaStorage(flyer: string | null | undefined): Promise<string | null | undefined> {
  if (!flyer || !flyer.startsWith('data:')) return flyer
  try {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return undefined
    const blob = await (await fetch(flyer)).blob()
    const ext = (blob.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg').replace('svg+xml', 'svg')
    const path = `${user.id}/flyer-${Date.now()}.${ext}`
    const { error } = await supabase.storage.from('avatars').upload(path, blob, {
      contentType: blob.type || 'image/jpeg', cacheControl: '31536000'
    })
    if (error) return undefined
    return supabase.storage.from('avatars').getPublicUrl(path).data.publicUrl
  } catch {
    return undefined
  }
}

export async function updateEvent(id: string, patch: Partial<Omit<EventItem, 'id' | 'created_at'>>): Promise<EventItem> {
  if (isDemoMode) {
    const idx = demoState.events.findIndex((e) => e.id === id)
    if (idx < 0) throw new Error('Evento não encontrado')
    demoState.events[idx] = { ...demoState.events[idx], ...patch }
    return demoState.events[idx]
  }
  if ('flyer_url' in patch) {
    const fl = await flyerParaStorage(patch.flyer_url)
    if (fl === undefined) {
      const { flyer_url: _descarta, ...resto } = patch
      patch = resto
    } else {
      patch = { ...patch, flyer_url: fl }
    }
  }
  const { data, error } = await supabase.from('events').update(patch).eq('id', id).select().single()
  if (error) throw error
  return data as EventItem
}

// Só os campos essenciais são obrigatórios ao criar; o resumo do evento e os
// campos financeiros do fechamento podem ser preenchidos depois, na página do evento.
export type NewEventInput =
  Pick<EventItem, 'name' | 'event_date' | 'location' | 'city' | 'status' | 'leader_id'> &
  Partial<Omit<EventItem, 'id' | 'created_at' | 'name' | 'event_date' | 'location' | 'city' | 'status' | 'leader_id'>>

const eventResumoDefaults = {
  producer_name: null, producer_auth_email: null, producer_auth_email_secondary: null,
  address: null, start_time: null, end_date: null, end_time: null, link: null,
  music_style: null, flyer_url: null, sales_amount: 0, commission_percentage: 0,
  credits_bonus: 0, repasses: 0, tax_percentage: null,
  producer_id: null, contract_status: 'Rascunho' as const, zapsign_doc_token: null,
  zapsign_signer_token: null, zapsign_sign_url: null, signed_file_url: null, contract_signed_at: null
}

export async function createEvent(event: NewEventInput): Promise<EventItem> {
  if (isDemoMode) {
    const newEvent: EventItem = { ...eventResumoDefaults, ...event, id: uid('e'), created_at: new Date().toISOString() }
    demoState.events.push(newEvent)
    return newEvent
  }
  if (event.flyer_url && event.flyer_url.startsWith('data:')) {
    const fl = await flyerParaStorage(event.flyer_url)
    event = { ...event, flyer_url: fl ?? null }
  }
  const { data, error } = await supabase.from('events').insert(event).select().single()
  if (error) throw error
  return data as EventItem
}

export async function listEventMembers(eventId: string): Promise<EventMember[]> {
  if (isDemoMode) return demoState.eventMembers.filter((m) => m.event_id === eventId)
  const { data, error } = await supabase.from('event_members').select('*').eq('event_id', eventId)
  if (error) throw error
  return data as EventMember[]
}

// Escalação direta (feita por Diretoria/líder) — o vínculo já nasce Aprovado.
export async function addEventMember(eventId: string, profileId: string, roleInEvent: string): Promise<EventMember> {
  if (isDemoMode) {
    const newMember: EventMember = {
      id: uid('m'), event_id: eventId, profile_id: profileId, role_in_event: roleInEvent,
      status: 'Aprovado', created_at: new Date().toISOString()
    }
    demoState.eventMembers.push(newMember)
    return newMember
  }
  const { data, error } = await supabase.from('event_members')
    .insert({ event_id: eventId, profile_id: profileId, role_in_event: roleInEvent, status: 'Aprovado' }).select().single()
  if (error) throw error
  return data as EventMember
}

// Pedido de participação feito pelo próprio colaborador — nasce Pendente até
// a Diretoria aprovar.
export async function requestEventParticipation(eventId: string, profileId: string, roleInEvent: string): Promise<EventMember> {
  if (isDemoMode) {
    const newMember: EventMember = {
      id: uid('m'), event_id: eventId, profile_id: profileId, role_in_event: roleInEvent,
      status: 'Pendente', created_at: new Date().toISOString()
    }
    demoState.eventMembers.push(newMember)
    return newMember
  }
  const { data, error } = await supabase.from('event_members')
    .insert({ event_id: eventId, profile_id: profileId, role_in_event: roleInEvent, status: 'Pendente' }).select().single()
  if (error) throw error
  return data as EventMember
}

export async function updateEventMemberStatus(id: string, status: EventMember['status']): Promise<void> {
  if (isDemoMode) {
    const idx = demoState.eventMembers.findIndex((m) => m.id === id)
    if (idx >= 0) demoState.eventMembers[idx] = { ...demoState.eventMembers[idx], status }
    return
  }
  const { error } = await supabase.from('event_members').update({ status }).eq('id', id)
  if (error) throw error
}

// Conta como "evento da pessoa" (pra gamificação e listagens) só quem já
// teve a participação Aprovada — pedido pendente ainda não conta.
export async function listEventsForProfile(profileId: string): Promise<EventItem[]> {
  const allMembers = isDemoMode
    ? demoState.eventMembers.filter((m) => m.profile_id === profileId && m.status === 'Aprovado')
    : (await supabase.from('event_members').select('*').eq('profile_id', profileId).eq('status', 'Aprovado')).data ?? []
  const eventIds = new Set(allMembers.map((m: EventMember) => m.event_id))
  const all = await listEvents()
  return all.filter((e) => eventIds.has(e.id))
}

// ---------- Mel & Elogios ----------
export async function giveHoney(fromId: string, toId: string, amount: number, reason: string): Promise<HoneyPoint> {
  if (isDemoMode) {
    const hp: HoneyPoint = { id: uid('h'), from_profile_id: fromId, to_profile_id: toId, amount, reason, created_at: new Date().toISOString() }
    demoState.honeyPoints.push(hp)
    return hp
  }
  const { data, error } = await supabase.from('honey_points')
    .insert({ from_profile_id: fromId, to_profile_id: toId, amount, reason }).select().single()
  if (error) throw error
  return data as HoneyPoint
}

export async function giveCompliment(fromId: string, toId: string, message: string): Promise<Compliment> {
  if (isDemoMode) {
    const c: Compliment = { id: uid('c'), from_profile_id: fromId, to_profile_id: toId, message, created_at: new Date().toISOString() }
    demoState.compliments.push(c)
    return c
  }
  const { data, error } = await supabase.from('compliments')
    .insert({ from_profile_id: fromId, to_profile_id: toId, message }).select().single()
  if (error) throw error
  return data as Compliment
}

// Panorama da gestão (Gestão → Elogios): tudo de uma vez. Volume é pequeno
// (dezenas/centenas de linhas) — duas listas simples batem qualquer RPC aqui.
export async function listAllCompliments(): Promise<Compliment[]> {
  if (isDemoMode) return [...demoState.compliments].sort((a, b) => b.created_at.localeCompare(a.created_at))
  const { data, error } = await supabase.from('compliments').select('*').order('created_at', { ascending: false })
  if (error) throw error
  return data as Compliment[]
}

export async function listAllHoneyPoints(): Promise<HoneyPoint[]> {
  if (isDemoMode) return [...demoState.honeyPoints].sort((a, b) => b.created_at.localeCompare(a.created_at))
  const { data, error } = await supabase.from('honey_points').select('*').order('created_at', { ascending: false })
  if (error) throw error
  return data as HoneyPoint[]
}

export async function listComplimentsForProfile(profileId: string): Promise<Compliment[]> {
  if (isDemoMode) return demoState.compliments.filter((c) => c.to_profile_id === profileId)
  const { data, error } = await supabase.from('compliments').select('*').eq('to_profile_id', profileId).order('created_at', { ascending: false })
  if (error) throw error
  return data as Compliment[]
}

export async function listBadgesForProfile(profileId: string): Promise<Badge[]> {
  if (isDemoMode) return demoState.badges.filter((b) => b.profile_id === profileId)
  const { data, error } = await supabase.from('badges').select('*').eq('profile_id', profileId)
  if (error) throw error
  return data as Badge[]
}

// ---------- Estatísticas agregadas ----------
export async function getProfileStats(profileId: string): Promise<ProfileStats> {
  const events = await listEventsForProfile(profileId)
  const honeyList = isDemoMode
    ? demoState.honeyPoints.filter((h) => h.to_profile_id === profileId)
    : ((await supabase.from('honey_points').select('*').eq('to_profile_id', profileId)).data ?? [])
  const compliments = await listComplimentsForProfile(profileId)
  const manualBadges = await listBadgesForProfile(profileId)
  // Medalha viva de perfil completo: recalculada aqui a cada visita — se a
  // pessoa apagar um dado, a medalha apaga junto (o aviso do sininho é que
  // só sai uma vez, via trigger no banco).
  const prof = await getProfileById(profileId)

  const honeyReceived = honeyList.reduce((sum: number, h: HoneyPoint) => sum + (h.amount ?? 0), 0)
  const eventsCount = events.length
  const hiveLevel = getHiveLevel(eventsCount).level
  const autoBadges = badgesFromStats(eventsCount, compliments.length, isProfileComplete(prof))
  const allBadgeTypes = Array.from(new Set([...autoBadges, ...manualBadges.map((b) => b.badge_type)]))

  return {
    eventsCount,
    honeyReceived,
    complimentsReceived: compliments.length,
    hiveLevel,
    badges: allBadgeTypes
  }
}

export interface RankingEntry {
  profile: Profile
  honeyReceived: number
  complimentsReceived: number
  eventsCount: number
  score: number
}

// ---------- Alertas: preferência pessoal ----------
// O catálogo dos tipos mora em lib/alerts.ts (ALERT_TYPES) — fonte única.
// Aqui é só a preferência da pessoa: o cargo (Configurações) dá o teto e
// isto desliga tipos individualmente. Sem linha = ligado.
// Minhas preferências: Map alert_key → enabled (tipo ausente = ligado).
export async function listMyAlertPrefs(profileId: string): Promise<Map<string, boolean>> {
  if (isDemoMode) return new Map()
  const { data, error } = await supabase.from('alert_prefs').select('*').eq('profile_id', profileId)
  if (error) throw error
  return new Map(((data ?? []) as AlertPref[]).map((p) => [p.alert_key, p.enabled]))
}

export async function setMyAlertPref(profileId: string, alertKey: string, enabled: boolean): Promise<void> {
  if (isDemoMode) return
  const { error } = await supabase.from('alert_prefs')
    .upsert({ profile_id: profileId, alert_key: alertKey, enabled, updated_at: new Date().toISOString() })
  if (error) throw error
}

export async function getRanking(): Promise<RankingEntry[]> {
  // Demo roda local, sem rede — o loop não custa nada aqui.
  if (isDemoMode) {
    const profiles = await listProfiles()
    const entries: RankingEntry[] = []
    for (const profile of profiles) {
      const stats = await getProfileStats(profile.id)
      entries.push({
        profile,
        honeyReceived: stats.honeyReceived,
        complimentsReceived: stats.complimentsReceived,
        eventsCount: stats.eventsCount,
        score: stats.honeyReceived + stats.complimentsReceived * 2
      })
    }
    return entries.sort((a, b) => b.score - a.score)
  }
  // Produção: o ranking inteiro vem PRONTO do banco em UMA chamada (RPC
  // get_hive_ranking, ~9 KB). A versão antiga fazia listProfiles (7,8 MB —
  // tinha avatar base64 de até 3 MB no meio) + 4 buscas POR PESSOA em série:
  // ~269 requisições. Era isso que segurava Dashboard e Ranking por minutos
  // em conexão de evento. Avatar base64 volta null de propósito (vira inicial).
  const { data, error } = await supabase.rpc('get_hive_ranking', { p_limit: 100 })
  if (error) throw error
  return ((data ?? []) as {
    profile_id: string; first_name: string; last_name: string; role: string | null
    avatar_url: string | null; honey_received: number; compliments_received: number
    events_count: number; score: number
  }[]).map((r) => ({
    profile: {
      id: r.profile_id, first_name: r.first_name, last_name: r.last_name,
      role: r.role, avatar_url: r.avatar_url
    } as unknown as Profile,
    honeyReceived: Number(r.honey_received),
    complimentsReceived: Number(r.compliments_received),
    eventsCount: Number(r.events_count),
    score: Number(r.score)
  }))
}

// Perfis LEVES (view profiles_lite): nome, departamento e avatar já filtrado
// contra base64. O listProfiles cheio pesa ~7,8 MB (fotos gravadas na coluna,
// uma de 3 MB); a view volta em ~KB e o rosto continua aparecendo pra quem
// tem foto no Storage — base64 vira inicial até ser migrado. Serve Dashboard,
// Equipe, Recebimentos e qualquer tela que não edita o perfil.
export async function listProfilesLite(): Promise<Profile[]> {
  if (isDemoMode) return listProfiles()
  const { data, error } = await supabase.from('profiles_lite').select('*').order('first_name')
  if (error) throw error
  return (data ?? []) as unknown as Profile[]
}

// ---------- Despesas ----------
export type NewExpenseInput = Omit<Expense, 'id' | 'created_at' | 'total'>

export async function listExpensesForEvent(eventId: string): Promise<Expense[]> {
  if (isDemoMode) {
    return demoState.expenses.filter((e) => e.event_id === eventId).sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
  }
  const { data, error } = await supabase.from('expenses').select('*').eq('event_id', eventId).order('created_at', { ascending: false })
  if (error) throw error
  return data as Expense[]
}

// Todas as despesas, de todos os eventos — usado na visão financeira global
// (/financeiro), que cruza com listEvents() pra filtrar por mês/produtor/evento.
// MAGRA de propósito: o select('*') baixava comprovante + assinatura +
// repasse em base64 de TODAS as despesas (16 MB) — e nenhum consumidor
// desta lista usa esses anexos. Quem edita UMA despesa busca os anexos dela
// sob demanda (getExpenseAttachments). eventIds recorta já no banco.
const EXPENSE_LEAN_COLS =
  'id,event_id,status,category,payment_method,description,quantity,unit_value,dex_fee,total,created_by,created_at,team_member_id,supplier_id,pending_team_member_id,zoho_expense_id,stock_movement_id,staffing_application_id'

export async function listAllExpenses(eventIds?: string[]): Promise<Expense[]> {
  if (isDemoMode) {
    return [...demoState.expenses]
      .filter((e) => !eventIds || eventIds.length === 0 || eventIds.includes(e.event_id))
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
  }
  let q = supabase.from('expenses').select(EXPENSE_LEAN_COLS).order('created_at', { ascending: false })
  if (eventIds && eventIds.length > 0) q = q.in('event_id', eventIds)
  const { data, error } = await q
  if (error) throw error
  return data as unknown as Expense[]
}

// Anexos (base64 pesado) de UMA despesa — só na hora de abrir pra editar.
// Sem isso, o salvar do modal gravaria null por cima e apagaria comprovante,
// assinatura e repasse da despesa.
export async function getExpenseAttachments(id: string): Promise<{ receipt_data: string | null; signature_data: string | null; repasse_data: string | null }> {
  if (isDemoMode) {
    const e = demoState.expenses.find((x) => x.id === id)
    return { receipt_data: e?.receipt_data ?? null, signature_data: e?.signature_data ?? null, repasse_data: e?.repasse_data ?? null }
  }
  const { data, error } = await supabase.from('expenses').select('receipt_data,signature_data,repasse_data').eq('id', id).single()
  if (error) throw error
  const r = data as { receipt_data: string | null; signature_data: string | null; repasse_data: string | null } | null
  return { receipt_data: r?.receipt_data ?? null, signature_data: r?.signature_data ?? null, repasse_data: r?.repasse_data ?? null }
}

// ---------- Dashboard financeiro ----------
// Junta despesa + evento + fornecedor + pessoa numa linha só, pronta pra
// filtrar e agrupar na tela sem ficar cruzando array em toda renderização.
//
// Sobre a data: NÃO usamos expenses.created_at como eixo de tempo. Esse campo
// é o momento em que a linha entrou no banco — e como as 85 despesas vieram
// de uma importação única do Zoho, todas têm o mesmo dia (07/07). Agrupar por
// ele empilharia tudo num mês só e mentiria. Usamos a data do EVENTO, que é
// quando o gasto de fato aconteceu; toda despesa tem evento vinculado.
export interface FinanceRow {
  id: string
  total: number
  status: ExpenseStatus
  category: string
  description: string
  paymentMethod: string
  eventId: string
  eventName: string
  // Data do evento (YYYY-MM-DD) — o eixo de tempo real.
  date: string
  // 'YYYY-MM', pré-calculado pra agrupar por mês sem refazer parse.
  month: string
  supplierId: string | null
  supplierName: string
  personId: string | null
  personName: string
}

export interface FinanceDataset {
  rows: FinanceRow[]
  events: EventItem[]
  // Faturamento lançado por evento. Fica separado das despesas de propósito:
  // hoje quase todo evento está com sales_amount 0, então a tela avisa em vez
  // de mostrar "lucro" calculado em cima de receita que ninguém lançou.
  revenueByEvent: Record<string, number>
  eventsWithoutRevenue: number
}

export async function getFinanceDataset(): Promise<FinanceDataset> {
  const [expenses, events, suppliers, profiles, pending] = await Promise.all([
    listAllExpenses(), listEvents(), listSuppliers(), listProfiles(), listPendingProfilesForPicker()
  ])

  const eventById = new Map(events.map((e) => [e.id, e]))
  const supplierById = new Map(suppliers.map((s) => [s.id, s]))
  const profileById = new Map(profiles.map((p) => [p.id, p]))
  const pendingById = new Map(pending.map((p) => [p.id, p]))

  const rows: FinanceRow[] = expenses.map((x) => {
    const ev = x.event_id ? eventById.get(x.event_id) : undefined
    // Despesa de evento usa a data do EVENTO (o eixo de tempo real da operação).
    // Despesa da empresa não tem evento — usa a própria data de lançamento,
    // que pra ela é honesta: foi quando o gasto aconteceu.
    const date = ev?.event_date ?? (x.event_id ? '' : x.created_at.slice(0, 10))
    // A despesa pode estar amarrada a um perfil real OU a um pré-cadastro —
    // os dois viram "pessoa" aqui, pra tela não precisar saber a diferença.
    const profile = x.team_member_id ? profileById.get(x.team_member_id) : null
    const pend = x.pending_team_member_id ? pendingById.get(x.pending_team_member_id) : null
    const personName = profile
      ? `${profile.first_name ?? ''} ${profile.last_name ?? ''}`.trim()
      : pend
        ? `${pend.first_name ?? ''} ${pend.last_name ?? ''}`.trim()
        : ''

    return {
      id: x.id,
      total: Number(x.total) || 0,
      status: x.status,
      category: x.category || 'Sem categoria',
      description: x.description || '',
      paymentMethod: x.payment_method || 'Não informado',
      eventId: x.event_id ?? '',
      eventName: x.event_id ? (ev?.name ?? 'Evento removido') : 'Beetz (empresa)',
      date,
      month: date ? date.slice(0, 7) : '',
      supplierId: x.supplier_id,
      supplierName: x.supplier_id ? (supplierById.get(x.supplier_id)?.name ?? 'Fornecedor removido') : 'Sem fornecedor',
      personId: x.team_member_id ?? x.pending_team_member_id,
      personName: personName || 'Sem pessoa'
    }
  })

  const revenueByEvent: Record<string, number> = {}
  let eventsWithoutRevenue = 0
  for (const e of events) {
    const value = Number(e.sales_amount) || 0
    revenueByEvent[e.id] = value
    if (value <= 0 && e.status === 'Concluído') eventsWithoutRevenue++
  }

  return { rows, events, revenueByEvent, eventsWithoutRevenue }
}

// Lista enxuta (sem CPF/telefone/etc.) de quem ainda não se cadastrou, pra
// usar no seletor de "Equipe" das Despesas. Qualquer colaborador logado pode
// chamar isso (a function no banco confere is_staff), diferente da tabela
// zoho_pending_profiles completa, que continua só-Diretoria.

// O PostgREST devolve NO MÁXIMO 1000 linhas por requisição — silenciosamente.
// Com 1722 pré-cadastros ordenados por nome, o corte caía na letra L e 722
// pessoas sumiam da Turma e do seletor de Equipe, parecendo "importação pela
// metade". Este helper pagina até vir página incompleta.
async function fetchAllPages<T>(fetchPage: (from: number, to: number) => Promise<T[]>): Promise<T[]> {
  const PAGE = 1000
  const all: T[] = []
  for (let from = 0; ; from += PAGE) {
    const page = await fetchPage(from, from + PAGE - 1)
    all.push(...page)
    if (page.length < PAGE) break
  }
  return all
}

export async function listPendingProfilesForPicker(): Promise<PendingProfilePickerItem[]> {
  if (isDemoMode) return []
  return fetchAllPages(async (from, to) => {
    const { data, error } = await supabase.rpc('list_pending_profiles_for_picker').range(from, to)
    if (error) throw error
    return (data ?? []) as PendingProfilePickerItem[]
  })
}

// Igual ao picker acima, mas com cidade/cargo/departamento/foto — usado pra
// mostrar pré-cadastro na Turma e no Mapa da Colmeia (qualquer colaborador
// com perfil pode ver, a function no banco confere is_staff).
// Aniversariantes: versão DIETA dos perfis (24 MB → ~10 KB). A view corta
// avatares base64 (viram inicial no front); avatar de Storage passa normal.
export interface BirthdayProfileLite {
  id: string
  first_name: string | null
  last_name: string | null
  birth_date: string
  department_id: string | null
  avatar_url: string | null
}

export async function listBirthdayProfiles(): Promise<BirthdayProfileLite[]> {
  if (isDemoMode) {
    return demoState.profiles
      .filter((p) => p.onboarding_completed && p.approval_status === 'Aprovado' && p.birth_date)
      .map((p) => ({
        id: p.id, first_name: p.first_name, last_name: p.last_name,
        birth_date: p.birth_date as string, department_id: p.department_id,
        avatar_url: p.avatar_url?.startsWith('data:') ? null : p.avatar_url ?? null
      }))
  }
  const { data, error } = await supabase.from('birthday_profiles_lite').select('*')
  if (error) throw error
  return (data ?? []) as BirthdayProfileLite[]
}

export async function listPendingProfilesForDirectory(): Promise<PendingProfileDirectoryItem[]> {
  if (isDemoMode) return []
  return fetchAllPages(async (from, to) => {
    const { data, error } = await supabase.rpc('list_pending_profiles_for_directory').range(from, to)
    if (error) throw error
    return (data ?? []) as PendingProfileDirectoryItem[]
  })
}

// Só o NÚMERO de pré-cadastros — o Dashboard precisa do contador do card,
// não das ~1.700 fichas (2 MB baixados por visita, sentidos na hora em
// conexão de latência alta como satélite). HEAD + count devolve o total
// sem corpo nenhum.
export async function countPendingProfilesForDirectory(): Promise<number> {
  if (isDemoMode) return 0
  const { count, error } = await supabase.rpc('list_pending_profiles_for_directory', {}, { head: true, count: 'exact' })
  if (error) throw error
  return count ?? 0
}

// Busca sob demanda (um perfil por vez) os campos sensíveis do pré-cadastro
// que listPendingProfilesForDirectory nunca traz. A function no banco só
// devolve linha se quem chamou for Diretoria — pra qualquer outra pessoa
// vem vazio, então o caller sempre trata null como "sem acesso/sem dado".
export async function getPendingProfileSensitiveDetails(pendingId: string): Promise<PendingProfileSensitive | null> {
  if (isDemoMode) return null
  const { data, error } = await supabase.rpc('get_pending_profile_sensitive', { pending_id: pendingId })
  if (error) throw error
  const row = Array.isArray(data) ? data[0] : data
  return (row ?? null) as PendingProfileSensitive | null
}

// Mesma tradução usada pela function claim_pending_profile() no banco — o
// texto cru do dropdown do Zoho ("Garçons"/"Caixas"/"Operacional") pro slug
// de departamento da Beetz. Mantém as duas em sincronia se algum dia mudar.
export function pendingDepartmentHintToSlug(hint: string | null): string | null {
  switch ((hint ?? '').trim()) {
    case 'Garçons': return 'garcons'
    case 'Caixas': return 'caixa'
    case 'Operacional': return 'bar'
    default: return null
  }
}

export async function createExpense(input: NewExpenseInput): Promise<Expense> {
  if (isDemoMode) {
    const total = input.quantity * input.unit_value + input.dex_fee
    const expense: Expense = { ...input, id: uid('ex'), total, created_at: new Date().toISOString() }
    demoState.expenses.push(expense)
    return expense
  }
  const { data, error } = await supabase.from('expenses').insert(input).select().single()
  if (error) throw error
  return data as Expense
}

export async function updateExpenseStatus(id: string, status: Expense['status']): Promise<void> {
  if (isDemoMode) {
    const idx = demoState.expenses.findIndex((e) => e.id === id)
    if (idx >= 0) demoState.expenses[idx] = { ...demoState.expenses[idx], status }
    return
  }
  const { error } = await supabase.from('expenses').update({ status }).eq('id', id)
  if (error) throw error
}

// Edição de conteúdo da despesa (categoria, valores, fornecedor etc.) — "excluir"
// uma despesa na prática é trocar o status pra Cancelado (mantém o histórico).
export async function updateExpense(id: string, patch: Partial<Omit<Expense, 'id' | 'created_at' | 'event_id' | 'total'>>): Promise<Expense> {
  if (isDemoMode) {
    const idx = demoState.expenses.findIndex((e) => e.id === id)
    if (idx < 0) throw new Error('Despesa não encontrada')
    const updated = { ...demoState.expenses[idx], ...patch }
    updated.total = updated.quantity * updated.unit_value + updated.dex_fee
    demoState.expenses[idx] = updated
    return updated
  }
  const { data, error } = await supabase.from('expenses').update(patch).eq('id', id).select().single()
  if (error) throw error
  return data as Expense
}

// Move a despesa pra outro evento — separado de updateExpense de propósito,
// pra não deixar o formulário de edição comum trocar isso sem querer.
export async function moveExpenseToEvent(id: string, newEventId: string): Promise<void> {
  if (isDemoMode) {
    const idx = demoState.expenses.findIndex((e) => e.id === id)
    if (idx >= 0) demoState.expenses[idx] = { ...demoState.expenses[idx], event_id: newEventId }
    return
  }
  const { error } = await supabase.from('expenses').update({ event_id: newEventId }).eq('id', id)
  if (error) throw error
}

// Exclusão definitiva — diferente de status='Cancelado' (que mantém o
// registro no histórico). Usada pra corrigir despesa lançada por engano.
export async function deleteExpense(id: string): Promise<void> {
  if (isDemoMode) {
    const idx = demoState.expenses.findIndex((e) => e.id === id)
    if (idx >= 0) demoState.expenses.splice(idx, 1)
    return
  }
  const { error } = await supabase.from('expenses').delete().eq('id', id)
  if (error) throw error
}

// ---------- Recebimentos (caixas) ----------
export type NewCashierSettlementInput = Omit<CashierSettlement, 'id' | 'created_at' | 'total' | 'commission_amount' | 'status'>

// Lista LEVE por padrão: sem a foto do comprovante (307 MB na tabela, até
// 1,3 MB por linha — abrir um evento baixava dezenas de MB à toa). A foto vem
// sob demanda (getSettlementReceipt) quando alguém abre o lançamento; só o
// dossiê de fechamento pede withReceipts, porque ele imprime as fotos.
export async function listCashierSettlementsForEvent(
  eventId: string, opts: { withReceipts?: boolean } = {}
): Promise<CashierSettlement[]> {
  if (isDemoMode) return demoState.cashierSettlements.filter((c) => c.event_id === eventId)
  const { data, error } = await supabase.from('cashier_settlements')
    .select(opts.withReceipts ? '*' : SETTLEMENT_LEAN_COLS)
    .eq('event_id', eventId).order('created_at', { ascending: false })
  if (error) throw error
  return data as unknown as CashierSettlement[]
}

export async function createCashierSettlement(input: NewCashierSettlementInput): Promise<CashierSettlement> {
  if (isDemoMode) {
    const total = input.cash_amount + input.debit_amount + input.credit_amount + input.pix_amount
    // Regra de 23/07: a comissão é a taxa EMBUTIDA no arrecadado — ÷ 11
    // (10% de 110 = 110/11), não 10% sobre o bruto. Espelha a coluna gerada.
    const commission_amount = input.role_type === 'Garçom' ? Math.round((total / 11) * 100) / 100 : 0
    const settlement: CashierSettlement = { ...input, id: uid('cs'), total, commission_amount, status: 'Pendente', created_at: new Date().toISOString() }
    demoState.cashierSettlements.push(settlement)
    return settlement
  }
  const { data, error } = await supabase.from('cashier_settlements').insert({ ...input, status: 'Pendente' }).select().single()
  if (error) throw error
  return data as CashierSettlement
}

export async function updateCashierSettlementStatus(id: string, status: CashierSettlement['status']): Promise<void> {
  if (isDemoMode) {
    const idx = demoState.cashierSettlements.findIndex((c) => c.id === id)
    if (idx >= 0) demoState.cashierSettlements[idx] = { ...demoState.cashierSettlements[idx], status }
    return
  }
  const { error } = await supabase.from('cashier_settlements').update({ status }).eq('id', id)
  if (error) throw error
}

// Edição completa do recebimento (modal). total e commission_amount são
// colunas GERADAS no banco — nunca entram no update. RLS: Diretoria edita
// tudo; o dono edita o próprio lançamento só enquanto Pendente.
export async function updateCashierSettlement(
  id: string,
  // event_id no Pick: mover o recebimento pra outro evento (lançado na festa
  // errada) — gateado pela flag can_move_settlement_event na UI.
  patch: Partial<Pick<CashierSettlement, 'profile_id' | 'role_type' | 'cash_amount' | 'debit_amount' | 'credit_amount' | 'pix_amount' | 'notes' | 'receipt_data' | 'event_id' | 'closed_at'>>
): Promise<CashierSettlement> {
  if (isDemoMode) {
    const idx = demoState.cashierSettlements.findIndex((c) => c.id === id)
    if (idx < 0) throw new Error('Recebimento não encontrado')
    const merged = { ...demoState.cashierSettlements[idx], ...patch }
    merged.total = merged.cash_amount + merged.debit_amount + merged.credit_amount + merged.pix_amount
    merged.commission_amount = merged.role_type === 'Garçom' ? Math.round((merged.total / 11) * 100) / 100 : 0
    demoState.cashierSettlements[idx] = merged
    return merged
  }
  const { data, error } = await supabase
    .from('cashier_settlements').update(patch).eq('id', id).select().single()
  if (error) throw error
  return data as CashierSettlement
}

export async function deleteCashierSettlement(id: string): Promise<void> {
  if (isDemoMode) {
    demoState.cashierSettlements = demoState.cashierSettlements.filter((c) => c.id !== id)
    return
  }
  const { error } = await supabase.from('cashier_settlements').delete().eq('id', id)
  if (error) throw error
}

// Todos os recebimentos (fechamentos de caixa), de todos os eventos — usado
// na visão financeira global (/financeiro/recebimentos), igual listAllExpenses()
// faz pra despesas.
// MAGRO de propósito: o select('*') antigo baixava os comprovantes base64
// junto — 148 MB pra abrir a tela de Recebimentos. Aqui vem só o que a
// tabela mostra; o comprovante de um lançamento específico é buscado sob
// demanda (getSettlementReceipt) na hora de editar.
const SETTLEMENT_LEAN_COLS =
  'id,event_id,profile_id,role_type,cash_amount,debit_amount,credit_amount,pix_amount,total,notes,created_by,created_at,status,commission_amount,closed_at'

export async function listAllCashierSettlements(eventIds?: string[]): Promise<CashierSettlement[]> {
  if (isDemoMode) {
    return [...demoState.cashierSettlements]
      .filter((s) => !eventIds || eventIds.length === 0 || eventIds.includes(s.event_id))
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
  }
  let q = supabase.from('cashier_settlements').select(SETTLEMENT_LEAN_COLS).order('created_at', { ascending: false })
  if (eventIds && eventIds.length > 0) q = q.in('event_id', eventIds)
  const { data, error } = await q
  if (error) throw error
  return data as unknown as CashierSettlement[]
}

// O comprovante (base64 pesado) de UM lançamento — só quando alguém abre
// pra editar. Sem isso, o modal salvaria receipt_data null por cima do que
// existe e apagaria o comprovante da pessoa.
export async function getSettlementReceipt(id: string): Promise<string | null> {
  if (isDemoMode) return demoState.cashierSettlements.find((s) => s.id === id)?.receipt_data ?? null
  const { data, error } = await supabase.from('cashier_settlements').select('receipt_data').eq('id', id).single()
  if (error) throw error
  return (data as { receipt_data: string | null } | null)?.receipt_data ?? null
}

// ---------- Estoque multi-almoxarifado ----------
// Espelha o sinal de cada tipo de movimentação usado na view stock_balances
// (banco) — mantém os dois lugares em sincronia. 'Entrada'/'Saída' seguem
// como legado; os 6 tipos novos refletem o fluxo real (compra → envio pro
// evento → devolução, com ajuste e perda à parte).
const POSITIVE_MOVEMENT_TYPES: MovementType[] = ['Entrada', 'Compra', 'Devolução do Evento', 'Ajuste (entrada)']
export function isPositiveMovementType(type: MovementType): boolean {
  return POSITIVE_MOVEMENT_TYPES.includes(type)
}

export async function listStockLocations(): Promise<StockLocation[]> {
  if (isDemoMode) return demoState.stockLocations
  const { data, error } = await supabase.from('stock_locations').select('*').order('name')
  if (error) throw error
  return data as StockLocation[]
}

export async function createStockLocation(name: string, description: string | null): Promise<StockLocation> {
  if (isDemoMode) {
    const loc: StockLocation = { id: uid('sl'), name, description, event_id: null, created_at: new Date().toISOString() }
    demoState.stockLocations.push(loc)
    return loc
  }
  const { data, error } = await supabase.from('stock_locations').insert({ name, description }).select().single()
  if (error) throw error
  return data as StockLocation
}

// Todo evento é um estoque temporário: garante o almoxarifado do evento
// (cria se não existir, devolve o existente). Eventos novos já nascem com o
// seu via trigger no banco — isto cobre os antigos e serve de autocura.
export async function ensureEventStockLocation(eventId: string): Promise<string> {
  if (isDemoMode) return uid('sl')
  const { data, error } = await supabase.rpc('get_or_create_event_location', { p_event: eventId })
  if (error) throw error
  return data as string
}

export async function updateStockLocation(id: string, patch: Partial<Pick<StockLocation, 'name' | 'description'>>): Promise<StockLocation> {
  if (isDemoMode) {
    const idx = demoState.stockLocations.findIndex((l) => l.id === id)
    if (idx < 0) throw new Error('Estoque não encontrado')
    demoState.stockLocations[idx] = { ...demoState.stockLocations[idx], ...patch }
    return demoState.stockLocations[idx]
  }
  const { data, error } = await supabase.from('stock_locations').update(patch).eq('id', id).select().single()
  if (error) throw error
  return data as StockLocation
}

// Só deixa excluir um estoque/almoxarifado se não houver nenhuma movimentação
// (ativa ou cancelada) vinculada a ele — evita órfãos no histórico.
// Existe ALGUMA movimentação com esse produto/estoque? Pergunta direto ao banco
// (1 linha). A guarda antiga olhava listStockMovements(), que só traz as 800
// mais recentes — produto cujo histórico era mais antigo passava pela guarda
// e a exclusão levava o histórico junto.
async function hasStockMovement(column: 'product_id' | 'stock_location_id', id: string): Promise<boolean> {
  if (isDemoMode) return demoState.stockMovements.some((m) => m[column] === id)
  const { data, error } = await supabase.from('stock_movements').select('id').eq(column, id).limit(1)
  if (error) throw error
  return (data ?? []).length > 0
}

// 23503 = o banco recusou porque ainda há registros apontando pra este item.
function isForeignKeyError(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === '23503'
}

export async function deleteStockLocation(id: string): Promise<void> {
  const msg = 'Não é possível excluir: este estoque já tem movimentações registradas.'
  if (await hasStockMovement('stock_location_id', id)) throw new Error(msg)
  if (isDemoMode) {
    demoState.stockLocations = demoState.stockLocations.filter((l) => l.id !== id)
    return
  }
  const { error } = await supabase.from('stock_locations').delete().eq('id', id)
  if (error) throw isForeignKeyError(error) ? new Error(msg) : error
}

export async function listProducts(): Promise<Product[]> {
  if (isDemoMode) return demoState.products
  const { data, error } = await supabase.from('products').select('*').order('name')
  if (error) throw error
  return data as Product[]
}

export async function createProduct(
  name: string, unit: string, category: string | null, lowStockThreshold: number | null = null,
  barcode: string | null = null, unitsPerPack: number | null = null, referenceCost: number | null = null
): Promise<Product> {
  if (isDemoMode) {
    const product: Product = {
      id: uid('pr'), name, unit, category, low_stock_threshold: lowStockThreshold,
      barcode, units_per_pack: unitsPerPack, reference_cost: referenceCost, created_at: new Date().toISOString()
    }
    demoState.products.push(product)
    return product
  }
  const { data, error } = await supabase
    .from('products')
    .insert({ name, unit, category, low_stock_threshold: lowStockThreshold, barcode, units_per_pack: unitsPerPack, reference_cost: referenceCost })
    .select().single()
  if (error) throw error
  return data as Product
}

export async function updateProduct(id: string, patch: Partial<Pick<Product, 'name' | 'unit' | 'category' | 'low_stock_threshold' | 'barcode' | 'units_per_pack' | 'reference_cost'>>): Promise<Product> {
  if (isDemoMode) {
    const idx = demoState.products.findIndex((p) => p.id === id)
    if (idx < 0) throw new Error('Produto não encontrado')
    demoState.products[idx] = { ...demoState.products[idx], ...patch }
    return demoState.products[idx]
  }
  const { data, error } = await supabase.from('products').update(patch).eq('id', id).select().single()
  if (error) throw error
  return data as Product
}

// Mesma lógica de guarda do estoque: produto com histórico de movimentação não
// pode ser excluído (edite o cadastro em vez disso).
export async function deleteProduct(id: string): Promise<void> {
  const msg = 'Não é possível excluir: este produto já tem movimentações, pedidos ou consumo registrados.'
  if (await hasStockMovement('product_id', id)) throw new Error(msg)
  if (isDemoMode) {
    demoState.products = demoState.products.filter((p) => p.id !== id)
    return
  }
  const { error } = await supabase.from('products').delete().eq('id', id)
  if (error) throw isForeignKeyError(error) ? new Error(msg) : error
}

export async function listStockMovements(eventId?: string): Promise<StockMovement[]> {
  if (isDemoMode) {
    const all = [...demoState.stockMovements].sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
    return eventId ? all.filter((m) => m.event_id === eventId) : all
  }
  let query = supabase.from('stock_movements').select('*').order('created_at', { ascending: false })
  if (eventId) query = query.eq('event_id', eventId)
  // Sem evento = a tela geral do Estoque: as 800 movimentações mais recentes
  // bastam (meses de operação) — baixar a história inteira a cada abertura é
  // o que deixa a página lenta conforme o uso cresce. O histórico profundo
  // de UM produto continua completo na linha do tempo dele.
  else query = query.limit(800)
  const { data, error } = await query
  if (error) throw error
  return data as StockMovement[]
}

export interface NewStockMovementInput {
  product_id: string
  stock_location_id: string
  event_id: string | null
  movement_type: MovementType
  quantity: number
  // Só faz sentido em Compra — o formulário esconde nos demais tipos.
  unit_cost?: number | null
  notes: string | null
  created_by: string | null
}

export async function createStockMovement(input: NewStockMovementInput): Promise<StockMovement> {
  if (isDemoMode) {
    const movement: StockMovement = { ...input, unit_cost: input.unit_cost ?? null, id: uid('sm'), status: 'Ativo', created_at: new Date().toISOString() }
    demoState.stockMovements.push(movement)
    return movement
  }
  const { data, error } = await supabase.from('stock_movements').insert({ ...input, status: 'Ativo' }).select().single()
  if (error) throw error
  return data as StockMovement
}

// Carga em lote: N movimentações num INSERT só — ou entra tudo, ou nada.
// É a ferramenta que faltava quando a carga inicial foi feita direto no banco:
// agora lista colada na tela vira Compra padrão, com autor e status certos.
export async function createStockMovementsBulk(rows: NewStockMovementInput[]): Promise<number> {
  if (rows.length === 0) return 0
  if (isDemoMode) {
    for (const r of rows) {
      demoState.stockMovements.push({ ...r, unit_cost: r.unit_cost ?? null, id: uid('sm'), status: 'Ativo', created_at: new Date().toISOString() })
    }
    return rows.length
  }
  const { error } = await supabase.from('stock_movements').insert(rows.map((r) => ({ ...r, status: 'Ativo' })))
  if (error) throw error
  return rows.length
}

// Edição de uma movimentação (quantidade, tipo etc.) — "excluir" na prática é
// trocar o status pra Cancelado, que fica fora do saldo mas continua no histórico.
export async function updateStockMovement(id: string, patch: Partial<Omit<StockMovement, 'id' | 'created_at'>>): Promise<StockMovement> {
  if (isDemoMode) {
    const idx = demoState.stockMovements.findIndex((m) => m.id === id)
    if (idx < 0) throw new Error('Movimentação não encontrada')
    demoState.stockMovements[idx] = { ...demoState.stockMovements[idx], ...patch }
    return demoState.stockMovements[idx]
  }
  const { data, error } = await supabase.from('stock_movements').update(patch).eq('id', id).select().single()
  if (error) throw error
  return data as StockMovement
}

// Editar uma Compra mexe em DUAS pontas: o estoque (quantidade + custo, que
// alimenta o custo médio) e a despesa vinculada no Financeiro. Se a despesa
// ainda está Pendente, ela acompanha a edição (quantidade, valor unitário e o
// "(N un)" da descrição); se já foi aprovada/paga, financeiro fechado não se
// mexe por tabela — devolve 'locked' pra tela avisar que o ajuste é manual.
export type CompraEditSync = 'synced' | 'none' | 'locked'

export async function updateCompraMovement(
  id: string, patch: { quantity: number; unit_cost: number | null }
): Promise<CompraEditSync> {
  const movement = await updateStockMovement(id, patch)
  if (isDemoMode || movement.movement_type !== 'Compra') return 'none'
  const { data, error } = await supabase.from('expenses')
    .select('id, status, description').eq('stock_movement_id', id).limit(1)
  if (error) return 'none'
  const exp = ((data ?? []) as { id: string; status: string; description: string | null }[])[0]
  if (!exp) return 'none'
  if (exp.status !== 'Pendente') return 'locked'
  const description = exp.description
    ? exp.description.replace(/\(\d+(?:[.,]\d+)? un\)/, `(${patch.quantity} un)`)
    : exp.description
  const { error: updErr } = await supabase.from('expenses')
    .update({ quantity: patch.quantity, unit_value: patch.unit_cost ?? 0, description })
    .eq('id', exp.id)
  if (updErr) throw updErr
  // Terceira ponta: se o movimento pertence ao almoxarifado de um EVENTO e o
  // produto está lançado na aba Produtos, o preço de custo de lá acompanha
  // (média ponderada das entradas com custo). Best-effort: falha aqui não
  // derruba a edição da compra.
  try { await propagateCompraCostToEventProduct(movement) } catch { /* sync é cortesia */ }
  return 'synced'
}

// Movimento → produto do evento: recalcula o custo médio ponderado das
// entradas COM custo desse produto dentro dos almoxarifados do evento e grava
// no event_products.unit_price. É o que mantém "Preço de custo" da aba
// Produtos igual ao que as Movimentações dizem.
export async function propagateCompraCostToEventProduct(movement: StockMovement): Promise<void> {
  if (isDemoMode) return
  let eventId = movement.event_id
  if (!eventId) {
    const { data: loc } = await supabase.from('stock_locations').select('event_id').eq('id', movement.stock_location_id).single()
    eventId = (loc as { event_id: string | null } | null)?.event_id ?? null
  }
  if (!eventId) return
  const { data: locs } = await supabase.from('stock_locations').select('id').eq('event_id', eventId)
  const locIds = ((locs ?? []) as { id: string }[]).map((l) => l.id)
  if (locIds.length === 0) return
  const { data: movs } = await supabase.from('stock_movements')
    .select('quantity, unit_cost, movement_type, status')
    .eq('product_id', movement.product_id)
    .in('stock_location_id', locIds)
  const withCost = ((movs ?? []) as { quantity: number; unit_cost: number | null; movement_type: string; status: string }[])
    .filter((m) => m.status === 'Ativo' && m.unit_cost != null && ['Compra', 'Entrada', 'Ajuste (entrada)'].includes(m.movement_type))
  const totQty = withCost.reduce((s, m) => s + Number(m.quantity), 0)
  if (withCost.length === 0 || totQty <= 0) return
  const avg = withCost.reduce((s, m) => s + Number(m.quantity) * Number(m.unit_cost), 0) / totQty
  await supabase.from('event_products')
    .update({ unit_price: Math.round(avg * 10000) / 10000 })
    .eq('event_id', eventId)
    .eq('product_id', movement.product_id)
}

// Produto do evento → movimento: quando há EXATAMENTE UMA entrada com aquele
// produto no almoxarifado do evento, o custo editado no modal escreve nela
// (e a despesa Pendente vinculada acompanha, via updateCompraMovement). Com
// mais de uma, não se mexe — duas compras a preços diferentes são fatos, e a
// tela avisa pra ajustar direto nas Movimentações.
export async function propagateEventProductCostToMovements(
  eventId: string, productId: string, newCost: number
): Promise<'synced' | 'multiple' | 'none'> {
  if (isDemoMode) return 'none'
  const { data: locs } = await supabase.from('stock_locations').select('id').eq('event_id', eventId)
  const locIds = ((locs ?? []) as { id: string }[]).map((l) => l.id)
  if (locIds.length === 0) return 'none'
  const { data: movs, error } = await supabase.from('stock_movements')
    .select('id, quantity')
    .eq('product_id', productId)
    .in('stock_location_id', locIds)
    .in('movement_type', ['Compra', 'Entrada', 'Ajuste (entrada)'])
    .eq('status', 'Ativo')
  if (error) return 'none'
  const rows = (movs ?? []) as { id: string; quantity: number }[]
  if (rows.length === 0) return 'none'
  if (rows.length > 1) return 'multiple'
  await updateCompraMovement(rows[0].id, { quantity: Number(rows[0].quantity), unit_cost: newCost })
  return 'synced'
}

export async function getStockBalances(): Promise<StockBalance[]> {
  if (isDemoMode) {
    const balances: StockBalance[] = []
    for (const product of demoState.products) {
      for (const loc of demoState.stockLocations) {
        const movements = demoState.stockMovements.filter(
          (m) => m.product_id === product.id && m.stock_location_id === loc.id && m.status !== 'Cancelado'
        )
        const balance = movements.reduce((sum, m) => sum + (isPositiveMovementType(m.movement_type) ? m.quantity : -m.quantity), 0)
        balances.push({
          product_id: product.id, product_name: product.name, product_unit: product.unit,
          stock_location_id: loc.id, stock_location_name: loc.name, balance
        })
      }
    }
    return balances
  }
  return lerViewDeSaldo<StockBalance>('stock_balances')
}

// Lê a view inteira, em páginas (fetchAllPages): quando produto × local passou
// de 1.000 linhas, saldos até da central sumiam da tela e contavam como zero.
// A ordem fixa garante que nenhuma linha se repete ou se perde entre páginas.
function lerViewDeSaldo<T>(view: 'stock_balances' | 'stock_available'): Promise<T[]> {
  return fetchAllPages(async (from, to) => {
    const { data, error } = await supabase.from(view).select('*')
      .order('stock_location_id').order('product_id').range(from, to)
    if (error) throw error
    return (data ?? []) as T[]
  })
}

// ---------- Inteligência do estoque (Fase 1) ----------
// As views fazem a conta no banco; aqui só se lê. Custo médio vem das Compras
// com preço; disponível = físico - reservado.
export async function listStockAvailability(): Promise<StockAvailable[]> {
  if (isDemoMode) {
    const balances = await getStockBalances()
    return balances.map((b) => ({ ...b, reserved: 0, available: b.balance }))
  }
  return lerViewDeSaldo<StockAvailable>('stock_available')
}

export async function listProductAvgCosts(): Promise<ProductAvgCost[]> {
  if (isDemoMode) return demoState.products.map((p) => ({ product_id: p.id, product_name: p.name, avg_cost: null }))
  const { data, error } = await supabase.from('product_avg_costs').select('*')
  if (error) throw error
  return data as ProductAvgCost[]
}

export async function listStockReservations(onlyActive = true): Promise<StockReservation[]> {
  if (isDemoMode) return []
  let q = supabase.from('stock_reservations').select('*').order('created_at', { ascending: false })
  if (onlyActive) q = q.eq('status', 'Reservado')
  const { data, error } = await q
  if (error) throw error
  return data as StockReservation[]
}

export async function createStockReservation(input: Omit<StockReservation, 'id' | 'status' | 'created_at'>): Promise<StockReservation> {
  if (isDemoMode) throw new Error('Reservas não funcionam em modo demo.')
  const { data, error } = await supabase.from('stock_reservations')
    .insert({ ...input, status: 'Reservado' }).select().single()
  if (error) throw error
  return data as StockReservation
}

// Atender = o envio aconteceu (a reserva vira movimentação de verdade);
// cancelar = liberou o disponível. Nunca se apaga: histórico de reserva é o
// que explica por que um evento ficou sem produto.
export async function updateStockReservationStatus(id: string, status: ReservationStatus): Promise<void> {
  if (isDemoMode) return
  const { error } = await supabase.from('stock_reservations').update({ status }).eq('id', id)
  if (error) throw error
}

// Atender reserva: marca Atendida SÓ se ainda estiver Reservado (trava contra
// clique duplo / duas telas) e então registra o 'Envio para Evento'. Se o
// envio falhar, a reserva volta pra Reservado.
export async function fulfillStockReservation(r: StockReservation, userId: string | null): Promise<void> {
  if (isDemoMode) return
  const { data: claimed, error: claimErr } = await supabase
    .from('stock_reservations').update({ status: 'Atendida' })
    .eq('id', r.id).eq('status', 'Reservado').select('id')
  if (claimErr) throw claimErr
  if (!claimed || claimed.length === 0) {
    throw new Error('Esta reserva já foi atendida ou cancelada — atualize a tela.')
  }
  try {
    await createStockMovement({
      product_id: r.product_id, stock_location_id: r.stock_location_id, event_id: r.event_id,
      movement_type: 'Envio para Evento', quantity: r.quantity,
      notes: 'Atendimento de reserva', created_by: userId
    })
  } catch (err) {
    await supabase.from('stock_reservations').update({ status: 'Reservado' }).eq('id', r.id).eq('status', 'Atendida')
    throw err
  }
}

// ---------- Configurações: Perfis de acesso ----------
export async function listRolePermissions(): Promise<RolePermissions[]> {
  if (isDemoMode) return demoState.rolePermissions
  const { data, error } = await supabase.from('role_permissions').select('*')
  if (error) throw error
  return data as RolePermissions[]
}

// Criar um perfil de acesso novo (visão) pela tela. Nasce com TODAS as
// permissões desligadas — a Diretoria liga o que quiser na matriz. O slug sai
// do nome; colisão o banco acusa (PK).
export async function createRolePermission(name: string): Promise<RolePermissions> {
  const slug = name.trim().toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40)
  if (!/^[a-z]/.test(slug)) throw new Error('Nome inválido pra virar perfil (comece com letra).')
  if (isDemoMode) throw new Error('Indisponível no modo demonstração.')
  const { data, error } = await supabase.from('role_permissions')
    .insert({ role: slug, label: name.trim() })
    .select().single()
  if (error) {
    if ((error as { code?: string }).code === '23505') throw new Error('Já existe um perfil com esse nome.')
    throw error
  }
  return data as RolePermissions
}

// Excluir perfil criado na tela (os de fábrica o banco protege; departamento
// apontando pra ele também barra — o FK avisa).
export async function deleteRolePermission(role: string): Promise<void> {
  if (isDemoMode) throw new Error('Indisponível no modo demonstração.')
  const { error } = await supabase.from('role_permissions').delete().eq('role', role)
  if (error) {
    if ((error as { code?: string }).code === '23503') {
      throw new Error('Há departamento apontando pra este perfil. Reaponte-o antes de excluir.')
    }
    throw error
  }
}

export async function createDepartment(input: { name: string; icon: string; access_role: string; description?: string | null }): Promise<Department> {
  const slug = input.name.trim().toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
  if (!slug) throw new Error('Dê um nome ao departamento.')
  if (isDemoMode) throw new Error('Indisponível no modo demonstração.')
  const { data, error } = await supabase.from('departments')
    .insert({ slug, name: input.name.trim(), icon: input.icon || '🐝', access_role: input.access_role, description: input.description ?? null })
    .select().single()
  if (error) {
    if ((error as { code?: string }).code === '23505') throw new Error('Já existe um departamento com esse nome.')
    throw error
  }
  return data as Department
}

export async function deleteDepartment(id: string): Promise<void> {
  if (isDemoMode) throw new Error('Indisponível no modo demonstração.')
  const { error } = await supabase.from('departments').delete().eq('id', id)
  if (error) {
    if ((error as { code?: string }).code === '23503') {
      throw new Error('Há pessoas neste departamento. Mova-as antes de excluir.')
    }
    throw error
  }
}

export async function updateRolePermission(
  role: RolePermissions['role'],
  patch: Partial<Omit<RolePermissions, 'role' | 'updated_at'>>
): Promise<RolePermissions> {
  if (isDemoMode) {
    const idx = demoState.rolePermissions.findIndex((r) => r.role === role)
    if (idx >= 0) {
      demoState.rolePermissions[idx] = { ...demoState.rolePermissions[idx], ...patch, updated_at: new Date().toISOString() }
      return demoState.rolePermissions[idx]
    }
    throw new Error('Perfil não encontrado')
  }
  const { data, error } = await supabase.from('role_permissions')
    .update({ ...patch, updated_at: new Date().toISOString() }).eq('role', role).select().single()
  if (error) throw error
  return data as RolePermissions
}

// ---------- Fechamento: dossiê completo do evento (PDF da Diretoria) ----------
// Todas as seções numa chamada; nomes resolvidos no banco; RLS do chamador vale.
export interface ClosingDossier {
  cardapio: { produto: string; vendidos: number; preco: number; total: number }[]
  equipe: { nome: string; cpf: string | null; funcao: string | null; foto: string | null }[]
  consumo: { produto: string; qtd: number; total: number; obs: string | null; por: string | null }[]
  consumo_total: number
  transferencias: { produto: string; qtd: number; devolvido: number | null; status: string; obs: string | null }[]
  recebimentos: { nome: string | null; tipo: string; total: number; comissao: number; status: string }[]
}

export async function getClosingDossier(eventId: string): Promise<ClosingDossier> {
  if (isDemoMode) {
    return { cardapio: [], equipe: [], consumo: [], consumo_total: 0, transferencias: [], recebimentos: [] }
  }
  const { data, error } = await supabase.rpc('closing_dossier', { ev: eventId })
  if (error) throw error
  return data as ClosingDossier
}

// ---------- Despesas: pagamentos parciais (Diretoria) ----------
// Cada comprovante vira uma linha em expense_payments (tabela própria —
// a despesa em si nunca é reescrita). O saldo é total − soma dos
// pagamentos; quem quita/rebaixa o status é o trigger no banco.
export interface ExpensePayment {
  id: string
  expense_id: string
  amount: number
  paid_at: string
  receipt_data: string | null
  notes: string | null
  created_by: string | null
  created_at: string
}

// Soma por despesa SEM o comprovante: a lista global carrega leve, a
// imagem só viaja quando a despesa é aberta no modal.
export interface ExpensePaymentTotal {
  expense_id: string
  total_pago: number
  pagamentos: number
  ultimo_pagamento: string | null
}

export async function listExpensePayments(expenseId: string): Promise<ExpensePayment[]> {
  if (isDemoMode) return []
  const { data, error } = await supabase
    .from('expense_payments')
    .select('*')
    .eq('expense_id', expenseId)
    .order('paid_at', { ascending: true })
    .order('created_at', { ascending: true })
  if (error) throw error
  return (data ?? []).map((p) => ({ ...p, amount: Number(p.amount) })) as ExpensePayment[]
}

export async function addExpensePayment(input: {
  expense_id: string
  amount: number
  paid_at: string
  receipt_data: string | null
  notes: string | null
  created_by: string | null
}): Promise<ExpensePayment> {
  if (isDemoMode) throw new Error('Pagamentos ficam de fora do modo demonstração.')
  const { data, error } = await supabase.from('expense_payments').insert(input).select().single()
  if (error) throw error
  return { ...data, amount: Number(data.amount) } as ExpensePayment
}

export async function deleteExpensePayment(id: string): Promise<void> {
  if (isDemoMode) return
  const { error } = await supabase.from('expense_payments').delete().eq('id', id)
  if (error) throw error
}

export async function listExpensePaymentTotals(): Promise<ExpensePaymentTotal[]> {
  if (isDemoMode) return []
  const { data, error } = await supabase.from('expense_payment_totals').select('*')
  if (error) throw error
  return (data ?? []).map((t) => ({ ...t, total_pago: Number(t.total_pago), pagamentos: Number(t.pagamentos) })) as ExpensePaymentTotal[]
}

// ---------- Integração Dex (PDV via API) ----------
// O relatório de produtos vem DIRETO da API da Dex, com o Bearer que o
// usuário cola na tela (fica só no navegador dele — sessionStorage — e
// viaja pela edge function dex-proxy, que não grava nem loga o token).
export interface DexReportRow {
  productName: string
  categoryName: string | null
  count: number
  bonusCount: number
  price: number
  // "value" = faturado do produto SEM a taxa de serviço; "commission" é a
  // taxa separada — exatamente o par Total faturado / taxa do CSV antigo.
  value: number
  commission: number
}

export interface DexEventOption { id: string; name: string }

async function dexApi<T>(token: string, path: string, query: Record<string, string | number>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('dex-proxy', { body: { token, path, query } })
  if (error) throw new Error('Não deu pra falar com a Dex agora — tenta de novo em instantes.')
  const env = data as { ok: boolean; status: number; data: T & { message?: string } }
  if (!env.ok) {
    // status vai junto no erro: quem chama distingue "token recusado" (401)
    // de "endpoint não existe" (404) na hora de validar a conexão.
    const msg = env.status === 401 || env.status === 403
      ? 'A Dex recusou o token (vencido ou sem acesso) — cole um token novo.'
      : `A Dex respondeu ${env.status}${env.data?.message ? `: ${env.data.message}` : ''}.`
    throw Object.assign(new Error(msg), { status: env.status })
  }
  return env.data
}

// Valida a conexão na hora do "Conectar": token recusado ou rede fora =
// FALHA de verdade; endpoint de eventos inexistente (404) = conectou, mas
// sem lista (o campo manual de Event ID assume).
export async function dexTestConnection(token: string, companyId: string): Promise<{ eventos: DexEventOption[]; aviso: string | null }> {
  try {
    const data = await dexApi<{ content?: unknown[] } | unknown[]>(
      token, `/v2/companies/${companyId}/events`, { term: '', page: 0, size: 100 }
    )
    const lista = Array.isArray(data) ? data : ((data as { content?: unknown[] })?.content ?? [])
    const eventos = (lista as Record<string, unknown>[])
      .map((e) => ({ id: String(e.eventId ?? e.id ?? e._id ?? ''), name: String(e.eventName ?? e.name ?? e.title ?? '') }))
      .filter((e) => e.id && e.name)
    return { eventos, aviso: eventos.length === 0 ? 'Conexão confirmada — mas a lista de eventos veio vazia; cole o Event ID manual.' : null }
  } catch (e) {
    const status = (e as { status?: number }).status
    if (status === 404) {
      return { eventos: [], aviso: 'Conexão confirmada! (a Dex não oferece a lista de eventos — cole o Event ID manual)' }
    }
    throw e
  }
}

// Relatório de produtos do evento, paginando até esgotar.
export async function dexProductsReport(token: string, companyId: string, dexEventId: string): Promise<DexReportRow[]> {
  const out: DexReportRow[] = []
  for (let page = 0; page < 30; page++) {
    const data = await dexApi<{ content?: DexReportRow[]; last?: boolean }>(
      token,
      `/v2/companies/${companyId}/products/report`,
      { eventId: dexEventId, term: '', sortField: 'totalValue', sortOrder: 'desc', page, size: 100 }
    )
    const rows = data?.content ?? []
    out.push(...rows)
    if (rows.length < 100 || data?.last === true) break
  }
  return out
}

// Lista os eventos da empresa na Dex pra casar por NOME com o evento da
// Colmeia. O shape exato da resposta varia — extraímos id/nome com
// tolerância; se o endpoint não existir no plano deles, devolve [] e o
// front cai pro campo manual de eventId.
export async function dexListEvents(token: string, companyId: string): Promise<DexEventOption[]> {
  try {
    const { eventos } = await dexTestConnection(token, companyId)
    return eventos
  } catch {
    return []
  }
}

// Bolinha da aba Despesas do evento: quantas Pendentes existem (count leve
// no banco, sem carregar comprovante nenhum). RLS decide o que cada um vê.
export async function countPendingExpenses(eventId: string): Promise<number> {
  if (isDemoMode) return 0
  const { count, error } = await supabase
    .from('expenses')
    .select('id', { count: 'exact', head: true })
    .eq('event_id', eventId)
    .eq('status', 'Pendente')
  if (error) throw error
  return count ?? 0
}

// ---------- Financeiro: dados de Pix pra folha de pagamento ----------
// Só os 4 campos de Pix dos perfis (leve). Usado nos Recebimentos pra
// relacionar comissão → chave e montar a folha de pagamentos.
export interface ProfilePixLite {
  id: string
  pix_key: string | null
  pix_key_type: string | null
  pix_owner_name: string | null
}

export async function listProfilesPixLite(): Promise<ProfilePixLite[]> {
  if (isDemoMode) {
    return demoState.profiles.map((p) => ({
      id: p.id, pix_key: p.pix_key ?? null, pix_key_type: p.pix_key_type ?? null, pix_owner_name: p.pix_owner_name ?? null
    }))
  }
  const { data, error } = await supabase.from('profiles').select('id, pix_key, pix_key_type, pix_owner_name')
  if (error) throw error
  return (data ?? []) as ProfilePixLite[]
}

// ---------- Financeiro: P&L por evento ----------
// Uma linha por evento, agregada no banco: faturado (PDV oficial), recebido
// dos caixas, comissões e despesas. O resultado nasce no front (fat − desp).
export interface EventFinanceRow {
  id: string
  name: string
  event_date: string
  status: string
  flyer_url: string | null
  tax_percentage: number | null
  pdv_faturado: number
  recebido_caixas: number
  comissoes: number
  despesas: number
  qtd_despesas: number
  qtd_recebimentos: number
}

export async function getEventFinanceRows(): Promise<EventFinanceRow[]> {
  if (isDemoMode) return []
  const { data, error } = await supabase.rpc('finance_event_rows')
  if (error) throw error
  return ((data ?? []) as any[]).map((r) => ({
    ...r,
    pdv_faturado: Number(r.pdv_faturado ?? 0),
    recebido_caixas: Number(r.recebido_caixas ?? 0),
    comissoes: Number(r.comissoes ?? 0),
    despesas: Number(r.despesas ?? 0),
    qtd_despesas: Number(r.qtd_despesas ?? 0),
    qtd_recebimentos: Number(r.qtd_recebimentos ?? 0)
  })) as EventFinanceRow[]
}

// ---------- Equipe: prévia do candidato ----------
// O que o líder precisa pra decidir uma candidatura sem abrir perfil por
// perfil: histórico de eventos confirmados, habilidades, experiência, cidade
// e tempo de casa. A RPC roda como definer com trava is_staff — dado sensível
// (CPF, saúde, Pix) NÃO passa por aqui.
export interface CandidatePreview {
  skills: string[]
  experience_level: string | null
  city: string | null
  entry_date: string | null
  department_name: string | null
  eventos_total: number
  ultimos_eventos: { nome: string; data: string; funcao: string }[]
}

export async function getStaffingCandidatePreview(profileId: string): Promise<CandidatePreview | null> {
  if (isDemoMode) return null
  const { data, error } = await supabase.rpc('staffing_candidate_preview', { p_profile_id: profileId })
  if (error) throw error
  const r = (data as any[])?.[0]
  if (!r) return null
  return {
    skills: (r.skills ?? []) as string[],
    experience_level: r.experience_level ?? null,
    city: r.city ?? null,
    entry_date: r.entry_date ?? null,
    department_name: r.department_name ?? null,
    eventos_total: Number(r.eventos_total ?? 0),
    ultimos_eventos: ((r.ultimos_eventos ?? []) as any[]).map((e) => ({
      nome: String(e.nome ?? ''), data: String(e.data ?? ''), funcao: String(e.funcao ?? '')
    }))
  }
}

// Contratante nas vagas do /escala: só id+name dos produtores (a ficha
// completa continua restrita). Marketplace: toda vaga tem um contratante.
export async function listProducerNames(): Promise<Map<string, string>> {
  if (isDemoMode) return new Map()
  const { data, error } = await supabase.rpc('list_producer_names')
  if (error) throw error
  return new Map(((data ?? []) as { id: string; name: string }[]).map((p) => [p.id, p.name] as [string, string]))
}

// ---------- Financeiro: conferência de caixa (espécie) ----------
// Por evento: dinheiro que entrou pelos caixas − despesas em Dinheiro.
//   saldo > 0 → a devolver pro caixa da empresa
//   saldo < 0 → faltou: a empresa cobre
// Só leitura (a RPC nem tem update); a RLS de quem chama continua valendo.
export interface CashReconRow {
  event_id: string
  event_name: string
  event_date: string
  event_status: string
  cash_in: number
  cash_out: number
  cash_out_pendente: number
  // Repasses à produtora marcados como pagos em dinheiro — saem do caixa.
  cash_repasses: number
}

export async function getCashReconciliation(): Promise<CashReconRow[]> {
  if (isDemoMode) return []
  const { data, error } = await supabase.rpc('cash_reconciliation')
  if (error) throw error
  return ((data ?? []) as any[]).map((r) => ({
    ...r,
    cash_in: Number(r.cash_in ?? 0),
    cash_out: Number(r.cash_out ?? 0),
    cash_out_pendente: Number(r.cash_out_pendente ?? 0),
    cash_repasses: Number(r.cash_repasses ?? 0)
  })) as CashReconRow[]
}

// Logins vinculados a fichas de produtor: o admin usa pra marcar esses perfis
// como "Produtor externo" (acesso é pelo portal) em vez de "Sem departamento" —
// e pra ninguém dar departamento (= acesso interno) a produtor por engano.
export async function getProducerAuthIds(): Promise<Set<string>> {
  if (isDemoMode) return new Set()
  const { data, error } = await supabase.rpc('producer_auth_ids')
  if (error) throw error
  return new Set(((data ?? []) as unknown[]).map((r) => (typeof r === 'string' ? r : String((r as Record<string, unknown>).producer_auth_ids))))
}

// ---------- Configurações: Regras do /cadastro ----------
// Nada aqui altera dados de perfis — só as regras do formulário.

import type { SignupFieldRule } from './types'

const DEMO_SIGNUP_RULES: SignupFieldRule[] = []

export async function listSignupFieldRules(): Promise<SignupFieldRule[]> {
  if (isDemoMode) return DEMO_SIGNUP_RULES
  const { data, error } = await supabase.from('signup_field_rules')
    .select('*').order('step').order('label')
  if (error) throw error
  return (data ?? []) as SignupFieldRule[]
}

export async function updateSignupFieldRule(
  fieldKey: string,
  patch: Partial<Pick<SignupFieldRule, 'required' | 'is_unique'>>
): Promise<void> {
  if (isDemoMode) return
  const { error } = await supabase.from('signup_field_rules')
    .update({ ...patch, updated_at: new Date().toISOString() }).eq('field_key', fieldKey)
  if (error) throw error
}

// "Esse valor já é de alguém?" — o banco responde só sim/não (função
// security definer), normalizando máscaras, e IGNORA o próprio usuário
// (editar o próprio perfil nunca tropeça em si mesmo).
export async function checkSignupValueTaken(fieldKey: string, value: string): Promise<boolean> {
  if (isDemoMode) return false
  const { data, error } = await supabase.rpc('signup_value_taken', { campo: fieldKey, valor: value })
  if (error) throw error
  return Boolean(data)
}

// ---------- Configurações: Categorias de despesa ----------
export async function listExpenseCategories(): Promise<ExpenseCategory[]> {
  if (isDemoMode) return demoState.expenseCategories
  const { data, error } = await supabase.from('expense_categories').select('*').order('name')
  if (error) throw error
  return data as ExpenseCategory[]
}

export async function createExpenseCategory(name: string): Promise<ExpenseCategory> {
  if (isDemoMode) {
    const category: ExpenseCategory = { id: uid('ec'), name }
    demoState.expenseCategories.push(category)
    return category
  }
  const { data, error } = await supabase.from('expense_categories').insert({ name }).select().single()
  if (error) throw error
  return data as ExpenseCategory
}

export async function deleteExpenseCategory(id: string): Promise<void> {
  if (isDemoMode) {
    demoState.expenseCategories = demoState.expenseCategories.filter((c) => c.id !== id)
    return
  }
  const { error } = await supabase.from('expense_categories').delete().eq('id', id)
  if (error) throw error
}

// ---------- Configurações: Formas de pagamento ----------
export async function listPaymentMethods(): Promise<PaymentMethodOption[]> {
  if (isDemoMode) return demoState.paymentMethods
  const { data, error } = await supabase.from('payment_methods').select('*').order('name')
  if (error) throw error
  return data as PaymentMethodOption[]
}

export async function createPaymentMethod(name: string): Promise<PaymentMethodOption> {
  if (isDemoMode) {
    const method: PaymentMethodOption = { id: uid('pm'), name }
    demoState.paymentMethods.push(method)
    return method
  }
  const { data, error } = await supabase.from('payment_methods').insert({ name }).select().single()
  if (error) throw error
  return data as PaymentMethodOption
}

export async function deletePaymentMethod(id: string): Promise<void> {
  if (isDemoMode) {
    demoState.paymentMethods = demoState.paymentMethods.filter((m) => m.id !== id)
    return
  }
  const { error } = await supabase.from('payment_methods').delete().eq('id', id)
  if (error) throw error
}

// ---------- Configurações: Níveis da colmeia ----------
export async function listHiveLevelsConfig(): Promise<HiveLevelConfig[]> {
  if (isDemoMode) return [...demoState.hiveLevels].sort((a, b) => a.sort_order - b.sort_order)
  const { data, error } = await supabase.from('hive_levels').select('*').order('sort_order')
  if (error) throw error
  return data as HiveLevelConfig[]
}

export async function updateHiveLevel(id: string, patch: Partial<HiveLevelConfig>): Promise<HiveLevelConfig> {
  if (isDemoMode) {
    const idx = demoState.hiveLevels.findIndex((l) => l.id === id)
    if (idx >= 0) {
      demoState.hiveLevels[idx] = { ...demoState.hiveLevels[idx], ...patch }
      return demoState.hiveLevels[idx]
    }
    throw new Error('Nível não encontrado')
  }
  const { data, error } = await supabase.from('hive_levels').update(patch).eq('id', id).select().single()
  if (error) throw error
  return data as HiveLevelConfig
}

// ---------- Configurações: Medalhas ----------
export async function listBadgeDefsConfig(): Promise<BadgeDefConfig[]> {
  if (isDemoMode) return demoState.badgeDefs
  const { data, error } = await supabase.from('badge_defs').select('*')
  if (error) throw error
  return data as BadgeDefConfig[]
}

export async function updateBadgeDef(id: string, patch: Partial<BadgeDefConfig>): Promise<BadgeDefConfig> {
  if (isDemoMode) {
    const idx = demoState.badgeDefs.findIndex((b) => b.id === id)
    if (idx >= 0) {
      demoState.badgeDefs[idx] = { ...demoState.badgeDefs[idx], ...patch }
      return demoState.badgeDefs[idx]
    }
    throw new Error('Medalha não encontrada')
  }
  const { data, error } = await supabase.from('badge_defs').update(patch).eq('id', id).select().single()
  if (error) throw error
  return data as BadgeDefConfig
}

// ---------- Configurações: Dados gerais da Beetz ----------
export async function getAppSettings(): Promise<AppSettings> {
  if (isDemoMode) return demoState.appSettings
  const { data, error } = await supabase.from('app_settings').select('*').eq('id', true).maybeSingle()
  if (error) throw error
  return (data as AppSettings) ?? mockAppSettings
}

export async function updateAppSettings(patch: Partial<Omit<AppSettings, 'id' | 'updated_at'>>): Promise<AppSettings> {
  if (isDemoMode) {
    demoState.appSettings = { ...demoState.appSettings, ...patch, updated_at: new Date().toISOString() }
    return demoState.appSettings
  }
  const { data, error } = await supabase.from('app_settings')
    .update({ ...patch, updated_at: new Date().toISOString() }).eq('id', true).select().single()
  if (error) throw error
  return data as AppSettings
}

// ---------- Logo da marca ----------
// Vive no bucket 'brand' (não em 'avatars'): a política de lá exige que a
// primeira pasta seja o auth.uid() de quem envia, o que faz sentido pra foto de
// perfil e nenhum pra um arquivo da empresa. Escrita só da Diretoria, garantida
// por RLS no Storage — não por esconder o botão.
const LOGO_MIME = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml']
const LOGO_MAX_BYTES = 2 * 1024 * 1024

// Ícones de PWA gerados a partir do logo, no próprio navegador de quem faz o
// upload. O manifest exige PNGs em tamanhos declarados (192/512) e o maskable
// precisa de margem de segurança — o Android corta a borda em círculo. Então o
// upload cru não serve de ícone; a gente desenha os três aqui via canvas.
function loadLogoImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => { URL.revokeObjectURL(url); resolve(img) }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Não consegui ler a imagem do logo.')) }
    img.src = url
  })
}

function drawPwaIcon(img: HTMLImageElement, size: number, pad: number, background: string | null): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx || !img.naturalWidth || !img.naturalHeight) {
    return Promise.reject(new Error('Canvas indisponível ou imagem sem dimensões.'))
  }
  if (background) {
    ctx.fillStyle = background
    ctx.fillRect(0, 0, size, size)
  }
  const inner = size * (1 - 2 * pad)
  const scale = Math.min(inner / img.naturalWidth, inner / img.naturalHeight)
  const w = img.naturalWidth * scale
  const h = img.naturalHeight * scale
  ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h)
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Falha ao gerar PNG do ícone.'))), 'image/png')
  })
}

// Melhor esforço: se a geração falhar (formato exótico, SVG sem dimensões),
// o upload do logo segue valendo e o PWA continua com os ícones do repo.
// Devolve a versão gravada em pwa_icon_version, ou null.
async function generateAndUploadPwaIcons(file: File): Promise<string | null> {
  try {
    const img = await loadLogoImage(file)
    // Logo quadrado (caso da Beetz) vira ícone de canto a canto — margem aqui
    // criava uma moldura branca feia na tela de início. Logo retangular cai
    // no plano B: contain com margem e fundo branco no maskable, porque
    // esticar um retângulo até as bordas deformaria a marca.
    const ratio = img.naturalWidth / img.naturalHeight
    const isSquare = ratio > 0.92 && ratio < 1.08
    const [i192, i512, mask] = await Promise.all([
      drawPwaIcon(img, 192, isSquare ? 0 : 0.04, null),
      drawPwaIcon(img, 512, isSquare ? 0 : 0.04, null),
      drawPwaIcon(img, 512, isSquare ? 0 : 0.18, '#ffffff')
    ])
    const uploads: Array<[string, Blob]> = [['pwa-192.png', i192], ['pwa-512.png', i512], ['pwa-maskable-512.png', mask]]
    for (const [path, blob] of uploads) {
      const { error } = await supabase.storage
        .from('brand')
        .upload(path, blob, { upsert: true, contentType: 'image/png', cacheControl: '3600' })
      if (error) throw error
    }
    return String(Date.now())
  } catch (err) {
    console.error('Ícones de PWA não gerados (o logo em si foi salvo):', err)
    return null
  }
}

export async function uploadBrandLogo(file: File): Promise<string> {
  if (!LOGO_MIME.includes(file.type)) {
    throw new Error('Formato não aceito. Use PNG, JPG, WEBP ou SVG.')
  }
  if (file.size > LOGO_MAX_BYTES) {
    throw new Error(`Imagem muito grande (${(file.size / 1024 / 1024).toFixed(1)} MB). O limite é 2 MB.`)
  }

  if (isDemoMode) {
    const fakeUrl = URL.createObjectURL(file)
    demoState.appSettings = { ...demoState.appSettings, logo_url: fakeUrl }
    return fakeUrl
  }

  // Caminho fixo + upsert: trocar o logo sobrescreve em vez de acumular órfão.
  // Como a URL não muda, o ?v= é o que faz o navegador largar a imagem velha.
  const ext = file.type === 'image/svg+xml' ? 'svg' : file.type.split('/')[1]
  const path = `logo.${ext}`
  const { error: uploadError } = await supabase.storage
    .from('brand')
    .upload(path, file, { upsert: true, contentType: file.type, cacheControl: '3600' })
  if (uploadError) throw uploadError

  const { data: pub } = supabase.storage.from('brand').getPublicUrl(path)
  const url = `${pub.publicUrl}?v=${Date.now()}`

  const iconVersion = await generateAndUploadPwaIcons(file)

  const { error } = await supabase.from('app_settings')
    .update({ logo_url: url, pwa_icon_version: iconVersion, updated_at: new Date().toISOString() })
    .eq('id', true)
  if (error) throw error
  return url
}

export async function removeBrandLogo(): Promise<void> {
  if (isDemoMode) {
    demoState.appSettings = { ...demoState.appSettings, logo_url: null }
    return
  }
  // Limpa a referência primeiro: se o arquivo sumir e a coluna ficar, a tela
  // mostra imagem quebrada — pior que voltar pro 🐝.
  const { error } = await supabase.from('app_settings')
    .update({ logo_url: null, pwa_icon_version: null, updated_at: new Date().toISOString() }).eq('id', true)
  if (error) throw error

  const { data: list } = await supabase.storage.from('brand').list('')
  const files = (list ?? [])
    .filter((f: any) => f.name.startsWith('logo.') || f.name.startsWith('pwa-'))
    .map((f: any) => f.name)
  if (files.length) await supabase.storage.from('brand').remove(files)
}

// ---------- Fornecedores ----------
export async function listSuppliers(): Promise<Supplier[]> {
  if (isDemoMode) return demoState.suppliers
  const { data, error } = await supabase.from('suppliers').select('*').order('name')
  if (error) throw error
  return data as Supplier[]
}

export type NewSupplierInput = Partial<Omit<Supplier, 'id' | 'created_at' | 'name'>> & { name: string }

export async function createSupplier(input: NewSupplierInput): Promise<Supplier> {
  const row = {
    name: input.name, contact: input.contact ?? null, cnpj: input.cnpj ?? null,
    phone: input.phone ?? null, email: input.email ?? null,
    pix_key: input.pix_key ?? null, pix_key_type: input.pix_key_type ?? null,
    notes: input.notes ?? null
  }
  if (isDemoMode) {
    const supplier: Supplier = { ...row, id: uid('sup'), created_at: new Date().toISOString() }
    demoState.suppliers.push(supplier)
    return supplier
  }
  const { data, error } = await supabase.from('suppliers').insert(row).select().single()
  if (error) throw error
  return data as Supplier
}

export async function updateSupplier(id: string, patch: Partial<Omit<Supplier, 'id' | 'created_at'>>): Promise<Supplier> {
  if (isDemoMode) {
    const idx = demoState.suppliers.findIndex((s) => s.id === id)
    if (idx < 0) throw new Error('Fornecedor não encontrado')
    demoState.suppliers[idx] = { ...demoState.suppliers[idx], ...patch }
    return demoState.suppliers[idx]
  }
  const { data, error } = await supabase.from('suppliers').update(patch).eq('id', id).select().single()
  if (error) throw error
  return data as Supplier
}

// Mesma lógica de guarda das outras exclusões de cadastro (produto/estoque):
// fornecedor com despesa vinculada não pode ser excluído (edite o cadastro em vez disso).
export async function deleteSupplier(id: string): Promise<void> {
  const expenses = await listAllExpenses()
  if (expenses.some((e) => e.supplier_id === id)) {
    throw new Error('Não é possível excluir: este fornecedor já tem despesas vinculadas.')
  }
  if (isDemoMode) {
    demoState.suppliers = demoState.suppliers.filter((s) => s.id !== id)
    return
  }
  const { error } = await supabase.from('suppliers').delete().eq('id', id)
  if (error) throw error
}

// ---------- Produtos do evento ----------
export type NewEventProductInput = Omit<EventProduct, 'id' | 'created_at' | 'total'>

export async function listEventProducts(eventId: string): Promise<EventProduct[]> {
  if (isDemoMode) return demoState.eventProducts.filter((p) => p.event_id === eventId)
  const { data, error } = await supabase.from('event_products').select('*').eq('event_id', eventId).order('created_at', { ascending: false })
  if (error) throw error
  return data as EventProduct[]
}

export async function createEventProduct(input: NewEventProductInput): Promise<EventProduct> {
  if (isDemoMode) {
    const total = input.quantity * input.unit_price
    const record: EventProduct = { ...input, id: uid('ep'), total, created_at: new Date().toISOString() }
    demoState.eventProducts.push(record)
    return record
  }
  const { data, error } = await supabase.from('event_products').insert(input).select().single()
  if (error) throw error
  return data as EventProduct
}

// ---------- Vendas da máquina (relatório do PDV) ----------
// O relatório sobe dia a dia e NÃO baixa estoque: é a fonte do "vendido de
// verdade" pra conciliar com o almoxarifado do evento. O vínculo nome da
// máquina → produto do catálogo fica gravado em pos_product_aliases — mapeou
// uma vez, o upload seguinte já chega vinculado.
export interface ParsedSalesLine {
  pos_name: string
  category: string | null
  unit_value: number | null
  qty_billed: number
  qty_bonus: number
  quantity: number
  // "Total geral" do relatório: COM a taxa de serviço (10% dos garçons).
  total_gross: number | null
  // "Total faturado": SEM a taxa — a coluna certa pra receita (o serviço não
  // é venda, é a verba da comissão dos garçons que só passa pela casa).
  total_net: number | null
}

export function normalizePosName(name: string): string {
  return name.trim().toLowerCase()
}

export async function listEventSalesImports(eventId: string): Promise<EventSalesImport[]> {
  if (isDemoMode) return []
  const { data, error } = await supabase.from('event_sales_imports')
    .select('*').eq('event_id', eventId).order('created_at', { ascending: false })
  if (error) throw error
  return data as EventSalesImport[]
}

export async function listEventSalesLines(eventId: string): Promise<EventSalesLine[]> {
  if (isDemoMode) return []
  const { data, error } = await supabase.from('event_sales_lines')
    .select('*').eq('event_id', eventId).order('total_gross', { ascending: false })
  if (error) throw error
  return data as EventSalesLine[]
}

export async function listPosAliases(): Promise<PosProductAlias[]> {
  if (isDemoMode) return []
  const { data, error } = await supabase.from('pos_product_aliases').select('*')
  if (error) throw error
  return data as PosProductAlias[]
}

export async function createEventSalesImport(
  eventId: string,
  meta: { report_date: string | null; file_name: string | null },
  lines: ParsedSalesLine[],
  importedBy: string | null,
  // 'vendas' (caixas → Vendido da aba Produtos) ou 'producao' (consumo da
  // produtora → aba Consumo). Mesma máquina, mesmo formato, destinos diferentes.
  kind: 'vendas' | 'producao' = 'vendas'
): Promise<EventSalesImport> {
  if (isDemoMode) throw new Error('Importação de vendas indisponível no modo demonstração.')
  if (lines.length === 0) throw new Error('Nenhuma linha de venda encontrada no arquivo.')
  const aliases = await listPosAliases()
  const byName = new Map(aliases.map((a) => [a.pos_name, a]))
  // Total do cabeçalho SEM a taxa de serviço quando o relatório traz a coluna.
  const total = lines.reduce((s, l) => s + (l.total_net ?? l.total_gross ?? 0), 0)
  // Trava de duplicidade: o MESMO arquivo (mesmo nome e mesmo total, mesmo
  // tipo) importado de novo não entra — evita clique duplo e re-upload sem
  // querer. Versão mais completa do relatório muda o total e passa normal.
  const anteriores = await listEventSalesImports(eventId)
  const repetido = anteriores.find((i) => !i.superseded_by && (i.kind ?? 'vendas') === kind
    && (i.file_name ?? '') === (meta.file_name ?? '') && Math.abs((i.total_gross ?? 0) - total) < 0.005)
  if (repetido) {
    throw new Error('Este arquivo já foi importado neste evento (mesmo nome e mesmo total) — importação duplicada bloqueada. Se for uma versão mais nova do relatório, o total muda e ela entra normalmente.')
  }
  const { data: imp, error } = await supabase.from('event_sales_imports')
    .insert({ event_id: eventId, report_date: meta.report_date, file_name: meta.file_name, total_gross: total, imported_by: importedBy, kind })
    .select().single()
  if (error) throw error
  const rows = lines.map((l) => {
    const alias = byName.get(normalizePosName(l.pos_name))
    return {
      import_id: (imp as EventSalesImport).id, event_id: eventId, ...l,
      product_id: alias?.product_id ?? null, units_per_sale: alias?.units_per_sale ?? 1
    }
  })
  const { error: linesErr } = await supabase.from('event_sales_lines').insert(rows)
  if (linesErr) {
    // Sem linha não fica import fantasma: desfaz o cabeçalho e devolve o erro.
    await supabase.from('event_sales_imports').delete().eq('id', (imp as EventSalesImport).id)
    throw linesErr
  }
  // Upload mais novo e mais completo vira o OFICIAL: os que ele cobre saem da
  // conta. Se isso falhar, o antigo e o novo contariam juntos (venda em
  // dobro), então a importação inteira é desfeita e o erro aparece. Quem o
  // novo já tinha coberto volta sozinho (superseded_by on delete set null).
  try {
    await supersedeCoveredImports(eventId, (imp as EventSalesImport).id)
  } catch (e) {
    await supabase.from('event_sales_imports').delete().eq('id', (imp as EventSalesImport).id)
    throw e
  }
  return imp as EventSalesImport
}

// Refaz as contas que dependem do vendido. Importar relatório, excluir
// relatório e vincular nome SÓ gravam: quem chama roda isto logo depois e
// mostra o erro com "tentar de novo". Antes cada passo tinha um .catch(() => 0)
// e a baixa que falhava sumia sem ninguém saber. Tudo aqui é refeito do zero,
// então repetir nunca duplica.
//   estoque    = só a baixa no estoque do evento
//   semEstoque = Vendido e Consumo (relatório de Produção não baixa estoque)
//   tudo       = os três
export type ContaDoVendido = 'estoque' | 'semEstoque' | 'tudo'
export async function refazerContaDoVendido(
  eventId: string, createdBy: string | null, parte: ContaDoVendido
): Promise<void> {
  const passos: (() => Promise<number>)[] = []
  if (parte !== 'estoque') passos.push(() => syncSoldQuantitiesFromPdv(eventId), () => syncProductionConsumptionFromPdv(eventId))
  if (parte !== 'semEstoque') passos.push(() => syncStockFromPdv(eventId, createdBy))
  // Um passo que falha não segura os outros; o primeiro erro é o que aparece.
  let erro: unknown = null
  for (const passo of passos) {
    try { await passo() } catch (e) { erro = erro ?? e }
  }
  if (erro) throw erro
}

// Erro do banco ou da rede em palavras de gente, pra caber numa frase.
export function motivoDaFalha(e: unknown): string {
  const msg = String((e as { message?: string } | null)?.message ?? '').trim()
  if (/failed to fetch|networkerror|load failed|network request failed|fetch failed/i.test(msg)) return 'sem conexão com a internet'
  if (/row-level security|permission denied/i.test(msg)) return 'sua conta não tem permissão pra mexer no estoque'
  return msg.replace(/\.$/, '') || 'erro desconhecido'
}

// O relatório do PDV é CUMULATIVO: o export das 2h contém o das 23h. Regra do
// oficial: se o upload novo COBRE um antigo (todo nome do antigo aparece nele
// com contagem >= e o faturamento não caiu), o antigo é marcado como
// substituído (superseded_by) e sai da soma do Vendido — resubir a versão
// mais completa nunca duplica venda. Relatórios de DIAS diferentes não se
// cobrem (nomes com contagens menores) e seguem SOMANDO normalmente.
// Excluir o upload oficial reativa os antigos (FK on delete set null).
async function supersedeCoveredImports(eventId: string, newImportId: string): Promise<number> {
  if (isDemoMode) return 0
  const [imports, allLines] = await Promise.all([listEventSalesImports(eventId), listEventSalesLines(eventId)])
  // Vendas só cobre vendas; produção só cobre produção — são relatórios
  // diferentes da mesma máquina.
  const newKind = imports.find((i) => i.id === newImportId)?.kind ?? 'vendas'
  const countsOf = (importId: string) => {
    const byName = new Map<string, number>()
    let total = 0
    for (const l of allLines) {
      if (l.import_id !== importId) continue
      const k = normalizePosName(l.pos_name)
      byName.set(k, (byName.get(k) ?? 0) + l.quantity)
      total += l.total_net ?? l.total_gross ?? 0
    }
    return { byName, total }
  }
  const novo = countsOf(newImportId)
  if (novo.byName.size === 0) return 0
  let superseded = 0
  for (const old of imports) {
    if (old.id === newImportId || old.superseded_by || (old.kind ?? 'vendas') !== newKind) continue
    const antigo = countsOf(old.id)
    if (antigo.byName.size === 0) continue
    const coberto = Array.from(antigo.byName.entries()).every(([k, q]) => (novo.byName.get(k) ?? 0) >= q)
    if (coberto && novo.total >= antigo.total) {
      const { error } = await supabase.from('event_sales_imports')
        .update({ superseded_by: newImportId }).eq('id', old.id)
      if (error) throw error
      superseded++
    }
  }
  return superseded
}

// Import excluído = aquele relatório sai das somas. Se ele era o oficial, os
// que ele cobria voltam sozinhos (FK superseded_by on delete set null). Quem
// chama roda refazerContaDoVendido em seguida.
export async function deleteEventSalesImport(id: string): Promise<void> {
  if (isDemoMode) return
  const { error } = await supabase.from('event_sales_imports').delete().eq('id', id)
  if (error) throw error
}

// ---------- Baixa automática do PDV no estoque do evento ----------
// Cada importação OFICIAL de vendas vira Saída dos produtos vinculados no
// estoque do próprio evento. A conta é sempre refeita do zero: cancela as
// baixas automáticas vigentes (ficam no histórico, como manda a regra da
// casa) e relança pelo retrato oficial — re-upload, supersede e exclusão
// nunca duplicam baixa nem deixam baixa órfã. Evento sem estoque próprio
// não sofre nada. Devolve quantos produtos ficaram com baixa lançada.
export const PDV_BAIXA_NOTA = 'Baixa automática do PDV (vendas oficiais)'
export const VENDIDO_BAIXA_NOTA = 'Baixa automática do vendido informado (aba Produtos)'
export async function syncStockFromPdv(eventId: string, createdBy: string | null): Promise<number> {
  if (isDemoMode) return 0
  // Dois celulares salvando juntos liam o mesmo retrato e lançavam a baixa duas
  // vezes. Por isso, quem mexeu confere: refaz a conta com o que está no banco
  // agora. O último a gravar enxerga a repetida e cancela a que sobra.
  let total = 0
  for (let volta = 0; volta < 3; volta++) {
    const r = await passadaDaBaixa(eventId, createdBy)
    total = r.total
    if (!r.mexeu) break
  }
  return total
}

// Festa de mais de 15 dias que nunca teve baixa automática: vincular um nome da
// máquina baixaria o vendido inteiro dela de uma vez. A tela pergunta antes.
export async function festaAntigaSemBaixa(eventId: string): Promise<boolean> {
  if (isDemoMode) return false
  const evento = await getEventById(eventId)
  const limite = new Date(Date.now() - 15 * 86400000).toLocaleDateString('en-CA')
  if (!evento || (evento.end_date ?? evento.event_date) >= limite) return false
  const { data: locs, error: locErr } = await supabase.from('stock_locations').select('id').eq('event_id', eventId).limit(1)
  if (locErr) throw locErr
  if (!locs?.length) return false
  const { data, error } = await supabase.from('stock_movements').select('id')
    .eq('stock_location_id', locs[0].id).eq('movement_type', 'Saída').eq('status', 'Ativo')
    .in('notes', [PDV_BAIXA_NOTA, VENDIDO_BAIXA_NOTA]).limit(1)
  if (error) throw error
  return !data?.length
}

async function passadaDaBaixa(eventId: string, createdBy: string | null): Promise<{ total: number; mexeu: boolean }> {
  const { data: locData, error: locErr } = await supabase.from('stock_locations')
    .select('id').eq('event_id', eventId).limit(1)
  if (locErr) throw locErr
  const loc = (locData ?? [])[0] as { id: string } | undefined
  if (!loc) return { total: 0, mexeu: false }

  const [imports, lines] = await Promise.all([listEventSalesImports(eventId), listEventSalesLines(eventId)])
  const oficiais = new Set(imports.filter((i) => !i.superseded_by && (i.kind ?? 'vendas') === 'vendas').map((i) => i.id))
  const esperado = new Map<string, number>()
  for (const l of lines) {
    if (!l.import_id || !oficiais.has(l.import_id) || !l.product_id) continue
    const qtd = (l.quantity ?? 0) * (l.units_per_sale ?? 1)
    if (qtd > 0) esperado.set(l.product_id, (esperado.get(l.product_id) ?? 0) + qtd)
  }

  // Sem relatório oficial do PDV, vale o "Vendido" INFORMADO na aba Produtos.
  // Antes esse número não mexia no estoque: o evento ficava com o vendido
  // contando como sobra e a virada devolvia produto vendido pra central.
  // Quando o relatório do PDV chegar, ele assume e esta baixa é cancelada.
  const temPdv = oficiais.size > 0
  const nota = temPdv ? PDV_BAIXA_NOTA : VENDIDO_BAIXA_NOTA
  if (!temPdv) {
    // Só baixa o que EXISTE no estoque do evento. Item de cardápio (combo,
    // dose, drink, caipirinha) é vendido mas não é guardado: baixá-lo deixaria
    // "CAIPIRINHA −225" no estoque. O insumo dele (a cerveja do combo, a
    // garrafa da dose) só baixa quando houver ficha técnica.
    const { data: entradas, error: entErr } = await supabase.from('stock_movements')
      .select('product_id')
      .eq('stock_location_id', loc.id).eq('status', 'Ativo')
      .in('movement_type', ['Entrada', 'Compra', 'Ajuste (entrada)', 'Devolução do Evento'])
    if (entErr) throw entErr
    const noEstoque = new Set(((entradas ?? []) as { product_id: string }[]).map((m) => m.product_id))
    for (const ep of await listEventProducts(eventId)) {
      const qtd = ep.sold_quantity ?? 0
      if (qtd > 0 && noEstoque.has(ep.product_id)) esperado.set(ep.product_id, (esperado.get(ep.product_id) ?? 0) + qtd)
    }
  }

  // Acerta SÓ a diferença. Antes, qualquer mudança cancelava as baixas de
  // TODOS os produtos e relançava todas: num evento com 30 produtos, cada
  // "salvar" gerava 30 cancelamentos — o Clássicos do Forró juntou 1.591
  // linhas canceladas em uma tarde e as telas do evento (que leem até 1.000
  // linhas) pararam de enxergar as entradas. Agora: baixa que já está certa
  // fica como está; só a que mudou é cancelada e relançada.
  // A ordem é fixa pra dois celulares conferindo juntos manterem a mesma linha.
  const lerVigentes = () => supabase.from('stock_movements')
    .select('id, product_id, quantity, notes')
    .eq('stock_location_id', loc.id).eq('movement_type', 'Saída').eq('status', 'Ativo')
    .in('notes', [PDV_BAIXA_NOTA, VENDIDO_BAIXA_NOTA])
    .order('created_at').order('id')
  const { data: vigentes, error: vigErr } = await lerVigentes()
  if (vigErr) throw vigErr
  const atuais = (vigentes ?? []) as { id: string; product_id: string; quantity: number; notes: string }[]
  const jaCerto = new Set<string>()
  let cancelar: { id: string; product_id: string }[] = []
  for (const m of atuais) {
    const certo = m.notes === nota && !jaCerto.has(m.product_id)
      && Math.abs(Number(m.quantity) - (esperado.get(m.product_id) ?? 0)) < 1e-6
    if (certo) jaCerto.add(m.product_id)
    else cancelar.push(m)
  }
  const rows: NewStockMovementInput[] = Array.from(esperado.entries())
    .filter(([product_id]) => !jaCerto.has(product_id))
    .map(([product_id, quantity]) => ({
      product_id,
      stock_location_id: loc.id,
      event_id: eventId,
      movement_type: 'Saída',
      quantity,
      notes: nota,
      created_by: createdBy
    }))

  try {
    if (cancelar.length) {
      const { data: canceladas, error: offErr } = await supabase.from('stock_movements')
        .update({ status: 'Cancelado' }).in('id', cancelar.map((m) => m.id)).eq('status', 'Ativo')
        .select('id, product_id')
      if (offErr) throw offErr
      // Só o que ESTA passada cancelou pode voltar se o lançamento falhar.
      cancelar = (canceladas ?? []) as { id: string; product_id: string }[]
    }
    if (rows.length) await createStockMovementsBulk(rows)
  } catch (e) {
    // Falhou no meio: as baixas de antes voltam, pro evento não ficar sem
    // nenhuma. Produto que já tem baixa valendo fica de fora (a resposta pode
    // ter se perdido depois de gravar, ou outro celular lançou), senão contaria
    // em dobro. Sem rede nem pra isso, tentar de novo refaz a conta inteira.
    const { data: agora, error: agoraErr } = await lerVigentes()
    if (!agoraErr) {
      const comBaixa = new Set(((agora ?? []) as { product_id: string }[]).map((m) => m.product_id))
      const voltar = cancelar.filter((m) => !comBaixa.has(m.product_id)).map((m) => m.id)
      if (voltar.length) await supabase.from('stock_movements').update({ status: 'Ativo' }).in('id', voltar)
    }
    throw e
  }
  return { total: esperado.size, mexeu: cancelar.length > 0 || rows.length > 0 }
}

// O elo que dispensa digitação: soma TODAS as linhas mapeadas do PDV por
// produto (quantidade × un/venda, todos os dias somados) e grava no Vendido
// (sold_quantity) da aba Produtos. Idempotente — recalcula do zero a cada
// import, vínculo ou exclusão, então subir de novo nunca duplica. Produto sem
// linha no relatório não é tocado (vendas informadas na mão sobrevivem).
export async function syncSoldQuantitiesFromPdv(eventId: string): Promise<number> {
  if (isDemoMode) return 0
  const [imports, lines, eventProducts] = await Promise.all([
    listEventSalesImports(eventId), listEventSalesLines(eventId), listEventProducts(eventId)
  ])
  // Só uploads OFICIAIS de VENDAS entram na soma — os cobertos por um mais
  // novo/completo (superseded_by) ficam de fora, senão a mesma noite contaria
  // duas vezes; relatórios de Produção têm sync próprio (consumo).
  const oficiais = new Set(imports.filter((i) => !i.superseded_by && (i.kind ?? 'vendas') === 'vendas').map((i) => i.id))
  const soldByProduct = new Map<string, number>()
  for (const l of lines) {
    if (!l.product_id || !oficiais.has(l.import_id)) continue
    soldByProduct.set(l.product_id, (soldByProduct.get(l.product_id) ?? 0) + l.quantity * l.units_per_sale)
  }
  let updated = 0
  for (const ep of eventProducts) {
    const s = soldByProduct.get(ep.product_id)
    if (s == null) continue
    const rounded = Math.round(s * 100) / 100
    if (rounded !== (ep.sold_quantity ?? null)) {
      await updateEventProduct(ep.id, { sold_quantity: rounded })
      updated++
    }
  }

  // Produto vendido na máquina que ainda NÃO está na aba Produtos nasce aqui
  // — antes o sync só atualizava linha existente e, num evento recém-criado,
  // o relatório subia e a aba continuava vazia. A linha nova já vem com:
  //   vendido    = Σ vendas × un/venda
  //   preço venda = média do relatório POR UNIDADE DE ESTOQUE (dose → garrafa)
  //   custo       = custo médio do catálogo (sem custo, entra 0 e a tela avisa)
  //   % produtor  = padrão do evento (100 − Percentual Beetz)
  const existentes = new Set(eventProducts.map((ep) => ep.product_id))
  const faltantes = Array.from(soldByProduct.entries()).filter(([pid, qty]) => !existentes.has(pid) && qty > 0)
  if (faltantes.length > 0) {
    const [avgCosts, event] = await Promise.all([
      listProductAvgCosts().catch(() => [] as ProductAvgCost[]),
      getEventById(eventId).catch(() => null)
    ])
    const custoDe = new Map(avgCosts.filter((c) => (c.avg_cost ?? 0) > 0).map((c) => [c.product_id, c.avg_cost as number]))
    const pctProdutor = event ? Math.max(0, 100 - (event.commission_percentage ?? 0)) : null
    // Receita por produto (linhas oficiais mapeadas) pra derivar o preço de
    // venda médio por unidade de estoque.
    const receitaPorProduto = new Map<string, number>()
    for (const l of lines) {
      if (!l.product_id || !oficiais.has(l.import_id)) continue
      receitaPorProduto.set(l.product_id, (receitaPorProduto.get(l.product_id) ?? 0) + (l.total_net ?? l.total_gross ?? 0))
    }
    for (const [pid, qty] of faltantes) {
      const qtyR = Math.round(qty * 100) / 100
      const receita = receitaPorProduto.get(pid) ?? 0
      const salePrice = qtyR > 0 && receita > 0 ? Math.round((receita / qtyR) * 100) / 100 : null
      const { error } = await supabase.from('event_products').insert({
        event_id: eventId, product_id: pid, quantity: 0,
        unit_price: custoDe.get(pid) ?? 0, sale_price: salePrice,
        producer_percent: pctProdutor, sold_quantity: qtyR,
        notes: 'Criado pelo relatório da máquina (PDV)'
      })
      if (error) throw error
      updated++
    }
  }
  return updated
}

// Relatório de PRODUÇÃO da máquina → aba Consumo da produção. Uma linha de
// consumo por NOME do PDV (rastreável), agrupando os uploads oficiais:
//   quantidade = Σ vendas × un/venda (em unidades de ESTOQUE)
//   valor unitário = CUSTO do produto, não o preço de venda do relatório
//   (decisão do dono, 21/07/26): custo do produto NO evento (aba Produtos)
//   → senão custo médio do catálogo → senão entra ZERADO e a aba pergunta.
//   Consumo é conta do produtor a preço de casa — vender pra ele pelo preço
//   de balcão inflaria o desconto.
// Recalculada a cada upload/vínculo (idempotente). Linhas manuais (pos_synced
// false) nunca são tocadas; custo digitado na mão numa linha SEM custo de
// sistema sobrevive ao re-sync. Sem baixa automática no saldo físico: o
// acerto físico é papel do inventário/encerramento.
export async function syncProductionConsumptionFromPdv(eventId: string): Promise<number> {
  if (isDemoMode) return 0
  const [imports, lines, existing, eventProducts, avgCosts] = await Promise.all([
    listEventSalesImports(eventId),
    listEventSalesLines(eventId),
    listProductionConsumption(eventId),
    listEventProducts(eventId).catch(() => [] as EventProduct[]),
    listProductAvgCosts().catch(() => [] as ProductAvgCost[])
  ])
  const oficiais = new Set(imports.filter((i) => !i.superseded_by && i.kind === 'producao').map((i) => i.id))

  // Custo resolvido por produto: evento primeiro, catálogo depois.
  const custoEvento = new Map(eventProducts.filter((ep) => ep.unit_price > 0).map((ep) => [ep.product_id, ep.unit_price]))
  const custoCatalogo = new Map(
    avgCosts.filter((c) => (c.avg_cost ?? 0) > 0).map((c) => [c.product_id, c.avg_cost as number])
  )
  const resolveCost = (productId: string): number | null =>
    custoEvento.get(productId) ?? custoCatalogo.get(productId) ?? null

  // Agrupa por nome do PDV (só linhas mapeadas em produto).
  interface Grupo { product_id: string; qty: number }
  const grupos = new Map<string, Grupo>()
  for (const l of lines) {
    if (!oficiais.has(l.import_id) || !l.product_id) continue
    const key = normalizePosName(l.pos_name)
    const g = grupos.get(key) ?? { product_id: l.product_id, qty: 0 }
    g.product_id = l.product_id
    g.qty += l.quantity * l.units_per_sale
    grupos.set(key, g)
  }

  const tag = (key: string) => `PDV Produção: ${key}`
  const synced = existing.filter((c) => c.pos_synced)
  const byTag = new Map(synced.map((c) => [c.notes ?? '', c]))
  const uid = (await supabase.auth.getUser()).data.user?.id ?? null
  let changed = 0

  for (const [key, g] of grupos) {
    if (!(g.qty > 0)) continue
    const qty = Math.round(g.qty * 100) / 100
    const custo = resolveCost(g.product_id)
    const atual = byTag.get(tag(key))
    if (atual) {
      byTag.delete(tag(key))
      // Sem custo de sistema, o que a Diretoria digitou na linha fica.
      const unit = custo ?? atual.unit_cost
      if (atual.quantity !== qty || atual.unit_cost !== unit || atual.product_id !== g.product_id) {
        const { error } = await supabase.from('production_consumption')
          .update({ quantity: qty, unit_cost: unit, product_id: g.product_id }).eq('id', atual.id)
        if (error) throw error
        changed++
      }
    } else {
      const { error } = await supabase.from('production_consumption').insert({
        event_id: eventId, product_id: g.product_id, quantity: qty, unit_cost: custo ?? 0,
        notes: tag(key), created_by: uid, pos_synced: true
      })
      if (error) throw error
      changed++
    }
  }

  // Sobrou linha sincronizada de nome que saiu do relatório (ex: upload
  // oficial excluído): tenta excluir; se a RLS não deixar (linha de outro
  // autor), zera — fora da conta do mesmo jeito.
  for (const orfa of byTag.values()) {
    const { error } = await supabase.from('production_consumption').delete().eq('id', orfa.id)
    if (error) {
      await supabase.from('production_consumption')
        .update({ quantity: 0, notes: `${orfa.notes ?? ''} (fora do relatório atual)` }).eq('id', orfa.id)
    }
    changed++
  }
  return changed
}

// Vincular nome da máquina → produto: grava a memória global (alias) e
// atualiza as linhas DESTE evento com o mesmo nome. Outros eventos não são
// tocados — histórico é histórico. Vínculo novo = venda que estava órfã entra
// nas somas e na baixa: quem chama roda refazerContaDoVendido em seguida (uma
// vez só, mesmo vinculando vários nomes).
export async function mapPosNameToProduct(
  eventId: string, posName: string, productId: string, unitsPerSale: number
): Promise<void> {
  if (isDemoMode) return
  if (!(unitsPerSale > 0)) throw new Error('Unidades por venda precisa ser maior que zero.')
  const key = normalizePosName(posName)
  const { error: aliasErr } = await supabase.from('pos_product_aliases')
    .upsert({ pos_name: key, product_id: productId, units_per_sale: unitsPerSale, updated_at: new Date().toISOString() })
  if (aliasErr) throw aliasErr
  const { data, error } = await supabase.from('event_sales_lines').select('id, pos_name').eq('event_id', eventId)
  if (error) throw error
  const ids = ((data ?? []) as { id: string; pos_name: string }[])
    .filter((l) => normalizePosName(l.pos_name) === key)
    .map((l) => l.id)
  if (ids.length > 0) {
    const { error: updErr } = await supabase.from('event_sales_lines')
      .update({ product_id: productId, units_per_sale: unitsPerSale }).in('id', ids)
    if (updErr) throw updErr
  }
}

// ---------- Consumo da produção ----------
export type NewProductionConsumptionInput = Omit<ProductionConsumption, 'id' | 'created_at' | 'total_cost'>

export async function listProductionConsumption(eventId: string): Promise<ProductionConsumption[]> {
  if (isDemoMode) return demoState.productionConsumption.filter((c) => c.event_id === eventId)
  const { data, error } = await supabase.from('production_consumption').select('*').eq('event_id', eventId).order('created_at', { ascending: false })
  if (error) throw error
  return data as ProductionConsumption[]
}

// total_cost é coluna GERADA no banco (quantity × unit_cost) — nunca entra
// no update, senão o Postgres recusa o comando inteiro.
//
// Consumo que baixou o estoque leva a baixa junto (produto e quantidade). Antes
// só o consumo mudava e o estoque ficava com o número antigo. Vai a baixa
// primeiro, depois o consumo; se o consumo não gravar, a baixa volta. As duas
// escritas só passam se a linha ainda está como foi lida: com dois celulares
// gravando no mesmo instante, o segundo recebe um aviso em vez de deixar o
// consumo com um número e o estoque com outro.
const CONSUMO_MUDOU = 'outro aparelho mudou este consumo no mesmo instante. Salve de novo pra valer o seu número'
export async function updateProductionConsumption(
  id: string,
  patch: Partial<Pick<ProductionConsumption, 'product_id' | 'quantity' | 'unit_cost' | 'notes'>>
): Promise<ProductionConsumption> {
  if (isDemoMode) {
    const idx = demoState.productionConsumption.findIndex((c) => c.id === id)
    if (idx < 0) throw new Error('Registro não encontrado')
    const merged = { ...demoState.productionConsumption[idx], ...patch }
    merged.total_cost = merged.quantity * merged.unit_cost
    demoState.productionConsumption[idx] = merged
    return merged
  }
  type Ponta = { product_id: string; quantity: number }
  const { data: antes, error: lerErr } = await supabase.from('production_consumption')
    .select('product_id, quantity, stock_movement_id').eq('id', id).single()
  if (lerErr) throw lerErr
  const era = antes as Ponta & { stock_movement_id: string | null }
  const novo: Ponta = { product_id: patch.product_id ?? era.product_id, quantity: patch.quantity ?? era.quantity }

  let desfazerBaixa: (() => Promise<boolean>) | null = null
  let erro: unknown = null
  if (era.stock_movement_id && (patch.product_id !== undefined || patch.quantity !== undefined)) {
    const { data: movData, error: movLerErr } = await supabase.from('stock_movements')
      .select('id, product_id, quantity, status').eq('id', era.stock_movement_id).maybeSingle()
    if (movLerErr) throw movLerErr
    const mov = movData as (Ponta & { id: string; status: string }) | null
    // O banco não aceita movimento de quantidade 0: zerar o consumo cancela a
    // baixa, e sair do zero reativa. Baixa que alguém cancelou no Estoque com o
    // consumo valendo foi decisão de lá e continua cancelada.
    const alvo = mov && novo.quantity > 0
      ? { product_id: novo.product_id, quantity: novo.quantity, status: 'Ativo' }
      : mov && { product_id: mov.product_id, quantity: mov.quantity, status: 'Cancelado' }
    const mudou = !!mov && !!alvo && (mov.status !== 'Cancelado' || era.quantity <= 0)
      && (mov.product_id !== alvo.product_id || mov.quantity !== alvo.quantity || mov.status !== alvo.status)
    if (mov && alvo && mudou) {
      const trocar = (de: typeof alvo, para: typeof alvo) => supabase.from('stock_movements').update(para)
        .eq('id', mov.id).eq('product_id', de.product_id).eq('quantity', de.quantity).eq('status', de.status).select('id')
      const original = { product_id: mov.product_id, quantity: mov.quantity, status: mov.status }
      const { data: trocadas, error: movErr } = await trocar(original, alvo)
      if (!movErr && !trocadas?.length) throw new Error(CONSUMO_MUDOU)
      erro = movErr
      desfazerBaixa = async () => {
        // A resposta pode ter se perdido com o consumo já gravado: aí as duas
        // pontas estão iguais e não há o que voltar.
        const { data: agora, error: agoraErr } = await supabase.from('production_consumption')
          .select('product_id, quantity').eq('id', id).maybeSingle()
        if (agoraErr) return false
        const c = agora as Ponta | null
        if (c && c.product_id === novo.product_id && c.quantity === novo.quantity) return true
        const { error: voltaErr } = await trocar(alvo, original)
        return !voltaErr
      }
    }
  }

  if (!erro) {
    const { data, error } = await supabase.from('production_consumption').update(patch)
      .eq('id', id).eq('product_id', era.product_id).eq('quantity', era.quantity).select().maybeSingle()
    if (data) return data as ProductionConsumption
    erro = error ?? new Error(CONSUMO_MUDOU)
  }
  if (desfazerBaixa && !(await desfazerBaixa())) {
    throw new Error(`${motivoDaFalha(erro)}. O consumo e o estoque podem ter ficado diferentes, salve de novo pra acertar os dois`)
  }
  throw erro
}

// O que está NO evento, por produto: Σ Envio − Σ Devolução (movimentos
// ativos vinculados ao evento). É a ponte entre as abas Estoque, Produtos e
// Consumo — todas leem o mesmo número.
export interface EventStockLine {
  product_id: string
  sent: number
  returned: number
  net: number
}

// Movimentos "do evento" no sentido amplo: endereçados a ele (event_id) OU
// dentro do almoxarifado próprio dele. É a mesma visão da ponte de saldo,
// mas crua — a Reconciliação decompõe por tipo.
// Envio/Devolução lançado FORA do almoxarifado do evento ganha do banco uma
// perna-espelho DENTRO dele (mirror_of). As duas pernas são o MESMO produto
// andando uma vez só — somar as duas contava a devolução (ou o envio) em
// dobro na conta do evento. Aqui o original sai e fica só o espelho, que é o
// que de fato mexe no saldo do almoxarifado do evento. Transferência comum
// (Saída/Entrada) não é tocada: o espelho dela fica fora do evento.
export function dropMirroredEventOrigins<T extends {
  id: string; mirror_of?: string | null; status?: string; movement_type: string
}>(rows: T[], inEventLocation: (m: T) => boolean): T[] {
  const espelhados = new Set<string>()
  for (const m of rows) {
    if (m.mirror_of && m.status !== 'Cancelado' && inEventLocation(m)) espelhados.add(m.mirror_of)
  }
  if (espelhados.size === 0) return rows
  return rows.filter((m) => !(
    espelhados.has(m.id) && !inEventLocation(m)
    && (m.movement_type === 'Envio para Evento' || m.movement_type === 'Devolução do Evento')
  ))
}

export async function listEventStockMovementsWide(
  eventId: string, opts: { includeCancelled?: boolean } = {}
): Promise<(StockMovement & { in_event_location: boolean })[]> {
  if (isDemoMode) return []
  const { data: locs } = await supabase.from('stock_locations').select('id').eq('event_id', eventId)
  const locIds = new Set(((locs ?? []) as { id: string }[]).map((l) => l.id))
  const orFilter = locIds.size > 0
    ? `event_id.eq.${eventId},stock_location_id.in.(${Array.from(locIds).join(',')})`
    : `event_id.eq.${eventId}`
  // Lê em páginas: o servidor devolve no máximo 1.000 linhas por consulta, e
  // um evento movimentado passa disso — as mais antigas (as ENTRADAS) eram
  // cortadas e "A conta" mostrava um produto só. Por padrão vêm só as linhas
  // ativas (é o que as contas usam); o histórico pede as canceladas também.
  const all: StockMovement[] = []
  for (let from = 0; ; from += 1000) {
    let q = supabase.from('stock_movements').select('*').or(orFilter)
    if (!opts.includeCancelled) q = q.neq('status', 'Cancelado')
    const { data, error } = await q.order('created_at', { ascending: false }).order('id').range(from, from + 999)
    if (error) throw error
    all.push(...((data ?? []) as StockMovement[]))
    if (!data || data.length < 1000) break
  }
  return all.map((m) => ({ ...m, in_event_location: locIds.has(m.stock_location_id) }))
}

export async function getEventStockByProduct(eventId: string): Promise<EventStockLine[]> {
  if (isDemoMode) return []
  // Duas formas legítimas de estoque "estar" num evento:
  // 1) movimentos DENTRO do almoxarifado do próprio evento (entrada direta,
  //    caso Vaquejada) — entradas somam, saídas subtraem;
  // 2) envios/devoluções marcados com o event_id vindos de outro almoxarifado.
  // Contar só a forma 2 (como na primeira versão) cegava a ponte pra tudo que
  // entrou direto no almoxarifado do evento.
  const { data: locs, error: locErr } = await supabase
    .from('stock_locations').select('id').eq('event_id', eventId)
  if (locErr) throw locErr
  const locIds = new Set(((locs ?? []) as { id: string }[]).map((l) => l.id))

  const orFilter = locIds.size > 0
    ? `event_id.eq.${eventId},stock_location_id.in.(${Array.from(locIds).join(',')})`
    : `event_id.eq.${eventId}`
  const { data, error } = await supabase
    .from('stock_movements')
    .select('id, mirror_of, product_id, movement_type, quantity, status, stock_location_id, event_id')
    .eq('status', 'Ativo')
    .or(orFilter)
  if (error) throw error

  type Row = { id: string; mirror_of: string | null; product_id: string; movement_type: string; quantity: number; status: string; stock_location_id: string; event_id: string | null }
  const linhas = dropMirroredEventOrigins((data ?? []) as Row[], (m) => locIds.has(m.stock_location_id))

  const IN_TYPES = new Set(['Entrada', 'Compra', 'Ajuste (entrada)', 'Devolução do Evento'])
  const map = new Map<string, EventStockLine>()
  for (const m of linhas) {
    const line = map.get(m.product_id) ?? { product_id: m.product_id, sent: 0, returned: 0, net: 0 }
    if (locIds.has(m.stock_location_id)) {
      // Dentro do almoxarifado do evento: contabilidade normal de entradas/saídas.
      if (IN_TYPES.has(m.movement_type)) line.sent += m.quantity
      else line.returned += m.quantity
    } else if (m.event_id === eventId) {
      // Fora do almoxarifado do evento, mas endereçado a ele.
      if (m.movement_type === 'Envio para Evento') line.sent += m.quantity
      else if (m.movement_type === 'Devolução do Evento') line.returned += m.quantity
    }
    map.set(m.product_id, line)
  }
  for (const line of map.values()) line.net = line.sent - line.returned
  return Array.from(map.values()).filter((l) => l.sent > 0 || l.returned > 0)
}

// Custos médios do catálogo (view) — preenche o preço sugerido nos lançamentos.
export async function getProductAvgCosts(): Promise<Map<string, number>> {
  if (isDemoMode) return new Map()
  const { data, error } = await supabase.from('product_avg_costs').select('product_id, avg_cost')
  if (error) throw error
  return new Map(((data ?? []) as { product_id: string; avg_cost: number | null }[])
    .filter((r) => r.avg_cost != null)
    .map((r) => [r.product_id, Number(r.avg_cost)] as const))
}

export async function deleteProductionConsumption(id: string): Promise<void> {
  if (isDemoMode) {
    demoState.productionConsumption = demoState.productionConsumption.filter((c) => c.id !== id)
    return
  }
  // Estorno primeiro: se o consumo tinha baixado o estoque do evento, o
  // movimento vinculado é cancelado — o saldo volta antes do registro sumir.
  // Se o registro não sair (quem não lançou nem é Diretoria não exclui, e o
  // banco recusa calado, sem erro), a baixa volta a valer.
  const { data: row, error: lerErr } = await supabase.from('production_consumption')
    .select('stock_movement_id').eq('id', id).maybeSingle()
  if (lerErr) throw lerErr
  const movId = (row as { stock_movement_id: string | null } | null)?.stock_movement_id
  let estornou = false
  const excluirDeNovo = (e: unknown) =>
    new Error(`${motivoDaFalha(e)}. O que ele baixou pode já ter voltado pro estoque. Toque em Excluir de novo pra terminar`)
  if (movId) {
    const { data: canceladas, error: movErr } = await supabase.from('stock_movements')
      .update({ status: 'Cancelado' }).eq('id', movId).eq('status', 'Ativo').select('id')
    if (movErr) throw excluirDeNovo(movErr)
    estornou = !!canceladas?.length
  }
  const { data: excluidas, error } = await supabase.from('production_consumption').delete().eq('id', id).select('id')
  if (excluidas?.length) return
  const { data: ainda, error: aindaErr } = await supabase.from('production_consumption').select('id').eq('id', id).maybeSingle()
  // Já não existe: a resposta se perdeu ou outro aparelho excluiu antes.
  if (!aindaErr && !ainda) return
  // Sem saber se o registro saiu, a baixa não volta: voltaria sem consumo nenhum.
  if (aindaErr) throw excluirDeNovo(error ?? aindaErr)
  if (estornou) {
    const { error: voltaErr } = await supabase.from('stock_movements').update({ status: 'Ativo' }).eq('id', movId)
    if (voltaErr) throw excluirDeNovo(error ?? voltaErr)
  }
  throw error ?? new Error('só quem lançou ou a Diretoria pode excluir. Nada mudou no estoque')
}

export interface IdsDoConsumo { consumo: string; baixa: string }
export function novosIdsDoConsumo(): IdsDoConsumo {
  // randomUUID não existe em aparelho antigo nem fora do https.
  const novo = () => crypto.randomUUID?.() ?? '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) =>
    (Number(c) ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(c) / 4)))).toString(16))
  return { consumo: novo(), baixa: novo() }
}

export async function createProductionConsumption(
  input: NewProductionConsumptionInput,
  options: { deductFromEventStock: boolean; ids: IdsDoConsumo }
): Promise<ProductionConsumption> {
  if (isDemoMode) {
    const total_cost = input.quantity * input.unit_cost
    const record: ProductionConsumption = { ...input, id: uid('pc'), total_cost, created_at: new Date().toISOString() }
    demoState.productionConsumption.push(record)
    return record
  }

  // Baixa no estoque do evento (Consumo Interno no almoxarifado do evento,
  // criado sob demanda pela RPC). O movimento nasce ANTES pra ser vinculado.
  // Os ids vêm da tela e são os mesmos em toda tentativa: se a resposta se
  // perdeu com o registro já gravado, salvar de novo acerta aquele registro (já
  // com o número que está na tela) em vez de criar outro e cobrar duas vezes.
  const { consumo: id, baixa: baixaId } = options.ids
  const movementId = options.deductFromEventStock ? baixaId : null
  try {
    if (movementId) {
      const { data: locId, error: locErr } = await supabase.rpc('get_or_create_event_location', { p_event: input.event_id })
      if (locErr) throw locErr
      const { error: movErr } = await supabase.from('stock_movements').upsert({
        id: movementId,
        product_id: input.product_id,
        stock_location_id: locId,
        movement_type: 'Consumo Interno',
        quantity: input.quantity,
        unit_cost: input.unit_cost || null,
        status: 'Ativo',
        event_id: input.event_id,
        notes: 'Consumo da produção',
        created_by: input.created_by ?? null
      })
      if (movErr) throw movErr
    } else {
      // Desmarcou a baixa depois de uma tentativa que pode ter baixado.
      const { error: movErr } = await supabase.from('stock_movements').update({ status: 'Cancelado' }).eq('id', baixaId)
      if (movErr) throw movErr
    }
    const { data, error } = await supabase.from('production_consumption')
      .upsert({ ...input, id, stock_movement_id: movementId }).select().single()
    if (error) throw error
    return data as ProductionConsumption
  } catch (e) {
    // Antes de estornar a baixa, olha o que ficou no banco. Sem resposta nem
    // pra isso, não mexe em nada: salvar de novo acerta os dois.
    const { data, error: lerErr } = await supabase.from('production_consumption').select('*').eq('id', id).maybeSingle()
    if (lerErr) throw e
    const salvo = data as ProductionConsumption | null
    if (salvo && salvo.product_id === input.product_id && salvo.quantity === input.quantity && salvo.unit_cost === input.unit_cost
      && salvo.notes === input.notes && salvo.stock_movement_id === movementId) return salvo
    // Não gravou: a baixa sai. Se ficou o de uma tentativa anterior, ela volta
    // pro número dele.
    await supabase.from('stock_movements').update(salvo?.stock_movement_id
      ? { product_id: salvo.product_id, quantity: salvo.quantity, status: 'Ativo' }
      : { status: 'Cancelado' }).eq('id', baixaId)
    throw e
  }
}

// ---------- Transferências solicitadas pela produção ----------
export type NewTransferRequestInput = Omit<TransferRequest, 'id' | 'created_at' | 'status' | 'returned_quantity'>

// eventId omitido = todas as solicitações (usado na visão global da aba Estoque);
// informado = só as daquele evento (usado dentro do EventDetail).
export async function listTransferRequests(eventId?: string): Promise<TransferRequest[]> {
  if (isDemoMode) {
    const all = [...demoState.transferRequests].sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
    return eventId ? all.filter((t) => t.event_id === eventId) : all
  }
  let query = supabase.from('transfer_requests').select('*').order('created_at', { ascending: false })
  if (eventId) query = query.eq('event_id', eventId)
  const { data, error } = await query
  if (error) throw error
  return data as TransferRequest[]
}

export async function createTransferRequest(input: NewTransferRequestInput): Promise<TransferRequest> {
  if (isDemoMode) {
    const record: TransferRequest = { ...input, id: uid('tr'), status: 'Pendente', returned_quantity: null, created_at: new Date().toISOString() }
    demoState.transferRequests.push(record)
    return record
  }
  const { data, error } = await supabase.from('transfer_requests').insert({ ...input, status: 'Pendente' }).select().single()
  if (error) throw error
  return data as TransferRequest
}

export async function updateTransferRequestStatus(id: string, status: TransferRequestStatus): Promise<void> {
  if (isDemoMode) {
    const idx = demoState.transferRequests.findIndex((t) => t.id === id)
    if (idx >= 0) demoState.transferRequests[idx] = { ...demoState.transferRequests[idx], status }
    return
  }
  const { error } = await supabase.from('transfer_requests').update({ status }).eq('id', id)
  if (error) throw error
}

// Aprovar transferência gera a movimentação real de estoque.
//
// CORREÇÃO DE ERRO CRÍTICO: até aqui isto criava UMA linha só — a saída da
// origem. O to_location_id era gravado no pedido e nunca virava entrada em
// lugar nenhum, ou seja, o produto saía de A e não chegava em B: partida
// simples onde estoque exige partida dobrada, e a mercadoria evaporava. Não
// doía porque só existe um almoxarifado — no segundo, todo transporte viraria
// perda invisível.
//
// Agora há dois casos, e eles são diferentes de verdade:
//  - destino é OUTRO estoque  -> RPC transfer_stock: par 'Saída' (A) +
//    'Entrada' (B) na MESMA transação e já espelhado (mirror_of) — editar ou
//    cancelar a saída sincroniza a entrada. O insert em lote anterior era
//    atômico mas deixava as pernas soltas: mexer numa não mexia na outra.
//  - destino é o evento (sem to_location, ou igual à origem) -> 'Envio para
//    Evento' só na origem; o trigger do banco espelha a chegada no
//    almoxarifado do evento sozinho.
export async function approveTransferRequest(request: TransferRequest, approvedBy: string | null): Promise<void> {
  if (!request.from_location_id) {
    throw new Error('Esse pedido não tem estoque de origem definido — não dá pra gerar a movimentação.')
  }
  const tag = `Transferência aprovada (#${request.id.slice(0, 8)})`
  const entreEstoques = !!request.to_location_id && request.to_location_id !== request.from_location_id

  if (isDemoMode) {
    const idx = demoState.transferRequests.findIndex((t) => t.id === request.id)
    if (idx >= 0) demoState.transferRequests[idx] = { ...demoState.transferRequests[idx], status: 'Aprovado' }
    const out: StockMovement = {
      id: uid('sm'), product_id: request.product_id, stock_location_id: request.from_location_id,
      event_id: request.event_id, movement_type: entreEstoques ? 'Saída' : 'Envio para Evento',
      quantity: request.quantity, unit_cost: null, notes: tag, created_by: approvedBy,
      status: 'Ativo', created_at: new Date().toISOString()
    }
    demoState.stockMovements.push(out)
    if (entreEstoques) {
      demoState.stockMovements.push({
        ...out, id: uid('sm'), stock_location_id: request.to_location_id!,
        movement_type: 'Entrada', mirror_of: out.id
      })
    }
    return
  }

  // Reserva o pedido ANTES de mexer no saldo: só passa quem o encontra ainda
  // Pendente. Dois cliques (ou duas telas abertas) aprovavam o mesmo pedido
  // duas vezes e o produto saía em dobro.
  const { data: claimed, error: claimErr } = await supabase
    .from('transfer_requests').update({ status: 'Aprovado' })
    .eq('id', request.id).eq('status', 'Pendente').select('id')
  if (claimErr) throw claimErr
  if (!claimed || claimed.length === 0) {
    throw new Error('Este pedido já foi aprovado ou negado — atualize a tela.')
  }

  try {
    if (entreEstoques) {
      const { error } = await supabase.rpc('transfer_stock', {
        p_product: request.product_id, p_from: request.from_location_id,
        p_to: request.to_location_id, p_qty: request.quantity, p_notes: tag
      })
      if (error) throw error
    } else {
      const { error } = await supabase.from('stock_movements').insert({
        product_id: request.product_id, stock_location_id: request.from_location_id,
        event_id: request.event_id, movement_type: 'Envio para Evento' as MovementType,
        quantity: request.quantity, unit_cost: null, notes: tag, created_by: approvedBy, status: 'Ativo'
      })
      if (error) throw error
    }
  } catch (err) {
    // A movimentação não entrou: devolve o pedido pra Pendente pra poder
    // tentar de novo.
    await supabase.from('transfer_requests').update({ status: 'Pendente' }).eq('id', request.id).eq('status', 'Aprovado')
    throw err
  }
}

// Registra o quanto voltou pro estoque central depois do evento (sobra física)
// — gera uma movimentação 'Devolução do Evento' e marca o pedido com o total
// já devolvido, pra não deixar registrar duas vezes por engano.
export async function registerTransferReturn(request: TransferRequest, returnedQuantity: number, returnedBy: string | null): Promise<void> {
  if (!request.from_location_id) {
    throw new Error('Esse pedido não tem estoque de origem definido — não dá pra registrar a devolução.')
  }
  if (returnedQuantity <= 0) throw new Error('Informe uma quantidade de devolução maior que zero.')
  if (isDemoMode) {
    const idx = demoState.transferRequests.findIndex((t) => t.id === request.id)
    if (idx >= 0) demoState.transferRequests[idx] = { ...demoState.transferRequests[idx], returned_quantity: returnedQuantity }
    demoState.stockMovements.push({
      id: uid('sm'), product_id: request.product_id, stock_location_id: request.from_location_id,
      event_id: request.event_id, movement_type: 'Devolução do Evento', quantity: returnedQuantity, unit_cost: null,
      notes: `Sobra devolvida (#${request.id.slice(0, 8)})`, created_by: returnedBy,
      status: 'Ativo', created_at: new Date().toISOString()
    })
    return
  }
  const { error: moveErr } = await supabase.from('stock_movements').insert({
    product_id: request.product_id, stock_location_id: request.from_location_id, event_id: request.event_id,
    movement_type: 'Devolução do Evento', quantity: returnedQuantity,
    notes: `Sobra devolvida (#${request.id.slice(0, 8)})`, created_by: returnedBy, status: 'Ativo'
  })
  if (moveErr) throw moveErr
  const { error: returnErr } = await supabase.from('transfer_requests').update({ returned_quantity: returnedQuantity }).eq('id', request.id)
  if (returnErr) throw returnErr
}

// ---------- Transferência direta (sem pedido/aprovação) ----------
// Quem pode movimentar estoque move em 1 passo: a RPC grava Saída na origem e
// Entrada no destino na MESMA transação, já espelhadas (mirror_of). Os
// triggers que já cuidavam dos envios pra evento passam a valer pro par:
// editar/cancelar a saída sincroniza a entrada, e a entrada não se mexe
// sozinha. security invoker — a RLS continua decidindo quem movimenta.
export async function transferStock(input: {
  product_id: string
  from_location_id: string
  to_location_id: string
  quantity: number
  notes?: string | null
}): Promise<void> {
  if (isDemoMode) {
    const out: StockMovement = {
      id: uid('sm'), product_id: input.product_id, stock_location_id: input.from_location_id,
      event_id: null, movement_type: 'Saída', quantity: input.quantity, unit_cost: null,
      notes: `Transferência${input.notes ? ` · ${input.notes}` : ''}`, created_by: null,
      status: 'Ativo', created_at: new Date().toISOString()
    }
    demoState.stockMovements.push(out, {
      ...out, id: uid('sm'), stock_location_id: input.to_location_id,
      movement_type: 'Entrada', mirror_of: out.id
    })
    return
  }
  const { error } = await supabase.rpc('transfer_stock', {
    p_product: input.product_id, p_from: input.from_location_id,
    p_to: input.to_location_id, p_qty: input.quantity, p_notes: input.notes ?? null
  })
  if (error) throw error
}

// Virada de evento: TODA a sobra (saldo positivo) do almoxarifado do evento
// vai pro destino — outro almoxarifado ou a festa seguinte (toEventId cria o
// almoxarifado do evento destino se ainda não existir). Um par espelhado por
// produto, tudo na mesma transação: ou a virada inteira acontece, ou nada.
// Devolve o que moveu pra UI mostrar o resultado.
export async function transferEventLeftover(
  fromEventId: string,
  dest: { toLocationId?: string; toEventId?: string },
  notes?: string
): Promise<{ product_id: string; quantity: number }[]> {
  if (isDemoMode) return []
  const { data, error } = await supabase.rpc('transfer_event_leftover', {
    p_from_event: fromEventId,
    p_to_location: dest.toLocationId ?? null,
    p_to_event: dest.toEventId ?? null,
    p_notes: notes ?? null
  })
  if (error) throw error
  return (data ?? []) as { product_id: string; quantity: number }[]
}

// ---------- Repasses (ledger de lançamentos por evento) ----------
// Substitui, como fonte de verdade, o antigo campo único events.repasses
// (mantido só como histórico/rollback — ver migração de backfill). Cada
// pagamento de repasse à produtora agora é um lançamento próprio, com data e
// observação, em vez de um número só editável.
export type NewEventRepasseInput = Omit<EventRepasse, 'id' | 'created_at'>

// Editar/apagar produto do evento — total é coluna GERADA no banco, então o
// update manda só quantity/unit_price/notes e NUNCA o total.
export async function updateEventProduct(
  id: string, patch: Partial<Pick<EventProduct, 'quantity' | 'unit_price' | 'notes' | 'sale_price' | 'producer_percent' | 'sold_quantity'>>
): Promise<EventProduct> {
  if (isDemoMode) {
    const idx = demoState.eventProducts.findIndex((p) => p.id === id)
    if (idx < 0) throw new Error('Produto não encontrado.')
    const next = { ...demoState.eventProducts[idx], ...patch }
    next.total = next.quantity * next.unit_price
    demoState.eventProducts[idx] = next
    return next
  }
  const { data, error } = await supabase.from('event_products').update(patch).eq('id', id).select().single()
  if (error) throw error
  return data as EventProduct
}

export async function deleteEventProduct(id: string): Promise<void> {
  if (isDemoMode) {
    demoState.eventProducts = demoState.eventProducts.filter((p) => p.id !== id)
    return
  }
  const { error } = await supabase.from('event_products').delete().eq('id', id)
  if (error) throw error
}

// Corrigir um repasse lançado errado (valor, data ou observação).
export async function updateEventRepasse(
  id: string, patch: Partial<Pick<EventRepasse, 'amount' | 'paid_at' | 'notes' | 'receipt_data' | 'paid_in_cash'>>
): Promise<EventRepasse> {
  if (isDemoMode) {
    const idx = demoState.eventRepasses.findIndex((r) => r.id === id)
    if (idx < 0) throw new Error('Repasse não encontrado.')
    demoState.eventRepasses[idx] = { ...demoState.eventRepasses[idx], ...patch }
    return demoState.eventRepasses[idx]
  }
  const { data, error } = await supabase.from('event_repasses').update(patch).eq('id', id).select().single()
  if (error) throw error
  return data as EventRepasse
}

export async function listEventRepasses(eventId: string): Promise<EventRepasse[]> {
  if (isDemoMode) {
    return demoState.eventRepasses.filter((r) => r.event_id === eventId).sort((a, b) => (a.paid_at < b.paid_at ? 1 : -1))
  }
  const { data, error } = await supabase.from('event_repasses').select('*').eq('event_id', eventId).order('paid_at', { ascending: false })
  if (error) throw error
  return data as EventRepasse[]
}

// eventId omitido = todos os lançamentos, de todos os eventos (usado na
// visão global /financeiro/repasses); informado = só os daquele evento.
// MAGRA: sem o receipt_data (comprovante base64) — nenhum consumidor desta
// lista global usa a imagem; o dossiê pega os comprovantes pela função
// por-evento. Aceita string (1 evento, legado) ou lista (multi-seleção).
export async function listAllEventRepasses(eventId?: string | string[]): Promise<EventRepasse[]> {
  const ids = Array.isArray(eventId) ? eventId : eventId ? [eventId] : []
  if (isDemoMode) {
    const all = [...demoState.eventRepasses].sort((a, b) => (a.paid_at < b.paid_at ? 1 : -1))
    return ids.length > 0 ? all.filter((r) => ids.includes(r.event_id)) : all
  }
  let query = supabase.from('event_repasses')
    .select('id,event_id,amount,paid_at,notes,paid_in_cash,created_by,created_at')
    .order('paid_at', { ascending: false })
  if (ids.length > 0) query = query.in('event_id', ids)
  const { data, error } = await query
  if (error) throw error
  return data as EventRepasse[]
}

export async function createEventRepasse(input: NewEventRepasseInput): Promise<EventRepasse> {
  if (isDemoMode) {
    const record: EventRepasse = { ...input, id: uid('rep'), created_at: new Date().toISOString() }
    demoState.eventRepasses.push(record)
    return record
  }
  const { data, error } = await supabase.from('event_repasses').insert(input).select().single()
  if (error) throw error
  return data as EventRepasse
}

export async function deleteEventRepasse(id: string): Promise<void> {
  if (isDemoMode) {
    demoState.eventRepasses = demoState.eventRepasses.filter((r) => r.id !== id)
    return
  }
  const { error } = await supabase.from('event_repasses').delete().eq('id', id)
  if (error) throw error
}

// ---------- Fechamento financeiro do evento (visão diretoria) ----------
// Fechamento no MODELO DA CASA, decodificado do sistema antigo e batido ao
// centavo no evento CLIMINHA DE VERÃO (Lucro 2.147,09):
//   Lucro Beetz = Vendas × %Beetz − Impostos − Despesas − Custo do VENDIDO − Perdas
// Consumo da produção e créditos são conta do PRODUTOR (descontam/somam no
// saldo dele, nunca no lucro da casa). Perdas são a novidade: Perda/Quebra
// registradas no estoque do evento, valoradas — dinheiro que evaporou.
export async function getEventFinancialSummary(eventId: string): Promise<EventFinancialSummary> {
  const [expenses, eventProducts, consumption, event, repassesLancamentos, settlements, settings, wideMovs, avgCosts, salesImports, salesLines] = await Promise.all([
    listExpensesForEvent(eventId),
    listEventProducts(eventId),
    listProductionConsumption(eventId),
    getEventById(eventId),
    listEventRepasses(eventId),
    listCashierSettlementsForEvent(eventId),
    getAppSettings(),
    listEventStockMovementsWide(eventId).catch(() => [] as (StockMovement & { in_event_location: boolean })[]),
    listProductAvgCosts().catch(() => [] as ProductAvgCost[]),
    listEventSalesImports(eventId).catch(() => [] as EventSalesImport[]),
    listEventSalesLines(eventId).catch(() => [] as EventSalesLine[])
  ])

  // Regime de competência, não de caixa: compra de estoque NÃO é despesa do
  // fechamento (é dinheiro virando ativo). O gasto entra quando o produto é
  // vendido (custo do vendido) ou perdido (perdas). Sem este filtro, a
  // cerveja comprada no almoxarifado do evento descontava DUAS vezes do
  // lucro — uma como despesa da compra, outra como custo do vendido.
  // Identificação: despesa nascida de movimentação (stock_movement_id) ou
  // lançada na categoria 'Estoque'.
  const vivas = expenses.filter((e) => e.status !== 'Cancelado')
  const isCompraEstoque = (e: Expense) => !!e.stock_movement_id || e.category === 'Estoque'
  // Comissões % dos garçons são a TAXA DE SERVIÇO (os 10%), que já fica fora
  // das vendas (usamos o "Total faturado" do PDV, sem serviço). Descontar a
  // comissão das despesas ALÉM disso tiraria a mesma verba duas vezes — ela é
  // repasse do que o cliente pagou por fora, não custo da casa.
  const isComissaoServico = (e: Expense) => e.category === 'Comissão (serviço)'
  const despesas = vivas.filter((e) => !isCompraEstoque(e) && !isComissaoServico(e)).reduce((sum, e) => sum + e.total, 0)
  const comprasEstoque = vivas.filter(isCompraEstoque).reduce((sum, e) => sum + e.total, 0)
  const comissoesServico = vivas.filter(isComissaoServico).reduce((sum, e) => sum + e.total, 0)
  // Custo do VENDIDO — não do que entrou (a sobra volta pro estoque).
  const custoProdutos = eventProducts.reduce((sum, p) => sum + (p.sold_quantity ?? 0) * p.unit_price, 0)
  const consumoProducao = consumption.reduce((sum, c) => sum + c.total_cost, 0)

  // Vendas em três degraus de confiança:
  //   1. PDV (Σ "Total faturado" das linhas oficiais, SEM a taxa de serviço,
  //      TODAS as linhas — mapeadas ou não): é o que a máquina registrou.
  //   2. aba Produtos (Σ vendido × preço de cardápio) quando não há relatório.
  //   3. campo manual do fechamento como último recurso.
  const importsVendas = new Set(salesImports.filter((i) => !i.superseded_by && (i.kind ?? 'vendas') === 'vendas').map((i) => i.id))
  const vendasPdv = salesLines.filter((l) => importsVendas.has(l.import_id))
    .reduce((s, l) => s + (l.total_net ?? l.total_gross ?? 0), 0)
  const vendasProdutos = eventProducts.reduce((s, p) => s + (p.sold_quantity ?? 0) * (p.sale_price ?? 0), 0)
  const vendas = vendasPdv > 0 ? vendasPdv : vendasProdutos > 0 ? vendasProdutos : (event?.sales_amount ?? 0)
  const vendasFonte: 'pdv' | 'produtos' | 'campo' = vendasPdv > 0 ? 'pdv' : vendasProdutos > 0 ? 'produtos' : 'campo'

  // Perdas: Perda/Quebra no almoxarifado do evento, pelo custo do movimento
  // ou, sem ele, pelo custo médio do catálogo.
  const costOf = new Map(avgCosts.map((c) => [c.product_id, c.avg_cost]))
  const perdas = wideMovs
    .filter((m) => m.status === 'Ativo' && m.in_event_location && (m.movement_type === 'Perda' || m.movement_type === 'Quebra'))
    .reduce((s, m) => s + m.quantity * (m.unit_cost ?? costOf.get(m.product_id) ?? 0), 0)

  const percentual = event?.commission_percentage ?? 0
  const creditosOuBonificacoes = event?.credits_bonus ?? 0
  const repasses = repassesLancamentos.reduce((sum, r) => sum + r.amount, 0)

  // O que os caixas realmente arrecadaram (rejeitado fica de fora).
  const recebimentos = settlements.filter((c) => c.status !== 'Rejeitado').reduce((sum, c) => sum + c.total, 0)

  const aReceber = vendas * (percentual / 100)
  const receitaBeetz = aReceber
  // Imposto sobre a RECEITA da Beetz. Alíquota: a do evento, senão a padrão
  // de Configurações. (Decisões do dono, 18/07/26.)
  const taxaImposto = event?.tax_percentage ?? settings.default_tax_percentage ?? 0
  const impostos = receitaBeetz * (taxaImposto / 100)

  // Saldo da produtora no modelo do PDF: a parte dela das vendas + créditos
  // − consumo da produção − o que já foi repassado.
  const pctProdutor = Math.max(0, 100 - percentual)
  const saldoAPagarProdutora = vendas * (pctProdutor / 100) + creditosOuBonificacoes - consumoProducao - repasses

  const lucroOuPerda = receitaBeetz - impostos - despesas - custoProdutos - perdas

  return {
    despesas, comprasEstoque, comissoesServico, custoProdutos, consumoProducao, perdas, vendas, vendasFonte, percentual, aReceber,
    creditosOuBonificacoes, receitaBeetz, taxaImposto, impostos, recebimentos,
    repasses, saldoAPagarProdutora, lucroOuPerda
  }
}

// ---------- Portal do produtor: contas ----------
// A ficha do produtor deixou de ser a mesma coisa que a conta de login: agora
// tem id próprio e o login é o auth_user_id. Isso é o que permite a Diretoria
// cadastrar um produtor que nunca entrou no app.
export async function getProducerById(id: string): Promise<Producer | null> {
  if (isDemoMode) return demoState.producers.find((p) => p.id === id) ?? null
  const { data, error } = await supabase.from('producers').select('*').eq('id', id).maybeSingle()
  if (error) throw error
  return data as Producer | null
}

// Acha a ficha a partir da CONTA logada. Se a Diretoria já tinha cadastrado
// esse produtor pelo e-mail, claim_producer_profile liga os dois aqui — sem
// isso ele criaria uma ficha nova e a duplicação voltaria.
export async function getProducerForAuthUser(authUserId: string): Promise<Producer | null> {
  if (isDemoMode) {
    return demoState.producers.find((p) => p.auth_user_id === authUserId || p.id === authUserId) ?? null
  }
  const { data, error } = await supabase
    .from('producers').select('*').eq('auth_user_id', authUserId).maybeSingle()
  if (error) throw error
  if (data) return data as Producer

  const { data: claimedId, error: claimErr } = await supabase.rpc('claim_producer_profile')
  if (claimErr) throw claimErr
  if (!claimedId) return null
  return getProducerById(claimedId as string)
}

export async function upsertProducer(producer: Partial<Producer> & { id: string }): Promise<Producer> {
  if (isDemoMode) {
    const idx = demoState.producers.findIndex((p) => p.id === producer.id)
    if (idx >= 0) {
      demoState.producers[idx] = { ...demoState.producers[idx], ...producer }
      return demoState.producers[idx]
    }
    const blank: Producer = {
      id: producer.id, name: '', company_name: null, cpf_cnpj: null, phone: null,
      email: producer.email ?? '', status: 'Ativo', created_at: new Date().toISOString(), ...producer
    }
    demoState.producers.push(blank)
    return blank
  }
  const { data, error } = await supabase.from('producers').upsert(producer).select().single()
  if (error) throw error
  return data as Producer
}

// ---------- Cadastro de produtores (Diretoria) ----------
export type NewProducerInput = Pick<Producer, 'name' | 'email'> &
  Partial<Omit<Producer, 'id' | 'created_at' | 'auth_user_id'>>

export async function listProducers(): Promise<Producer[]> {
  if (isDemoMode) return [...demoState.producers].sort((a, b) => a.name.localeCompare(b.name))
  const { data, error } = await supabase.from('producers').select('*').order('name')
  if (error) throw error
  return data as Producer[]
}

export async function createProducer(input: NewProducerInput, createdBy: string | null): Promise<Producer> {
  if (isDemoMode) {
    const record: Producer = {
      id: uid('prod'), name: input.name, company_name: null, cpf_cnpj: null, phone: null,
      email: input.email, status: 'Ativo', created_at: new Date().toISOString(), ...input
    }
    demoState.producers.push(record)
    return record
  }
  const { data, error } = await supabase
    .from('producers').insert({ ...input, created_by: createdBy }).select().single()
  if (error) throw error
  return data as Producer
}

export async function updateProducer(id: string, patch: Partial<Producer>): Promise<Producer> {
  if (isDemoMode) {
    const idx = demoState.producers.findIndex((p) => p.id === id)
    if (idx < 0) throw new Error('Produtor não encontrado')
    demoState.producers[idx] = { ...demoState.producers[idx], ...patch }
    return demoState.producers[idx]
  }
  const { data, error } = await supabase.from('producers').update(patch).eq('id', id).select().single()
  if (error) throw error
  return data as Producer
}

export async function deleteProducer(id: string): Promise<void> {
  if (isDemoMode) {
    demoState.producers = demoState.producers.filter((p) => p.id !== id)
    return
  }
  const { error } = await supabase.from('producers').delete().eq('id', id)
  if (error) throw error
}

// Números do produtor: o que responde "conheço meu produtor". Tudo derivado
// dos eventos vinculados — por isso o vínculo importa mais que a ficha bonita.
export interface ProducerStats {
  eventCount: number
  totalRevenue: number
  totalExpenses: number
  totalRepasses: number
  avgRevenuePerEvent: number
  lastEventDate: string | null
}

export async function getProducerStats(producerId: string): Promise<{ stats: ProducerStats; events: EventItem[] }> {
  const events = (await listEvents()).filter((e) => e.producer_id === producerId)
  const eventIds = new Set(events.map((e) => e.id))

  const [expenses, repasses] = await Promise.all([listAllExpenses(), listAllEventRepasses()])
  const totalExpenses = expenses
    .filter((x) => eventIds.has(x.event_id) && x.status !== 'Cancelado')
    .reduce((s, x) => s + (Number(x.total) || 0), 0)
  const totalRepasses = repasses
    .filter((r) => eventIds.has(r.event_id))
    .reduce((s, r) => s + (Number(r.amount) || 0), 0)
  const totalRevenue = events.reduce((s, e) => s + (Number(e.sales_amount) || 0), 0)
  const sorted = [...events].sort((a, b) => (a.event_date < b.event_date ? 1 : -1))

  return {
    events: sorted,
    stats: {
      eventCount: events.length,
      totalRevenue,
      totalExpenses,
      totalRepasses,
      avgRevenuePerEvent: events.length ? totalRevenue / events.length : 0,
      lastEventDate: sorted[0]?.event_date ?? null
    }
  }
}

// ---------- Histórico de alterações do evento ----------
export async function listEventChangeLog(eventId: string): Promise<EventChangeLogEntry[]> {
  if (isDemoMode) return []
  const { data, error } = await supabase
    .from('event_change_log').select('*').eq('event_id', eventId)
    .order('changed_at', { ascending: false }).limit(50)
  if (error) throw error
  return data as EventChangeLogEntry[]
}

// ---------- Eventos vistos/criados pelo produtor ----------
export async function listEventsForProducer(producerId: string): Promise<EventItem[]> {
  if (isDemoMode) {
    return [...demoState.events].filter((e) => e.producer_id === producerId).sort((a, b) => (a.event_date < b.event_date ? 1 : -1))
  }
  const { data, error } = await supabase.from('events').select('*').eq('producer_id', producerId).order('event_date', { ascending: false })
  if (error) throw error
  return data as EventItem[]
}

// O produtor monta a proposta sozinho — cria o próprio evento (rascunho) vinculado à sua conta.
export async function createEventAsProducer(producerId: string, event: NewEventInput): Promise<EventItem> {
  // Proposta nasce Pendente — a Diretoria decide na fila (admin → Propostas).
  return createEvent({ ...event, producer_id: producerId, contract_status: 'Rascunho', proposal_status: 'Pendente' } as NewEventInput & { proposal_status: string })
}

// ---------- Configurações: modalidades de serviço ----------
export async function listServiceModalities(): Promise<ServiceModality[]> {
  if (isDemoMode) return [...demoState.serviceModalities].sort((a, b) => a.sort_order - b.sort_order)
  const { data, error } = await supabase.from('service_modalities').select('*').order('sort_order')
  if (error) throw error
  return data as ServiceModality[]
}

export type NewServiceModalityInput = Omit<ServiceModality, 'id' | 'created_at'>

export async function createServiceModality(input: NewServiceModalityInput): Promise<ServiceModality> {
  if (isDemoMode) {
    const modality: ServiceModality = { ...input, id: uid('svc'), created_at: new Date().toISOString() }
    demoState.serviceModalities.push(modality)
    return modality
  }
  const { data, error } = await supabase.from('service_modalities').insert(input).select().single()
  if (error) throw error
  return data as ServiceModality
}

export async function updateServiceModality(id: string, patch: Partial<NewServiceModalityInput>): Promise<ServiceModality> {
  if (isDemoMode) {
    const idx = demoState.serviceModalities.findIndex((m) => m.id === id)
    if (idx < 0) throw new Error('Modalidade não encontrada')
    demoState.serviceModalities[idx] = { ...demoState.serviceModalities[idx], ...patch }
    return demoState.serviceModalities[idx]
  }
  const { data, error } = await supabase.from('service_modalities').update(patch).eq('id', id).select().single()
  if (error) throw error
  return data as ServiceModality
}

export async function deleteServiceModality(id: string): Promise<void> {
  if (isDemoMode) {
    demoState.serviceModalities = demoState.serviceModalities.filter((m) => m.id !== id)
    return
  }
  const { error } = await supabase.from('service_modalities').delete().eq('id', id)
  if (error) throw error
}

// ---------- Modalidades contratadas por evento ----------
export type NewEventModalityInput = Omit<EventModality, 'id' | 'created_at' | 'total'>

export async function listEventModalities(eventId: string): Promise<EventModality[]> {
  if (isDemoMode) return demoState.eventModalities.filter((m) => m.event_id === eventId)
  const { data, error } = await supabase.from('event_modalities').select('*').eq('event_id', eventId).order('created_at')
  if (error) throw error
  return data as EventModality[]
}

export async function createEventModality(input: NewEventModalityInput): Promise<EventModality> {
  if (isDemoMode) {
    const total = input.quantity * input.unit_price
    const record: EventModality = { ...input, id: uid('em'), total, created_at: new Date().toISOString() }
    demoState.eventModalities.push(record)
    return record
  }
  const { data, error } = await supabase.from('event_modalities').insert(input).select().single()
  if (error) throw error
  return data as EventModality
}

export async function deleteEventModality(id: string): Promise<void> {
  if (isDemoMode) {
    demoState.eventModalities = demoState.eventModalities.filter((m) => m.id !== id)
    return
  }
  const { error } = await supabase.from('event_modalities').delete().eq('id', id)
  if (error) throw error
}

// ---------- Equipe necessária por evento (definida na proposta) ----------
export type NewEventStaffingInput = Omit<EventStaffingRequirement, 'id' | 'created_at'>

export async function listEventStaffingRequirements(eventId: string): Promise<EventStaffingRequirement[]> {
  if (isDemoMode) return demoState.eventStaffingRequirements.filter((s) => s.event_id === eventId)
  const { data, error } = await supabase.from('event_staffing_requirements').select('*').eq('event_id', eventId).order('created_at')
  if (error) throw error
  return data as EventStaffingRequirement[]
}

export async function createEventStaffingRequirement(input: NewEventStaffingInput): Promise<EventStaffingRequirement> {
  if (isDemoMode) {
    const record: EventStaffingRequirement = { ...input, id: uid('esr'), created_at: new Date().toISOString() }
    demoState.eventStaffingRequirements.push(record)
    return record
  }
  const { data, error } = await supabase.from('event_staffing_requirements').insert(input).select().single()
  if (error) throw error
  return data as EventStaffingRequirement
}

export async function updateEventStaffingRequirement(
  id: string, patch: Partial<Pick<EventStaffingRequirement, 'role_label' | 'quantity' | 'unit_cost' | 'notes'>>
): Promise<EventStaffingRequirement> {
  if (isDemoMode) {
    const idx = demoState.eventStaffingRequirements.findIndex((s) => s.id === id)
    if (idx < 0) throw new Error('Vaga não encontrada')
    demoState.eventStaffingRequirements[idx] = { ...demoState.eventStaffingRequirements[idx], ...patch }
    return demoState.eventStaffingRequirements[idx]
  }
  const { data, error } = await supabase
    .from('event_staffing_requirements').update(patch).eq('id', id).select().single()
  if (error) throw error
  return data as EventStaffingRequirement
}

// Apagar a vaga leva junto as candidaturas dela (o banco tem
// on delete cascade em event_staffing_applications.requirement_id) — quem já
// estava confirmado continua como membro do evento, porque isso é outra tabela.
export async function deleteEventStaffingRequirement(id: string): Promise<void> {
  if (isDemoMode) {
    demoState.eventStaffingRequirements = demoState.eventStaffingRequirements.filter((s) => s.id !== id)
    demoState.staffingApplications = demoState.staffingApplications.filter((a) => a.requirement_id !== id)
    return
  }
  const { error } = await supabase.from('event_staffing_requirements').delete().eq('id', id)
  if (error) throw error
}

// ---------- Funções & valores de escala (catálogo) ----------

export type NewStaffingRoleInput = Pick<StaffingRole, 'name' | 'department_id' | 'default_value' | 'pay_type' | 'default_percent'>

export async function listStaffingRoles(): Promise<StaffingRole[]> {
  if (isDemoMode) return []
  const { data, error } = await supabase.from('staffing_roles').select('*').order('name')
  if (error) throw error
  return data as StaffingRole[]
}

export async function createStaffingRole(input: NewStaffingRoleInput): Promise<StaffingRole> {
  const { data, error } = await supabase.from('staffing_roles').insert(input).select().single()
  if (error) throw error
  return data as StaffingRole
}

export async function updateStaffingRole(
  id: string, patch: Partial<Pick<StaffingRole, 'name' | 'department_id' | 'default_value' | 'pay_type' | 'default_percent' | 'active'>>
): Promise<StaffingRole> {
  const { data, error } = await supabase.from('staffing_roles').update(patch).eq('id', id).select().single()
  if (error) throw error
  return data as StaffingRole
}

// Função com vaga apontando pra ela não some do histórico: o FK é on delete
// set null, então a vaga vira "avulsa" mas mantém rótulo e valor copiados.
export async function deleteStaffingRole(id: string): Promise<void> {
  const { error } = await supabase.from('staffing_roles').delete().eq('id', id)
  if (error) throw error
}

// Valor combinado com UMA pessoa da escala (null volta a herdar o da vaga).
export async function updateStaffingApplicationValue(id: string, agreedValue: number | null): Promise<void> {
  const { error } = await supabase.from('event_staffing_applications').update({ agreed_value: agreedValue }).eq('id', id)
  if (error) throw error
}

// Percentual combinado com UMA pessoa (funções comissionadas; null herda o
// padrão da função — os 8 viram 9 ou 10 aqui, caso a caso).
export async function updateStaffingApplicationPercent(id: string, agreedPercent: number | null): Promise<void> {
  const { error } = await supabase.from('event_staffing_applications').update({ agreed_percent: agreedPercent }).eq('id', id)
  if (error) throw error
}

// ---------- Check-in por QR na entrada do evento ----------
// O gerente/técnico escaneia o QR do colaborador confirmado: ENTRADA registra
// quem validou, quando e qual equipamento (maquininha) a pessoa recebeu;
// SAÍDA registra o horário e dá baixa na devolução do equipamento.
export async function staffCheckIn(appId: string, checkedBy: string | null, equipmentCode: string | null): Promise<void> {
  if (isDemoMode) return
  const { error } = await supabase.from('event_staffing_applications').update({
    checkin_at: new Date().toISOString(),
    checkin_by: checkedBy,
    equipment_code: equipmentCode?.trim() || null
  }).eq('id', appId)
  if (error) throw error
}

export async function staffCheckOut(appId: string, checkedBy: string | null, hadEquipment: boolean): Promise<void> {
  if (isDemoMode) return
  const patch: Record<string, unknown> = {
    checkout_at: new Date().toISOString(),
    checkout_by: checkedBy
  }
  if (hadEquipment) patch.equipment_returned_at = new Date().toISOString()
  const { error } = await supabase.from('event_staffing_applications').update(patch).eq('id', appId)
  if (error) throw error
}

// PLANO de pagamentos da escala: a mesma conta do botão "Gerar pagamentos",
// item a item, SEM gravar nada — alimenta o painel "Detalhes" e é a única
// fonte do que o botão insere (prévia e execução nunca divergem).
export interface ScalePaymentPlanItem {
  appId: string
  profileId: string
  nome: string
  funcao: string
  tipo: 'fixo' | 'comissao'
  // Ex.: " (10% de R$ 1.000,00 — vendas sem a taxa)"
  detalhe: string
  // O que o botão vai criar: parte já acertada em DINHEIRO na noite
  // (vira despesa Paga) e parte Pendente (a pagar depois).
  dinheiro: number
  pendente: number
  jaTemDinheiro: boolean
  jaTemPendente: boolean
  pulo: null | 'ja-lancado' | 'sem-valor' | 'sem-acerto'
}

export async function previewScalePayments(eventId: string): Promise<ScalePaymentPlanItem[]> {
  if (isDemoMode) return []
  const [appsRes, reqsRes] = await Promise.all([
    supabase.from('event_staffing_applications').select('*').eq('event_id', eventId).eq('status', 'Confirmado'),
    supabase.from('event_staffing_requirements').select('*').eq('event_id', eventId)
  ])
  if (appsRes.error) throw appsRes.error
  if (reqsRes.error) throw reqsRes.error
  const apps = (appsRes.data ?? []) as EventStaffingApplication[]
  const reqs = (reqsRes.data ?? []) as EventStaffingRequirement[]
  if (apps.length === 0) return []

  const roleIds = reqs.map((r) => r.role_id).filter((x): x is string => !!x)
  const [rolesRes, existingRes, profilesRes, settlementsRes] = await Promise.all([
    roleIds.length > 0
      ? supabase.from('staffing_roles').select('*').in('id', roleIds)
      : Promise.resolve({ data: [], error: null } as { data: StaffingRole[]; error: null }),
    supabase.from('expenses').select('staffing_application_id, payment_method').in('staffing_application_id', apps.map((a) => a.id)),
    supabase.from('profiles').select('id, first_name, last_name').in('id', apps.map((a) => a.profile_id)),
    // Base das funções comissionadas: os recebimentos que a própria pessoa
    // registrou neste evento (rejeitado não conta). id + dinheiro vêm junto
    // pro cruzamento com o controle interno (comissão retida em espécie).
    supabase.from('cashier_settlements').select('id, profile_id, total, cash_amount, status').eq('event_id', eventId)
  ])
  if (rolesRes.error) throw rolesRes.error
  if (existingRes.error) throw existingRes.error
  if (profilesRes.error) throw profilesRes.error
  if (settlementsRes.error) throw settlementsRes.error

  type StRow = { id: string; profile_id: string | null; total: number; cash_amount: number; status: string }
  const stRows = (settlementsRes.data ?? []) as StRow[]
  const salesByProfile = new Map<string, number>()
  for (const st of stRows) {
    if (!st.profile_id || st.status === 'Rejeitado') continue
    salesByProfile.set(st.profile_id, (salesByProfile.get(st.profile_id) ?? 0) + (st.total ?? 0))
  }

  // ACERTO INTERNO: o modelo da casa é "a comissão cobre o Devendo" — a
  // pessoa entrega o caixa e, se ficou faltando X ('Devendo', pending
  // amount), esse X é DESCONTADO da comissão na hora de pagar (o próprio
  // modal mostra: "pague R$ 407,65 em vez de R$ 417,65"). Somamos o que
  // falta acertar por pessoa: essa parte vira despesa Paga em Dinheiro
  // (reposição do caixa) e NÃO pode ser paga de novo via Pix.
  // 'Acertado' (entregou tudo) e 'Em aberto' = comissão cheia, como sempre.
  const devendoByProfile = new Map<string, number>()
  if (stRows.length > 0) {
    const { data: internos, error: intErr } = await supabase
      .from('cashier_settlement_internal')
      .select('settlement_id, status, pending_amount')
      .in('settlement_id', stRows.map((s) => s.id))
    if (intErr) throw intErr
    const pendentePorSettlement = new Map(((internos ?? []) as { settlement_id: string; status: string; pending_amount: number | null }[])
      .filter((i) => i.status === 'Devendo' && (i.pending_amount ?? 0) > 0)
      .map((i) => [i.settlement_id, i.pending_amount ?? 0]))
    for (const st of stRows) {
      if (!st.profile_id || st.status === 'Rejeitado') continue
      const p = pendentePorSettlement.get(st.id) ?? 0
      if (p > 0) devendoByProfile.set(st.profile_id, (devendoByProfile.get(st.profile_id) ?? 0) + p)
    }
  }

  const roleById = new Map(((rolesRes.data ?? []) as StaffingRole[]).map((r) => [r.id, r]))
  const reqById = new Map(reqs.map((r) => [r.id, r]))
  // Existentes SEPARADOS por tipo: a de Dinheiro (acerto interno) e a normal
  // (a pagar) convivem na mesma candidatura sem se atropelar.
  const existRows = (existingRes.data ?? []) as { staffing_application_id: string | null; payment_method: string | null }[]
  const paidCashIds = new Set(existRows.filter((e) => e.payment_method === 'Dinheiro')
    .map((e) => e.staffing_application_id).filter((x): x is string => !!x))
  const paidRegularIds = new Set(existRows.filter((e) => e.payment_method !== 'Dinheiro')
    .map((e) => e.staffing_application_id).filter((x): x is string => !!x))
  const personById = new Map(((profilesRes.data ?? []) as { id: string; first_name: string; last_name: string }[])
    .map((pr) => [pr.id, `${pr.first_name} ${pr.last_name}`.trim()]))

  const plano: ScalePaymentPlanItem[] = []
  for (const app of apps) {
    const req = reqById.get(app.requirement_id)
    const role = req?.role_id ? roleById.get(req.role_id) : undefined
    const nome = personById.get(app.profile_id) ?? 'colaborador(a)'
    const funcao = req?.role_label ?? 'Função'
    const jaTemDinheiro = paidCashIds.has(app.id)
    const jaTemPendente = paidRegularIds.has(app.id)
    const item: ScalePaymentPlanItem = {
      appId: app.id, profileId: app.profile_id, nome, funcao,
      tipo: role?.pay_type === 'percent' ? 'comissao' : 'fixo',
      detalhe: '', dinheiro: 0, pendente: 0, jaTemDinheiro, jaTemPendente, pulo: null
    }

    if (role?.pay_type === 'percent') {
      // Comissão: % combinado (pessoa → função) sobre o que a pessoa
      // registrou em Recebimentos neste evento. Sem acerto lançado, não há
      // base — o plano marca o porquê e o botão pula.
      if (jaTemDinheiro && jaTemPendente) { item.pulo = 'ja-lancado'; plano.push(item); continue }
      const pct = app.agreed_percent ?? role.default_percent ?? 0
      const sales = salesByProfile.get(app.profile_id) ?? 0
      if (!(pct > 0)) { item.pulo = 'sem-valor'; plano.push(item); continue }
      if (!(sales > 0)) { item.pulo = 'sem-acerto'; plano.push(item); continue }
      // "% das suas vendas" = sobre a base SEM a taxa de serviço embutida
      // (arrecadado ÷ 1,1). Decisão da Diretoria em 23/07 — assim o 10%
      // padrão equivale exatamente ao ÷ 11 da comissão de garçom.
      const base = Math.round((sales / 1.1) * 100) / 100
      const comissao = Math.round(base * pct) / 100
      item.detalhe = ` (${pct}% de ${base.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} — vendas sem a taxa)`
      // Parte que a comissão COBRE do Devendo (reposição do caixa): limitada
      // pela própria comissão. Se o devendo excede a comissão, o excedente
      // segue no fluxo "a receber" do controle interno — não é assunto daqui.
      item.dinheiro = Math.round(Math.min(comissao, devendoByProfile.get(app.profile_id) ?? 0) * 100) / 100
      item.pendente = Math.round((comissao - item.dinheiro) * 100) / 100
      plano.push(item)
      continue
    }

    // Valor fixo de escala: custo da casa de verdade, fluxo original.
    if (jaTemPendente || jaTemDinheiro) { item.pulo = 'ja-lancado'; plano.push(item); continue }
    const value = app.agreed_value ?? req?.unit_cost ?? role?.default_value ?? 0
    if (!(value > 0)) { item.pulo = 'sem-valor'; plano.push(item); continue }
    item.pendente = value
    plano.push(item)
  }
  return plano
}

// Botão "gerar pagamentos": consome o MESMO plano da prévia. Comissão já
// acertada em DINHEIRO no caixa (controle interno 'Acertado'/'Devendo')
// vira despesa separada Paga em Dinheiro; o restante vira Pendente.
// Índices únicos parciais no banco seguram clique duplo em cada tipo.
// onlyAppId: gera o pagamento de UMA pessoa só (idempotente: o índice único
// por candidatura segura repetição). O pagamento da escala é SEMPRE pós-evento
// — o check-in por QR não usa isso; fica disponível pra acertos individuais.
export async function generateScalePayments(eventId: string, createdBy: string | null, onlyAppId?: string): Promise<{
  created: number; createdCash: number; skippedExisting: number; skippedNoValue: number; skippedNoSales: number
}> {
  if (isDemoMode) return { created: 0, createdCash: 0, skippedExisting: 0, skippedNoValue: 0, skippedNoSales: 0 }
  const planoCompleto = await previewScalePayments(eventId)
  const plano = onlyAppId ? planoCompleto.filter((i) => i.appId === onlyAppId) : planoCompleto
  let created = 0
  let createdCash = 0
  let skippedExisting = 0
  let skippedNoValue = 0
  let skippedNoSales = 0
  const toInsert: NewExpenseInput[] = []
  const baseDespesa = (item: ScalePaymentPlanItem) => ({
    event_id: eventId,
    quantity: 1,
    dex_fee: 0,
    receipt_data: null, signature_data: null, repasse_data: null,
    created_by: createdBy,
    team_member_id: item.profileId,
    pending_team_member_id: null,
    supplier_id: null,
    stock_movement_id: null,
    staffing_application_id: item.appId
  })
  for (const item of plano) {
    if (item.pulo === 'ja-lancado') { skippedExisting++; continue }
    if (item.pulo === 'sem-valor') { skippedNoValue++; continue }
    if (item.pulo === 'sem-acerto') { skippedNoSales++; continue }
    if (item.dinheiro > 0.009 && !item.jaTemDinheiro) {
      toInsert.push({
        ...baseDespesa(item),
        status: 'Pago',
        category: 'Comissão (serviço)',
        payment_method: 'Dinheiro',
        description: `Escala — ${item.funcao}: ${item.nome} — comissão compensada com o caixa: repõe o que faltava entregar (controle interno)${item.detalhe}`,
        unit_value: item.dinheiro
      })
      createdCash++
    }
    if (item.pendente > 0.009 && !item.jaTemPendente) {
      toInsert.push({
        ...baseDespesa(item),
        status: 'Pendente',
        // Comissão % é a TAXA DE SERVIÇO (os 10% que o cliente paga por
        // fora): categoria própria pra ficar FORA do lucro no fechamento.
        // Valor fixo de escala é custo da casa e segue como 'Equipe'.
        category: item.tipo === 'comissao' ? 'Comissão (serviço)' : 'Equipe',
        payment_method: null,
        description: item.tipo === 'comissao'
          ? `Escala — ${item.funcao}: ${item.nome}${item.dinheiro > 0.009 ? ` — restante da comissão (${item.dinheiro.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} compensados com o caixa)` : ''}${item.detalhe}`
          : `Escala — ${item.funcao}: ${item.nome}`,
        unit_value: item.pendente
      })
      created++
    }
  }
  if (toInsert.length > 0) {
    const { error } = await supabase.from('expenses').insert(toInsert)
    if (error) throw error
  }
  return { created, createdCash, skippedExisting, skippedNoValue, skippedNoSales }
}

// ---------- Contrato via ZapSign ----------
// Em modo demo simulamos a criação do documento (não existe ZapSign de verdade
// pra chamar); em produção isso invoca a Edge Function que fala com a API real.
// v23 da function: doc_token pode vir null quando o ZapSign falha — o e-mail
// com o resumo da proposta sai mesmo assim e o erro fica em zapsign_error.
export async function requestContractSignature(eventId: string): Promise<{ sign_url: string | null; doc_token: string | null; email_sent?: boolean; zapsign_error?: string | null }> {
  if (isDemoMode) {
    const idx = demoState.events.findIndex((e) => e.id === eventId)
    if (idx < 0) throw new Error('Evento não encontrado')
    const doc_token = uid('zap')
    const sign_url = `https://app.zapsign.com.br/verificar/${doc_token}`
    demoState.events[idx] = {
      ...demoState.events[idx], contract_status: 'Aguardando assinatura',
      zapsign_doc_token: doc_token, zapsign_sign_url: sign_url
    }
    return { sign_url, doc_token }
  }
  const { data, error } = await supabase.functions.invoke('zapsign-create-contract', { body: { event_id: eventId } })
  if (error) throw error
  if (data?.error) throw new Error(data.error)
  return data
}

// Atalho manual pra Diretoria confirmar a assinatura sem depender do webhook
// (útil em demo e como plano B enquanto o webhook do ZapSign não está configurado).
export async function markContractSigned(eventId: string): Promise<void> {
  const patch = { contract_status: 'Assinado' as const, contract_signed_at: new Date().toISOString() }
  if (isDemoMode) {
    const idx = demoState.events.findIndex((e) => e.id === eventId)
    if (idx >= 0) demoState.events[idx] = { ...demoState.events[idx], ...patch }
    return
  }
  const { error } = await supabase.from('events').update(patch).eq('id', eventId)
  if (error) throw error
}

// ---------- Disparador de e-mails (SMTP via Edge Function send-email) ----------
export interface SendEmailBatchResult {
  sent: number
  failed: number
  results: { to: string; status: 'sent' | 'failed'; error?: string }[]
}

// A própria Edge Function limita a 40 destinatários por chamada (ver
// MAX_RECIPIENTS_PER_CALL lá) — esse valor espelha isso pro loop de lotes.
const EMAIL_BATCH_SIZE = 40

async function sendEmailBatch(recipients: string[], subject: string, html: string, kind: EmailKind): Promise<SendEmailBatchResult> {
  if (isDemoMode) {
    return { sent: recipients.length, failed: 0, results: recipients.map((to) => ({ to, status: 'sent' as const })) }
  }
  const { data, error } = await supabase.functions.invoke('send-email', {
    body: { recipients, subject, html, kind }
  })
  if (error) throw new Error(await extractFunctionErrorMessage(error))
  if (data?.error) throw new Error(data.error)
  return data
}

// Envia pra um único destinatário (avisos automáticos do sistema).
export async function sendEmail(to: string, subject: string, html: string): Promise<void> {
  const res = await sendEmailBatch([to], subject, html, 'transactional')
  if (res.failed > 0) throw new Error(res.results[0]?.error ?? 'Falha ao enviar e-mail.')
}

// Parabéns pro aniversariante. Repare que não passamos e-mail nenhum daqui:
// mandamos só QUEM é a pessoa, e a edge function resolve o endereço no
// servidor. Isso existe porque o e-mail do pré-cadastro é privado de propósito
// (o diretório omite esse campo) — então a tela não precisa, e não deve, ter
// acesso a ele só pra mandar parabéns.
export type BirthdayEmailTarget =
  | { kind: 'profile'; id: string }
  | { kind: 'pending'; id: string }

export async function sendBirthdayEmail(
  target: BirthdayEmailTarget, subject: string, message: string
): Promise<void> {
  if (isDemoMode) return
  const { data, error } = await supabase.functions.invoke('send-birthday-email', {
    body: {
      ...(target.kind === 'profile' ? { profile_id: target.id } : { pending_id: target.id }),
      subject,
      message
    }
  })
  if (error) throw new Error(await extractFunctionErrorMessage(error))
  if (data?.error) throw new Error(data.error)
}

// Envia em massa, em lotes de EMAIL_BATCH_SIZE, chamando onProgress a cada
// lote concluído — mesmo padrão de "roda até acabar, mostrando progresso" já
// usado pra importação de fotos do pré-cadastro em Settings.tsx.
export async function sendCampaignEmail(
  recipients: string[],
  subject: string,
  html: string,
  onProgress?: (sent: number, failed: number, remaining: number) => void
): Promise<SendEmailBatchResult> {
  let totalSent = 0
  let totalFailed = 0
  const allResults: SendEmailBatchResult['results'] = []
  for (let i = 0; i < recipients.length; i += EMAIL_BATCH_SIZE) {
    const batch = recipients.slice(i, i + EMAIL_BATCH_SIZE)
    const res = await sendEmailBatch(batch, subject, html, 'campaign')
    totalSent += res.sent
    totalFailed += res.failed
    allResults.push(...res.results)
    const remaining = Math.max(0, recipients.length - (i + batch.length))
    onProgress?.(totalSent, totalFailed, remaining)
  }
  return { sent: totalSent, failed: totalFailed, results: allResults }
}

// Lista de e-mails do time (perfis já cadastrados na Colmeia) — usada como
// "toda a equipe" no disparador. Só e-mails preenchidos, sem duplicar.
export async function listTeamEmails(): Promise<string[]> {
  if (isDemoMode) return Array.from(new Set(demoState.profiles.map((p) => p.email).filter(Boolean)))
  const { data, error } = await supabase.from('profiles').select('email').not('email', 'is', null)
  if (error) throw error
  return Array.from(new Set((data as { email: string }[]).map((p) => p.email).filter(Boolean)))
}

export async function listEmailLog(limit = 30): Promise<EmailLogEntry[]> {
  if (isDemoMode) return []
  const { data, error } = await supabase
    .from('email_log')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) throw error
  return data as EmailLogEntry[]
}

// ---------- Redirecionadores do site beetz.bar ----------
// CRUD simples numa tabela lida em tempo real pela Netlify Edge Function do
// site estático (ver netlify/edge-functions/redirects.ts no projeto Beetz
// Bar Site) — qualquer mudança aqui já vale no próximo acesso ao site, sem
// precisar reimplantar nada.
export type NewLinkRedirectInput = Pick<LinkRedirect, 'path' | 'destination_url' | 'notes'> & { created_by: string | null }

function normalizeRedirectPath(path: string): string {
  const trimmed = path.trim()
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`
}

export async function listLinkRedirects(): Promise<LinkRedirect[]> {
  if (isDemoMode) return [...demoState.linkRedirects].sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
  const { data, error } = await supabase.from('link_redirects').select('*').order('created_at', { ascending: false })
  if (error) throw error
  return data as LinkRedirect[]
}

export async function createLinkRedirect(input: NewLinkRedirectInput): Promise<LinkRedirect> {
  const path = normalizeRedirectPath(input.path)
  if (isDemoMode) {
    const record: LinkRedirect = {
      id: uid('lr'), path, destination_url: input.destination_url, notes: input.notes,
      is_active: true, created_by: input.created_by, created_at: new Date().toISOString()
    }
    demoState.linkRedirects.push(record)
    return record
  }
  const { data, error } = await supabase
    .from('link_redirects')
    .insert({ path, destination_url: input.destination_url, notes: input.notes, created_by: input.created_by })
    .select().single()
  if (error) throw error
  return data as LinkRedirect
}

export async function updateLinkRedirect(
  id: string, patch: Partial<Pick<LinkRedirect, 'path' | 'destination_url' | 'notes' | 'is_active'>>
): Promise<LinkRedirect> {
  const normalizedPatch = patch.path ? { ...patch, path: normalizeRedirectPath(patch.path) } : patch
  if (isDemoMode) {
    const idx = demoState.linkRedirects.findIndex((r) => r.id === id)
    if (idx < 0) throw new Error('Redirecionador não encontrado')
    demoState.linkRedirects[idx] = { ...demoState.linkRedirects[idx], ...normalizedPatch }
    return demoState.linkRedirects[idx]
  }
  const { data, error } = await supabase.from('link_redirects').update(normalizedPatch).eq('id', id).select().single()
  if (error) throw error
  return data as LinkRedirect
}

export async function deleteLinkRedirect(id: string): Promise<void> {
  if (isDemoMode) {
    demoState.linkRedirects = demoState.linkRedirects.filter((r) => r.id !== id)
    return
  }
  const { error } = await supabase.from('link_redirects').delete().eq('id', id)
  if (error) throw error
}

// ---------- Subdomínios (registros DNS via Cloudflare) ----------
// Cria/apaga o registro de verdade no Cloudflare através da edge function
// manage-subdomain (que segura o token e o zone id como secrets — nunca
// tocamos nisso aqui no front). O front só manda a intenção e recebe de
// volta o resultado (sucesso com o id do registro, ou erro).
export interface CreateSubdomainInput {
  subdomain: string
  target_type: DnsRecordType
  target_value: string
  proxied: boolean
}

export async function listDnsSubdomains(): Promise<DnsSubdomain[]> {
  if (isDemoMode) return [...demoState.dnsSubdomains].sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
  const { data, error } = await supabase.from('dns_subdomains').select('*').order('created_at', { ascending: false })
  if (error) throw error
  return data as DnsSubdomain[]
}

export async function createDnsSubdomain(input: CreateSubdomainInput): Promise<DnsSubdomain> {
  if (isDemoMode) {
    const record: DnsSubdomain = {
      id: uid('dns'), ...input, status: 'Ativo', cloudflare_record_id: 'demo-record', error_message: null,
      created_by: null, created_at: new Date().toISOString()
    }
    demoState.dnsSubdomains.push(record)
    return record
  }
  const { data, error } = await supabase.functions.invoke('manage-subdomain', {
    body: { action: 'create', ...input }
  })
  if (error) throw new Error(await extractFunctionErrorMessage(error))
  if (data?.error) throw new Error(data.error)
  return data as DnsSubdomain
}

export async function deleteDnsSubdomain(record: DnsSubdomain): Promise<void> {
  if (isDemoMode) {
    demoState.dnsSubdomains = demoState.dnsSubdomains.filter((r) => r.id !== record.id)
    return
  }
  const { data, error } = await supabase.functions.invoke('manage-subdomain', {
    body: { action: 'delete', id: record.id, cloudflare_record_id: record.cloudflare_record_id }
  })
  if (error) throw new Error(await extractFunctionErrorMessage(error))
  if (data?.error) throw new Error(data.error)
}

// Publica (ou atualiza) o Cloudflare Worker que faz os redirecionamentos
// valerem de verdade no beetz.bar (que hoje é WordPress — por isso o
// redirecionamento precisa acontecer na borda do Cloudflare, não no site).
// Só precisa ser clicado uma vez (ou de novo se o mecanismo mudar); depois
// disso as regras da tabela link_redirects já valem na hora.
export interface DeployRedirectWorkerResult {
  success: boolean
  host?: string
  pattern?: string
  script?: string
  route_action?: 'created' | 'updated'
  // O que precisou ser feito no DNS do links.beetz.bar: criado, proxy ligado,
  // ou já estava ok. Útil pra tela dizer o que aconteceu de verdade.
  dns_action?: string
  removed_old_route?: boolean
}

export async function deployRedirectWorker(): Promise<DeployRedirectWorkerResult> {
  if (isDemoMode) {
    return {
      success: true, host: 'links.beetz.bar', pattern: 'links.beetz.bar/*',
      script: 'beetz-bar-redirects', route_action: 'created', dns_action: 'criado'
    }
  }
  const { data, error } = await supabase.functions.invoke('deploy-redirect-worker', { body: {} })
  if (error) throw new Error(await extractFunctionErrorMessage(error))
  if (data?.error) throw new Error(data.error)
  return data as DeployRedirectWorkerResult
}

// ---------- Escala (candidaturas às vagas dos eventos) ----------
// Fluxo: a Diretoria cadastra a vaga no evento ("10 garçons"), a turma se
// candidata aqui, o líder confirma. Ao confirmar, um trigger no banco cria o
// event_member correspondente — não precisamos fazer isso no front.

export async function listEventStaffingApplications(eventId: string): Promise<EventStaffingApplication[]> {
  if (isDemoMode) return demoState.staffingApplications.filter((a) => a.event_id === eventId)
  const { data, error } = await supabase
    .from('event_staffing_applications').select('*').eq('event_id', eventId).order('created_at')
  if (error) throw error
  return data as EventStaffingApplication[]
}

export async function listMyStaffingApplications(profileId: string): Promise<EventStaffingApplication[]> {
  if (isDemoMode) return demoState.staffingApplications.filter((a) => a.profile_id === profileId)
  const { data, error } = await supabase
    .from('event_staffing_applications').select('*').eq('profile_id', profileId).order('created_at', { ascending: false })
  if (error) throw error
  return data as EventStaffingApplication[]
}

// Vagas de eventos que ainda vão acontecer, já com a contagem de confirmados e
// a candidatura da própria pessoa (se existir) — é o que alimenta a tela /escala.
export async function listOpenStaffingSlots(profileId: string | null): Promise<OpenStaffingSlot[]> {
  // Vaga NÃO fecha pela data: evento que vira a madrugada perdia as vagas à
  // meia-noite, com garçom ainda precisando entrar (e sem entrar na escala,
  // não lança recebimento). Fecha só por comando da Diretoria
  // (staffing_closed, botão em Evento → Equipe) ou evento Cancelado/Concluído.
  const todos = await listEvents()
  const abertos = todos.filter(
    (e) => !e.staffing_closed && e.status !== 'Cancelado' && e.status !== 'Concluído'
      // Proposta de produtor NÃO abre vagas sozinha: só depois da Diretoria
      // aprovar (proposal_status 'Aprovada' ou null = evento interno).
      && e.proposal_status !== 'Pendente' && e.proposal_status !== 'Recusada'
  )
  // O CONFIRMADO não pode perder o card quando a escala fecha ou o evento é
  // concluído — é dali que sai o "Meu QR de entrada" na porta. Então os
  // eventos onde a pessoa está confirmada entram de volta, marcados como
  // fechados (sem aceitar candidatura nova). Era esse buraco que matava o
  // credenciamento: a Diretoria fechava a escala e o QR sumia do bolso.
  const abertosIds = new Set(abertos.map((e) => e.id))
  let fechadosComVaga: typeof todos = []
  if (profileId) {
    const minhas = await listMyStaffingApplications(profileId)
    const confirmadaEm = new Set(minhas.filter((a) => a.status === 'Confirmado').map((a) => a.event_id))
    fechadosComVaga = todos.filter(
      (e) => confirmadaEm.has(e.id) && !abertosIds.has(e.id) && e.status !== 'Cancelado'
    )
  }
  const events = [...abertos, ...fechadosComVaga]
  if (!events.length) return []
  const eventIds = events.map((e) => e.id)

  let requirements: EventStaffingRequirement[]
  let applications: EventStaffingApplication[]

  if (isDemoMode) {
    requirements = demoState.eventStaffingRequirements.filter((r) => eventIds.includes(r.event_id))
    applications = demoState.staffingApplications.filter((a) => eventIds.includes(a.event_id))
  } else {
    const [reqRes, appRes] = await Promise.all([
      supabase.from('event_staffing_requirements').select('*').in('event_id', eventIds),
      supabase.from('event_staffing_applications').select('*').in('event_id', eventIds)
    ])
    if (reqRes.error) throw reqRes.error
    if (appRes.error) throw appRes.error
    requirements = reqRes.data as EventStaffingRequirement[]
    applications = appRes.data as EventStaffingApplication[]
  }

  return requirements
    .map((requirement) => {
      const event = events.find((e) => e.id === requirement.event_id)!
      const forSlot = applications.filter((a) => a.requirement_id === requirement.id)
      return {
        requirement,
        event,
        closed: !abertosIds.has(event.id),
        confirmedCount: forSlot.filter((a) => a.status === 'Confirmado').length,
        myApplication: profileId
          ? forSlot.find((a) => a.profile_id === profileId && a.status !== 'Cancelado') ?? null
          : null
      }
    })
    // Evento de escala fechada só aparece pra quem está CONFIRMADO nele.
    .filter((slot) => !slot.closed || slot.myApplication?.status === 'Confirmado')
    .sort((a, b) => (a.event.event_date < b.event.event_date ? -1 : 1))
}

export async function applyToStaffingSlot(
  requirementId: string, eventId: string, profileId: string, note: string | null = null
): Promise<EventStaffingApplication> {
  if (isDemoMode) {
    const existing = demoState.staffingApplications.find(
      (a) => a.requirement_id === requirementId && a.profile_id === profileId
    )
    if (existing) {
      existing.status = 'Candidatado'
      existing.note = note
      return existing
    }
    const record: EventStaffingApplication = {
      id: uid('app'), requirement_id: requirementId, event_id: eventId, profile_id: profileId,
      status: 'Candidatado', note, decided_by: null, decided_at: null, agreed_value: null, agreed_percent: null, created_at: new Date().toISOString()
    }
    demoState.staffingApplications.push(record)
    return record
  }
  // upsert: se a pessoa já tinha cancelado antes, candidatar de novo reaproveita a linha
  const { data, error } = await supabase
    .from('event_staffing_applications')
    .upsert(
      { requirement_id: requirementId, event_id: eventId, profile_id: profileId, status: 'Candidatado', note },
      { onConflict: 'requirement_id,profile_id' }
    )
    .select().single()
  if (error) throw error
  return data as EventStaffingApplication
}

export async function updateStaffingApplicationStatus(
  id: string, status: StaffingApplicationStatus, decidedBy: string | null = null
): Promise<EventStaffingApplication> {
  if (isDemoMode) {
    const app = demoState.staffingApplications.find((a) => a.id === id)
    if (!app) throw new Error('Candidatura não encontrada')
    app.status = status
    app.decided_by = decidedBy
    app.decided_at = new Date().toISOString()
    return app
  }
  const patch: Record<string, unknown> = { status }
  // Cancelamento é ação do próprio candidato, não uma decisão de líder.
  if (status !== 'Cancelado') {
    patch.decided_by = decidedBy
    patch.decided_at = new Date().toISOString()
  }
  const { data, error } = await supabase
    .from('event_staffing_applications').update(patch).eq('id', id).select().single()
  if (error) throw error
  return data as EventStaffingApplication
}

// ---------- Notificações ----------
// ---------- Controle interno dos acertos (revisores) ----------
export async function listSettlementInternalsForEvent(eventId: string): Promise<CashierSettlementInternal[]> {
  if (isDemoMode) return []
  // RLS filtra sozinho: não-revisor recebe lista vazia, sem erro.
  const { data, error } = await supabase
    .from('cashier_settlement_internal')
    .select('*, cashier_settlements!inner(event_id)')
    .eq('cashier_settlements.event_id', eventId)
  if (error) throw error
  return (data ?? []).map(({ cashier_settlements: _drop, ...rest }: any) => rest) as CashierSettlementInternal[]
}

// Visão GLOBAL do controle interno (todos os eventos) — pra Diretoria fazer a
// conta de quem deve a casa. RLS continua mandando: quem não revisa recebe [].
export async function listAllSettlementInternals(): Promise<CashierSettlementInternal[]> {
  if (isDemoMode) return []
  const { data, error } = await supabase.from('cashier_settlement_internal').select('*')
  if (error) throw error
  return data as CashierSettlementInternal[]
}

export async function upsertSettlementInternal(
  input: Pick<CashierSettlementInternal, 'settlement_id' | 'status' | 'pending_amount' | 'internal_notes' | 'payment_receipt_data' | 'receivable_expense_id'> & { updated_by: string | null }
): Promise<void> {
  if (isDemoMode) throw new Error('Indisponível no modo demonstração.')
  const { error } = await supabase.from('cashier_settlement_internal').upsert({
    ...input,
    updated_at: new Date().toISOString()
  }, { onConflict: 'settlement_id' })
  if (error) throw error
}

// ---------- Alertas: canais extras (push e e-mail) ----------
export async function listAlertChannels(): Promise<AlertChannelSetting[]> {
  if (isDemoMode) return demoState.alertChannels.map((c) => ({ ...c }))
  const { data, error } = await supabase.from('alert_channels').select('*').order('alert_key')
  if (error) throw error
  return data ?? []
}

export async function updateAlertChannel(
  alertKey: AlertChannelSetting['alert_key'],
  patch: Partial<Pick<AlertChannelSetting, 'send_push' | 'send_email'>>
): Promise<AlertChannelSetting> {
  if (isDemoMode) {
    const row = demoState.alertChannels.find((c) => c.alert_key === alertKey)
    if (!row) throw new Error('Alerta desconhecido.')
    Object.assign(row, patch)
    return { ...row }
  }
  const { data, error } = await supabase.from('alert_channels')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('alert_key', alertKey).select().single()
  if (error) throw error
  return data
}

// ---------- Push manual da Diretoria ----------
export async function listPushProfileIds(): Promise<string[]> {
  if (isDemoMode) return []
  const { data, error } = await supabase.rpc('list_push_profile_ids')
  if (error) throw error
  return (data ?? []) as string[]
}

export interface ManualPushResult {
  recipients: number
  push_sent: number
  devices: number
}

export async function sendManualPush(input: {
  title: string
  body: string
  link?: string
  target: 'all' | string[]
}): Promise<ManualPushResult> {
  if (isDemoMode) throw new Error('Indisponível no modo demonstração.')
  const { data, error } = await supabase.functions.invoke('dispatch-alerts', {
    body: {
      action: 'manual_push',
      title: input.title,
      body: input.body,
      link: input.link || undefined,
      ...(input.target === 'all' ? { target: 'all' } : { profile_ids: input.target })
    }
  })
  if (error) throw error
  if ((data as any)?.error) throw new Error((data as any).error)
  return data as ManualPushResult
}

// ---------- Push neste aparelho ----------
// O navegador exige a chave pública VAPID em bytes crus; ela chega em
// base64url da edge function (que a gera e guarda no cofre do banco).
function urlBase64ToBuffer(base64: string): ArrayBuffer {
  const padded = base64.replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4))
  const buf = new ArrayBuffer(raw.length)
  const view = new Uint8Array(buf)
  for (let i = 0; i < raw.length; i++) view[i] = raw.charCodeAt(i)
  return buf
}

export function pushSupportedHere(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

export async function isPushEnabledHere(): Promise<boolean> {
  if (!pushSupportedHere()) return false
  const reg = await navigator.serviceWorker.getRegistration()
  const sub = await reg?.pushManager.getSubscription()
  return Boolean(sub)
}

export async function enablePushOnThisDevice(profileId: string): Promise<void> {
  if (isDemoMode) throw new Error('Indisponível no modo demonstração.')
  if (!pushSupportedHere()) {
    throw new Error('Este navegador não suporta notificações. No iPhone, instale o app na tela de início e ative por lá.')
  }
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') {
    throw new Error('O navegador não recebeu a permissão. Verifique as notificações do site nas configurações.')
  }
  // Em produção o index.html já registrou o SW; em dev (localhost) ele não
  // registra, então garantimos aqui — sem SW não existe push.
  const reg = (await navigator.serviceWorker.getRegistration()) ?? (await navigator.serviceWorker.register('/sw.js'))
  await navigator.serviceWorker.ready
  const { data, error } = await supabase.functions.invoke('dispatch-alerts', { body: { action: 'vapid_public' } })
  if (error) throw error
  const publicKey = (data as { publicKey?: string } | null)?.publicKey
  if (!publicKey) throw new Error('Chave pública de push indisponível. Tente de novo em instantes.')
  const sub = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToBuffer(publicKey)
  })
  const raw = sub.toJSON()
  const { error: saveErr } = await supabase.from('push_subscriptions').upsert({
    profile_id: profileId,
    endpoint: sub.endpoint,
    p256dh: raw.keys?.p256dh ?? '',
    auth: raw.keys?.auth ?? '',
    user_agent: navigator.userAgent.slice(0, 200)
  }, { onConflict: 'endpoint' })
  if (saveErr) {
    // RLS barra upsert em cima de inscrição de OUTRA conta neste aparelho.
    await sub.unsubscribe().catch(() => undefined)
    throw new Error('Este aparelho já está registrado por outra conta. Desative lá primeiro.')
  }
}

export async function disablePushOnThisDevice(): Promise<void> {
  if (isDemoMode) return
  if (!pushSupportedHere()) return
  const reg = await navigator.serviceWorker.getRegistration()
  const sub = await reg?.pushManager.getSubscription()
  if (!sub) return
  await supabase.from('push_subscriptions').delete().eq('endpoint', sub.endpoint)
  await sub.unsubscribe()
}

export async function listNotifications(profileId: string, limit = 30): Promise<AppNotification[]> {
  if (isDemoMode) {
    return [...demoState.notifications].filter((n) => n.profile_id === profileId).slice(0, limit)
  }
  const { data, error } = await supabase
    .from('notifications').select('*').eq('profile_id', profileId)
    .order('created_at', { ascending: false }).limit(limit)
  if (error) throw error
  return data as AppNotification[]
}

export async function countUnreadNotifications(profileId: string): Promise<number> {
  if (isDemoMode) {
    return demoState.notifications.filter((n) => n.profile_id === profileId && !n.read_at).length
  }
  const { count, error } = await supabase
    .from('notifications').select('*', { count: 'exact', head: true })
    .eq('profile_id', profileId).is('read_at', null)
  if (error) throw error
  return count ?? 0
}

export async function markNotificationRead(id: string): Promise<void> {
  if (isDemoMode) {
    const n = demoState.notifications.find((x) => x.id === id)
    if (n) n.read_at = new Date().toISOString()
    return
  }
  const { error } = await supabase
    .from('notifications').update({ read_at: new Date().toISOString() }).eq('id', id)
  if (error) throw error
}

export async function markAllNotificationsRead(profileId: string): Promise<void> {
  if (isDemoMode) {
    demoState.notifications.forEach((n) => {
      if (n.profile_id === profileId && !n.read_at) n.read_at = new Date().toISOString()
    })
    return
  }
  const { error } = await supabase
    .from('notifications').update({ read_at: new Date().toISOString() })
    .eq('profile_id', profileId).is('read_at', null)
  if (error) throw error
}
