-- ==============================================================================
-- MIGRACIÓN SUPABASE: CALIDADES, CALIBRES (3-10), FORMATO DE BARRA Y CORRELATIVO
-- Proyecto: dalhlqamxzmblggxffnt (Magaretto)
-- Ejecutar en SQL Editor de Supabase (idempotente / seguro para re-ejecutar)
-- ==============================================================================

-- 1. Agregar columna calibre a registros_cajas e índice compuesto empacador + correlativo
ALTER TABLE public.registros_cajas
  ADD COLUMN IF NOT EXISTS calibre VARCHAR(12);

CREATE INDEX IF NOT EXISTS idx_registros_calibre
  ON public.registros_cajas (calibre);

CREATE INDEX IF NOT EXISTS idx_registros_emp_correlativo_dia
  ON public.registros_cajas (fecha_dia, codigo_empleado_extraido, numero_correlativo);

-- 2. Actualizar catálogo base de calidades_producto con los 4 tipos configurables
INSERT INTO public.calidades_producto (codigo, nombre, descripcion, activo)
VALUES
  ('1', 'Categoría 1', 'Calidad Categoría 1 (código 1d)', true),
  ('2', 'Cat 2', 'Calidad Categoría 2 (código 1d)', true),
  ('3', 'Arañadita', 'Calidad Arañadita (código 1d)', true),
  ('4', 'Industria', 'Calidad Industria (código 1d)', true),
  ('DESCARTE', 'Descarte', 'Cajas de Descarte Manual', true),
  ('DS', 'Descarte', 'Descarte Abreviado', true)
ON CONFLICT (codigo) DO UPDATE SET
  nombre = EXCLUDED.nombre,
  descripcion = EXCLUDED.descripcion,
  activo = EXCLUDED.activo;

-- 3. Catálogo opcional de calibres (3 al 10)
CREATE TABLE IF NOT EXISTS public.calibres_producto (
  codigo VARCHAR(10) PRIMARY KEY,
  nombre TEXT NOT NULL,
  orden INT DEFAULT 0,
  activo BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

INSERT INTO public.calibres_producto (codigo, nombre, orden, activo)
VALUES
  ('03', 'Calibre 3', 3, true),
  ('04', 'Calibre 4', 4, true),
  ('05', 'Calibre 5', 5, true),
  ('06', 'Calibre 6', 6, true),
  ('07', 'Calibre 7', 7, true),
  ('08', 'Calibre 8', 8, true),
  ('09', 'Calibre 9', 9, true),
  ('10', 'Calibre 10', 10, true)
ON CONFLICT (codigo) DO UPDATE SET
  nombre = EXCLUDED.nombre,
  orden = EXCLUDED.orden,
  activo = EXCLUDED.activo;

ALTER TABLE public.calibres_producto ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Permitir calibres" ON public.calibres_producto;
CREATE POLICY "Permitir calibres" ON public.calibres_producto FOR ALL USING (true) WITH CHECK (true);

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON public.calibres_producto TO anon, authenticated, service_role;

SELECT '✅ Migración Calidad + Calibre (3-10) + Correlativo aplicada correctamente.' AS status;
