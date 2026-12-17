-- ==============================================================================
-- BASE DE DATOS SUPABASE: SISTEMA MAGARETTO
-- Control de Empaque de Cajas, Picking y Liquidación a Destajo
-- Formato de Código de Barra (7 Dígitos: [3d Calidad][4d Personal]) + Seguridad y Roles
-- Proyecto: dalhlqamxzmblggxffnt (Magaretto)
-- ==============================================================================

-- 1. EXTENSIONES NECESARIAS
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 2. TABLA DE CONFIGURACIÓN DEL SISTEMA
CREATE TABLE IF NOT EXISTS public.configuracion (
    id TEXT PRIMARY KEY DEFAULT 'general',
    nombre_empresa TEXT NOT NULL DEFAULT 'Magaretto - Control de Empaque y Picking',
    tarifa_por_caja_default NUMERIC(10, 2) NOT NULL DEFAULT 1600.00,
    moneda_simbolo TEXT NOT NULL DEFAULT '$',
    tolerancia_duplicado_segundos INT NOT NULL DEFAULT 5,
    envase_primera TEXT DEFAULT '10KG',
    envase_segunda TEXT DEFAULT '10KG',
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

INSERT INTO public.configuracion (id, nombre_empresa, tarifa_por_caja_default, moneda_simbolo, tolerancia_duplicado_segundos, envase_primera, envase_segunda)
VALUES ('general', 'Magaretto - Control de Empaque y Picking', 1600.00, '$', 5, '10KG', '10KG')
ON CONFLICT (id) DO UPDATE SET nombre_empresa = EXCLUDED.nombre_empresa;

-- 3. CATÁLOGO DE CALIDADES DE PRODUCTO
CREATE TABLE IF NOT EXISTS public.calidades_producto (
    codigo VARCHAR(20) PRIMARY KEY,
    nombre TEXT NOT NULL,
    descripcion TEXT,
    activo BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

INSERT INTO public.calidades_producto (codigo, nombre, descripcion)
VALUES 
    ('000', 'Primera', 'Calidad Primera (000)'),
    ('002', 'Segunda', 'Calidad Segunda (002)'),
    ('003', 'Araña', 'Calidad Araña (003)'),
    ('01', 'Primera', 'Calidad 1 (Selección Primera legacy)'),
    ('02', 'Segunda', 'Calidad 2 (Selección Segunda legacy)'),
    ('03', 'Araña', 'Calidad 3 (Selección Araña legacy)'),
    ('DESCARTE', 'Descarte', 'Cajas de Descarte Manual'),
    ('DS', 'Descarte', 'Descarte Abreviado')
ON CONFLICT (codigo) DO UPDATE SET nombre = EXCLUDED.nombre, descripcion = EXCLUDED.descripcion;

-- 4. CATÁLOGO DE ENVASES DISPONIBLES PARA JORNADA
CREATE TABLE IF NOT EXISTS public.tipos_caja (
    codigo VARCHAR(20) PRIMARY KEY,
    nombre TEXT NOT NULL,
    capacidad_kg NUMERIC(6, 2) DEFAULT 10.00,
    descripcion TEXT,
    activo BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

INSERT INTO public.tipos_caja (codigo, nombre, capacidad_kg, descripcion)
VALUES 
    ('10KG', 'CAJA 10 KG', 10.00, 'Caja de 10 Kilogramos para empaque estándar'),
    ('13LB', 'CAJA 13 LIBRAS', 5.90, 'Caja de 13 Libras para exportación'),
    ('BOLSA20', 'BOLSA 20 KG', 20.00, 'Bolsa de 20 Kilogramos para segunda / granel')
ON CONFLICT (codigo) DO UPDATE SET nombre = EXCLUDED.nombre, capacidad_kg = EXCLUDED.capacidad_kg;

-- 5. TABLA DE EMPLEADOS / EMPACADORES (CON CÓDIGO DE BARRAS)
CREATE TABLE IF NOT EXISTS public.empleados (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    codigo_empleado VARCHAR(10) UNIQUE NOT NULL,
    nombre TEXT,
    apellido TEXT,
    nombre_completo TEXT NOT NULL,
    dni_rut TEXT,
    telefono TEXT,
    domicilio TEXT,
    tipo_personal TEXT NOT NULL DEFAULT 'empacador' CHECK (tipo_personal IN ('empacador', 'jornalizado')),
    tarifa_personalizada NUMERIC(10, 2),
    activo BOOLEAN DEFAULT TRUE,
    notas TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 5B. TABLA SEPARADA DE JORNALEROS (SIN CÓDIGO DE EMPACADOR / SIN IMPRESIÓN DE ETIQUETAS)
CREATE TABLE IF NOT EXISTS public.jornaleros (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    nombre_completo TEXT NOT NULL,
    dni_rut TEXT,
    telefono TEXT,
    domicilio TEXT,
    activo BOOLEAN DEFAULT TRUE,
    notas TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

INSERT INTO public.empleados (codigo_empleado, nombre_completo, dni_rut, telefono, tarifa_personalizada)
VALUES 
    ('0101', 'Juan Carlos Mendoza', '28.450.123', '+54 9 261 455-1122', 150.00),
    ('0102', 'María Elena Gómez', '30.124.789', '+54 9 261 455-2233', 150.00),
    ('0103', 'Pedro Antonio López', '27.890.456', '+54 9 261 455-3344', 160.00),
    ('0104', 'Rosaura Benítez', '32.654.987', '+54 9 261 455-4455', 150.00),
    ('0121', 'Carlos Rodríguez (Ejemplo 0121)', '31.852.963', '+54 9 261 455-7788', 150.00)
ON CONFLICT (codigo_empleado) DO NOTHING;

-- 6. TABLA DE USUARIOS DEL SISTEMA Y ROLES (RBAC)
CREATE TABLE IF NOT EXISTS public.usuarios_sistema (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    username TEXT UNIQUE NOT NULL,
    nombre_completo TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    rol TEXT NOT NULL CHECK (rol IN ('Administrador', 'Admin Escáneres', 'Ejecutivo', 'RRHH', 'Usuario')),
    activo BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

INSERT INTO public.usuarios_sistema (username, nombre_completo, password_hash, rol, activo)
VALUES 
    -- admin / magaretto2026 (también acepta vete2026 y admin2026)
    ('admin', 'Administrador General Magaretto', '8fb05ad764196bb1ebd6305e1242cea66965e52f0584ad54db39d85596c7c219', 'Administrador', true),
    -- ejecutivo / ejecutivo2026
    ('ejecutivo', 'Dirección Ejecutiva', 'c1a0286d7a9093f1eb4d06339654f548d101ccd24a5c92a14efd64116fa8696d', 'Ejecutivo', true),
    -- rrhh / rrhh2026
    ('rrhh', 'Recursos Humanos', '20e60c92cadd6d8a7fb5d07a7ccf1f0560e42974f597ac963e65e3f92158750b', 'RRHH', true),
    -- operador / operador123
    ('operador', 'Operador de Empaque', '1725165c9a0b3698a3d01016e0d8205155820b8d7f21835ca64c0f81c728d880', 'Usuario', true)
ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash;

-- 7. TABLA DE REGISTRO DE CAJAS ESCANEADAS
CREATE TABLE IF NOT EXISTS public.registros_cajas (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    empleado_id UUID REFERENCES public.empleados(id) ON DELETE SET NULL,
    codigo_barra_leido VARCHAR(32) NOT NULL,
    codigo_empleado_extraido VARCHAR(4),
    codigo_calidad VARCHAR(20) DEFAULT '000',
    nombre_calidad TEXT DEFAULT 'Primera',
    codigo_tipo_caja VARCHAR(20) DEFAULT '10KG',
    nombre_tipo_caja TEXT DEFAULT 'CAJA 10 KG',
    numero_correlativo VARCHAR(10),
    empleado_nombre_snapshot TEXT NOT NULL,
    tarifa_aplicada NUMERIC(10, 2) NOT NULL DEFAULT 1600.00,
    fecha_hora TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    fecha_dia DATE DEFAULT CURRENT_DATE,
    turno TEXT DEFAULT 'Mañana',
    linea_empaque TEXT DEFAULT 'Línea 1',
    origen_dispositivo TEXT DEFAULT 'Pistola USB',
    productor_id UUID REFERENCES public.finca_productores(id) ON DELETE SET NULL,
    productor_nombre TEXT,
    duplicado_historico_previo BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 8. ÍNDICES DE ALTO RENDIMIENTO Y RESTRICCIÓN ATÓMICA ANTI-DUPLICADOS
CREATE INDEX IF NOT EXISTS idx_empleados_codigo ON public.empleados (codigo_empleado);
CREATE INDEX IF NOT EXISTS idx_usuarios_username ON public.usuarios_sistema (LOWER(username));
CREATE INDEX IF NOT EXISTS idx_registros_fecha_dia ON public.registros_cajas (fecha_dia);
CREATE INDEX IF NOT EXISTS idx_registros_fecha_hora ON public.registros_cajas (fecha_hora DESC);
CREATE INDEX IF NOT EXISTS idx_registros_emp_extraido ON public.registros_cajas (codigo_empleado_extraido);
CREATE INDEX IF NOT EXISTS idx_registros_calidad ON public.registros_cajas (codigo_calidad);
CREATE INDEX IF NOT EXISTS idx_registros_tipo_caja ON public.registros_cajas (codigo_tipo_caja);
CREATE INDEX IF NOT EXISTS idx_registros_correlativo ON public.registros_cajas (numero_correlativo);
CREATE INDEX IF NOT EXISTS idx_registros_dia_correlativo ON public.registros_cajas (fecha_dia, numero_correlativo);
CREATE INDEX IF NOT EXISTS idx_registros_codigo_leido ON public.registros_cajas (codigo_barra_leido);
CREATE INDEX IF NOT EXISTS idx_registros_cajas_productor ON public.registros_cajas (productor_id, fecha_hora DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_registros_cajas_picking_box_global
ON public.registros_cajas (codigo_barra_leido)
WHERE duplicado_historico_previo = FALSE
  AND COALESCE(codigo_calidad, '') NOT IN ('DS', 'DESCARTE');

CREATE OR REPLACE FUNCTION public.registrar_caja_atomica(
  p_empleado_id UUID DEFAULT NULL,
  p_codigo_barra_leido TEXT DEFAULT '',
  p_codigo_empleado_extraido TEXT DEFAULT NULL,
  p_codigo_calidad TEXT DEFAULT '1',
  p_nombre_calidad TEXT DEFAULT 'Categoría 1',
  p_codigo_tipo_caja TEXT DEFAULT '10KG',
  p_nombre_tipo_caja TEXT DEFAULT 'Caja 10 kgs.',
  p_numero_correlativo TEXT DEFAULT NULL,
  p_empleado_nombre_snapshot TEXT DEFAULT 'Empacador',
  p_tarifa_aplicada NUMERIC DEFAULT 1600.00,
  p_fecha_hora TIMESTAMPTZ DEFAULT NOW(),
  p_fecha_dia DATE DEFAULT CURRENT_DATE,
  p_turno TEXT DEFAULT 'Mañana',
  p_linea_empaque TEXT DEFAULT 'Línea 1',
  p_origen_dispositivo TEXT DEFAULT 'Pistola USB',
  p_productor_id UUID DEFAULT NULL,
  p_productor_nombre TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_code VARCHAR(32);
  v_calidad VARCHAR(20);
  v_tipo_caja VARCHAR(20);
  v_fecha_dia DATE;
  v_fecha_hora TIMESTAMPTZ;
  v_row public.registros_cajas%ROWTYPE;
BEGIN
  v_clean_code := LEFT(UPPER(TRIM(COALESCE(p_codigo_barra_leido, ''))), 32);
  IF v_clean_code = '' THEN
    RETURN jsonb_build_object('inserted', FALSE, 'reason', 'empty_code', 'record', NULL);
  END IF;

  v_calidad := LEFT(UPPER(TRIM(COALESCE(p_codigo_calidad, '1'))), 20);
  IF v_calidad = 'DESCARTE' THEN v_calidad := 'DS'; END IF;
  v_tipo_caja := LEFT(COALESCE(p_codigo_tipo_caja, '10KG'), 20);
  v_fecha_hora := COALESCE(p_fecha_hora, NOW());
  v_fecha_dia := COALESCE(p_fecha_dia, (v_fecha_hora AT TIME ZONE 'America/Argentina/Tucuman')::DATE);

  BEGIN
    INSERT INTO public.registros_cajas (
      empleado_id, codigo_barra_leido, codigo_empleado_extraido,
      codigo_calidad, nombre_calidad, codigo_tipo_caja, nombre_tipo_caja,
      numero_correlativo, empleado_nombre_snapshot, tarifa_aplicada,
      fecha_hora, fecha_dia, turno, linea_empaque, origen_dispositivo,
      productor_id, productor_nombre, duplicado_historico_previo
    )
    VALUES (
      p_empleado_id, v_clean_code, LEFT(NULLIF(TRIM(COALESCE(p_codigo_empleado_extraido, '')), ''), 4),
      v_calidad, COALESCE(p_nombre_calidad, 'Categoría 1'), v_tipo_caja, COALESCE(p_nombre_tipo_caja, 'Caja 10 kgs.'),
      LEFT(NULLIF(TRIM(COALESCE(p_numero_correlativo, '')), ''), 10),
      COALESCE(NULLIF(TRIM(COALESCE(p_empleado_nombre_snapshot, '')), ''), 'Empacador'),
      COALESCE(p_tarifa_aplicada, 0.00), v_fecha_hora, v_fecha_dia,
      COALESCE(p_turno, 'Mañana'), COALESCE(p_linea_empaque, 'Línea 1'),
      COALESCE(p_origen_dispositivo, 'Pistola USB'),
      p_productor_id, LEFT(NULLIF(TRIM(COALESCE(p_productor_nombre, '')), ''), 160),
      FALSE
    )
    ON CONFLICT (codigo_barra_leido)
    WHERE duplicado_historico_previo = FALSE
      AND COALESCE(codigo_calidad, '') NOT IN ('DS', 'DESCARTE')
    DO NOTHING
    RETURNING * INTO v_row;
  EXCEPTION
    WHEN foreign_key_violation THEN
      INSERT INTO public.registros_cajas (
        empleado_id, codigo_barra_leido, codigo_empleado_extraido,
        codigo_calidad, nombre_calidad, codigo_tipo_caja, nombre_tipo_caja,
        numero_correlativo, empleado_nombre_snapshot, tarifa_aplicada,
        fecha_hora, fecha_dia, turno, linea_empaque, origen_dispositivo,
        productor_id, productor_nombre, duplicado_historico_previo
      )
      VALUES (
        NULL, v_clean_code, LEFT(NULLIF(TRIM(COALESCE(p_codigo_empleado_extraido, '')), ''), 4),
        v_calidad, COALESCE(p_nombre_calidad, 'Categoría 1'), v_tipo_caja, COALESCE(p_nombre_tipo_caja, 'Caja 10 kgs.'),
        LEFT(NULLIF(TRIM(COALESCE(p_numero_correlativo, '')), ''), 10),
        COALESCE(NULLIF(TRIM(COALESCE(p_empleado_nombre_snapshot, '')), ''), 'Empacador'),
        COALESCE(p_tarifa_aplicada, 0.00), v_fecha_hora, v_fecha_dia,
        COALESCE(p_turno, 'Mañana'), COALESCE(p_linea_empaque, 'Línea 1'),
        COALESCE(p_origen_dispositivo, 'Pistola USB'),
        NULL, LEFT(NULLIF(TRIM(COALESCE(p_productor_nombre, '')), ''), 160),
        FALSE
      )
      ON CONFLICT (codigo_barra_leido)
      WHERE duplicado_historico_previo = FALSE
        AND COALESCE(codigo_calidad, '') NOT IN ('DS', 'DESCARTE')
      DO NOTHING
      RETURNING * INTO v_row;
  END;

  IF v_row.id IS NOT NULL THEN
    RETURN jsonb_build_object('inserted', TRUE, 'reason', 'inserted', 'record', to_jsonb(v_row));
  END IF;
  RETURN jsonb_build_object('inserted', FALSE, 'reason', 'duplicate_conflict', 'record', NULL);
END;
$$;

GRANT EXECUTE ON FUNCTION public.registrar_caja_atomica(
  UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, TIMESTAMPTZ, DATE, TEXT, TEXT, TEXT, UUID, TEXT
) TO anon, authenticated;

-- 8B. CORRELATIVOS DE ETIQUETAS POR EMPACADOR (INICIAN EN 0 Y RESERVAN ATÓMICAMENTE AL IMPRIMIR)
CREATE TABLE IF NOT EXISTS public.etiquetas_correlativos_empleado (
  codigo_empleado TEXT PRIMARY KEY,
  ultimo_correlativo INTEGER NOT NULL DEFAULT 0 CHECK (ultimo_correlativo >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.etiquetas_correlativos_empleado ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'etiquetas_correlativos_empleado'
      AND policyname = 'etiquetas_corr_select_all'
  ) THEN
    CREATE POLICY etiquetas_corr_select_all
      ON public.etiquetas_correlativos_empleado
      FOR SELECT
      TO anon, authenticated
      USING (TRUE);
  END IF;
END $$;

GRANT SELECT ON public.etiquetas_correlativos_empleado TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.reservar_correlativos_etiqueta(
  p_codigo_empleado TEXT,
  p_cantidad INTEGER DEFAULT 1
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_emp_code TEXT;
  v_qty INTEGER;
  v_ultimo INTEGER;
  v_start INTEGER;
BEGIN
  v_emp_code := UPPER(TRIM(COALESCE(p_codigo_empleado, '')));
  IF v_emp_code = '' THEN
    RAISE EXCEPTION 'codigo_empleado requerido';
  END IF;
  IF v_emp_code ~ '^[0-9]+$' AND LENGTH(v_emp_code) < 4 THEN
    v_emp_code := LPAD(v_emp_code, 4, '0');
  END IF;

  v_qty := GREATEST(1, LEAST(5000, COALESCE(p_cantidad, 1)));

  INSERT INTO public.etiquetas_correlativos_empleado (codigo_empleado, ultimo_correlativo, updated_at)
  VALUES (v_emp_code, v_qty, NOW())
  ON CONFLICT (codigo_empleado)
  DO UPDATE SET
    ultimo_correlativo = public.etiquetas_correlativos_empleado.ultimo_correlativo + EXCLUDED.ultimo_correlativo,
    updated_at = NOW()
  RETURNING ultimo_correlativo INTO v_ultimo;

  v_start := v_ultimo - v_qty + 1;

  RETURN jsonb_build_object(
    'codigo_empleado', v_emp_code,
    'corr_start', v_start,
    'corr_end', v_ultimo,
    'ultimo_correlativo', v_ultimo
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.reservar_correlativos_etiqueta(TEXT, INTEGER) TO anon, authenticated;

-- 8C. BANDEJA EN SUPABASE PARA LECTURAS RECHAZADAS / OBSERVADAS (SIN OFFLINE)
CREATE TABLE IF NOT EXISTS public.escaneos_observados (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  codigo_barra_leido VARCHAR(64) NOT NULL,
  codigo_raw TEXT,
  motivo_rechazo TEXT NOT NULL,
  detalle_motivo TEXT,
  codigo_empleado_extraido VARCHAR(12),
  codigo_calidad VARCHAR(20),
  calibre VARCHAR(12),
  numero_correlativo VARCHAR(12),
  linea_empaque TEXT DEFAULT 'Zona 1',
  origen_dispositivo TEXT DEFAULT 'Pistola USB',
  fecha_hora TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  fecha_dia DATE NOT NULL DEFAULT CURRENT_DATE,
  turno TEXT DEFAULT 'Mañana',
  estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'reprocesada', 'descartada')),
  registro_caja_id UUID REFERENCES public.registros_cajas(id) ON DELETE SET NULL,
  resuelto_at TIMESTAMPTZ,
  resuelto_por TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_escaneos_observados_pendiente_code
ON public.escaneos_observados (codigo_barra_leido)
WHERE estado = 'pendiente';

CREATE INDEX IF NOT EXISTS idx_escaneos_observados_estado_fecha
ON public.escaneos_observados (estado, fecha_hora DESC);

ALTER TABLE public.escaneos_observados ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'escaneos_observados' AND policyname = 'escaneos_observados_all'
  ) THEN
    CREATE POLICY escaneos_observados_all
      ON public.escaneos_observados
      FOR ALL
      TO anon, authenticated
      USING (TRUE)
      WITH CHECK (TRUE);
  END IF;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.escaneos_observados TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.registrar_escaneo_observado(
  p_codigo_barra_leido TEXT,
  p_codigo_raw TEXT DEFAULT NULL,
  p_motivo_rechazo TEXT DEFAULT 'error_validacion',
  p_detalle_motivo TEXT DEFAULT NULL,
  p_codigo_empleado_extraido TEXT DEFAULT NULL,
  p_codigo_calidad TEXT DEFAULT NULL,
  p_calibre TEXT DEFAULT NULL,
  p_numero_correlativo TEXT DEFAULT NULL,
  p_linea_empaque TEXT DEFAULT 'Zona 1',
  p_origen_dispositivo TEXT DEFAULT 'Pistola USB',
  p_fecha_hora TIMESTAMPTZ DEFAULT NOW(),
  p_fecha_dia DATE DEFAULT CURRENT_DATE,
  p_turno TEXT DEFAULT 'Mañana'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_code VARCHAR(64);
  v_row public.escaneos_observados%ROWTYPE;
BEGIN
  v_code := LEFT(UPPER(TRIM(COALESCE(p_codigo_barra_leido, ''))), 64);
  IF v_code = '' THEN
    RETURN jsonb_build_object('inserted', FALSE, 'reason', 'empty_code', 'record', NULL);
  END IF;

  INSERT INTO public.escaneos_observados (
    codigo_barra_leido, codigo_raw, motivo_rechazo, detalle_motivo,
    codigo_empleado_extraido, codigo_calidad, calibre, numero_correlativo,
    linea_empaque, origen_dispositivo, fecha_hora, fecha_dia, turno, estado
  )
  VALUES (
    v_code, COALESCE(p_codigo_raw, v_code),
    COALESCE(NULLIF(TRIM(p_motivo_rechazo), ''), 'error_validacion'), p_detalle_motivo,
    LEFT(NULLIF(TRIM(COALESCE(p_codigo_empleado_extraido, '')), ''), 12),
    LEFT(NULLIF(TRIM(COALESCE(p_codigo_calidad, '')), ''), 20),
    LEFT(NULLIF(TRIM(COALESCE(p_calibre, '')), ''), 12),
    LEFT(NULLIF(TRIM(COALESCE(p_numero_correlativo, '')), ''), 12),
    COALESCE(NULLIF(TRIM(COALESCE(p_linea_empaque, '')), ''), 'Zona 1'),
    COALESCE(NULLIF(TRIM(COALESCE(p_origen_dispositivo, '')), ''), 'Pistola USB'),
    COALESCE(p_fecha_hora, NOW()), COALESCE(p_fecha_dia, CURRENT_DATE),
    COALESCE(NULLIF(TRIM(COALESCE(p_turno, '')), ''), 'Mañana'), 'pendiente'
  )
  ON CONFLICT (codigo_barra_leido)
  WHERE estado = 'pendiente'
  DO NOTHING
  RETURNING * INTO v_row;

  IF v_row.id IS NOT NULL THEN
    RETURN jsonb_build_object('inserted', TRUE, 'reason', 'inserted', 'record', to_jsonb(v_row));
  END IF;
  RETURN jsonb_build_object('inserted', FALSE, 'reason', 'already_pending', 'record', NULL);
END;
$$;

GRANT EXECUTE ON FUNCTION public.registrar_escaneo_observado(
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, DATE, TEXT
) TO anon, authenticated;

-- 8D. HISTORIAL DE IMPRESIÓN DE ETIQUETAS Y CONCILIACIÓN VS CAJAS ESCANEADAS
CREATE TABLE IF NOT EXISTS public.etiquetas_lotes_impresion (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  codigo_empleado TEXT NOT NULL,
  empleado_nombre TEXT NOT NULL,
  codigo_calidad TEXT NOT NULL,
  nombre_calidad TEXT NOT NULL,
  calibre TEXT,
  calibre_nombre TEXT,
  envase TEXT,
  corr_desde INTEGER NOT NULL,
  corr_hasta INTEGER NOT NULL,
  cantidad INTEGER NOT NULL CHECK (cantidad >= 1),
  primer_codigo TEXT NOT NULL,
  ultimo_codigo TEXT NOT NULL,
  canal TEXT NOT NULL DEFAULT 'Driver Windows',
  impreso_por TEXT,
  fecha_dia DATE NOT NULL DEFAULT (NOW() AT TIME ZONE 'America/Argentina/Tucuman')::DATE,
  turno TEXT NOT NULL DEFAULT 'Mañana',
  notas TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_etiquetas_lotes_fecha ON public.etiquetas_lotes_impresion (fecha_dia DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_etiquetas_lotes_emp ON public.etiquetas_lotes_impresion (codigo_empleado, fecha_dia DESC);

CREATE TABLE IF NOT EXISTS public.etiquetas_emitidas (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  lote_id UUID NOT NULL REFERENCES public.etiquetas_lotes_impresion(id) ON DELETE CASCADE,
  codigo_barra TEXT NOT NULL UNIQUE,
  codigo_empleado TEXT NOT NULL,
  empleado_nombre TEXT NOT NULL,
  codigo_calidad TEXT NOT NULL,
  nombre_calidad TEXT NOT NULL,
  calibre TEXT,
  calibre_nombre TEXT,
  correlativo INTEGER NOT NULL,
  correlativo_str TEXT NOT NULL,
  fecha_impresion DATE NOT NULL DEFAULT (NOW() AT TIME ZONE 'America/Argentina/Tucuman')::DATE,
  estado TEXT NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente', 'anulada')),
  anulada_at TIMESTAMPTZ,
  anulada_por TEXT,
  motivo_anulacion TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_etiquetas_emitidas_lote ON public.etiquetas_emitidas (lote_id, correlativo ASC);
CREATE INDEX IF NOT EXISTS idx_etiquetas_emitidas_emp ON public.etiquetas_emitidas (codigo_empleado, correlativo DESC);
CREATE INDEX IF NOT EXISTS idx_etiquetas_emitidas_fecha ON public.etiquetas_emitidas (fecha_impresion DESC);

ALTER TABLE public.etiquetas_lotes_impresion ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.etiquetas_emitidas ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'etiquetas_lotes_impresion' AND policyname = 'etiquetas_lotes_all'
  ) THEN
    CREATE POLICY etiquetas_lotes_all
      ON public.etiquetas_lotes_impresion
      FOR ALL TO anon, authenticated USING (TRUE) WITH CHECK (TRUE);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'etiquetas_emitidas' AND policyname = 'etiquetas_emitidas_all'
  ) THEN
    CREATE POLICY etiquetas_emitidas_all
      ON public.etiquetas_emitidas
      FOR ALL TO anon, authenticated USING (TRUE) WITH CHECK (TRUE);
  END IF;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.etiquetas_lotes_impresion TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.etiquetas_emitidas TO anon, authenticated;

-- 9. VISTAS ANALÍTICAS PARA RECURSOS HUMANOS Y PRODUCCIÓN
CREATE OR REPLACE VIEW public.v_resumen_hoy AS
SELECT 
    e.id AS empleado_id,
    e.codigo_empleado,
    e.nombre_completo,
    COUNT(r.id) AS total_cajas_hoy,
    COALESCE(SUM(r.tarifa_aplicada), 0) AS total_a_pagar_hoy,
    MAX(r.fecha_hora) AS ultima_caja_hora
FROM public.empleados e
LEFT JOIN public.registros_cajas r 
    ON e.id = r.empleado_id AND r.fecha_dia = CURRENT_DATE
WHERE e.activo = TRUE
GROUP BY e.id, e.codigo_empleado, e.nombre_completo
ORDER BY total_cajas_hoy DESC, e.nombre_completo ASC;

CREATE OR REPLACE VIEW public.v_produccion_calidad_caja AS
SELECT 
    r.fecha_dia,
    r.codigo_calidad,
    r.nombre_calidad,
    r.codigo_tipo_caja,
    r.nombre_tipo_caja,
    COUNT(r.id) AS total_cajas,
    COUNT(DISTINCT r.empleado_id) AS total_empacadores
FROM public.registros_cajas r
GROUP BY r.fecha_dia, r.codigo_calidad, r.nombre_calidad, r.codigo_tipo_caja, r.nombre_tipo_caja
ORDER BY r.fecha_dia DESC, total_cajas DESC;

CREATE OR REPLACE VIEW public.v_resumen_liquidaciones AS
SELECT 
    r.fecha_dia,
    e.id AS empleado_id,
    e.codigo_empleado,
    e.nombre_completo,
    COUNT(r.id) AS total_cajas,
    SUM(r.tarifa_aplicada) AS total_monto,
    MIN(r.fecha_hora) AS primer_escaneo,
    MAX(r.fecha_hora) AS ultimo_escaneo
FROM public.registros_cajas r
JOIN public.empleados e ON r.empleado_id = e.id
GROUP BY r.fecha_dia, e.id, e.codigo_empleado, e.nombre_completo
ORDER BY r.fecha_dia DESC, total_cajas DESC;

-- 10. HABILITAR ROW LEVEL SECURITY (RLS) Y POLÍTICAS PÚBLICAS
ALTER TABLE public.configuracion ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.calidades_producto ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tipos_caja ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.empleados ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.usuarios_sistema ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.registros_cajas ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Permitir configuracion" ON public.configuracion;
CREATE POLICY "Permitir configuracion" ON public.configuracion FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Permitir calidades" ON public.calidades_producto;
CREATE POLICY "Permitir calidades" ON public.calidades_producto FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Permitir tipos_caja" ON public.tipos_caja;
CREATE POLICY "Permitir tipos_caja" ON public.tipos_caja FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Permitir empleados" ON public.empleados;
CREATE POLICY "Permitir empleados" ON public.empleados FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Permitir usuarios" ON public.usuarios_sistema;
CREATE POLICY "Permitir usuarios" ON public.usuarios_sistema FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Permitir registros" ON public.registros_cajas;
CREATE POLICY "Permitir registros" ON public.registros_cajas FOR ALL USING (true) WITH CHECK (true);

-- 11. PERMISOS SQL PARA ROLES DE SUPABASE (anon, authenticated, service_role)
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL ROUTINES IN SCHEMA public TO anon, authenticated, service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON ROUTINES TO anon, authenticated, service_role;

-- 12. HABILITAR REALTIME EN SUPABASE
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    CREATE PUBLICATION supabase_realtime;
  END IF;
END $$;

DO $$
DECLARE
  tbl text;
  tablas text[] := ARRAY['registros_cajas', 'empleados', 'configuracion', 'calidades_producto', 'tipos_caja', 'usuarios_sistema', 'etiquetas_lotes_impresion', 'etiquetas_emitidas'];
BEGIN
  FOREACH tbl IN ARRAY tablas LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables 
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = tbl
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
    END IF;
  END LOOP;
END $$;

SELECT 'Base de datos MAGARETTO configurada exitosamente con módulo de seguridad y roles.' AS status;
