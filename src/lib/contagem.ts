// Quantidade digitada numa contagem ou no vendido, como se escreve aqui:
// "1.450" é mil quatrocentos e cinquenta e "2,5" é dois e meio. Ponto só é
// milhar com grupos de 3 casas ("0.500" é meio). null = não dá pra entender,
// que é diferente de zero: zero apagaria o produto do estoque.
export function lerContagem(texto: string): number | null {
  const t = texto.trim()
  const limpo = t.includes(',') || /^[1-9]\d{0,2}(\.\d{3})+$/.test(t)
    ? t.replace(/\./g, '').replace(',', '.')
    : t
  return /^\d+(\.\d+)?$/.test(limpo) ? Number(limpo) : null
}
