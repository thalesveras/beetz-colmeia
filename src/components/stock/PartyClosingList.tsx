import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { CheckCircle2, ChevronDown, Circle, CircleDashed } from 'lucide-react'
import { eventLabel } from '../../lib/eventLabel'
import { shortList, type PendingParty } from '../../lib/partyClosing'

interface Props {
  parties: PendingParty[]
  canManage: boolean // quem pode fazer a virada e a contagem
  onTurnover: (eventId: string) => void
  onFixNegatives: (locationId: string) => void
}

const un = (n: number) => `${n.toLocaleString('pt-BR')} un`
const bigButton = 'inline-flex items-center justify-center min-h-[44px] honey-gradient text-beetz-dark font-bold text-sm px-4 py-2.5 rounded-xl hover:brightness-105 transition'
const quietLink = 'inline-flex items-center min-h-[40px] text-sm font-semibold underline underline-offset-2 text-beetz-dark/60 hover:text-beetz-dark'

// aviso: o que falta, em amarelo. Verde só quando não falta nada.
function Step({ state, aviso, title, children }: { state: 'feito' | 'parte' | 'aberto'; aviso?: string; title: string; children: ReactNode }) {
  const Icon = state === 'feito' ? CheckCircle2 : state === 'parte' ? CircleDashed : Circle
  return (
    <li className="flex gap-3">
      <Icon size={20} className={`shrink-0 mt-0.5 ${state === 'feito' ? 'text-green-600' : state === 'parte' ? 'text-amber-600' : 'text-beetz-dark/25'}`} />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-bold leading-tight">
          {title}
          {state !== 'aberto' && (
            <span className={`ml-1.5 text-xs font-semibold ${state === 'feito' ? 'text-green-700' : 'text-amber-700'}`}>
              {state === 'feito' ? 'feito' : aviso}
            </span>
          )}
        </p>
        <div className="text-xs text-beetz-dark/60 mt-0.5 space-y-1.5">{children}</div>
      </div>
    </li>
  )
}

// Roteiro pra fechar o estoque de cada festa que já passou. A ordem importa:
// virada antes do vendido devolve pra central o que já foi vendido. Só o
// próximo passo ganha botão grande; o resto fica como link.
export default function PartyClosingList({ parties, canManage, onTurnover, onFixNegatives }: Props) {
  if (parties.length === 0) return null
  return (
    <section id="festas-pra-fechar" className="scroll-mt-16">
      <h2 className="text-lg font-bold">Festas pra fechar</h2>
      <p className="text-sm text-beetz-dark/55 mb-3">
        {parties.length === 1 ? 'Já passou e ainda tem' : 'Já passaram e ainda têm'} produto no estoque da festa. Siga os passos na ordem.
      </p>
      <div className="space-y-2">
        {parties.map((p, i) => {
          // Vendido digitado que não baixou: digitar de novo não resolve, quem
          // resolve é a conferência da sobra que existe na virada.
          const soVirada = p.missing.length === 0 && (p.sold === 'feito' || p.notDeducted.length > 0)
          const next = p.units === 0 ? 'negativo' : soVirada ? 'virada' : 'vendido'
          const nextLabel = { vendido: p.sold === 'quase' ? 'conferir o vendido' : 'lançar o vendido', virada: p.sold === 'feito' ? 'fazer a virada' : 'conferir a sobra e fazer a virada', negativo: 'acertar o negativo' }[next]
          const faltam = p.missing.length + p.notDeducted.length
          const quase = faltam === 1 ? 'quase: falta 1 produto, confira' : `quase: faltam ${faltam} produtos, confira`
          return (
            <details key={p.eventId} open={i === 0} className="group bg-white rounded-2xl shadow-soft border border-beetz-dark/5">
              <summary className="cursor-pointer select-none list-none [&::-webkit-details-marker]:hidden flex items-center gap-3 p-4">
                <span className="min-w-0 flex-1">
                  <span className="block font-bold leading-tight break-words">{eventLabel(p.event)}</span>
                  <span className="block text-xs text-beetz-dark/55 mt-1">
                    {p.days === 1 ? 'Foi ontem' : `Há ${p.days} dias`}
                    {p.units > 0 && ` · ${un(p.units)} ainda lá`}
                    {p.negatives > 0 && (
                      <span className="text-red-600 font-semibold"> · {p.negatives} produto{p.negatives > 1 ? 's' : ''} no negativo</span>
                    )}
                  </span>
                  <span className="block text-xs font-semibold text-amber-800 mt-0.5 group-open:hidden">Próximo passo: {nextLabel}</span>
                </span>
                <ChevronDown size={18} className="shrink-0 text-beetz-dark/40 transition-transform group-open:rotate-180" />
              </summary>

              <ol className="px-4 pb-4 space-y-4">
                {p.units > 0 && (
                  <Step
                    state={p.sold === 'feito' ? 'feito' : p.sold === 'nada' || p.sold === 'sem-resposta' ? 'aberto' : 'parte'}
                    aviso={p.sold === 'quase' ? quase : p.sold === 'sem-baixa' ? 'não saiu do estoque' : 'pela metade'}
                    title="1. Lançar o vendido"
                  >
                    {p.sold === 'nada' && <p>Nenhum produto desta festa tem venda lançada. Sem isso, a virada devolve pra central o que já saiu na venda.</p>}
                    {p.sold === 'sem-resposta' && <p>Não consegui conferir agora se o vendido já foi lançado. Abra o evento e veja.</p>}
                    {p.informed > 0 && <p>{p.informed} de {p.informed + faltam} produtos com venda lançada.</p>}
                    {p.notDeducted.length > 0 && (
                      <p>
                        O vendido foi digitado, mas não saiu do estoque desta festa: <b>{shortList(p.notDeducted)}</b>.
                        Na virada, digite a contagem de verdade do que sobrou.
                      </p>
                    )}
                    {p.sold !== 'nada' && p.sold !== 'sem-resposta' && p.missing.length > 0 && (
                      <p>Sem venda: <b>{shortList(p.missing)}</b>. Confira se falta lançar. Se não venderam nada, é só marcar isso na virada.</p>
                    )}
                    <Link to={`/eventos/${p.eventId}?aba=produtos`} className={next === 'vendido' ? bigButton : quietLink}>
                      {next !== 'vendido' ? 'Ver o vendido' : p.sold === 'quase' ? 'Conferir o vendido' : 'Lançar o vendido'}
                    </Link>
                  </Step>
                )}
                {p.units > 0 && (
                  <Step state="aberto" title="2. Lançar consumo e perdas, se teve">
                    <p>O que a produção bebeu entra no Consumo do evento. Quebra e perda entram em Nova movimentação.</p>
                    <Link to={`/eventos/${p.eventId}?aba=consumo`} className={quietLink}>Abrir o consumo</Link>
                  </Step>
                )}
                {p.units > 0 && (
                  <Step state="aberto" title="3. Fazer a virada">
                    <p>Leva {un(p.units)} de volta pra central, ou direto pra próxima festa.</p>
                    {!canManage
                      ? <p className="font-semibold">Quem faz a virada é a gestão do estoque. Avise quando o vendido estiver lançado.</p>
                      : (
                        <button type="button" onClick={() => onTurnover(p.eventId)} className={next === 'virada' ? bigButton : quietLink}>
                          {next === 'virada' ? 'Fazer a virada' : p.sold === 'quase' ? 'Já conferi, ir pra virada' : 'Ir pra virada mesmo assim'}
                        </button>
                      )}
                  </Step>
                )}
                {p.negatives > 0 && (
                  <Step state="aberto" title={`${p.units > 0 ? '4. ' : ''}Acertar o que ficou negativo`}>
                    <p>
                      Saiu mais do que entrou nesta festa. Quase sempre é envio ou compra que ninguém lançou, ou vendido digitado a mais.
                      Corrija o que faltou. Se não achar, acerte pela contagem: digite 0 no que não sobrou.
                    </p>
                    {!canManage && <p className="font-semibold">A contagem é com a gestão do estoque.</p>}
                    <div className="flex flex-wrap items-center gap-x-4">
                      {canManage && (
                        <button type="button" onClick={() => onFixNegatives(p.locationId)} className={next === 'negativo' ? bigButton : quietLink}>
                          Acertar pela contagem
                        </button>
                      )}
                      <Link to={`/eventos/${p.eventId}?aba=estoque`} className={quietLink}>Ver a conta do evento</Link>
                    </div>
                  </Step>
                )}
              </ol>
            </details>
          )
        })}
      </div>
    </section>
  )
}
