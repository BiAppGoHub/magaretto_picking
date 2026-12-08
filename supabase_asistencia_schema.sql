-- ==============================================================================
-- BASE DE DATOS SUPABASE: MÓDULO ASISTENCIA PERSONAL
-- Tabla, Índices, Políticas RLS, Permisos y Realtime para Magaretto
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE IF NOT EXISTS public.asistencia_personal (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    fecha DATE NOT NULL DEFAULT CURRENT_DATE,
    hora VARCHAR(12) NOT NULL,
    timestamp_iso TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    tipo VARCHAR(20) NOT NULL CHECK (tipo IN ('ENTRADA', 'SALIDA')),
    empleado_id UUID REFERENCES public.empleados(id) ON DELETE SET NULL,
    codigo_empleado VARCHAR(50),
    nombre_empleado VARCHAR(150) NOT NULL,
    registrado_por VARCHAR(100) DEFAULT 'operador',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_asistencia_fecha ON public.asistencia_personal (fecha DESC);
CREATE INDEX IF NOT EXISTS idx_asistencia_timestamp ON public.asistencia_personal (timestamp_iso DESC);
CREATE INDEX IF NOT EXISTS idx_asistencia_empleado ON public.asistencia_personal (codigo_empleado);
CREATE INDEX IF NOT EXISTS idx_asistencia_tipo ON public.asistencia_personal (tipo);

ALTER TABLE public.asistencia_personal ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Permitir asistencia" ON public.asistencia_personal;
CREATE POLICY "Permitir asistencia" ON public.asistencia_personal FOR ALL USING (true) WITH CHECK (true);

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON TABLE public.asistencia_personal TO anon, authenticated, service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'asistencia_personal'
  ) THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.asistencia_personal;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END IF;
END $$;

SELECT 'Esquema de Asistencia Personal configurado exitosamente en Supabase.' AS status;
