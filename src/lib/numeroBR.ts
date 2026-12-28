// Número digitado do jeito brasileiro: "1.250" e "1.250,00" são 1250; "4,50" e
// "4.50" são 4,5. Ponto só é milhar quando os grupos têm 3 casas e o número não
// começa com zero ("0.500" é meio). O que não der pra entender vira 0.
export function parseNumeroBR(texto: string): number {
  const t = texto.replace(/[^\d.,-]/g, '')
  if (t.includes(',')) return Number(t.replace(/\./g, '').replace(',', '.')) || 0
  if (/^[1-9]\d{0,2}(\.\d{3})+$/.test(t)) return Number(t.replace(/\./g, '')) || 0
  return Number(t) || 0
}

// Volta o número pro campo SEMPRE com vírgula: um custo de 1.125 escrito com
// ponto seria relido como mil cento e vinte e cinco.
export const numeroParaCampo = (n: number): string => String(n).replace('.', ',')

// Preço ao trocar entre unidade e fardo de N. Fardo fecha em centavos; a
// unidade guarda 4 casas pra dividir e voltar sem perder dinheiro.
export function converterPrecoFardo(texto: string, unidadesPorFardo: number, paraFardo: boolean): string {
  const preco = parseNumeroBR(texto)
  if (!(preco > 0) || !(unidadesPorFardo > 1)) return texto
  return numeroParaCampo(paraFardo
    ? Math.round(preco * unidadesPorFardo * 100) / 100
    : Math.round((preco / unidadesPorFardo) * 10000) / 10000)
}

// Mais de 10 vezes o custo de referência, ou menos de um décimo dele. Sem
// referência não tem com o que comparar.
export const precoLongeDaReferencia = (preco: number, referencia: number): boolean =>
  referencia > 0 && (preco > referencia * 10 || preco < referencia / 10)
