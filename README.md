# Command Center de Proyectos, Soporte y Cotizaciones

Tablero de proyectos e incidencias conectado a cualquier Jira Cloud sobre PostgreSQL, con acceso por correo, centro de soporte con SLA, copiloto de IA y el flujo (BPM) de cotizaciones.
Genérico (marca blanca): el nombre, el logo, los datos de contacto, el gerente de proyectos, el Jira y el correo de envío se configuran desde la pantalla «Configuración» (solo administradores).

## Qué incluye

| Archivo | Para qué sirve |
|---|---|
| `public/index.html` | Tablero: indicadores, gráficos, ruta crítica, riesgos y tickets. Botón «Configuración»: empresa, logo, contacto, gerente, base de datos, Jira, correo e IA. |
| `public/soporte.html` | Centro de soporte: radar de SLA, cola priorizada por riesgo, hallazgos y copiloto de IA (resumen del día y análisis por ticket). |
| `public/cotizaciones.html` | BPM de cotizaciones: crear, editar, inactivar, aprobar, devolver, rechazar, imprimir/PDF, historial y responsables por etapa. |
| `public/login.html` | Entrada con el correo: se recibe un código de 6 dígitos (vence en 10 minutos, 5 intentos). |
| `public/cliente.html` | El cliente aprueba la cotización o da el recibido conforme desde un enlace de un solo uso (15 días), sin cuenta. |
| `server.js` · `bpm.js` | API, sesiones (12 h, cookie HttpOnly), permisos por rol, avisos por correo y WhatsApp. |
| `sync-jira.js` | Descarga los tickets no cerrados de Jira a PostgreSQL (cada hora en Docker). |
| `db/schema.sql` | Tablas; se aplica sola al arrancar. |

## Flujo de cotizaciones

**Requerimiento o mejora:** elaboración → aprobación de la dirección (Dirección General) → aprobación del cliente → prefactura firmada → ejecución → recibido conforme del cliente → facturación e-CF → seguimiento, cobro y recibo.
**Emergencia pre-autorizada:** elaboración → ejecución → prefactura firmada → recibido conforme → facturación → cobro.
La prefactura se puede marcar como «no requerida». En cada cambio de etapa se avisa al responsable por correo y por WhatsApp con el enlace; si devuelven o rechazan, se avisa a quien la creó.

Roles: `admin`, `gerencia` (crea, edita, inactiva, administra usuarios y responsables), `direccion`, `lider`, `facturacion`, `consulta`. Cada etapa la aprueba su responsable (o gerencia/admin).

## Instalación en el VPS (Docker)

1. Copiar la carpeta al VPS (p. ej. `/opt/command-center`) y crear `.env` desde `.env.example`: `PGPASSWORD`, `APP_URL`, `ADMIN_EMAIL`, Jira (`JIRA_EMAIL`, `JIRA_API_TOKEN`), SMTP y, si aplica, WhatsApp.
2. `docker compose up -d --build`
3. Agregar el bloque de `Caddyfile.ejemplo` al Caddy del VPS con el dominio elegido, crear el registro DNS A hacia el VPS y recargar Caddy.
4. Entrar a `APP_URL` con el correo de `ADMIN_EMAIL`, registrar a los usuarios y los responsables de cada etapa (correo y WhatsApp) en «Responsables y usuarios».

## WhatsApp

- Automático: WhatsApp Cloud API de Meta (`WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`) con una plantilla aprobada de categoría *Utility*, por ejemplo `aviso_general` con el cuerpo «Aviso: {{1}}». Meta exige plantilla para mensajes que inicia la empresa.
- Manual: el botón «WhatsApp manual» de cada cotización abre WhatsApp con el mensaje listo (funciona sin configurar nada).
- Teléfonos: `809-555-1234` se guarda como `18095551234`.

## Seguridad

- Claves solo en `.env` (no se sube a repositorios). Token de Jira personal: si se expone, revocarlo en id.atlassian.com.
- La aplicación escucha solo en `127.0.0.1` del VPS; Caddy publica HTTPS.
- La configuración, la marca y el envío del informe son solo para administradores.
- La marca vive en la tabla `empresa`; si existe el antiguo `data/branding.json`, se copia una sola vez al arrancar (sin pisar datos) y se renombra a `branding.json.migrado`.
- Copiloto de IA: opcional, con `ANTHROPIC_API_KEY` (se guarda como secreto y nunca se devuelve). Envía a la API de Anthropic solo el resumen, estado, prioridad, SLA y asignado de los tickets.
