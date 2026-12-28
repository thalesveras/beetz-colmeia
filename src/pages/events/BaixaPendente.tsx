import { useEffect, useState } from 'react'
import { RotateCcw } from 'lucide-react'
import { useAuth } from '../../contexts/AuthContext'
import { motivoDaFalha, refazerContaDoVendido } from '../../lib/dataService'
import type { ContaDoVendido } from '../../lib/dataService'

// A baixa no estoque roda DEPOIS de salvar o vendido (ou o relatório). Se ela
// falha, o que foi salvo continua salvo e este aviso fica na tela com o motivo
// e o botão que refaz só a baixa. A pendência fica guardada no aparelho: fechar
// o app ou perder o sinal não faz o aviso sumir.
interface Falha { salvo: string; motivo: string; parte: ContaDoVendido }

const O_QUE_FALHOU: Record<ContaDoVendido, string> = {
  estoque: 'a baixa no estoque falhou',
  semEstoque: 'a conta do consumo falhou',
  tudo: 'a conta do vendido e do estoque falhou'
}

function ler(chave: string): Falha | null {
  try { return JSON.parse(localStorage.getItem(chave) ?? 'null') } catch { return null }
}

export function useBaixaPendente(eventId: string, origem: string) {
  const { userId } = useAuth()
  const chave = `beetz-baixa-pendente-${origem}-${eventId}`
  const [falha, setFalha] = useState<Falha | null>(() => ler(chave))
  const [tentando, setTentando] = useState(false)
  useEffect(() => { setFalha(ler(chave)) }, [chave])

  // `salvo` abre a frase: "O vendido foi salvo, mas a baixa no estoque falhou".
  // Nunca lança: devolve se deu certo.
  async function rodar(salvo: string, parte: ContaDoVendido): Promise<boolean> {
    // Pendência antiga de outra parte entra junto, senão sairia do aviso sem ser refeita.
    const pendente = ler(chave)
    const fazer = pendente && pendente.parte !== parte ? 'tudo' : parte
    setTentando(true)
    let nova: Falha | null = null
    try {
      await refazerContaDoVendido(eventId, userId, fazer)
    } catch (e) {
      nova = { salvo, motivo: motivoDaFalha(e), parte: fazer }
    }
    try {
      if (nova) localStorage.setItem(chave, JSON.stringify(nova))
      else localStorage.removeItem(chave)
    } catch { /* sem armazenamento o aviso vale só enquanto a tela está aberta */ }
    setFalha(nova)
    setTentando(false)
    return !nova
  }

  return { falha, tentando, rodar }
}

export default function AvisoBaixaPendente({ baixa, onFeita }: {
  baixa: ReturnType<typeof useBaixaPendente>
  onFeita: () => void
}) {
  const { falha } = baixa
  if (!falha) return null
  return (
    <div role="alert" className="bg-red-50 border border-red-200 rounded-2xl p-4">
      <p className="text-sm font-semibold text-red-700 break-words">{falha.salvo}, mas {O_QUE_FALHOU[falha.parte]}: {falha.motivo}.</p>
      <button
        type="button"
        disabled={baixa.tentando}
        onClick={async () => { if (await baixa.rodar(falha.salvo, falha.parte)) onFeita() }}
        className="mt-3 w-full sm:w-auto min-h-[44px] flex items-center justify-center gap-1.5 text-sm font-bold bg-red-600 text-white px-4 rounded-xl hover:bg-red-700 disabled:opacity-60"
      >
        <RotateCcw size={15} /> {baixa.tentando ? 'Tentando...' : 'Toque pra tentar de novo'}
      </button>
    </div>
  )
}
