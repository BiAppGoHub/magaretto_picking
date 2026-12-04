# 📦 MAGARETTO - Sistema de Control de Empaque y Picking con Códigos de Barra

Sistema de alta velocidad diseñado para el empaque, picking y procesamiento de cajas en **MAGARETTO**, permitiendo a los operadores en planta registrar en tiempo real las cajas embaladas por cada empleado mediante pistolas lectoras de códigos de barra inalámbricas USB o cámara de celular, con feedback sonoro instantáneo, backend en Supabase y liquidación automática de pago a destajo (por caja).

---

## 🚀 Características Principales

### 1. 🔫 Lector de Código de Barras USB Inalámbrico y Cámara Móvil (7 Dígitos)
- **Estructura de 7 Dígitos**:
  - **Dígitos 1-3**: Calidad del Producto Embalado (`000` = Primera, `002` = Segunda, `003` = Araña).
  - **Dígitos 4-7**: Identifica al Empleado (ej: `0121`).
- Captura global sin importar dónde esté el cursor del operador.
- Auto-enfoque permanente para máxima agilidad en línea de producción.
- Detección anti-duplicados con alarma sonora y cartel visual de bloqueo.
- Soporte para colocación manual y cajas de descarte.

### 2. 🔊 Sonido Beep Inmediato y Fuerte (<5ms)
- Sintetizado mediante **Web Audio API** de baja latencia.
- **Beep de Éxito**: Tono agudo y penetrante (1200 Hz) audible en ambientes industriales con alto ruido.
- **Tono de Error**: Zumbador grave doble (260 Hz) para alertar al operador sin necesidad de mirar la pantalla.
- **Alarma de Duplicado**: Sirena industrial descendente de 3 pulsos si una caja ya fue registrada.
- Control de volumen y botón de prueba sonora en vivo.

### 3. ☁️ Backend en Supabase & Arquitectura Anticolapso
- Diseñado para alta concurrencia y miles de lecturas continuas.
- **Offline-First & IndexedDB**: Si la conexión Wi-Fi en el galpón fluctúa, los escaneos se guardan en la cola local instantáneamente con beep inmediato y se sincronizan automáticamente en segundo plano hacia Supabase.
- **Supabase Realtime**: Permite a Recursos Humanos, dirección ejecutiva y supervisores ver la producción actualizarse segundo a segundo en pantallas remotas o celulares.
- **100% Online en la Nube**: El backend está alojado en Supabase (`dalhlqamxzmblggxffnt.supabase.co`), sin requerir ningún servidor local ni base de datos local.

### 4. 📊 Tablero / Dashboard Analítico y Liquidación RRHH
- Monitoreo en tiempo real de cajas embaladas por empleado, calidad (`Primera`, `Segunda`, `Araña`) y envase (`CAJA 10 KG`, `CAJA 13 LIBRAS`, `BOLSA 20 KG`).
- Cálculo automático del monto a pagar según tarifa ($ por caja).
- Filtros multicriterio por turnos (Mañana, Tarde, Noche) y períodos (Este Mes, Hoy, Ayer, Esta Semana, Últimos 30 Días, Histórico Completo, Personalizado).
- **Exportación a Excel / CSV** para nómina y contabilidad.
- **Impresión de Recibos de Liquidación Individuales** con detalle de cajas, subtotal y firma de conformidad.

---

## 📂 Estructura del Proyecto

- [`Iniciar_Sistema_Magaretto.bat`](Iniciar_Sistema_Magaretto.bat) - Acceso directo para iniciar la app en Google Chrome con 1 clic (modo standalone / quiosco).
- [`index.html`](index.html) - Interfaz de usuario industrial y adaptable.
- [`styles.css`](styles.css) - Estilos visuales de alto contraste con animaciones de escaneo.
- [`app.js`](app.js) - Lógica de negocio, sintetizador de audio, driver de pistola USB, cámara móvil y sincronización Supabase.
- [`supabase_schema.sql`](supabase_schema.sql) - Script SQL para inicializar Supabase.
- [`solucion_permisos.sql`](solucion_permisos.sql) - Script SQL para configurar permisos GRANT y RLS.
- [`INSTRUCCIONES_SUPABASE.md`](INSTRUCCIONES_SUPABASE.md) - Guía paso a paso para Supabase.
- [`HOSTINGER_DEPLOY.md`](HOSTINGER_DEPLOY.md) - Guía para desplegar en Hostinger.
- [`build.js`](build.js) - Generador de compilación para producción (`dist/` y `.zip`).

---

## 🛠️ Puesta en Marcha

1. El proyecto ya está conectado a Supabase en la nube: [Proyecto Magaretto (dalhlqamxzmblggxffnt)](https://supabase.com/dashboard/project/dalhlqamxzmblggxffnt).
2. Para desplegar en producción: Sube el contenido de [`magaretto-picking-hostinger.zip`](magaretto-picking-hostinger.zip) a la carpeta `public_html` en tu hosting de Hostinger.
3. Para abrir en la computadora local de la planta: Haz doble clic en **`Iniciar_Sistema_Magaretto.bat`**.
4. Inicia sesión con:
   - **Usuario**: `admin` / **Contraseña**: `magaretto2026` *(o `vete2026` / `admin2026`)*
   - O los usuarios registrados en Supabase: `nico` o `maxi`.
5. Conecta el receptor USB inalámbrico de tu pistola lectora.
6. ¡Comienza a escanear las cajas en la planta!
