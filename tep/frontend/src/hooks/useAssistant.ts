import { supabase } from '@/lib/supabase'
import type { TiptapNode } from '@/types'
import type { AssistantContext } from '@/lib/aiText'

// Asistente de IA: acceso a la Edge Function `ai-assist` y puente con el
// editor activo (por eventos de window, el mismo patron que ya usan la
// revision gramatical y el historial de versiones).

export type AssistantAction = 'tono' | 'conectores' | 'coherencia'

export interface AssistantStatus { configured: boolean; consent: boolean; limit: number; used: number; remaining: number }
export interface AssistantResult { kind: 'rewrite' | 'review'; result: string; limit: number; used: number; remaining: number }
export class AssistantError extends Error {
  code: string
  constructor(message: string, code: string) { super(message); this.name = 'AssistantError'; this.code = code }
}

async function call(body: Record<string, unknown>): Promise<any> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new AssistantError('Tu sesion expiro. Vuelve a iniciar sesion.', 'no_session')
  let res: Response
  try {
    res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/ai-assist`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
        apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
      },
      body: JSON.stringify(body),
    })
  } catch {
    throw new AssistantError('No se pudo conectar con el servidor. Revisa tu conexion.', 'network')
  }
  let data: any = null
  try { data = await res.json() } catch { /* cuerpo vacio */ }
  if (res.status === 404 && !data?.code) {
    throw new AssistantError('La funcion ai-assist no esta desplegada en Supabase todavia.', 'not_deployed')
  }
  if (!res.ok) throw new AssistantError(data?.error || 'No se pudo completar la solicitud.', data?.code || 'error')
  return data
}

export async function fetchStatus(projectId: string): Promise<AssistantStatus> {
  return call({ action: 'status', projectId })
}

export async function runAssistant(
  action: AssistantAction, projectId: string, text: string, context: string,
): Promise<AssistantResult> {
  return call({ action, projectId, text, context })
}

// El usuario activa/desactiva el asistente (columna profiles.ai_consent_at;
// la RLS le permite editar solo su propia fila). El servidor lo comprueba en
// cada solicitud, asi que esto no se puede saltar desde el navegador.
export async function setConsent(on: boolean): Promise<void> {
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new AssistantError('Tu sesion expiro. Vuelve a iniciar sesion.', 'no_session')
  const { error } = await supabase.from('profiles')
    .update({ ai_consent_at: on ? new Date().toISOString() : null }).eq('id', user.id)
  if (error) throw new AssistantError('No se pudo guardar tu preferencia.', 'consent_failed')
}

// ── Puente con el editor activo ────────────────────────────────────────────
export function collectContext(): Promise<AssistantContext | null> {
  return new Promise(resolve => {
    let answered = false
    const respond = (c: AssistantContext | null) => { if (!answered) { answered = true; resolve(c) } }
    window.dispatchEvent(new CustomEvent('assistant-collect', { detail: { respond } }))
    setTimeout(() => respond(null), 0)   // ningun editor activo respondio
  })
}

export function applyToEditor(ctx: AssistantContext, content: TiptapNode[]): Promise<boolean> {
  return new Promise(resolve => {
    let answered = false
    const respond = (ok: boolean) => { if (!answered) { answered = true; resolve(ok) } }
    window.dispatchEvent(new CustomEvent('assistant-apply', {
      detail: { sectionId: ctx.sectionId, from: ctx.from, to: ctx.to, fingerprint: ctx.fingerprint, content, respond },
    }))
    setTimeout(() => respond(false), 0)
  })
}
