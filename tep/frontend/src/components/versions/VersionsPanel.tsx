import { useCallback, useEffect, useRef, useState } from 'react'
import { useStore } from '@/store'
import { friendlyError } from '@/lib/utils'
import { notify, confirmAction } from '@/lib/notify'
import { planRestore, MAX_AUTO_VERSIONS } from '@/lib/versions'
import type { RestorePlan, RestoreItem } from '@/lib/versions'
import {
  listVersions, loadSnapshot, createVersion, deleteVersion, restoreItems, VersionTooLargeError,
} from '@/hooks/useVersions'
import type { VersionRow } from '@/hooks/useVersions'

// Historial de versiones (auditoria integral, Fase 3). Reglas de seguridad:
//  - Restaurar SIEMPRE crea antes una copia automatica del estado actual, asi
//    que se puede deshacer; si esa copia no se puede crear, hay que confirmar.
//  - Solo se sobrescriben secciones que existen hoy y en la version; nunca se
//    borra ni se recrea una seccion.

const fmt = (iso: string) =>
  new Date(iso).toLocaleString('es', { dateStyle: 'medium', timeStyle: 'short' })

export default function VersionsPanel({ onClose }: { onClose: () => void }) {
  const { project, sections } = useStore()
  const [rows, setRows]         = useState<VersionRow[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [label, setLabel]       = useState('')
  const [saving, setSaving]     = useState(false)
  const [openId, setOpenId]     = useState<string | null>(null)
  const [plan, setPlan]         = useState<RestorePlan | null>(null)
  const [planLoading, setPlanLoading] = useState(false)
  const [busy, setBusy]         = useState(false)

  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef  = useRef<HTMLButtonElement>(null)
  const returnFocus = useRef<Element | null>(null)

  const refresh = useCallback(async () => {
    if (!project) return
    try { setRows(await listVersions(project.id)); setLoadError('') }
    catch (e) { setLoadError(friendlyError(e, 'No se pudo cargar el historial.')); setRows([]) }
  }, [project])

  useEffect(() => { refresh() }, [refresh])
  useEffect(() => {
    returnFocus.current = document.activeElement
    closeRef.current?.focus()
    return () => { (returnFocus.current as HTMLElement | null)?.focus?.() }
  }, [])

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { onClose(); return }
    if (e.key !== 'Tab' || !dialogRef.current) return
    const f = Array.from(dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])'))
    if (f.length === 0) return
    const first = f[0], last = f[f.length - 1]
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
  }

  const onCreate = async () => {
    setSaving(true)
    try {
      await createVersion(label, false)
      setLabel('')
      notify('Version guardada.', 'success')
      await refresh()
    } catch (e) {
      notify(e instanceof VersionTooLargeError ? e.message : friendlyError(e, 'No se pudo guardar la version.'), 'error')
    } finally { setSaving(false) }
  }

  const toggle = async (row: VersionRow) => {
    if (openId === row.id) { setOpenId(null); setPlan(null); return }
    setOpenId(row.id); setPlan(null); setPlanLoading(true)
    try {
      const snap = await loadSnapshot(row.id)
      setPlan(planRestore(snap, useStore.getState().sections))
    } catch (e) {
      notify(friendlyError(e, 'No se pudo abrir la version.'), 'error'); setOpenId(null)
    } finally { setPlanLoading(false) }
  }

  const restore = async (row: VersionRow, items: RestoreItem[], what: string) => {
    const changed = items.filter(i => i.changed)
    if (changed.length === 0) { notify('No hay cambios que restaurar.', 'info'); return }
    const name = row.label || fmt(row.created)
    const ok = await confirmAction(
      `Se restaurara ${what} a como estaba en la version "${name}".\n\n` +
      `Antes de hacerlo se guardara una copia automatica del estado actual, para que puedas deshacerlo desde este mismo historial.`,
      { title: 'Restaurar version', confirmLabel: 'Restaurar', danger: true })
    if (!ok) return
    setBusy(true)
    try {
      try {
        await createVersion(`Antes de restaurar: ${name}`, true)
      } catch (e) {
        const go = await confirmAction(
          `No se pudo crear la copia de seguridad previa (${friendlyError(e, 'error desconocido')}).\n\nSi continuas, el contenido actual de esas secciones no podra recuperarse desde el historial. Puedes deshacer con Ctrl+Z dentro de cada seccion.`,
          { title: 'Sin copia de seguridad', confirmLabel: 'Restaurar de todas formas', danger: true })
        if (!go) return
      }
      const n = await restoreItems(changed)
      notify(`Se restauraron ${n} seccion(es).`, 'success')
      await refresh()
      const snap = await loadSnapshot(row.id)
      setPlan(planRestore(snap, useStore.getState().sections))
    } catch (e) {
      notify(friendlyError(e, 'No se pudo restaurar la version.'), 'error')
    } finally { setBusy(false) }
  }

  const remove = async (row: VersionRow) => {
    const ok = await confirmAction(`Se eliminara la version "${row.label || fmt(row.created)}". Esta accion no se puede deshacer.`,
      { title: 'Eliminar version', confirmLabel: 'Eliminar', danger: true })
    if (!ok) return
    try {
      await deleteVersion(row.id)
      if (openId === row.id) { setOpenId(null); setPlan(null) }
      await refresh()
    } catch (e) { notify(friendlyError(e, 'No se pudo eliminar la version.'), 'error') }
  }

  const hasContent = sections.some(s => (s.word_count || 0) > 0)

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center z-50 p-4"
      onClick={e => { if (e.target === e.currentTarget) onClose() }} onKeyDown={onKeyDown}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="versions-title"
        className="bg-brand-900 border border-brand-200/40 rounded-2xl p-5 w-full max-w-lg max-h-[88vh] overflow-y-auto animate-fadeIn">
        <div className="flex items-start justify-between gap-3 mb-3">
          <div>
            <h2 id="versions-title" className="font-serif text-brand-50 text-lg font-medium">Historial de versiones</h2>
            <p className="text-brand-200 text-xs mt-0.5">Copias de tu tesis que puedes recuperar. Se guarda una automaticamente cada dia (se conservan las {MAX_AUTO_VERSIONS} mas recientes).</p>
          </div>
          <button ref={closeRef} onClick={onClose} aria-label="Cerrar historial"
            className="text-brand-100 hover:text-white text-xl leading-none px-2">&times;</button>
        </div>

        <div className="bg-brand-800/50 border border-brand-200/20 rounded-xl p-3 mb-4">
          <label htmlFor="version-label" className="block text-xs text-brand-100 mb-1">Guardar una version ahora (nombre opcional)</label>
          <div className="flex gap-2">
            <input id="version-label" value={label} onChange={e => setLabel(e.target.value)} maxLength={120}
              placeholder="Ej.: Entrega al tutor"
              className="flex-1 min-w-0 bg-brand-950 border border-brand-500 rounded-lg px-3 py-2 text-sm text-brand-50 outline-none" />
            <button onClick={onCreate} disabled={saving || !hasContent}
              className="bg-brand-500 hover:bg-brand-400 disabled:opacity-50 text-white text-sm font-medium px-3 py-2 rounded-lg">
              {saving ? 'Guardando...' : 'Guardar'}
            </button>
          </div>
          {!hasContent && <p className="text-xs text-brand-200 mt-1.5">Escribe algo en tu tesis para poder guardar una version.</p>}
        </div>

        {rows === null && <p className="text-sm text-brand-100 py-6 text-center" role="status">Cargando historial...</p>}
        {loadError && <p className="text-sm text-red-200 bg-red-950/40 border border-red-300/40 rounded-lg px-3 py-2" role="alert">{loadError}</p>}
        {rows && rows.length === 0 && !loadError && (
          <p className="text-sm text-brand-100 py-6 text-center">Todavia no hay versiones guardadas.</p>
        )}

        <ul className="space-y-2">
          {rows?.map(row => (
            <li key={row.id} className="border border-brand-200/30 rounded-xl bg-brand-900">
              <div className="flex items-center gap-2 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-brand-50 font-medium truncate">{row.label || 'Version sin nombre'}</p>
                  <p className="text-xs text-brand-200">
                    {fmt(row.created)} · <span className={row.auto ? 'text-amber-200' : 'text-green-200'}>{row.auto ? 'Automatica' : 'Manual'}</span>
                  </p>
                </div>
                <button onClick={() => toggle(row)} aria-expanded={openId === row.id}
                  className="text-xs text-brand-50 border border-brand-200/50 hover:bg-brand-800 rounded-lg px-2.5 py-1.5">
                  {openId === row.id ? 'Ocultar' : 'Ver cambios'}
                </button>
                <button onClick={() => remove(row)} aria-label={`Eliminar version: ${row.label || fmt(row.created)}`} title="Eliminar version"
                  className="text-brand-200 hover:text-red-300 px-1.5"><i className="ti ti-trash" aria-hidden="true" /></button>
              </div>

              {openId === row.id && (
                <div className="border-t border-brand-200/20 px-3 py-3 text-xs text-brand-100">
                  {planLoading && <p role="status">Comparando con tu tesis actual...</p>}
                  {plan && (() => {
                    const changed = plan.items.filter(i => i.changed)
                    return (
                      <div className="space-y-2">
                        {changed.length === 0
                          ? <p>Esta version es igual a tu tesis actual: no hay nada que restaurar.</p>
                          : <>
                              <p className="text-brand-50 font-medium">{changed.length} seccion(es) difieren de tu tesis actual:</p>
                              <ul className="space-y-1.5">
                                {changed.map(i => {
                                  const d = i.snapshotWords - i.currentWords
                                  return (
                                    <li key={i.sectionId} className="flex items-center gap-2 bg-brand-800/50 rounded-lg px-2.5 py-2">
                                      <div className="min-w-0 flex-1">
                                        <p className="text-brand-50 truncate">{i.name}</p>
                                        <p className="text-brand-200">{i.currentWords} → {i.snapshotWords} palabras ({d >= 0 ? '+' : ''}{d})</p>
                                      </div>
                                      <button disabled={busy} onClick={() => restore(row, [i], `la seccion "${i.name}"`)}
                                        className="text-brand-50 border border-brand-200/50 hover:bg-brand-700 disabled:opacity-50 rounded-lg px-2 py-1">
                                        Restaurar
                                      </button>
                                    </li>
                                  )
                                })}
                              </ul>
                              <button disabled={busy} onClick={() => restore(row, plan.items, 'todas las secciones que difieren')}
                                className="w-full bg-brand-500 hover:bg-brand-400 disabled:opacity-50 text-white text-sm font-medium rounded-lg py-2">
                                {busy ? 'Restaurando...' : `Restaurar las ${changed.length} secciones`}
                              </button>
                            </>}
                        {plan.newerSections > 0 && <p className="text-brand-200">{plan.newerSections} seccion(es) mas recientes que esta version no se tocaran.</p>}
                        {plan.missingSections > 0 && <p className="text-amber-200">{plan.missingSections} seccion(es) de esta version ya no existen y no se pueden restaurar.</p>}
                      </div>
                    )
                  })()}
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
