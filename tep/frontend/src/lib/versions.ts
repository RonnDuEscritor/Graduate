import type { PBSection, TiptapDoc, TiptapNode } from '@/types'
import { countWords, hasRealTiptapContent } from '@/lib/utils'

// Auditoria integral (Fase 3, "Historial recuperable de versiones"). Logica
// pura -- sin React ni Supabase -- para poder probarla de forma aislada.
//
// Una version es una "instantanea" {idDeSeccion -> contenido Tiptap}. Se
// guarda en la tabla `versions` (ver migracion 0001/0010). Semantica de la
// restauracion, pensada para NO perder trabajo nunca:
//   * solo se sobrescriben secciones que existen hoy Y en la instantanea;
//   * una seccion creada despues de la version se deja intacta;
//   * una seccion que ya no existe no se recrea (se informa, no se inventa);
//   * antes de restaurar la app guarda una copia automatica del estado actual,
//     de modo que restaurar siempre se puede deshacer.

export type Snapshot = Record<string, TiptapDoc | null>

export const EMPTY_DOC: TiptapDoc = { type: 'doc', content: [{ type: 'paragraph' }] }

// Limite de tamano de una instantanea (JSON). El contenido incluye las
// imagenes en base64, asi que una tesis con muchas figuras puede pesar
// varios MB; por encima de esto se rechaza en vez de arriesgar una peticion
// que falle o ralentice la base de datos.
export const MAX_SNAPSHOT_BYTES = 6 * 1024 * 1024

export const MAX_AUTO_VERSIONS = 10
export const AUTO_VERSION_INTERVAL_MS = 24 * 60 * 60 * 1000

export function buildSnapshot(sections: Pick<PBSection, 'id' | 'content'>[]): Snapshot {
  const snap: Snapshot = {}
  sections.forEach(s => { snap[s.id] = (s.content as TiptapDoc | null | undefined) ?? null })
  return snap
}

// Tamano aproximado en bytes (JSON codificado en UTF-8).
export function snapshotBytes(snap: Snapshot): number {
  return new TextEncoder().encode(JSON.stringify(snap)).length
}

export function snapshotWords(snap: Snapshot): number {
  return Object.values(snap).reduce((n, doc) => n + countWords(doc as unknown as TiptapNode), 0)
}

export interface RestoreItem {
  sectionId: string
  name: string
  orderIndex: number
  currentWords: number
  snapshotWords: number
  changed: boolean
  content: TiptapDoc          // contenido a aplicar (documento vacio si la version no tenia nada)
}

export interface RestorePlan {
  items: RestoreItem[]        // una por seccion presente en ambos lados, en orden de lectura
  changedCount: number
  missingSections: number     // estaban en la version pero ya no existen en el proyecto
  newerSections: number       // existen hoy pero no estaban en la version (se dejan intactas)
}

const sameContent = (a: TiptapDoc | null | undefined, b: TiptapDoc | null | undefined): boolean => {
  const aReal = hasRealTiptapContent(a as unknown as TiptapNode)
  const bReal = hasRealTiptapContent(b as unknown as TiptapNode)
  if (!aReal && !bReal) return true          // "vacio" == "vacio", sea null o un parrafo en blanco
  if (aReal !== bReal) return false
  return JSON.stringify(a) === JSON.stringify(b)
}

export function planRestore(snapshot: Snapshot, sections: PBSection[]): RestorePlan {
  const currentIds = new Set(sections.map(s => s.id))
  const items: RestoreItem[] = sections
    .filter(s => Object.prototype.hasOwnProperty.call(snapshot, s.id))
    .sort((a, b) => a.order_index - b.order_index)
    .map(s => {
      const snapDoc = snapshot[s.id]
      return {
        sectionId: s.id,
        name: s.name,
        orderIndex: s.order_index,
        currentWords: countWords(s.content as unknown as TiptapNode),
        snapshotWords: countWords(snapDoc as unknown as TiptapNode),
        changed: !sameContent(s.content as TiptapDoc | null | undefined, snapDoc),
        content: snapDoc ?? EMPTY_DOC,
      }
    })
  return {
    items,
    changedCount: items.filter(i => i.changed).length,
    missingSections: Object.keys(snapshot).filter(id => !currentIds.has(id)).length,
    newerSections: sections.filter(s => !Object.prototype.hasOwnProperty.call(snapshot, s.id)).length,
  }
}

// Decide si toca crear una copia automatica: solo si hay contenido y la
// ultima version (de cualquier tipo) tiene mas de `intervalMs`.
export function isAutoVersionDue(lastVersionAt: string | null, totalWords: number, now: Date = new Date(), intervalMs = AUTO_VERSION_INTERVAL_MS): boolean {
  if (totalWords <= 0) return false
  if (!lastVersionAt) return true
  const last = new Date(lastVersionAt).getTime()
  if (Number.isNaN(last)) return true
  return now.getTime() - last >= intervalMs
}

export interface RestoreDeps {
  saveSectionContent: (sectionId: string, content: TiptapDoc, wordCount: number) => void
  replaceInEditor: (sectionId: string, content: TiptapDoc) => void
  flush: () => Promise<void>
}

// Aplica los elementos indicados (solo los que cambian) y espera a que se
// guarden en el servidor. Devuelve cuantas secciones se restauraron.
export async function applyRestore(items: RestoreItem[], deps: RestoreDeps): Promise<number> {
  const toApply = items.filter(i => i.changed)
  for (const item of toApply) {
    deps.saveSectionContent(item.sectionId, item.content, item.snapshotWords)
    deps.replaceInEditor(item.sectionId, item.content)
  }
  if (toApply.length > 0) await deps.flush()
  return toApply.length
}
