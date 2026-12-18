SET client_encoding = 'UTF8';
-- Command Center de Proyectos, Soporte y Cotizaciones · Esquema PostgreSQL (idempotente: se aplica al arrancar)

CREATE TABLE IF NOT EXISTS jira_issues (
  clave           VARCHAR(40)  PRIMARY KEY,           -- p. ej. PSA-10153
  resumen         TEXT         NOT NULL,
  estado          VARCHAR(80)  NOT NULL,              -- nombre del estado en Jira
  categoria       VARCHAR(40)  NOT NULL,              -- Por hacer / En curso / Listo
  prioridad       VARCHAR(20)  NOT NULL,
  asignado        VARCHAR(120) NOT NULL DEFAULT 'Sin asignar',
  tipo            VARCHAR(80)  NOT NULL,
  creada          DATE         NOT NULL,
  actualizada     DATE         NOT NULL,
  proyecto_clave  VARCHAR(40)  NOT NULL,
  proyecto        VARCHAR(160) NOT NULL,
  abierto         BOOLEAN      NOT NULL DEFAULT TRUE, -- FALSE cuando deja de aparecer como no cerrado en Jira
  sincronizado    TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_issues_abierto   ON jira_issues (abierto);
CREATE INDEX IF NOT EXISTS ix_issues_proyecto  ON jira_issues (proyecto_clave);
CREATE INDEX IF NOT EXISTS ix_issues_asignado  ON jira_issues (asignado);

CREATE TABLE IF NOT EXISTS sync_log (
  id         SERIAL PRIMARY KEY,
  origen     VARCHAR(20) NOT NULL,                    -- seed | jira
  tickets    INTEGER     NOT NULL,
  ejecutado  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Vista de apoyo para Power BI u otros informes
CREATE OR REPLACE VIEW v_carga_responsable AS
SELECT asignado,
       COUNT(*)                                          AS abiertos,
       COUNT(*) FILTER (WHERE prioridad = 'Highest')     AS highest,
       COUNT(*) FILTER (WHERE prioridad = 'High')        AS high,
       COUNT(*) FILTER (WHERE CURRENT_DATE - creada > 90) AS mas_90_dias
FROM jira_issues
WHERE abierto
GROUP BY asignado
ORDER BY abiertos DESC;

-- Portafolio de transformación digital: épicas de proyectos y su avance
CREATE TABLE IF NOT EXISTS jira_epics (
  clave        VARCHAR(40)  PRIMARY KEY,
  resumen      TEXT         NOT NULL,
  estado       VARCHAR(80)  NOT NULL,
  asignado     VARCHAR(120) NOT NULL DEFAULT 'Sin asignar',
  hechas       INTEGER      NOT NULL DEFAULT 0,   -- tareas hijas finalizadas
  total        INTEGER      NOT NULL DEFAULT 0,   -- tareas hijas totales
  bloqueadas   INTEGER      NOT NULL DEFAULT 0,
  vence        DATE,
  creada       DATE,
  abierta      BOOLEAN      NOT NULL DEFAULT TRUE,
  sincronizado TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- ═════════ Acceso por correo y BPM de cotizaciones ═════════
CREATE TABLE IF NOT EXISTS usuarios (
  email     VARCHAR(160) PRIMARY KEY,                 -- siempre en minúsculas
  nombre    VARCHAR(120) NOT NULL,
  rol       VARCHAR(20)  NOT NULL DEFAULT 'consulta', -- admin | gerencia | direccion | facturacion | lider | consulta
  activo    BOOLEAN      NOT NULL DEFAULT TRUE,
  creado    TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS login_codigos (
  email VARCHAR(160) PRIMARY KEY, codigo_hash CHAR(64) NOT NULL, expira TIMESTAMPTZ NOT NULL, intentos INT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sesiones (
  token_hash CHAR(64) PRIMARY KEY, email VARCHAR(160) NOT NULL REFERENCES usuarios(email), expira TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS etapas (
  codigo             VARCHAR(30) PRIMARY KEY,
  nombre             VARCHAR(80) NOT NULL,
  orden              INT NOT NULL,
  responsable_nombre VARCHAR(120),
  responsable_email  VARCHAR(160),   -- vacío en etapas del cliente: se usa el correo del cliente
  externa            BOOLEAN NOT NULL DEFAULT FALSE,
  activa             BOOLEAN NOT NULL DEFAULT TRUE
);
INSERT INTO etapas (codigo, nombre, orden, responsable_nombre, externa) VALUES
 ('elaboracion','Elaboración de la cotización',1,'Gerencia de Proyectos',FALSE),
 ('aprobacion_bpstec','Aprobación de la dirección',2,'Dirección General',FALSE),
 ('aprobacion_cliente','Aprobación del cliente',3,'Cliente',TRUE),
 ('prefactura','Prefactura firmada',4,'Facturación',FALSE),
 ('ejecucion','Ejecución del trabajo',5,'Líder responsable',FALSE),
 ('recibido_conforme','Recibido conforme del cliente',6,'Cliente',TRUE),
 ('facturacion','Facturación e-CF',7,'Facturación',FALSE),
 ('cobro','Seguimiento, cobro y recibo',8,'Facturación',FALSE)
ON CONFLICT (codigo) DO NOTHING;

CREATE TABLE IF NOT EXISTS cotizaciones (
  id                  SERIAL PRIMARY KEY,
  numero              VARCHAR(20) UNIQUE NOT NULL,          -- COT-2026-0001
  cliente             VARCHAR(160) NOT NULL,
  cliente_email       VARCHAR(160) NOT NULL,
  ticket_jira         VARCHAR(40),
  titulo              VARCHAR(200) NOT NULL,
  descripcion         TEXT,
  escenario           VARCHAR(20) NOT NULL DEFAULT 'mejora', -- mejora | emergencia
  requiere_prefactura BOOLEAN NOT NULL DEFAULT TRUE,
  items               JSONB NOT NULL DEFAULT '[]',          -- [{descripcion, horas, tarifa}]
  moneda              VARCHAR(3) NOT NULL DEFAULT 'DOP',
  itbis_pct           NUMERIC(5,2) NOT NULL DEFAULT 18,
  subtotal            NUMERIC(14,2) NOT NULL DEFAULT 0,
  itbis               NUMERIC(14,2) NOT NULL DEFAULT 0,
  total               NUMERIC(14,2) NOT NULL DEFAULT 0,
  etapa               VARCHAR(30) NOT NULL DEFAULT 'elaboracion' REFERENCES etapas(codigo),
  estado              VARCHAR(20) NOT NULL DEFAULT 'en_proceso', -- en_proceso | rechazada | cerrada
  activo              BOOLEAN NOT NULL DEFAULT TRUE,             -- FALSE = inactivada (no se borra)
  creado_por          VARCHAR(160) NOT NULL,
  creado              TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS cotizacion_eventos (
  id SERIAL PRIMARY KEY, cotizacion_id INT NOT NULL REFERENCES cotizaciones(id), etapa VARCHAR(30) NOT NULL,
  accion VARCHAR(20) NOT NULL, comentario TEXT, usuario VARCHAR(160) NOT NULL, fecha TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS cliente_tokens (
  token_hash CHAR(64) PRIMARY KEY, cotizacion_id INT NOT NULL REFERENCES cotizaciones(id), etapa VARCHAR(30) NOT NULL,
  expira TIMESTAMPTZ NOT NULL, usado BOOLEAN NOT NULL DEFAULT FALSE
);
-- Teléfonos para avisos por WhatsApp (formato internacional, p. ej. 18095551234)
ALTER TABLE usuarios     ADD COLUMN IF NOT EXISTS telefono VARCHAR(20);
ALTER TABLE etapas       ADD COLUMN IF NOT EXISTS responsable_telefono VARCHAR(20);
ALTER TABLE cotizaciones ADD COLUMN IF NOT EXISTS cliente_telefono VARCHAR(20);
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS clave_hash TEXT;  -- acceso con contraseña (scrypt)
-- Perfil: foto (imagen pequeña en data URL) y cambio de correo con sus sesiones
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS foto TEXT;
ALTER TABLE sesiones DROP CONSTRAINT IF EXISTS sesiones_email_fkey;
ALTER TABLE sesiones ADD CONSTRAINT sesiones_email_fkey FOREIGN KEY (email) REFERENCES usuarios(email) ON UPDATE CASCADE ON DELETE CASCADE;
-- Datos de la empresa (encabezado de cotizaciones, página del cliente y acceso)
CREATE TABLE IF NOT EXISTS empresa (
  id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  nombre VARCHAR(160) NOT NULL DEFAULT 'Mi empresa', rnc VARCHAR(20), direccion VARCHAR(300), telefono VARCHAR(30), correo VARCHAR(160), sitio VARCHAR(160),
  logo TEXT, contacto_nombre VARCHAR(120), contacto_cargo VARCHAR(120), contacto_telefono VARCHAR(30), contacto_correo VARCHAR(160)
);
INSERT INTO empresa (id, nombre) VALUES (1, 'Mi empresa') ON CONFLICT (id) DO NOTHING;
ALTER TABLE empresa ALTER COLUMN telefono TYPE VARCHAR(60), ALTER COLUMN contacto_telefono TYPE VARCHAR(60);
-- Marca única: nombre corto, gerente a cargo y su usuario de Jira (antes en data/branding.json)
ALTER TABLE empresa ADD COLUMN IF NOT EXISTS nombre_corto VARCHAR(80), ADD COLUMN IF NOT EXISTS gerente VARCHAR(120),
  ADD COLUMN IF NOT EXISTS gerente_cargo VARCHAR(120), ADD COLUMN IF NOT EXISTS jira_usuario VARCHAR(120);

-- ── Centro de soporte: SLA y clasificación de cada ticket (Jira Service Management) ──
ALTER TABLE jira_issues ADD COLUMN IF NOT EXISTS sla_vence TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS sla_vencido BOOLEAN,
  ADD COLUMN IF NOT EXISTS sla_pausa BOOLEAN, ADD COLUMN IF NOT EXISTS resp_vencida BOOLEAN,
  ADD COLUMN IF NOT EXISTS producto VARCHAR(200), ADD COLUMN IF NOT EXISTS lider VARCHAR(120);

-- ── Evaluación de desempeño (solo lectura de Jira; resultados provisionales sujetos a revisión humana) ──
CREATE TABLE IF NOT EXISTS des_empleados (
  id SERIAL PRIMARY KEY, jira_id VARCHAR(80) UNIQUE NOT NULL, nombre VARCHAR(120) NOT NULL,
  rol VARCHAR(40), equipo VARCHAR(80), lider VARCHAR(120), jornada_h NUMERIC(4,2) NOT NULL DEFAULT 8,
  elegible BOOLEAN NOT NULL DEFAULT FALSE, motivo_exclusion VARCHAR(200), activo BOOLEAN NOT NULL DEFAULT TRUE);
CREATE TABLE IF NOT EXISTS des_feriados (fecha DATE PRIMARY KEY, descripcion VARCHAR(120) NOT NULL, activo BOOLEAN NOT NULL DEFAULT TRUE);
CREATE TABLE IF NOT EXISTS des_ausencias (
  id SERIAL PRIMARY KEY, empleado_id INT NOT NULL REFERENCES des_empleados(id), desde DATE NOT NULL, hasta DATE NOT NULL,
  motivo VARCHAR(120) NOT NULL, activo BOOLEAN NOT NULL DEFAULT TRUE);
CREATE TABLE IF NOT EXISTS des_extracciones (
  id SERIAL PRIMARY KEY, desde DATE NOT NULL, hasta DATE NOT NULL, inicio TIMESTAMPTZ NOT NULL DEFAULT now(), fin TIMESTAMPTZ,
  estado VARCHAR(20) NOT NULL DEFAULT 'en_curso', tickets INT, worklogs INT, notas TEXT, por VARCHAR(160));
CREATE TABLE IF NOT EXISTS des_tickets (
  extraccion INT NOT NULL REFERENCES des_extracciones(id) ON DELETE CASCADE, clave VARCHAR(30) NOT NULL,
  proyecto VARCHAR(120), tipo VARCHAR(60), prioridad VARCHAR(40), estado VARCHAR(80), asignado_id VARCHAR(80),
  creada TIMESTAMPTZ, resuelta TIMESTAMPTZ, vence DATE, puntos NUMERIC, con_descripcion BOOLEAN,
  PRIMARY KEY (extraccion, clave));
CREATE TABLE IF NOT EXISTS des_worklogs (
  extraccion INT NOT NULL REFERENCES des_extracciones(id) ON DELETE CASCADE, id VARCHAR(40) NOT NULL, clave VARCHAR(30) NOT NULL,
  autor_id VARCHAR(80), inicio TIMESTAMPTZ NOT NULL, creado TIMESTAMPTZ NOT NULL, segundos INT NOT NULL,
  PRIMARY KEY (extraccion, id));
-- Enlaces de un solo uso para restablecer la contraseña por correo
CREATE TABLE IF NOT EXISTS clave_tokens (
  token_hash CHAR(64) PRIMARY KEY, email VARCHAR(160) NOT NULL REFERENCES usuarios(email) ON UPDATE CASCADE ON DELETE CASCADE,
  creado TIMESTAMPTZ NOT NULL DEFAULT now(), expira TIMESTAMPTZ NOT NULL, usado BOOLEAN NOT NULL DEFAULT FALSE);


-- ═════════ Campos de Jira para el informe de desempeño y estado de la sincronización ═════════
ALTER TABLE jira_issues ADD COLUMN IF NOT EXISTS analista        TEXT;   -- Analista_funcional (etiquetas)
ALTER TABLE jira_issues ADD COLUMN IF NOT EXISTS developer       TEXT;   -- Developer_técnico
ALTER TABLE jira_issues ADD COLUMN IF NOT EXISTS empresa_cliente TEXT;
ALTER TABLE jira_issues ADD COLUMN IF NOT EXISTS clasificacion   TEXT;   -- Clasificación de la solicitud
ALTER TABLE jira_issues ADD COLUMN IF NOT EXISTS causa           TEXT;
ALTER TABLE jira_issues ADD COLUMN IF NOT EXISTS reportero       TEXT;
ALTER TABLE jira_issues ALTER COLUMN producto TYPE TEXT;
ALTER TABLE jira_issues ALTER COLUMN lider TYPE TEXT;
ALTER TABLE sync_log ADD COLUMN IF NOT EXISTS estado  VARCHAR(10) NOT NULL DEFAULT 'ok';  -- ok | error
ALTER TABLE sync_log ADD COLUMN IF NOT EXISTS detalle TEXT;

-- Informe «Desempeño, productividad = resultado»: configuración y datos descargados de Jira por período
CREATE TABLE IF NOT EXISTS inf_config (id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1), config JSONB NOT NULL DEFAULT '{}', actualizado TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS inf_datos (
  desde DATE NOT NULL, hasta DATE NOT NULL, estado VARCHAR(12) NOT NULL DEFAULT 'en_curso', -- en_curso | listo | error
  progreso TEXT, datos JSONB, generado TIMESTAMPTZ NOT NULL DEFAULT now(), por VARCHAR(160), PRIMARY KEY (desde, hasta));

-- Varias cuentas de Jira por organización (la principal sigue en .env)
CREATE TABLE IF NOT EXISTS jira_conexiones (
  id            SERIAL PRIMARY KEY,
  nombre        VARCHAR(60)  NOT NULL,
  sitio         VARCHAR(160) NOT NULL,
  email         VARCHAR(160) NOT NULL,
  token         TEXT         NOT NULL,
  jql           TEXT,
  activa        BOOLEAN      NOT NULL DEFAULT TRUE,
  ultimo_estado TEXT,
  ultima_sync   TIMESTAMPTZ
);
ALTER TABLE jira_issues ADD COLUMN IF NOT EXISTS sitio VARCHAR(160);

-- Agenda de reunión diaria
CREATE TABLE IF NOT EXISTS reu_config (id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1), config JSONB NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS reu_envios (id SERIAL PRIMARY KEY, fecha DATE NOT NULL, detalle TEXT, enviado TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS reu_programado (fecha DATE PRIMARY KEY);

-- Historial completo de Jira: cierre, campos extra, estado de la sincronización y valores inferidos (nunca se escriben en Jira)
ALTER TABLE jira_issues ADD COLUMN IF NOT EXISTS resuelta TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS prioridad_no TEXT, ADD COLUMN IF NOT EXISTS modulo TEXT,
  ADD COLUMN IF NOT EXISTS clasif_inferida TEXT, ADD COLUMN IF NOT EXISTS clasif_confianza SMALLINT,
  ADD COLUMN IF NOT EXISTS prioridad_inferida TEXT, ADD COLUMN IF NOT EXISTS prioridad_motivo TEXT;
CREATE INDEX IF NOT EXISTS ix_issues_resuelta ON jira_issues (resuelta);
CREATE INDEX IF NOT EXISTS ix_issues_actualizada ON jira_issues (actualizada);
CREATE TABLE IF NOT EXISTS jira_sync_estado (sitio VARCHAR(160) PRIMARY KEY, completa TIMESTAMPTZ, ultima_ok TIMESTAMPTZ);

-- Agenda diaria: lo que el líder edita antes de generar las hojas (una fila por día y equipo)
CREATE TABLE IF NOT EXISTS reu_borrador (fecha DATE NOT NULL, equipo VARCHAR(80) NOT NULL, datos JSONB NOT NULL DEFAULT '{}', actualizado TIMESTAMPTZ NOT NULL DEFAULT now(), por VARCHAR(160), PRIMARY KEY (fecha, equipo));
