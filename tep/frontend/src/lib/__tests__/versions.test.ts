import { describe, it, expect, vi } from 'vitest'
import {
  buildSnapshot, snapshotBytes, snapshotWords, planRestore, isAutoVersionDue, applyRestore,
  EMPTY_DOC, MAX_SNAPSHOT_BYTES,
} from '@/lib/versions'

const txt = (t: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] }) as any
const sec = (id: string, name: string, order: number, content: any = null): any =>
  ({ id, name, order_index: order, content, word_count: 0, project: 'p', fase: 'f', is_roman: false })

describe('snapshot', () => {
  it('guarda {idSeccion -> contenido} y cuenta palabras', () => {
    const snap = buildSnapshot([sec('a', 'A', 1, txt('uno dos tres')), sec('b', 'B', 2)])
    expect(Object.keys(snap)).toEqual(['a', 'b'])
    expect(snap.b).toBeNull()
    expect(snapshotWords(snap)).toBe(3)
  })
  it('mide el tamano en bytes (UTF-8) y respeta el limite configurado', () => {
    const small = buildSnapshot([sec('a', 'A', 1, txt('hola'))])
    expect(snapshotBytes(small)).toBeGreaterThan(20)
    expect(snapshotBytes(small)).toBeLessThan(MAX_SNAPSHOT_BYTES)
    const big = buildSnapshot([sec('a', 'A', 1, txt('x'.repeat(MAX_SNAPSHOT_BYTES + 10)))])
    expect(snapshotBytes(big)).toBeGreaterThan(MAX_SNAPSHOT_BYTES)
    expect(snapshotBytes(buildSnapshot([sec('a', 'A', 1, txt('ñ'))]))).toBeGreaterThan(snapshotBytes(buildSnapshot([sec('a', 'A', 1, txt('n'))])))
  })
})

describe('planRestore', () => {
  const snap = buildSnapshot([sec('a', 'Intro', 1, txt('version vieja')), sec('b', 'Cap I', 2, txt('igual')), sec('gone', 'Borrada', 3, txt('x'))])
  const now = [sec('a', 'Intro', 1, txt('version nueva mucho mas larga')), sec('b', 'Cap I', 2, txt('igual')), sec('new', 'Creada despues', 4, txt('y'))]
  const plan = planRestore(snap, now)

  it('marca solo las secciones que realmente cambian', () => {
    expect(plan.items.map(i => [i.name, i.changed])).toEqual([['Intro', true], ['Cap I', false]])
    expect(plan.changedCount).toBe(1)
    expect(plan.items[0].currentWords).toBe(5); expect(plan.items[0].snapshotWords).toBe(2)
  })
  it('no toca secciones nuevas ni recrea las borradas, y lo informa', () => {
    expect(plan.newerSections).toBe(1)
    expect(plan.missingSections).toBe(1)
    expect(plan.items.some(i => i.sectionId === 'new' || i.sectionId === 'gone')).toBe(false)
  })
  it('trata null y parrafo vacio como "vacio" (sin cambio) y restaura vacio como documento en blanco', () => {
    const p1 = planRestore({ a: null }, [sec('a', 'A', 1, { type: 'doc', content: [{ type: 'paragraph' }] })])
    expect(p1.items[0].changed).toBe(false)
    const p2 = planRestore({ a: null }, [sec('a', 'A', 1, txt('algo'))])
    expect(p2.items[0].changed).toBe(true)
    expect(p2.items[0].content).toEqual(EMPTY_DOC)
  })
  it('ordena por orden de lectura', () => {
    const p = planRestore({ z: txt('a'), y: txt('b') }, [sec('z', 'Z', 9), sec('y', 'Y', 1)])
    expect(p.items.map(i => i.name)).toEqual(['Y', 'Z'])
  })
})

describe('isAutoVersionDue', () => {
  const now = new Date('2026-10-31T12:00:00Z')
  it('no crea copia si no hay contenido', () => expect(isAutoVersionDue(null, 0, now)).toBe(false))
  it('crea la primera copia si hay contenido y nunca hubo versiones', () => expect(isAutoVersionDue(null, 50, now)).toBe(true))
  it('espera 24 h desde la ultima version', () => {
    expect(isAutoVersionDue('2026-10-31T00:00:00Z', 50, now)).toBe(false)   // 12 h
    expect(isAutoVersionDue('2026-10-30T12:00:00Z', 50, now)).toBe(true)    // exactamente 24 h
    expect(isAutoVersionDue('2026-10-20T12:00:00Z', 50, now)).toBe(true)
  })
  it('fecha invalida => se considera vencida', () => expect(isAutoVersionDue('no-es-fecha', 50, now)).toBe(true))
})

describe('applyRestore', () => {
  const items = planRestore(
    buildSnapshot([sec('a', 'A', 1, txt('uno dos')), sec('b', 'B', 2, txt('igual'))]),
    [sec('a', 'A', 1, txt('distinto')), sec('b', 'B', 2, txt('igual'))]).items
  it('aplica solo lo cambiado: guarda, actualiza el editor y espera el guardado, en ese orden', async () => {
    const order: string[] = []
    const deps = {
      saveSectionContent: vi.fn((id: string) => { order.push('save:' + id) }),
      replaceInEditor: vi.fn((id: string) => { order.push('editor:' + id) }),
      flush: vi.fn(async () => { order.push('flush') }),
    }
    const n = await applyRestore(items, deps)
    expect(n).toBe(1)
    expect(order).toEqual(['save:a', 'editor:a', 'flush'])
    expect(deps.saveSectionContent).toHaveBeenCalledWith('a', expect.anything(), 2)
  })
  it('no hace nada (ni siquiera flush) si no hay cambios', async () => {
    const deps = { saveSectionContent: vi.fn(), replaceInEditor: vi.fn(), flush: vi.fn(async () => {}) }
    expect(await applyRestore(items.map(i => ({ ...i, changed: false })), deps)).toBe(0)
    expect(deps.flush).not.toHaveBeenCalled()
  })
})
