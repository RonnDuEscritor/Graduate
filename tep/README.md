# Graduate Pro
**Editor academico profesional con backend Supabase**
by RonnDu Corp.

## Stack
- **Frontend**: React 18 + Vite + TypeScript + Tiptap + Tailwind
- **Backend**: Supabase (Postgres + Auth + Edge Functions) -- plan gratuito, sin tarjeta
- **Generacion de DOCX**: Supabase Edge Function (Deno) usando la libreria `docx` real via `npm:` specifier
- **Revision gramatical**: Supabase Edge Function que actua de proxy autenticado hacia LanguageTool
- **Deploy**: Vercel (frontend) + Supabase (backend)

## Estructura del proyecto
```
tep/
└── frontend/          <- React + Vite app
    └── src/
        ├── components/
        │   ├── editor/       <- Editor Tiptap A4
        │   ├── sidebar/      <- Estructura + navegacion
        │   ├── references/   <- Gestor bibliografico
        │   ├── revision/     <- Panel de revision academica
        │   ├── export/       <- PDF + Word
        │   └── ui/           <- Componentes base
        ├── extensions/       <- Nodos/marcas Tiptap (citas, marcas de gramatica)
        ├── pages/            <- Login, Dashboard, Editor, Nueva contrasena
        ├── hooks/            <- useAuth, useProject, etc.
        ├── store/            <- Zustand global store
        ├── lib/              <- supabase client, utils, formatters
        └── types/            <- TypeScript interfaces

supabase/
├── migrations/
│   ├── 0001_init.sql                    <- Esquema completo (tablas + RLS + triggers)
│   ├── 0002_input_validation.sql        <- Validacion server-side de create_project_with_sections
│   ├── 0003_grammar_throttle.sql        <- Tabla compartida para el rate-limit de gramatica
│   ├── 0004_is_roman_fix.sql            <- is_roman en create_project_with_sections + backfill
│   ├── 0005_grammar_throttle_atomic.sql <- Throttle de gramatica sin condicion de carrera
│   ├── 0006_citations_integrity.sql     <- FKs compuestas: section/reference deben ser del mismo project
│   ├── 0007_norma_expansion.sql         <- Amplia projects.norma a los 7 estilos (antes solo 3)
│   └── 0008_audit_followup.sql          <- Backfill is_roman por tipo de tesis + UNIQUE(section, reference) en citations
└── functions/
    ├── generate-docx/
    │   └── index.ts           <- Edge Function autocontenida (1 solo archivo)
    ├── check-grammar/
    │   └── index.ts           <- Proxy autenticado hacia LanguageTool
    └── lookup-doi/
        └── index.ts           <- Proxy autenticado hacia CrossRef (busqueda de referencias por DOI)
```

## Por que Supabase y no PocketBase/Railway/Render

El proyecto migro de PocketBase (en Railway) a Supabase porque:
- El plan gratuito de Supabase **no pide tarjeta** y es permanente (no es un trial).
- Incluye una base de datos Postgres real con **disco persistente de verdad**
  (500MB), a diferencia del plan gratuito de Render, que no soporta disco
  persistente para servicios web.
- Unica particularidad: un proyecto sin trafico durante 7 dias se "pausa"
  (los datos NO se borran, solo hay que despertarlo con la primera visita
  o un clic en el dashboard).

## Setup rapido (desarrollo local)

### 1. Backend -- Supabase
```bash
# Instala el CLI de Supabase (una sola vez)
npm install -g supabase

# Crea un proyecto gratuito en https://supabase.com/dashboard (sin tarjeta)

# Enlaza tu proyecto local con el proyecto remoto
supabase link --project-ref TU_PROJECT_REF

# Aplica el esquema (tablas + RLS + triggers) y las migraciones posteriores, en orden
supabase db push

# Despliega las funciones
supabase functions deploy generate-docx
supabase functions deploy check-grammar
```

Tambien puedes hacer todo esto sin instalar nada, desde el dashboard web de
Supabase:
1. **SQL Editor** -> pega el contenido de cada archivo en `supabase/migrations/`,
   en orden (`0001_init.sql`, `0002_input_validation.sql`, etc.) -> Run.
2. **Edge Functions** -> Deploy a new function -> **Via Editor** -> nombrala
   `generate-docx` -> pega el contenido completo de
   `supabase/functions/generate-docx/index.ts` (es un solo archivo
   autocontenido, no necesitas archivos adicionales) -> Deploy. Repite lo
   mismo para `check-grammar` (`supabase/functions/check-grammar/index.ts`)
   y `lookup-doi` (`supabase/functions/lookup-doi/index.ts`).

### 2. Frontend
```bash
cd frontend
npm install
cp .env.example .env
# Edita .env con la URL y anon key de tu proyecto de Supabase
# (Project Settings -> API en el dashboard de Supabase)
npm run dev
# -> http://localhost:5173
```

## Deploy en produccion

### Backend en Supabase
Ya esta "desplegado" en cuanto ejecutas `supabase db push` y
`supabase functions deploy` para cada funcion -- no hay un contenedor que
mantener, Supabase aloja tanto la base de datos como las funciones.

### Frontend en Vercel
```bash
cd frontend
vercel deploy
# Variables de entorno en Vercel:
# VITE_SUPABASE_URL=https://tu-proyecto.supabase.co
# VITE_SUPABASE_ANON_KEY=tu-clave-anonima-publica
```

## Tablas (Postgres)
| Tabla          | Descripcion                                  |
|----------------|-----------------------------------------------|
| `profiles`     | Nombre del usuario (se llena solo al registrarse) |
| `projects`     | Proyectos de tesis por usuario               |
| `sections`     | Secciones del documento (contenido Tiptap)   |
| `bibliography` | Fuentes bibliograficas (antes "references")  |
| `citations`    | Citas en el texto (con orden de aparicion)   |
| `versions`     | Snapshots automaticos de version             |

Todas las tablas tienen Row Level Security activado: cada usuario solo
puede ver y modificar sus propios proyectos y todo lo que cuelga de ellos.

## Variables de entorno
```env
# frontend/.env
VITE_SUPABASE_URL=https://tu-proyecto.supabase.co
VITE_SUPABASE_ANON_KEY=tu-clave-anonima-publica
```

Las Edge Functions (`generate-docx`, `check-grammar`, `lookup-doi`) **no
necesitan `.env` propio**: `withSupabase()` (paquete `@supabase/server`)
lee `SUPABASE_URL`, `SUPABASE_ANON_KEY` y `SUPABASE_SERVICE_ROLE_KEY` desde
las variables que Supabase inyecta automaticamente en el runtime de cada
funcion desplegada -- no hay que configurar nada manualmente ni en el CLI
ni en el dashboard. `withSupabase()` tambien resuelve CORS (incluido el
preflight `OPTIONS`) para las tres funciones, asi que no requieren
configuracion adicional de CORS.

## Orden de las migraciones y rollback

Las migraciones en `supabase/migrations/` estan numeradas y deben
aplicarse **en orden ascendente** (`0001` -> `0008`); varias redefinen
`create_project_with_sections()` sobre la version anterior
(`create or replace function`), asi que aplicarlas fuera de orden puede
dejar el RPC con una validacion mas vieja que la ultima. `supabase db push`
las aplica en orden automaticamente si nunca se salta un archivo.

No existen scripts de rollback (`down` migrations): son incrementales y
pensadas para no romper datos existentes hacia adelante. Para revertir un
cambio puntual, la via segura es escribir una migracion nueva que deshaga
ese cambio especifico (ej. `drop constraint`), nunca editar o borrar un
archivo de migracion ya aplicado en produccion.

## Antes de pasar a produccion

- Probar exportacion DOCX y PDF con los 3 tipos de tesis y las 7 normas.
- Probar con secciones que incluyan tablas, imagenes, listas y citas.
- Confirmar en el dashboard de Supabase que las 8 migraciones estan
  aplicadas (`supabase migration list`) y que las 3 Edge Functions estan
  desplegadas y responden (`supabase functions list`).
- Revisar que `VITE_SUPABASE_URL`/`VITE_SUPABASE_ANON_KEY` en Vercel
  apunten al proyecto de Supabase correcto (no al de desarrollo).


## Pruebas automatizadas

```bash
cd tep/frontend
npm test        # vitest run (guardado/reintentos, versiones, citas, respaldo, informe de entrega, asistente de IA)
```

El flujo de CI (`.github/workflows/ci.yml`) ejecuta typecheck, pruebas y build en cada push/PR.

## Privacidad

La revision gramatical envia el texto de la seccion que se esta editando, a traves de la Edge
Function `check-grammar`, al servicio externo **LanguageTool** (api.languagetool.org). No se envian
el correo del usuario ni los demas datos del proyecto. El panel de gramatica muestra este aviso al
estudiante. Si una tesis contiene informacion confidencial, conviene no usar esa revision.

## Respaldo

Exportar -> "Descargar respaldo (.json)" genera una copia de seguridad del proyecto (secciones,
referencias y citas) que el estudiante puede conservar fuera de la plataforma.


## Asistente de IA (gratuito)

Ayuda a pulir un fragmento de la tesis: **tono academico**, **conectores** y **revision de coherencia**.
Usa un proveedor gratuito compatible con la API de OpenAI (por defecto **Groq**, con **OpenRouter `:free`**
como respaldo automatico). No usa Gemini, ChatGPT ni Claude.

### Puesta en marcha (una sola vez)

1. **Migracion:** aplica `supabase/migrations/0011_ai_assistant.sql` (consentimiento + limite diario por usuario).
2. **Clave gratuita:** crea una cuenta en https://console.groq.com y genera una API key (sin tarjeta). Opcional:
   otra en https://openrouter.ai para el respaldo.
3. **Edge Function:** Dashboard de Supabase -> Edge Functions -> *Deploy a new function* -> *Via Editor* -> nombre
   `ai-assist` -> pega el contenido de `supabase/functions/ai-assist/index.ts` (archivo unico) -> Deploy.
4. **Secretos** (Edge Functions -> Secrets). Solo `AI_API_KEY` es obligatorio:

| Secreto | Para que sirve | Por defecto |
|---|---|---|
| `AI_API_KEY` | clave del proveedor principal | (obligatorio) |
| `AI_BASE_URL` | URL compatible con OpenAI | `https://api.groq.com/openai/v1` |
| `AI_MODEL` | modelo | `llama-3.3-70b-versatile` |
| `AI_FALLBACK_API_KEY` | clave del respaldo (activa el respaldo) | (sin respaldo) |
| `AI_FALLBACK_BASE_URL` / `AI_FALLBACK_MODEL` | respaldo | OpenRouter / `meta-llama/llama-3.3-70b-instruct:free` |
| `AI_DAILY_LIMIT_PER_USER` | usos por usuario y dia (UTC) | `10` |

> **Importante:** los modelos gratuitos y sus cuotas cambian con frecuencia. Verifica el id del modelo y los limites
> vigentes en la pagina del proveedor y, si hace falta, cambialos con `AI_MODEL` / `AI_FALLBACK_MODEL` (sin tocar codigo).

La clave vive **solo** como secreto del servidor. **Nunca** la pongas en una variable `VITE_*`: quedaria publica en el navegador.

### Como funciona y garantias

- **Limite por usuario:** `AI_DAILY_LIMIT_PER_USER` usos al dia (00:00 UTC) y minimo 3 s entre solicitudes. Se aplica de
  forma atomica en Postgres (`consume_ai_quota`): probado con 25 solicitudes simultaneas contra un tope de 10 -> 10 permitidas.
  Si el proveedor falla o devuelve una respuesta inutilizable, el uso se **devuelve** automaticamente.
- **El cupo gratuito del proveedor es de tu clave y lo comparten todos los usuarios.** Con muchos usuarios se agotara:
  baja el limite por usuario o considera un plan de pago / modelo propio.
- **Citas protegidas:** las citas no viajan a la IA (se envian como marcadores `[[CITA-n]]`); el servidor verifica que
  regresen intactas y, si no, descarta la respuesta.
- **Control del estudiante:** cada sugerencia se muestra junto al original y solo se aplica si el estudiante la acepta;
  si el texto cambia mientras tanto, no se aplica nada. Se puede deshacer con Ctrl+Z.
- **Consentimiento:** el asistente esta apagado hasta que el usuario lo activa tras leer el aviso de privacidad; el
  servidor lo exige en cada solicitud. En planes gratuitos el proveedor puede usar los textos para mejorar su servicio.
- No se guarda el texto enviado ni las respuestas; solo un contador de usos por usuario y dia.
- Los archivos heredados `src/hooks/useAI.ts` y `src/components/ai/AIPanel.tsx` (que leian `VITE_ANTHROPIC_KEY`) no se usan
  en ningun lado; el asistente nuevo es `components/assistant/AssistantPanel.tsx`.
