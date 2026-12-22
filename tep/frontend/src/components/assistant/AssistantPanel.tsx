import { useCallback, useEffect, useState } from 'react'
import { useStore } from '@/store'
import { notify } from '@/lib/notify'
import {
  fragmentToAiInput, aiOutputToNodes, displayText, findUnsupported, countWordsText, MAX_WORDS, MIN_CHARS,
} from '@/lib/aiText'
import type { AssistantContext } from '@/lib/aiText'
import {
  fetchStatus, runAssistant, setConsent, collectContext, applyToEditor, AssistantError,
} from '@/hooks/useAssistant'
import type { AssistantAction, AssistantStatus } from '@/hooks/useAssistant'

// Asistente de IA para redaccion de tesis. Cada sugerencia se muestra JUNTO
// al original y solo se aplica si el estudiante la acepta; las citas nunca
// pasan por la IA (se protegen con marcadores y el servidor verifica que
// regresen intactas).

const ACTIONS: { id: AssistantAction; title: string; help: string; icon: string }[] = [
  { id: 'tono',       title: 'Tono academico',  icon: 'ti-writing-sign', help: 'Reescribe en tono formal: sin primera persona ni coloquialismos.' },
  { id: 'conectores', title: 'Conectores',      icon: 'ti-arrows-join',  help: 'Mejora las transiciones y la cohesion entre oraciones y parrafos.' },
  { id: 'coherencia', title: 'Coherencia',      icon: 'ti-checklist',    help: 'Senala contradicciones y saltos argumentativos. No reescribe.' },
]

interface Pending {
  action: AssistantAction
  kind: 'rewrite' | 'review'
  ctx: AssistantContext
  citations: ReturnType<typeof fragmentToAiInput>['citations']
  original: string
  result: string
}

const resetTime = () => {
  const n = new Date()
  const next = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + 1))
  return next.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })
}

export default function AssistantPanel() {
  const { project } = useStore()
  const [status, setStatus]   = useState<AssistantStatus | null>(null)
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy]       = useState<AssistantAction | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [context, setContext] = useState('')
  const [message, setMessage] = useState('')
  const [consenting, setConsenting] = useState(false)

  const refresh = useCallback(async () => {
    if (!project) return
    try { setStatus(await fetchStatus(project.id)); setLoadError('') }
    catch (e) { setLoadError(e instanceof AssistantError ? e.message : 'No se pudo consultar el asistente.') }
  }, [project])
  useEffect(() => { refresh() }, [refresh])

  const toggleConsent = async (on: boolean) => {
    setConsenting(true)
    try { await setConsent(on); await refresh(); if (!on) setPending(null) }
    catch (e) { notify(e instanceof AssistantError ? e.message : 'No se pudo guardar tu preferencia.', 'error') }
    finally { setConsenting(false) }
  }

  const run = async (action: AssistantAction) => {
    if (!project || busy) return
    setMessage(''); setPending(null)
    const ctx = await collectContext()
    if (!ctx) { setMessage('Haz clic dentro de una seccion del documento y selecciona el texto que quieres mejorar (o deja el cursor en un parrafo).'); return }
    const bad = findUnsupported(ctx.nodes)
    if (bad) { setMessage('La seleccion incluye contenido que el asistente no puede editar sin danarlo (tablas, imagenes, listas o titulos). Selecciona solo parrafos de texto.'); return }
    const kind = action === 'coherencia' ? 'review' : 'rewrite'
    const input = fragmentToAiInput(ctx.nodes, kind === 'review' ? 'display' : 'token')
    if (input.text.trim().length < MIN_CHARS) { setMessage('Selecciona un fragmento mas largo (al menos ' + MIN_CHARS + ' caracteres).'); return }
    if (countWordsText(input.text) > MAX_WORDS) { setMessage('El fragmento es demasiado largo: selecciona maximo ' + MAX_WORDS + ' palabras por solicitud.'); return }

    setBusy(action)
    try {
      const r = await runAssistant(action, project.id, input.text, kind === 'review' ? context : '')
      setPending({ action, kind: r.kind, ctx, citations: input.citations, original: input.text, result: r.result })
      setStatus(s => s ? { ...s, used: r.used, remaining: r.remaining, limit: r.limit } : s)
    } catch (e) {
      const err = e instanceof AssistantError ? e : null
      setMessage(err?.message ?? 'No se pudo completar la solicitud.')
      if (err?.code === 'quota_exceeded') setStatus(s => s ? { ...s, remaining: 0 } : s)
      if (err?.code === 'consent_required') refresh()
    } finally { setBusy(null) }
  }

  const accept = async () => {
    if (!pending) return
    const nodes = aiOutputToNodes(pending.result, pending.citations, pending.ctx.inlineOnly)
    const ok = await applyToEditor(pending.ctx, nodes)
    if (ok) { notify('Sugerencia aplicada. Puedes deshacerla con Ctrl+Z.', 'success'); setPending(null) }
    else notify('El texto cambio mientras revisabas la sugerencia, asi que no se aplico. Vuelve a seleccionarlo y a solicitar la mejora.', 'error')
  }

  if (loadError) return (
    <div className="p-3 space-y-2">
      <p className="text-xs text-red-200 bg-red-950/40 border border-red-300/40 rounded-lg px-3 py-2" role="alert">{loadError}</p>
      <button onClick={refresh} className="text-xs text-brand-50 border border-brand-200/50 rounded-lg px-3 py-1.5 hover:bg-brand-800">Reintentar</button>
    </div>
  )
  if (!status) return <p className="p-3 text-xs text-brand-100" role="status">Cargando asistente...</p>
  if (!status.configured) return (
    <div className="p-3 text-xs text-brand-100 space-y-2">
      <p className="text-brand-50 font-medium">El asistente aun no esta configurado</p>
      <p>Quien administra la aplicacion debe agregar la clave del proveedor de IA (secreto <code className="text-gold">AI_API_KEY</code>) en las Edge Functions de Supabase. Mientras tanto el resto de Graduate funciona con normalidad.</p>
    </div>
  )

  if (!status.consent) return (
    <div className="p-3 space-y-3 text-xs text-brand-100">
      <p className="text-sm text-brand-50 font-medium"><i className="ti ti-sparkles mr-1 text-gold" aria-hidden="true" />Asistente de redaccion con IA</p>
      <p>Te ayuda a pulir el tono academico, mejorar conectores y revisar la coherencia de un fragmento. Tu decides si aplicas cada sugerencia.</p>
      <div className="rounded-lg border border-amber-300/50 bg-amber-950/20 p-2.5 space-y-1.5">
        <p className="text-amber-100 font-medium">Antes de activarlo, ten en cuenta:</p>
        <ul className="list-disc pl-4 space-y-1">
          <li>El fragmento que selecciones se envia, desde tu servidor, a un <strong>servicio gratuito de IA de terceros</strong>.</li>
          <li>En los planes gratuitos el proveedor puede usar esos textos para mejorar su servicio. Evita enviar informacion confidencial o inedita que no quieras compartir.</li>
          <li>Tus citas no se envian: se reemplazan por marcadores y se restauran despues.</li>
          <li>Hay un limite de <strong>{status.limit} usos por dia</strong>. La IA puede equivocarse: revisa siempre lo que sugiere.</li>
        </ul>
      </div>
      <button onClick={() => toggleConsent(true)} disabled={consenting}
        className="w-full bg-brand-500 hover:bg-brand-400 disabled:opacity-50 text-white text-sm font-medium rounded-lg py-2">
        {consenting ? 'Activando...' : 'Entiendo y quiero activarlo'}
      </button>
    </div>
  )

  const exhausted = status.remaining <= 0
  return (
    <div className="p-3 space-y-3 text-xs text-brand-100">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-brand-50 font-medium"><i className="ti ti-sparkles mr-1 text-gold" aria-hidden="true" />Asistente de IA</p>
        <span className={'px-2 py-0.5 rounded-full border text-xs ' + (exhausted ? 'border-red-300/60 text-red-200' : 'border-brand-200/50 text-brand-50')}
          title={'Se renueva a las ' + resetTime() + ' (00:00 UTC)'}>
          {status.remaining} de {status.limit} usos hoy
        </span>
      </div>
      <p>Selecciona un fragmento en el documento (o deja el cursor en un parrafo) y elige una accion.</p>

      <div className="space-y-1.5" role="group" aria-label="Acciones del asistente">
        {ACTIONS.map(a => (
          <button key={a.id} onClick={() => run(a.id)} disabled={!!busy || exhausted}
            className="w-full text-left border border-brand-200/40 hover:bg-brand-800 disabled:opacity-50 rounded-lg px-3 py-2">
            <span className="flex items-center gap-2 text-brand-50 text-sm font-medium">
              <i className={'ti ' + a.icon} aria-hidden="true" /> {a.title}
              {busy === a.id && <span className="text-xs text-gold font-normal" role="status">Consultando...</span>}
            </span>
            <span className="block text-brand-200 mt-0.5">{a.help}</span>
          </button>
        ))}
      </div>

      <div>
        <label htmlFor="ai-context" className="block text-brand-50 mb-1">Contexto para "Coherencia" (opcional)</label>
        <textarea id="ai-context" value={context} onChange={e => setContext(e.target.value)} maxLength={1500} rows={2}
          placeholder="Ej.: Objetivo general: determinar el efecto de X sobre Y."
          className="w-full bg-brand-950 border border-brand-500 rounded-lg px-2.5 py-2 text-xs text-brand-50 outline-none resize-y" />
      </div>

      {exhausted && <p className="text-red-200" role="alert">Alcanzaste el limite de hoy. Se renueva a las {resetTime()} (00:00 UTC).</p>}
      {message && <p className="text-amber-100 bg-amber-950/30 border border-amber-300/40 rounded-lg px-2.5 py-2" role="alert">{message}</p>}

      {pending && (
        <section className="border border-brand-200/50 rounded-xl p-2.5 space-y-2 bg-brand-800/40" aria-label="Resultado del asistente">
          {pending.kind === 'rewrite' ? (
            <>
              <div>
                <p className="text-brand-200 font-medium mb-0.5">Original</p>
                <p className="whitespace-pre-line bg-brand-950/60 rounded-lg p-2 text-brand-100">{displayText(pending.original, pending.citations)}</p>
              </div>
              <div>
                <p className="text-green-200 font-medium mb-0.5">Sugerencia</p>
                <p className="whitespace-pre-line bg-green-950/30 border border-green-300/30 rounded-lg p-2 text-brand-50">{displayText(pending.result, pending.citations)}</p>
              </div>
              <p className="text-brand-200">Al aplicar se conservan el texto y las citas; se pierde el formato dentro de la seleccion (negrita, cursiva).</p>
              <div className="flex gap-2">
                <button onClick={accept} className="flex-1 bg-brand-500 hover:bg-brand-400 text-white font-medium rounded-lg py-1.5">Aplicar</button>
                <button onClick={() => setPending(null)} className="flex-1 border border-brand-200/50 text-brand-50 hover:bg-brand-800 rounded-lg py-1.5">Descartar</button>
              </div>
            </>
          ) : (
            <>
              <p className="text-green-200 font-medium">Observaciones de coherencia</p>
              <p className="whitespace-pre-line text-brand-50">{pending.result}</p>
              <p className="text-brand-200">Son sugerencias de una IA: contrastalas con tu criterio y con tu tutor.</p>
              <button onClick={() => setPending(null)} className="w-full border border-brand-200/50 text-brand-50 hover:bg-brand-800 rounded-lg py-1.5">Cerrar</button>
            </>
          )}
        </section>
      )}

      <button onClick={() => toggleConsent(false)} disabled={consenting}
        className="text-brand-200 hover:text-white underline underline-offset-2">Desactivar el asistente</button>
    </div>
  )
}
