import { supabase } from '@/lib/supabase'
import { useStore } from '@/store'
import {
  buildSnapshot, snapshotBytes, applyRestore, isAutoVersionDue,
  MAX_SNAPSHOT_BYTES, MAX_AUTO_VERSIONS,
} from '@/lib/versions'
import type { Snapshot, RestoreItem } from '@/lib/versions'

// Auditoria integral (Fase 3): acceso a datos del historial de versiones.
// La logica de decision vive en lib/versions.ts (pura y probada); aqui solo
// se conecta con Supabase y con el store/editor.

export interface VersionRow { id: string; label: string | null; auto: boolean; created: string }

export class VersionTooLargeError extends Error {
  constructor() {
    super('La tesis es demasiado grande para guardar una version (suele deberse a imagenes muy pesadas).')
    this.name = 'VersionTooLargeError'
  }
}

// Solo columnas ligeras: el snapshot completo (que puede pesar varios MB)
// se pide aparte, solo cuando el usuario abre los detalles de una version.
export async function listVersions(projectId: string): Promise<VersionRow[]> {
  const { data, error } = await supabase
    .from('versions').select('id,label,auto,created')
    .eq('project', projectId).order('created', { ascending: false }).limit(60)
  if (error) throw error
  return (data ?? []) as VersionRow[]
}

export async function loadSnapshot(versionId: string): Promise<Snapshot> {
  const { data, error } = await supabase.from('versions').select('snapshot').eq('id', versionId).single()
  if (error) throw error
  return (data?.snapshot ?? {}) as Snapshot
}

// Crea una version con el contenido ACTUAL del store (que ya incluye lo
// ultimo escrito, aunque aun no haya llegado a la base de datos).
export async function createVersion(label: string, auto: boolean): Promise<void> {
  const { project, sections } = useStore.getState()
  if (!project) throw new Error('No hay proyecto abierto.')
  const snapshot = buildSnapshot(sections)
  if (snapshotBytes(snapshot) > MAX_SNAPSHOT_BYTES) throw new VersionTooLargeError()
  const { error } = await supabase.from('versions')
    .insert({ project: project.id, label: label.trim().slice(0, 120) || null, snapshot, auto })
  if (error) throw error
  if (auto) {
    // Poda las copias automaticas antiguas; un fallo aqui no invalida la version ya creada.
    const { error: pruneError } = await supabase.rpc('prune_auto_versions', { p_project: project.id, p_keep: MAX_AUTO_VERSIONS })
    if (pruneError) console.warn('prune_auto_versions:', pruneError.message)
  }
}

export async function deleteVersion(versionId: string): Promise<void> {
  const { error } = await supabase.from('versions').delete().eq('id', versionId)
  if (error) throw error
}

// Copia automatica "una vez al dia": solo si hay contenido y la ultima
// version (manual o automatica) tiene mas de 24 h. Silenciosa: nunca debe
// molestar ni romper la carga del proyecto.
export async function autoVersionIfDue(projectId: string): Promise<void> {
  try {
    const { sections } = useStore.getState()
    const totalWords = sections.reduce((n, s) => n + (s.word_count || 0), 0)
    const { data, error } = await supabase.from('versions').select('created')
      .eq('project', projectId).order('created', { ascending: false }).limit(1)
    if (error) return
    const last = (data && data[0]?.created) ?? null
    if (!isAutoVersionDue(last, totalWords)) return
    await createVersion('Copia automatica diaria', true)
  } catch (e) {
    console.warn('autoVersionIfDue:', e)
  }
}

// Aplica la restauracion: guarda en el store (persistencia normal con
// reintentos), actualiza el editor abierto y espera a que se guarde.
export async function restoreItems(items: RestoreItem[]): Promise<number> {
  const { saveSectionContent, flushPendingSaves } = useStore.getState()
  return applyRestore(items, {
    saveSectionContent,
    replaceInEditor: (sectionId, content) =>
      window.dispatchEvent(new CustomEvent('replace-section-content', { detail: { sectionId, content } })),
    flush: flushPendingSaves,
  })
}
