-- ==============================================================================
-- BASE DE DATOS SUPABASE: MÓDULO FINCA (COSECHA DE AJO Y LOGÍSTICA)
-- Tablas, Índices, Políticas RLS, Permisos y Realtime para Magaretto
-- Proyecto: dalhlqamxzmblggxffnt
-- ==============================================================================

-- 1. EXTENSIÓN UUID
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 2. TABLA DE ORÍGENES / FINCAS
CREATE TABLE IF NOT EXISTS public.finca_origenes (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    nombre VARCHAR(100) NOT NULL UNIQUE,
    descripcion TEXT,
    activo BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

INSERT INTO public.finca_origenes (nombre, descripcion)
VALUES 
    ('EL CORDÓN', 'Finca principal El Cordón'),
    ('FINCA CENTRAL', 'Finca Central'),
    ('FINCA SAN JOSÉ', 'Finca San José')
ON CONFLICT (nombre) DO NOTHING;

-- 2B. TABLA DE DESTINOS
CREATE TABLE IF NOT EXISTS public.finca_destinos (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    nombre VARCHAR(100) NOT NULL UNIQUE,
    descripcion TEXT,
    activo BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

INSERT INTO public.finca_destinos (nombre, descripcion)
VALUES
    ('GALPÓN CENTRAL', 'Planta de Empaque Principal'),
    ('CÁMARA FRIGORÍFICA', 'Cámara de Conservación'),
    ('SECADERO', 'Sector de Secado')
ON CONFLICT (nombre) DO NOTHING;

-- 3. TABLA DE PRODUCTORES DE AJO
CREATE TABLE IF NOT EXISTS public.finca_productores (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    razon_social TEXT,
    nombre_pila TEXT,
    apellido TEXT,
    nombre VARCHAR(150) NOT NULL UNIQUE,
    cuit_dni VARCHAR(30),
    telefono VARCHAR(50),
    ubicacion TEXT,
    tarifa_referencia_kilo NUMERIC(10, 2) DEFAULT 0.00,
    activo BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

INSERT INTO public.finca_productores (nombre, cuit_dni, telefono, ubicacion, tarifa_referencia_kilo)
VALUES 
    ('Productor Ejemplo 1', '20-30405060-7', '+54 9 261 555-0101', 'Lavalle, Mendoza', 450.00),
    ('Productor Ejemplo 2', '20-31415161-8', '+54 9 261 555-0102', 'San Carlos, Mendoza', 450.00)
ON CONFLICT (nombre) DO NOTHING;

-- 4. TABLA DE FLETEROS Y TRANSPORTE
CREATE TABLE IF NOT EXISTS public.finca_fleteros (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    nombre VARCHAR(150) NOT NULL UNIQUE,
    cuit VARCHAR(30),
    telefono VARCHAR(50),
    patente_habitual VARCHAR(20),
    tipo_camion_habitual VARCHAR(50) DEFAULT 'Batea',
    tarifa_referencia NUMERIC(10, 2) DEFAULT 0.00,
    activo BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

INSERT INTO public.finca_fleteros (nombre, cuit, telefono, patente_habitual, tipo_camion_habitual, tarifa_referencia)
VALUES 
    ('Transporte García', '30-65432109-8', '+54 9 261 555-0201', 'AF 123 CD', 'Batea', 35.00),
    ('Logística Los Andes', '30-76543210-9', '+54 9 261 555-0202', 'AE 987 ZY', 'Equipo', 32.00)
ON CONFLICT (nombre) DO NOTHING;

-- 5. TABLA PRINCIPAL: MOVIMIENTOS EN FINCA (COSECHA, PESADAS Y REMITOS)
CREATE TABLE IF NOT EXISTS public.finca_movimientos (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    fecha_movimiento DATE NOT NULL DEFAULT CURRENT_DATE,
    mes_del_anio INT NOT NULL DEFAULT EXTRACT(MONTH FROM CURRENT_DATE),
    scan_pesada_url TEXT,
    scan_codigo VARCHAR(100),
    tipo_operacion VARCHAR(60) NOT NULL,
    encargado_corte VARCHAR(120),
    deposito_caballete VARCHAR(120),
    origen VARCHAR(100) NOT NULL DEFAULT 'EL CORDÓN',
    destino VARCHAR(100),
    numero_remito VARCHAR(60),
    productor_id UUID REFERENCES public.finca_productores(id) ON DELETE SET NULL,
    productor_nombre VARCHAR(150) NOT NULL,
    variedad VARCHAR(50) NOT NULL,
    tipo_ajo VARCHAR(50) NOT NULL,
    caracteristicas VARCHAR(50) DEFAULT 'Bueno',
    estado_ajo VARCHAR(50) NOT NULL,
    tipo_problema TEXT[],
    tipo_mercaderia VARCHAR(50) NOT NULL,
    cantidad_cajas NUMERIC(10, 2),
    peso_cajas NUMERIC(10, 2),
    foto_pesada_finca_url TEXT,
    kilos_netos_finca NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    porcentaje_descuento_finca NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
    kilos_liquidados NUMERIC(12, 2) GENERATED ALWAYS AS (
        ROUND(kilos_netos_finca * (1.00 - (porcentaje_descuento_finca / 100.00)), 2)
    ) STORED,
    observaciones TEXT,
    fletero_id UUID REFERENCES public.finca_fleteros(id) ON DELETE SET NULL,
    fletero_nombre VARCHAR(150),
    nro_remito_balanza VARCHAR(60),
    patente_camion VARCHAR(30),
    patente_acoplado VARCHAR(30),
    tipo_camion VARCHAR(50),
    foto_dtve_1_url TEXT,
    foto_dtve_2_url TEXT,
    firma_encargado_corte_url TEXT,
    firma_personal_corte_url TEXT,
    precio_por_kilo NUMERIC(10, 2) DEFAULT 0.00,
    precio_total NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
    tarifa_flete NUMERIC(12, 2) DEFAULT 0.00,
    total_flete NUMERIC(12, 2) DEFAULT 0.00,
    temporada VARCHAR(10) NOT NULL DEFAULT '2026',
    estado_liquidacion_productor VARCHAR(30) DEFAULT 'Pendiente',
    estado_liquidacion_fletero VARCHAR(30) DEFAULT 'Pendiente',
    creado_por VARCHAR(100) DEFAULT 'operador',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Compatibilidad con columnas dinámicas (si la tabla ya existía):
ALTER TABLE public.finca_movimientos ADD COLUMN IF NOT EXISTS cantidad_cajas NUMERIC(10, 2);
ALTER TABLE public.finca_movimientos ADD COLUMN IF NOT EXISTS peso_cajas NUMERIC(10, 2);
ALTER TABLE public.finca_movimientos ADD COLUMN IF NOT EXISTS encargado_corte VARCHAR(120);
ALTER TABLE public.finca_movimientos ADD COLUMN IF NOT EXISTS deposito_caballete VARCHAR(120);
ALTER TABLE public.finca_movimientos ADD COLUMN IF NOT EXISTS destino VARCHAR(100);
ALTER TABLE public.finca_movimientos ADD COLUMN IF NOT EXISTS caracteristicas VARCHAR(50) DEFAULT 'Bueno';
ALTER TABLE public.finca_movimientos ADD COLUMN IF NOT EXISTS nro_remito_balanza VARCHAR(60);
ALTER TABLE public.finca_movimientos ADD COLUMN IF NOT EXISTS patente_acoplado VARCHAR(30);
ALTER TABLE public.finca_movimientos ADD COLUMN IF NOT EXISTS firma_encargado_corte_url TEXT;
ALTER TABLE public.finca_movimientos ADD COLUMN IF NOT EXISTS firma_personal_corte_url TEXT;

-- 6. ÍNDICES DE ALTO RENDIMIENTO
CREATE INDEX IF NOT EXISTS idx_finca_mov_fecha ON public.finca_movimientos (fecha_movimiento DESC);
CREATE INDEX IF NOT EXISTS idx_finca_mov_temporada ON public.finca_movimientos (temporada);
CREATE INDEX IF NOT EXISTS idx_finca_mov_productor ON public.finca_movimientos (productor_nombre);
CREATE INDEX IF NOT EXISTS idx_finca_mov_fletero ON public.finca_movimientos (fletero_nombre);
CREATE INDEX IF NOT EXISTS idx_finca_mov_variedad ON public.finca_movimientos (variedad);
CREATE INDEX IF NOT EXISTS idx_finca_mov_operacion ON public.finca_movimientos (tipo_operacion);
CREATE INDEX IF NOT EXISTS idx_finca_mov_remito ON public.finca_movimientos (numero_remito);

-- 7. ACTUALIZAR ROLES DE SEGURIDAD EN USUARIOS DEL SISTEMA
-- Permitir roles específicos de Finca
ALTER TABLE public.usuarios_sistema DROP CONSTRAINT IF EXISTS usuarios_sistema_rol_check;
ALTER TABLE public.usuarios_sistema ADD CONSTRAINT usuarios_sistema_rol_check 
    CHECK (rol IN ('Administrador', 'Admin Escáneres', 'Ejecutivo', 'RRHH', 'Usuario', 'Encargado Finca', 'Finca', 'Operador Finca'));

-- 8. POLÍTICAS ROW LEVEL SECURITY (RLS)
ALTER TABLE public.finca_origenes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.finca_destinos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.finca_productores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.finca_fleteros ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.finca_movimientos ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Permitir origenes" ON public.finca_origenes;
CREATE POLICY "Permitir origenes" ON public.finca_origenes FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Permitir destinos" ON public.finca_destinos;
CREATE POLICY "Permitir destinos" ON public.finca_destinos FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Permitir productores" ON public.finca_productores;
CREATE POLICY "Permitir productores" ON public.finca_productores FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Permitir fleteros" ON public.finca_fleteros;
CREATE POLICY "Permitir fleteros" ON public.finca_fleteros FOR ALL USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Permitir movimientos" ON public.finca_movimientos;
CREATE POLICY "Permitir movimientos" ON public.finca_movimientos FOR ALL USING (true) WITH CHECK (true);

-- 9. PERMISOS GENERALES GRANT
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL ROUTINES IN SCHEMA public TO anon, authenticated, service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON ROUTINES TO anon, authenticated, service_role;

-- 10. HABILITAR REALTIME PARA TABLAS DE FINCA
DO $$
DECLARE
  tbl text;
  tablas text[] := ARRAY['finca_movimientos', 'finca_productores', 'finca_fleteros', 'finca_origenes', 'finca_destinos'];
BEGIN
  FOREACH tbl IN ARRAY tablas LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables 
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = tbl
    ) THEN
      BEGIN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;
    END IF;
  END LOOP;
END $$;

SELECT 'Esquema del Módulo Finca configurado exitosamente en Supabase.' AS status;
