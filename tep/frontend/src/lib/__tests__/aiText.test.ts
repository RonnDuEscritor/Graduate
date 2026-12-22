import { describe, it, expect } from 'vitest'
import {
  fragmentToAiInput, aiOutputToNodes, displayText, findUnsupported, countWordsText, citationLabel,
} from '@/lib/aiText'

const t = (text: string) => ({ type: 'text', text }) as any
const cite = (id: string, display: string) => ({ type: 'citation', attrs: { referenceId: id, page: '12', display, citationStyle: 'apa' } }) as any
const p = (...c: any[]) => ({ type: 'paragraph', content: c }) as any

describe('fragmentToAiInput', () => {
  it('reemplaza cada cita por un marcador numerado y conserva los nodos originales', () => {
    const c1 = cite('r1', '(Perez, 2020)'), c2 = cite('r2', '(Lopez, 2021)')
    const { text, citations } = fragmentToAiInput([p(t('Uno '), c1, t(' dos '), c2, t(' tres.'))])
    expect(text).toBe('Uno [[CITA-1]] dos [[CITA-2]] tres.')
    expect(citations).toEqual([c1, c2])
  })
  it('numera las citas de forma continua entre parrafos y separa parrafos con linea en blanco', () => {
    const { text } = fragmentToAiInput([p(t('A '), cite('r1', 'x')), p(t('B '), cite('r2', 'y'))])
    expect(text).toBe('A [[CITA-1]]\n\nB [[CITA-2]]')
  })
  it('modo "display" usa la cita visible (para la revision de coherencia)', () => {
    expect(fragmentToAiInput([p(t('Dato '), cite('r1', '(Perez, 2020)'))], 'display').text).toBe('Dato (Perez, 2020)')
  })
  it('ignora parrafos vacios y convierte saltos de linea', () => {
    expect(fragmentToAiInput([p(), p(t('a'), { type: 'hardBreak' }, t('b'))]).text).toBe('a\nb')
  })
})

describe('seleccion dentro de un solo parrafo (nodos en linea, como entrega ProseMirror)', () => {
  const c1 = cite('r1', '(Perez, 2020)')
  it('se trata como un parrafo: texto con marcadores y citas conservadas', () => {
    const inline = [t('Yo creo que funciona '), c1, t(' y es barata.')]
    const { text, citations } = fragmentToAiInput(inline)
    expect(text).toBe('Yo creo que funciona [[CITA-1]] y es barata.')
    expect(citations).toEqual([c1])
  })
  it('findUnsupported tambien acepta nodos en linea', () => {
    expect(findUnsupported([t('a'), c1])).toBeNull()
  })
  it('lista vacia sigue dando texto vacio', () => {
    expect(fragmentToAiInput([]).text).toBe('')
  })
})

describe('findUnsupported', () => {
  it('acepta parrafos con texto, citas y saltos; rechaza tablas, imagenes, listas y titulos', () => {
    expect(findUnsupported([p(t('ok'), cite('r', 'x'))])).toBeNull()
    expect(findUnsupported([{ type: 'table', content: [] } as any])).toBe('table')
    expect(findUnsupported([p(t('x')), { type: 'image' } as any])).toBe('image')
    expect(findUnsupported([{ type: 'bulletList', content: [] } as any])).toBe('bulletList')
    expect(findUnsupported([{ type: 'heading', content: [t('T')] } as any])).toBe('heading')
  })
})

describe('aiOutputToNodes (ida y vuelta)', () => {
  const c1 = cite('r1', '(Perez, 2020)'), c2 = cite('r2', '(Lopez, 2021)')
  it('devuelve cada marcador a su nodo de cita original, en el sitio correcto', () => {
    const nodes = aiOutputToNodes('Se concluye [[CITA-2]] que, segun [[CITA-1]], es valido.', [c1, c2], true)
    expect(nodes.map(n => n.type)).toEqual(['text', 'citation', 'text', 'citation', 'text'])
    expect(nodes[1]).toEqual(c2); expect(nodes[3]).toEqual(c1)
    expect(nodes[1]).not.toBe(c2)                                   // es una copia, no el mismo objeto
  })
  it('seleccion dentro de un parrafo -> nodos en linea; varios parrafos -> parrafos', () => {
    expect(aiOutputToNodes('Una sola.', [], true)[0]).toEqual({ type: 'text', text: 'Una sola.' })
    const blocks = aiOutputToNodes('Primero.\n\nSegundo.', [], false)
    expect(blocks.map(b => b.type)).toEqual(['paragraph', 'paragraph'])
    expect(blocks[1].content![0].text).toBe('Segundo.')
  })
  it('ida y vuelta exacta: texto -> IA sin cambios -> mismo contenido', () => {
    const original = [p(t('Dato '), c1, t(' y '), c2, t('.'))]
    const { text, citations } = fragmentToAiInput(original)
    const back = aiOutputToNodes(text, citations, true)
    expect(back).toEqual(original[0].content)
  })
})

describe('utilidades', () => {
  it('displayText muestra las citas reales', () => {
    expect(displayText('Ver [[CITA-1]] y [[CITA-2]].', [cite('a', '(A, 1)'), cite('b', '(B, 2)')])).toBe('Ver (A, 1) y (B, 2).')
  })
  it('countWordsText no cuenta los marcadores', () => {
    expect(countWordsText('uno dos [[CITA-1]] tres')).toBe(3)
    expect(countWordsText('')).toBe(0)
  })
  it('citationLabel tiene valor por defecto', () => {
    expect(citationLabel({ type: 'citation', attrs: {} } as any)).toBe('(cita)')
  })
})
