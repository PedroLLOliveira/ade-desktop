const raioTerra = 6371
const parametroGravitacional = 398600.4418

/** Duração de uma órbita circular, em minutos. */
export function periodoOrbital(altitudeKm) {
  if (!Number.isFinite(altitudeKm) || altitudeKm < 0) {
    throw new RangeError('Informe uma altitude válida')
  }

  const raio = raioTerra + altitudeKm
  const segundos = 2 * Math.PI * Math.sqrt(raio ** 3 / parametroGravitacional)
  return Math.round(segundos / 60)
}

export const satelites = [
  { nome: 'Aurora', altitudeKm: 408 },
  { nome: 'Íris', altitudeKm: 550 },
  { nome: 'Atlas', altitudeKm: 20200 },
]

export function listarOrbitas() {
  return satelites.map(({ nome, altitudeKm }) => ({
    nome,
    minutos: periodoOrbital(altitudeKm),
  }))
}
