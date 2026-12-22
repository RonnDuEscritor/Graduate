import type { TiptapNode } from '@/types'

// Asistente de IA: conversion entre el contenido del editor (JSON de Tiptap)
// y el texto plano que se envia a la IA. Logica pura y probada.
//
// Las citas del documento son nodos `citation`. La IA NUNCA las ve: cada una
// se reemplaza por un marcador [[CITA-n]] y, al aplicar la sugerencia, el
// marcador se sustituye por el nodo original. El servidor verifica ademas que
// la respuesta conserva todos los marcadores (ver supabase/functions/ai-assist).

export const MAX_WORDS = 1500   // limite por solicitud (mantiene la edicion precisa y cabe en los limites gratuitos)
export const MIN_CHARS = 20

// Contexto que el editor activo entrega al panel (ver SectionEditor).
export interface AssistantContext {
  sectionId: string
  from: number
  to: number
  nodes: TiptapNode[]      // fragmento seleccionado (o el parrafo del cursor)
  inlineOnly: boolean      // la seleccion cae dentro de un unico parrafo
  fingerprint: string      // texto del rango al recolectar; se comprueba antes de aplicar
}

export interface AiInput { text: string; citations: TiptapNode[] }

const ALLOWED = new Set(['paragraph', 'text', 'citation', 'hardBreak'])

// Primer tipo de nodo que no se puede editar con seguridad (tablas, imagenes,
// listas, titulos...). Aplicar texto plano sobre ellos destruiria su estructura.
export function findUnsupported(nodes: TiptapNode[]): string | null {
  for (const n of nodes) {
    if (!ALLOWED.has(n.type)) return n.type
    const inner = n.content ? findUnsupported(n.content) : null
    if (inner) return inner
  }
  return null
}

export function citationLabel(n: TiptapNode): string {
  const d = n.attrs?.display
  return typeof d === 'string' && d.trim() ? d : '(cita)'
}

const INLINE = new Set(['text', 'citation', 'hardBreak'])

// Si la seleccion cae dentro de UN solo parrafo, ProseMirror (doc.slice) entrega
// los nodos en linea (texto y citas sueltos), no un parrafo envuelto. Se
// normaliza a una lista de parrafos para tratar ambos casos igual.
export function toBlocks(nodes: TiptapNode[]): TiptapNode[] {
  return nodes.length > 0 && nodes.every(n => INLINE.has(n.type))
    ? [{ type: 'paragraph', content: nodes }]
    : nodes
}

export function fragmentToAiInput(rawNodes: TiptapNode[], mode: 'token' | 'display' = 'token'): AiInput {
  const nodes = toBlocks(rawNodes)
  const citations: TiptapNode[] = []
  const paragraphs: string[] = []
  nodes.forEach(block => {
    let s = ''
    ;(block.content ?? []).forEach(n => {
      if (n.type === 'text') s += n.text ?? ''
      else if (n.type === 'hardBreak') s += '\n'
      else if (n.type === 'citation') {
        citations.push(n)
        s += mode === 'token' ? `[[CITA-${citations.length}]]` : citationLabel(n)
      }
    })
    if (s.trim()) paragraphs.push(s)
  })
  return { text: paragraphs.join('\n\n'), citations }
}

export function countWordsText(text: string): number {
  const t = text.replace(/\[\[CITA-\d+\]\]/g, ' ').trim()
  return t ? t.split(/\s+/).length : 0
}

// Para mostrar en la vista previa: cada marcador se ve como la cita real.
export function displayText(text: string, citations: TiptapNode[]): string {
  return text.replace(/\[\[CITA-(\d+)\]\]/g, (_m, n) => {
    const c = citations[Number(n) - 1]
    return c ? citationLabel(c) : '(cita)'
  })
}

function inlineFromParagraph(p: string, citations: TiptapNode[]): TiptapNode[] {
  const out: TiptapNode[] = []
  p.split(/(\[\[CITA-\d+\]\])/).forEach(part => {
    const m = /^\[\[CITA-(\d+)\]\]$/.exec(part)
    if (m) {
      const c = citations[Number(m[1]) - 1]
      if (c) out.push(JSON.parse(JSON.stringify(c)))       // copia del nodo original
      return
    }
    part.split('\n').forEach((line, i) => {
      if (i > 0) out.push({ type: 'hardBreak' })
      if (line) out.push({ type: 'text', text: line })
    })
  })
  return out
}

// Convierte la sugerencia en nodos de Tiptap listos para insertar. Si la
// seleccion cae dentro de un solo parrafo se inserta en linea (sin partirlo).
export function aiOutputToNodes(text: string, citations: TiptapNode[], inlineOnly: boolean): TiptapNode[] {
  const paras = text.split(/\n{2,}/).map(s => s.trim()).filter(Boolean)
  if (inlineOnly && paras.length <= 1) return inlineFromParagraph(paras[0] ?? '', citations)
  return paras.map(p => ({ type: 'paragraph', content: inlineFromParagraph(p, citations) }))
}
