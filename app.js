/* ==============================================================================
   MAGARETTO - SISTEMA DE CONTROL DE EMPAQUE Y CÓDIGO DE BARRAS
   Lógica de Negocio, Driver de Pistola USB, Audio Synth y Motor Supabase
   ============================================================================== */

// ==============================================================================
// 1. CONFIGURACIÓN Y ESTADO GLOBAL
// ==============================================================================
// Limpiar claves de localStorage si apuntaban a proyectos anteriores (ej. VETE, Agroconecta o Bachelor)
(function purgeLegacyStorage() {
  const oldUrls = ['yqybugqwfxmsvoszoyhr', 'ladhxiimwzpvoxnvndys', 'ohhabwafbuyatrjycblr'];
  const savedUrl = localStorage.getItem('magaretto_supabase_url') || localStorage.getItem('vete_supabase_url') || localStorage.getItem('agroconecta_supabase_url');
  if (savedUrl && oldUrls.some(ou => savedUrl.includes(ou))) {
    localStorage.removeItem('magaretto_supabase_url');
    localStorage.removeItem('magaretto_supabase_key');
    localStorage.removeItem('vete_supabase_url');
    localStorage.removeItem('vete_supabase_key');
    localStorage.removeItem('agroconecta_supabase_url');
    localStorage.removeItem('agroconecta_supabase_key');
    localStorage.removeItem('magaretto_cached_employees');
    localStorage.removeItem('vete_cached_employees');
    localStorage.removeItem('agroconecta_cached_employees');
    localStorage.removeItem('magaretto_auth_session_v1');
    localStorage.removeItem('vete_auth_session_v1');
    localStorage.removeItem('agroconecta_auth_session_v1');
  }
})();

const APP_CONFIG = {
  SUPABASE_URL: localStorage.getItem('magaretto_supabase_url') || localStorage.getItem('vete_supabase_url') || 'https://dalhlqamxzmblggxffnt.supabase.co',
  SUPABASE_KEY: localStorage.getItem('magaretto_supabase_key') || localStorage.getItem('vete_supabase_key') || 'sb_publishable_eoaaNmuekqgQ2pl8T5a5Jg_uwhsHsLH',
  TARIFA_BASE: parseFloat(localStorage.getItem('magaretto_tarifa_base') || localStorage.getItem('vete_tarifa_base')) || 1600.00,
  TOLERANCIA_DUPLICADO_MS: (() => {
    const rawStr = localStorage.getItem('magaretto_tolerancia_dup') ?? localStorage.getItem('vete_tolerancia_dup');
    const raw = rawStr !== null ? parseInt(rawStr, 10) : NaN;
    if (!isNaN(raw) && raw >= 0) {
      return raw;
    }
    return 2000;
  })(),
  get TOLERANCIA_DUPLICADO_SEG() {
    return Math.round(this.TOLERANCIA_DUPLICADO_MS / 100) / 10;
  },
  set TOLERANCIA_DUPLICADO_SEG(val) {
    const num = Number(val);
    if (!isNaN(num) && num >= 0) {
      this.TOLERANCIA_DUPLICADO_MS = num;
    }
  },
  LINEA_EMPAQUE: localStorage.getItem('magaretto_linea') || localStorage.getItem('vete_linea') || 'Línea 1 - Galpón Principal',
  AUDIO_VOLUME: parseFloat(localStorage.getItem('magaretto_audio_vol') || localStorage.getItem('vete_audio_vol')) || 0.9,
  MODO_PRUEBA: localStorage.getItem('magaretto_modo_prueba') === 'true',
  MONEDA: '$'
};

// Estado en memoria para respuesta ultra rápida y control de acceso
const AppState = window.AppState = {
  supabaseClient: null,
  isOnline: navigator.onLine,
  supabaseConnected: false,
  testMode: localStorage.getItem('magaretto_modo_prueba') === 'true',
  currentUser: null, // Usuario autenticado { username, nombre_completo, rol, activo }
  users: [], // Lista de usuarios del sistema
  employees: [], // Lista en caché de empacadores (con código)
  jornaleros: [], // Lista en caché de jornaleros (sin código)
  todayScans: [], // Escaneos del día de hoy
  recentScans: [], // Últimos escaneos para el stream en vivo y anti-duplicados
  historicalScansMeta: [], // Metadatos ligeros históricos para búsqueda y control de correlativo duplicado
  totalHistoricalScans: 0, // Total acumulado histórico de cajas registradas en Supabase
  employeeBoxTotals: {}, // Mapa de cajas históricas por empleado { [id/codigo]: count }
  lastScannedTimeByCode: {}, // Para anti-duplicados por tiempo
  activeTab: 'tab-scanner',
  pendingSyncQueue: [], // Cola de registros pendientes de enviar a Supabase
  finca: {
    movimientos: [],
    productores: [],
    fleteros: [],
    origenes: [],
    destinos: [],
    filters: {
      temporada: '2026',
      productor: 'todos',
      variedad: 'todas',
      operacion: 'todas',
      query: ''
    },
    currentEditingMov: null
  },
  asistencia: {
    registros: [],
    pendingQueue: []
  }
};

function isAdminLikeRole(role) {
  return role === 'Administrador' || role === 'Admin Escáneres';
}

function isJornalizadoEmployee(emp) {
  return String(emp?.tipo_personal || 'empacador').trim().toLowerCase() === 'jornalizado';
}

function getEmployeeTypeLabel(emp) {
  return isJornalizadoEmployee(emp) ? 'Jornalizado' : 'Empacador';
}

function canManageScannersRole(role) {
  return role === 'Admin Escáneres';
}

// Usuarios iniciales del sistema (Roles: Administrador, Admin Escáneres, Ejecutivo, RRHH, Usuario, Encargado Finca, Finca)
const DEFAULT_SYSTEM_USERS = [
  {
    id: 'user-nico',
    username: 'nico',
    nombre_completo: 'Nico',
    password_hash: 'e6d5e47d930591f026ca645226934cb5f4bf45d961da19b828c0f7f1ca34da8d',
    rol: 'Administrador',
    activo: true,
    created_at: new Date().toISOString()
  },
  {
    id: 'user-maxi',
    username: 'maxi',
    nombre_completo: 'Maxi',
    password_hash: 'c2ace54483fa9912ac7c5ada176910c40a0d527cd9f26bc5ada6ddfc96f9da37',
    rol: 'Administrador',
    activo: true,
    created_at: new Date().toISOString()
  },
  {
    id: 'user-admin',
    username: 'admin',
    nombre_completo: 'Administrador General Magaretto',
    password_hash: '8fb05ad764196bb1ebd6305e1242cea66965e52f0584ad54db39d85596c7c219',
    rol: 'Administrador',
    activo: true,
    created_at: new Date().toISOString()
  },
  {
    id: 'user-ejecutivo',
    username: 'ejecutivo',
    nombre_completo: 'Dirección Ejecutiva',
    password_hash: 'c1a0286d7a9093f1eb4d06339654f548d101ccd24a5c92a14efd64116fa8696d',
    rol: 'Ejecutivo',
    activo: true,
    created_at: new Date().toISOString()
  },
  {
    id: 'user-rrhh',
    username: 'rrhh',
    nombre_completo: 'Recursos Humanos',
    password_hash: '20e60c92cadd6d8a7fb5d07a7ccf1f0560e42974f597ac963e65e3f92158750b',
    rol: 'RRHH',
    activo: true,
    created_at: new Date().toISOString()
  },
  {
    id: 'user-encargado-finca',
    username: 'finca_admin',
    nombre_completo: 'Encargado General de Finca',
    password_hash: 'ac3270b37b6cd3a5db6176aa19964a48ba304b72f678ad312ed6da28038c3070',
    rol: 'Encargado Finca',
    activo: true,
    created_at: new Date().toISOString()
  },
  {
    id: 'user-operador-finca',
    username: 'finca',
    nombre_completo: 'Operador Cosecha Finca',
    password_hash: 'ac3270b37b6cd3a5db6176aa19964a48ba304b72f678ad312ed6da28038c3070',
    rol: 'Finca',
    activo: true,
    created_at: new Date().toISOString()
  },
  {
    id: 'user-operador',
    username: 'operador',
    nombre_completo: 'Operador de Empaque',
    password_hash: '1725165c9a0b3698a3d01016e0d8205155820b8d7f21835ca64c0f81c728d880',
    rol: 'Usuario',
    activo: true,
    created_at: new Date().toISOString()
  }
];

function getLocalDateString(dateObj = new Date()) {
  const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
  if (isNaN(d.getTime())) return getLocalDateString(new Date());
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

// Función Criptográfica SHA-256 Segura (Soporta Web Crypto API y Fallback puro para HTTP en red local/celular)
function sha256_pure(ascii) {
  function rightRotate(value, amount) {
    return (value >>> amount) | (value << (32 - amount));
  }
  var mathPow = Math.pow;
  var maxWord = mathPow(2, 32);
  var lengthProperty = 'length';
  var i, j;
  var result = '';
  var words = [];
  var asciiBitLength = ascii[lengthProperty] * 8;
  var hash = [];
  var k = [];
  var primeCounter = 0;
  var isComposite = {};
  for (var candidate = 2; primeCounter < 64; candidate++) {
    if (!isComposite[candidate]) {
      for (i = 0; i < 313; i += candidate) {
        isComposite[i] = candidate;
      }
      hash[primeCounter] = (mathPow(candidate, 0.5) * maxWord) | 0;
      k[primeCounter++] = (mathPow(candidate, 1 / 3) * maxWord) | 0;
    }
  }
  ascii += '\x80';
  while (ascii[lengthProperty] % 64 - 56) ascii += '\x00';
  for (i = 0; i < ascii[lengthProperty]; i++) {
    j = ascii.charCodeAt(i);
    words[i >> 2] |= j << ((3 - i) % 4) * 8;
  }
  words[words[lengthProperty]] = ((asciiBitLength / maxWord) | 0);
  words[words[lengthProperty]] = (asciiBitLength) | 0;

  for (j = 0; j < words[lengthProperty];) {
    var w = words.slice(j, j += 16);
    var oldHash = hash;
    hash = hash.slice(0, 8);
    for (i = 0; i < 64; i++) {
      var w15 = w[i - 15], w2 = w[i - 2];
      var a = hash[0], e = hash[4];
      var temp1 = hash[7]
        + (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25))
        + ((e & hash[5]) ^ ((~e) & hash[6]))
        + k[i]
        + (w[i] = (i < 16) ? w[i] : (
            w[i - 16]
            + (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3))
            + w[i - 7]
            + (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))
          ) | 0
        );
      var temp2 = (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22))
        + ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));

      hash = [(temp1 + temp2) | 0].concat(hash);
      hash[4] = (hash[4] + temp1) | 0;
    }
    for (i = 0; i < 8; i++) {
      hash[i] = (hash[i] + oldHash[i]) | 0;
    }
  }
  for (i = 0; i < 8; i++) {
    for (var i2 = 3; i2 >= 0; i2--) {
      var b = (hash[i] >> (8 * i2)) & 255;
      result += ((b < 16) ? 0 : '') + b.toString(16);
    }
  }
  return result;
}

async function hashPassword(plainText) {
  if (!plainText) return '';
  try {
    if (typeof window !== 'undefined' && window.crypto && window.crypto.subtle && typeof window.crypto.subtle.digest === 'function') {
      const encoder = new TextEncoder();
      const data = encoder.encode(plainText);
      const hashBuffer = await window.crypto.subtle.digest('SHA-256', data);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    }
  } catch (e) {
    console.warn('crypto.subtle no disponible (contexto HTTP), usando fallback SHA-256');
  }
  return sha256_pure(plainText);
}

// ==============================================================================
// 1B. CATÁLOGO CONFIGURABLE DE CALIDADES, CALIBRES Y ESTRUCTURA DE CÓDIGO DE BARRAS
// ==============================================================================
// Esquema por defecto (11 dígitos): [Calidad 1d][Calibre 2d][Empacador 4d][Correlativo 4d]
// Calidades por defecto: 1 = Categoría 1, 2 = Cat 2, 3 = Arañadita, 4 = Industria
// Calibres por defecto: 03 al 10
// Totalmente editable en Configuración y sincronizado con Supabase + localStorage.
// ==============================================================================
const DEFAULT_BARCODE_SCHEMA = {
  order: ['calidad', 'calibre', 'empacador', 'correlativo'],
  lengths: {
    calidad: 1,
    calibre: 2,
    empacador: 4,
    correlativo: 4
  },
  validateCalibre: true,
  correlativoDupScope: 'historico', // Bloqueo obligatorio por empacador en todo el histórico
  legacyFallback: true
};

const DEFAULT_QUALITY_CATALOG = [
  { id: 'cat1', code: '1', name: 'Categoría 1', shortName: 'Cat 1', defaultBox: 'Caja 10 kgs.', color: '#60A5FA', badgeClass: 'info', active: true, legacyCodes: ['000', '00', '01'] },
  { id: 'cat2', code: '2', name: 'Cat 2', shortName: 'Cat 2', defaultBox: 'Caja 10 kgs.', color: '#22C55E', badgeClass: 'success', active: true, legacyCodes: ['002', '02'] },
  { id: 'arana', code: '3', name: 'Arañadita', shortName: 'Arañadita', defaultBox: 'Caja Araña', color: '#A78BFA', badgeClass: 'violet', active: true, legacyCodes: ['003', '03'] },
  { id: 'industria', code: '4', name: 'Industria', shortName: 'Industria', defaultBox: 'Industria / Granel', color: '#F59E0B', badgeClass: 'warning', active: true, legacyCodes: ['004', '04'] }
];

const DEFAULT_CALIBRE_CATALOG = [
  { code: '03', label: 'Calibre 3', numeric: '3', active: true },
  { code: '04', label: 'Calibre 4', numeric: '4', active: true },
  { code: '05', label: 'Calibre 5', numeric: '5', active: true },
  { code: '06', label: 'Calibre 6', numeric: '6', active: true },
  { code: '07', label: 'Calibre 7', numeric: '7', active: true },
  { code: '08', label: 'Calibre 8', numeric: '8', active: true },
  { code: '09', label: 'Calibre 9', numeric: '9', active: true },
  { code: '10', label: 'Calibre 10', numeric: '10', active: true }
];

const VALID_PRIMERA_OPTIONS = [
  'Caja 10 kgs.',
  'Caja 14 kgs.'
];

const VALID_SEGUNDA_OPTIONS = [
  'Caja 10 kgs.',
  'Caja 14 kgs.'
];

const VALID_TERCERA_OPTIONS = [
  'Arañita'
];

const VALID_BOX_PRESETS = [
  'Caja 10 kgs.',
  'Caja 14 kgs.',
  'Arañita',
  'Caja Araña',
  'Industria / Granel',
  'Bolsa 20 kgs.'
];

function boxNameToCode(boxName) {
  const upper = String(boxName || '').toUpperCase();
  if (upper.includes('DESCARTE')) return 'DESC';
  if (upper.includes('14')) return '14KG';
  if (upper.includes('13')) return '13LB';
  if (upper.includes('20') || upper.includes('BOLSA')) return 'BOLSA20';
  if (upper.includes('ARAÑ') || upper.includes('ARAN')) return 'ARANA';
  if (upper.includes('INDUST') || upper.includes('GRANEL')) return 'IND';
  if (upper.includes('10')) return '10KG';
  return upper.replace(/[^A-Z0-9]/g, '').substring(0, 12) || '10KG';
}

const PickingCatalogConfig = window.PickingCatalogConfig = {
  storageKey: 'magaretto_picking_catalog_v1',
  schema: JSON.parse(JSON.stringify(DEFAULT_BARCODE_SCHEMA)),
  qualities: JSON.parse(JSON.stringify(DEFAULT_QUALITY_CATALOG)),
  calibres: JSON.parse(JSON.stringify(DEFAULT_CALIBRE_CATALOG)),

  loadFromLocalStorage() {
    try {
      const raw = localStorage.getItem(this.storageKey);
      if (raw) {
        this.applyConfigObject(JSON.parse(raw), false);
      }
    } catch (e) {
      console.warn('Error leyendo catálogo de picking local:', e);
    }
  },

  saveToLocalStorage() {
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.exportConfigObject()));
    } catch (e) {
      console.warn('Error guardando catálogo de picking local:', e);
    }
  },

  exportConfigObject() {
    return {
      schema: this.schema,
      qualities: this.qualities,
      calibres: this.calibres,
      updatedAt: new Date().toISOString()
    };
  },

  applyConfigObject(cfg, persistLocal = true) {
    if (!cfg || typeof cfg !== 'object') return;
    if (cfg.schema && typeof cfg.schema === 'object') {
      const validSegments = ['calidad', 'calibre', 'empacador', 'correlativo'];
      const order = Array.isArray(cfg.schema.order) && cfg.schema.order.length === 4 && validSegments.every(s => cfg.schema.order.includes(s))
        ? cfg.schema.order
        : DEFAULT_BARCODE_SCHEMA.order;
      const rawLens = cfg.schema.lengths || {};
      this.schema = {
        order: [...order],
        lengths: {
          calidad: Math.max(1, Math.min(4, parseInt(rawLens.calidad, 10) || 1)),
          calibre: Math.max(0, Math.min(4, isNaN(parseInt(rawLens.calibre, 10)) ? 2 : parseInt(rawLens.calibre, 10))),
          empacador: Math.max(1, Math.min(6, parseInt(rawLens.empacador, 10) || 4)),
          correlativo: Math.max(0, Math.min(8, isNaN(parseInt(rawLens.correlativo, 10)) ? 4 : parseInt(rawLens.correlativo, 10)))
        },
        validateCalibre: cfg.schema.validateCalibre !== false,
        correlativoDupScope: 'historico',
        legacyFallback: cfg.schema.legacyFallback !== false
      };
    }

    if (Array.isArray(cfg.qualities) && cfg.qualities.length > 0) {
      this.qualities = cfg.qualities
        .filter(q => q && q.code !== undefined && q.name)
        .map((q, idx) => ({
          id: String(q.id || `q_${idx + 1}`),
          code: String(q.code).trim().toUpperCase(),
          name: String(q.name).trim(),
          shortName: String(q.shortName || q.name).trim(),
          defaultBox: String(q.defaultBox || 'Caja 10 kgs.').trim(),
          color: q.color || DEFAULT_QUALITY_CATALOG[idx % DEFAULT_QUALITY_CATALOG.length].color,
          badgeClass: q.badgeClass || DEFAULT_QUALITY_CATALOG[idx % DEFAULT_QUALITY_CATALOG.length].badgeClass,
          active: q.active !== false,
          legacyCodes: Array.isArray(q.legacyCodes) ? q.legacyCodes : []
        }));
    }

    if (Array.isArray(cfg.calibres) && cfg.calibres.length > 0) {
      this.calibres = cfg.calibres
        .filter(c => c && c.code !== undefined)
        .map(c => {
          const codeStr = String(c.code).trim().toUpperCase();
          const numStr = String(c.numeric !== undefined ? c.numeric : (parseInt(codeStr, 10) || codeStr));
          return {
            code: codeStr,
            label: String(c.label || `Calibre ${numStr}`).trim(),
            numeric: numStr,
            active: c.active !== false
          };
        });
    }

    if (persistLocal) {
      this.saveToLocalStorage();
    }
  },

  handleRemoteUpdate(rawVal) {
    if (!rawVal) return;
    try {
      const parsed = typeof rawVal === 'string' ? JSON.parse(rawVal) : rawVal;
      this.applyConfigObject(parsed, true);
      this.syncAllDependentUI();
    } catch (e) {
      console.warn('Error procesando catálogo remoto:', e);
    }
  },

  async loadFromSupabase() {
    if (!AppState.supabaseClient || !AppState.supabaseConnected) return;
    try {
      const { data, error } = await AppState.supabaseClient
        .from('configuracion')
        .select('id, nombre_empresa')
        .eq('id', 'picking_catalog')
        .maybeSingle();

      if (!error && data && data.nombre_empresa) {
        this.handleRemoteUpdate(data.nombre_empresa);
      }
    } catch (e) {
      console.warn('Error leyendo catálogo desde Supabase:', e);
    }
  },

  async saveToSupabase() {
    if (!AppState.supabaseClient || !AppState.supabaseConnected) return;
    const payloadStr = JSON.stringify(this.exportConfigObject());
    try {
      await AppState.supabaseClient
        .from('configuracion')
        .upsert({
          id: 'picking_catalog',
          nombre_empresa: payloadStr,
          updated_at: new Date().toISOString()
        });

      const qualRows = this.qualities.map(q => ({
        codigo: q.code,
        nombre: q.name,
        descripcion: `${q.name} (${q.defaultBox})`,
        activo: q.active !== false
      }));
      try {
        await AppState.supabaseClient.from('calidades_producto').upsert(qualRows, { onConflict: 'codigo' });
      } catch (_) {}

      const calRows = this.calibres.map((c, idx) => ({
        codigo: c.code,
        nombre: c.label,
        orden: parseInt(c.numeric, 10) || idx + 1,
        activo: c.active !== false
      }));
      try {
        await AppState.supabaseClient.from('calibres_producto').upsert(calRows, { onConflict: 'codigo' });
      } catch (_) {}
    } catch (e) {
      console.warn('Error guardando catálogo en Supabase:', e);
    }
  },

  getExpectedLength() {
    const L = this.schema.lengths;
    return (L.calidad || 0) + (L.calibre || 0) + (L.empacador || 0) + (L.correlativo || 0);
  },

  getActiveQualities() {
    return this.qualities.filter(q => q.active !== false);
  },

  getActiveCalibres() {
    return this.calibres.filter(c => c.active !== false);
  },

  getQualityByCode(rawCode, allowLegacy = true) {
    const clean = String(rawCode || '').trim().toUpperCase();
    if (!clean) return null;

    if (clean === 'DESCARTE' || clean === 'DS') {
      return { id: 'descarte', code: 'DESCARTE', name: 'Descarte', shortName: 'Descarte', defaultBox: 'Descarte', color: '#EF4444', badgeClass: 'danger', active: true, isWaste: true };
    }

    const activeMatch = this.qualities.find(q => q.active !== false && q.code.toUpperCase() === clean);
    if (activeMatch) return activeMatch;

    if (allowLegacy) {
      const legacyMatch = this.qualities.find(q =>
        Array.isArray(q.legacyCodes) && q.legacyCodes.some(lc => String(lc).toUpperCase() === clean)
      );
      if (legacyMatch) return legacyMatch;
    }

    return null;
  },

  getCalibreByCode(rawCode) {
    const clean = String(rawCode || '').trim().toUpperCase();
    if (!clean) return null;
    const exact = this.calibres.find(c => c.active !== false && c.code.toUpperCase() === clean);
    if (exact) return exact;
    const stripped = clean.replace(/^0+/, '') || '0';
    return this.calibres.find(c => c.active !== false && (c.numeric === stripped || c.code.replace(/^0+/, '') === stripped)) || null;
  },

  extractRecordDetails(record) {
    if (!record) return { empCode: '0000', qualityId: 'cat1', qualityCode: '1', qualityName: 'Categoría 1', qualityShort: 'Cat 1', calibreCode: '', calibreLabel: '', correlativo: '', boxName: 'Caja 10 kgs.' };
    const barcode = String(record.codigo_barra_leido || '').trim();
    const parsed = barcode ? parseVeteBarcode(barcode) : null;

    const calCode = String(record.codigo_calidad || parsed?.qualityCode || '').trim().toUpperCase();
    const calNameRaw = String(record.nombre_calidad || '').trim();
    const boxRaw = String(record.nombre_tipo_caja || '').trim();

    let qualObj = null;
    if (calCode === 'DESCARTE' || calCode === 'DS' || calNameRaw.toLowerCase().includes('descarte') || boxRaw.toLowerCase().includes('descarte')) {
      qualObj = { id: 'descarte', code: 'DESCARTE', name: 'Descarte', shortName: 'Descarte', badgeClass: 'danger', color: '#EF4444', isWaste: true };
    } else {
      qualObj = this.getQualityByCode(calCode, true);
      if (!qualObj && calNameRaw) {
        const lower = calNameRaw.toLowerCase();
        qualObj = this.qualities.find(q =>
          q.name.toLowerCase() === lower ||
          q.shortName.toLowerCase() === lower ||
          (q.id === 'cat1' && (lower.includes('primera') || lower.includes('cat 1') || lower.includes('categ'))) ||
          (q.id === 'cat2' && (lower.includes('segunda') || lower.includes('cat 2'))) ||
          (q.id === 'arana' && (lower.includes('arañ') || lower.includes('aran'))) ||
          (q.id === 'industria' && lower.includes('indust'))
        );
      }
      if (!qualObj) {
        qualObj = this.qualities[0] || DEFAULT_QUALITY_CATALOG[0];
      }
    }

    const rawCalibre = String(record.calibre || parsed?.calibreCode || '').trim();
    const calObj = rawCalibre ? this.getCalibreByCode(rawCalibre) : null;
    const calibreCode = calObj ? calObj.code : rawCalibre;
    const calibreLabel = calObj ? calObj.label : (rawCalibre === '00' ? 'Sin Calibre' : (rawCalibre ? `Calibre ${rawCalibre.replace(/^0+/, '') || rawCalibre}` : ''));

    const empCode = String(record.codigo_empleado_extraido || parsed?.empCode || extractEmpCodeFromRecord(record) || '0000').trim();
    const correlativo = String(record.numero_correlativo || parsed?.correlativo || '').trim();

    return {
      empCode,
      quality: qualObj,
      qualityId: qualObj.id,
      qualityCode: calCode || qualObj.code,
      qualityName: calNameRaw || qualObj.name,
      qualityShort: qualObj.shortName || qualObj.name,
      calibreCode,
      calibreLabel,
      correlativo,
      boxName: boxRaw || qualObj.defaultBox || 'Caja 10 kgs.'
    };
  },

  _todayCorrIndex: new Map(),
  _histCorrIndex: new Map(),
  _sessionCorrGuard: new Map(),

  _buildCorrelativoKey(rec) {
    if (!rec || rec.es_prueba || rec.duplicado_historico_previo) return null;
    if (rec.fecha_dia && String(rec.fecha_dia).slice(0, 10) >= '2099-01-01') return null;
    const origen = String(rec.origen_dispositivo || '').trim().toLowerCase();
    if (origen.startsWith('manual')) return null;
    const calCode = String(rec.codigo_calidad || '').trim().toUpperCase();
    const calName = String(rec.nombre_calidad || '').toLowerCase();
    const boxName = String(rec.nombre_tipo_caja || '').toLowerCase();
    if (calCode === 'DESCARTE' || calCode === 'DS' || calName.includes('descarte') || boxName.includes('descarte')) {
      return null;
    }

    let empCode = String(rec.codigo_empleado_extraido || '').trim();
    let corr = String(rec.numero_correlativo || '').trim();
    if (!empCode || !corr) {
      const det = this.extractRecordDetails(rec);
      if (det.qualityId === 'descarte') return null;
      if (!empCode) empCode = det.empCode;
      if (!corr) corr = det.correlativo;
    }
    const normEmp = String(empCode || '').replace(/\D/g, '').padStart(4, '0');
    const normCorr = String(corr || '').trim().toUpperCase();
    if (!normEmp || !normCorr) return null;
    return `${normEmp}__${normCorr}`;
  },

  rebuildCorrelativoIndex(scope = 'both') {
    if (scope === 'dia' || scope === 'both') {
      const map = new Map();
      (AppState.todayScans || []).forEach(rec => {
        const key = this._buildCorrelativoKey(rec);
        if (key && !map.has(key)) map.set(key, rec);
      });
      // Preservar registros locales recién escaneados cuyo INSERT o refresco siga en curso
      const now = Date.now();
      this._sessionCorrGuard.forEach((entry, key) => {
        if (!entry || !entry.record) return;
        const ageMs = now - (entry.recordedAt || 0);
        if (ageMs > 24 * 60 * 60 * 1000) {
          this._sessionCorrGuard.delete(key);
          return;
        }
        if (!map.has(key)) {
          map.set(key, entry.record);
        }
      });
      this._todayCorrIndex = map;
    }
    if (scope === 'historico' || scope === 'both') {
      const map = new Map();
      (AppState.historicalScansMeta || []).forEach(rec => {
        const key = this._buildCorrelativoKey(rec);
        if (key && !map.has(key)) map.set(key, rec);
      });
      this._histCorrIndex = map;
    }
  },

  indexCorrelativoRecord(rec) {
    const key = this._buildCorrelativoKey(rec);
    if (!key) return;
    if (!this._todayCorrIndex.has(key)) this._todayCorrIndex.set(key, rec);
    if (!this._histCorrIndex.has(key)) this._histCorrIndex.set(key, rec);
    if (!this._sessionCorrGuard.has(key)) {
      this._sessionCorrGuard.set(key, { record: rec, recordedAt: Date.now() });
    }
  },

  clearCorrelativoGuard(empCode, correlativo) {
    const normEmp = String(empCode || '').replace(/\D/g, '').padStart(4, '0');
    const normCorr = String(correlativo || '').trim().toUpperCase();
    if (!normEmp || !normCorr) return;
    const key = `${normEmp}__${normCorr}`;
    this._sessionCorrGuard.delete(key);
    this._todayCorrIndex.delete(key);
    this._histCorrIndex.delete(key);
  },

  findDuplicateCorrelativo(empCode, correlativo) {
    const normEmp = String(empCode || '').replace(/\D/g, '').padStart(4, '0');
    const normCorr = String(correlativo || '').trim().toUpperCase();
    if (!normEmp || !normCorr) return null;

    const key = `${normEmp}__${normCorr}`;
    const guardHit = this._sessionCorrGuard.get(key);
    if (guardHit && guardHit.record) return guardHit.record;

    const todayHit = this._todayCorrIndex.get(key);
    if (todayHit) return todayHit;

    // Respaldo directo sobre todayScans por si aún no se reindexó
    const directToday = (AppState.todayScans || []).find(rec => this._buildCorrelativoKey(rec) === key);
    if (directToday) {
      this._todayCorrIndex.set(key, directToday);
      return directToday;
    }

    return this._histCorrIndex.get(key) || null;
  },

  getSampleBarcode() {
    const q = (this.qualities.find(x => x.active !== false)?.code || '1').padStart(this.schema.lengths.calidad, '0').slice(0, this.schema.lengths.calidad);
    const cal = (this.calibres.find(x => x.active !== false)?.code || '05').padStart(this.schema.lengths.calibre, '0').slice(0, this.schema.lengths.calibre);
    const emp = '2010'.padStart(this.schema.lengths.empacador, '0').slice(-this.schema.lengths.empacador);
    const corr = '0002'.padStart(this.schema.lengths.correlativo, '0').slice(-this.schema.lengths.correlativo);
    const map = { calidad: q, calibre: cal, empacador: emp, correlativo: corr };
    return this.schema.order.map(seg => this.schema.lengths[seg] > 0 ? map[seg] : '').join('');
  },

  renderSettingsUI() {
    this.renderSchemaControls();
    this.renderQualitiesTable();
    this.renderCalibresGrid();
    this.renderSchemaPreview();
  },

  renderSchemaControls() {
    const L = this.schema.lengths;
    const setVal = (id, val) => { const el = document.getElementById(id); if (el) el.value = val; };
    setVal('cfgSegLenCalidad', L.calidad);
    setVal('cfgSegLenCalibre', L.calibre);
    setVal('cfgSegLenEmpacador', L.empacador);
    setVal('cfgSegLenCorrelativo', L.correlativo);
    setVal('cfgBarcodeOrderPreset', this.schema.order.join(','));
    setVal('cfgCorrelativoDupScope', 'historico');

    const chkValCal = document.getElementById('cfgValidateCalibre');
    if (chkValCal) chkValCal.checked = this.schema.validateCalibre !== false;

    const chkLegacy = document.getElementById('cfgLegacyBarcodeFallback');
    if (chkLegacy) chkLegacy.checked = this.schema.legacyFallback !== false;
  },

  renderSchemaPreview() {
    const previewEl = document.getElementById('cfgBarcodeSchemaPreview');
    const lenEl = document.getElementById('cfgBarcodeTotalLenBadge');
    const totalLen = this.getExpectedLength();
    if (lenEl) lenEl.textContent = `${totalLen} dígitos`;
    if (!previewEl) return;

    const sample = this.getSampleBarcode();
    const parsed = parseVeteBarcode(sample);
    previewEl.innerHTML = `
      <div style="display:flex; flex-wrap:wrap; align-items:center; gap:8px;">
        <code style="font-size:0.95rem; font-weight:800; padding:4px 10px; border-radius:6px; background:rgba(59,130,246,0.14); color:var(--accent-primary); letter-spacing:0.08em;">${escapeHtml(sample)}</code>
        <span class="ui-badge ui-badge-info">Calidad: <strong>${escapeHtml(parsed.calidadNombre)} (${escapeHtml(parsed.barcodeQualityCode)})</strong></span>
        ${this.schema.lengths.calibre > 0 ? `<span class="ui-badge ui-badge-success">Calibre: <strong>${escapeHtml(parsed.calibreLabel || parsed.calibreCode)}</strong></span>` : ''}
        <span class="ui-badge ui-badge-neutral">Emp: <strong>${escapeHtml(parsed.empCode)}</strong></span>
        ${this.schema.lengths.correlativo > 0 ? `<span class="ui-badge ui-badge-violet">Corr: <strong>#${escapeHtml(parsed.correlativo)}</strong></span>` : ''}
      </div>
    `;
  },

  renderQualitiesTable() {
    const tbody = document.getElementById('cfgQualitiesTableBody');
    if (!tbody) return;

    tbody.innerHTML = this.qualities.map((q, idx) => {
      const boxOptions = Array.from(new Set([...VALID_BOX_PRESETS, q.defaultBox])).map(b =>
        `<option value="${escapeHtml(b)}" ${q.defaultBox === b ? 'selected' : ''}>${escapeHtml(b)}</option>`
      ).join('');
      return `
        <tr data-qual-idx="${idx}">
          <td>
            <input type="text" class="form-control cfg-qual-code" value="${escapeHtml(q.code)}" maxlength="6" style="width:72px; font-family:var(--font-mono); font-weight:700; text-align:center;">
          </td>
          <td>
            <input type="text" class="form-control cfg-qual-name" value="${escapeHtml(q.name)}" placeholder="Ej: Categoría 1">
          </td>
          <td>
            <input type="text" class="form-control cfg-qual-short" value="${escapeHtml(q.shortName || q.name)}" placeholder="Ej: Cat 1" style="width:110px;">
          </td>
          <td>
            <select class="form-control cfg-qual-box">${boxOptions}</select>
          </td>
          <td style="text-align:center;">
            <input type="checkbox" class="ui-checkbox cfg-qual-active" ${q.active !== false ? 'checked' : ''} style="width:18px; height:18px;">
          </td>
          <td style="text-align:right;">
            <button type="button" class="btn-action-sm btn-delete-user" onclick="PickingCatalogConfig.removeQualityRow(${idx})" title="Eliminar calidad" ${this.qualities.length <= 1 ? 'disabled' : ''}>
              <i class="fa-solid fa-trash"></i>
            </button>
          </td>
        </tr>
      `;
    }).join('');
  },

  addQualityRow() {
    const nextNum = String(this.qualities.length + 1);
    this.qualities.push({
      id: 'q_' + Date.now(),
      code: nextNum,
      name: `Calidad ${nextNum}`,
      shortName: `C${nextNum}`,
      defaultBox: 'Caja 10 kgs.',
      color: '#38BDF8',
      badgeClass: 'info',
      active: true,
      legacyCodes: []
    });
    this.renderQualitiesTable();
    this.renderSchemaPreview();
  },

  removeQualityRow(idx) {
    if (this.qualities.length <= 1) return;
    this.qualities.splice(idx, 1);
    this.renderQualitiesTable();
    this.renderSchemaPreview();
  },

  renderCalibresGrid() {
    const container = document.getElementById('cfgCalibresGrid');
    if (!container) return;

    container.innerHTML = this.calibres.map((c, idx) => `
      <div class="cfg-calibre-chip" data-cal-idx="${idx}" style="display:flex; align-items:center; gap:6px; padding:6px 10px; border-radius:8px; background:var(--bg-elevated, rgba(255,255,255,0.04)); border:1px solid var(--border-color, rgba(255,255,255,0.1));">
        <input type="checkbox" class="ui-checkbox cfg-cal-active" ${c.active !== false ? 'checked' : ''} title="Activo">
        <input type="text" class="form-control cfg-cal-code" value="${escapeHtml(c.code)}" maxlength="4" style="width:52px; padding:4px 6px; font-family:var(--font-mono); font-weight:700; text-align:center;" title="Código en barra">
        <input type="text" class="form-control cfg-cal-label" value="${escapeHtml(c.label)}" style="width:105px; padding:4px 8px;" title="Nombre visible">
        <button type="button" class="btn-action-sm btn-delete-user" onclick="PickingCatalogConfig.removeCalibre(${idx})" title="Quitar calibre" ${this.calibres.length <= 1 ? 'disabled' : ''}>
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>
    `).join('');
  },

  addCalibreRow() {
    const codeInput = document.getElementById('cfgNewCalibreCode');
    const labelInput = document.getElementById('cfgNewCalibreLabel');
    let rawCode = (codeInput?.value || '').trim().toUpperCase();
    if (!rawCode) {
      const maxNum = this.calibres.reduce((mx, c) => Math.max(mx, parseInt(c.numeric || c.code, 10) || 0), 10);
      rawCode = String(maxNum + 1).padStart(this.schema.lengths.calibre || 2, '0');
    }
    if (this.calibres.some(c => c.code.toUpperCase() === rawCode)) {
      showToast(`El calibre "${rawCode}" ya existe en la lista.`, 'warning');
      return;
    }
    const numStr = rawCode.replace(/^0+/, '') || rawCode;
    const label = (labelInput?.value || '').trim() || `Calibre ${numStr}`;
    this.calibres.push({ code: rawCode, label, numeric: numStr, active: true });
    if (codeInput) codeInput.value = '';
    if (labelInput) labelInput.value = '';
    this.renderCalibresGrid();
    this.renderSchemaPreview();
  },

  removeCalibre(idx) {
    if (this.calibres.length <= 1) return;
    this.calibres.splice(idx, 1);
    this.renderCalibresGrid();
    this.renderSchemaPreview();
  },

  saveFromSettingsUI() {
    const orderStr = document.getElementById('cfgBarcodeOrderPreset')?.value || 'calidad,calibre,empacador,correlativo';
    const lenCalidad = Math.max(1, Math.min(4, parseInt(document.getElementById('cfgSegLenCalidad')?.value, 10) || 1));
    const lenCalibre = Math.max(0, Math.min(4, parseInt(document.getElementById('cfgSegLenCalibre')?.value, 10) ?? 2));
    const lenEmp = Math.max(1, Math.min(6, parseInt(document.getElementById('cfgSegLenEmpacador')?.value, 10) || 4));
    const lenCorr = Math.max(0, Math.min(8, parseInt(document.getElementById('cfgSegLenCorrelativo')?.value, 10) ?? 4));
    const dupScope = 'historico';
    const validateCalibre = document.getElementById('cfgValidateCalibre')?.checked !== false;
    const legacyFallback = document.getElementById('cfgLegacyBarcodeFallback')?.checked !== false;

    this.schema = {
      order: orderStr.split(','),
      lengths: {
        calidad: lenCalidad,
        calibre: lenCalibre,
        empacador: lenEmp,
        correlativo: lenCorr
      },
      validateCalibre,
      correlativoDupScope: dupScope,
      legacyFallback
    };

    const qRows = document.querySelectorAll('#cfgQualitiesTableBody tr');
    if (qRows.length > 0) {
      const updatedQuals = [];
      qRows.forEach((tr, idx) => {
        const old = this.qualities[idx] || {};
        const code = (tr.querySelector('.cfg-qual-code')?.value || '').trim().toUpperCase();
        const name = (tr.querySelector('.cfg-qual-name')?.value || '').trim();
        const shortName = (tr.querySelector('.cfg-qual-short')?.value || '').trim() || name;
        const defaultBox = (tr.querySelector('.cfg-qual-box')?.value || 'Caja 10 kgs.').trim();
        const active = tr.querySelector('.cfg-qual-active')?.checked !== false;
        if (code && name) {
          updatedQuals.push({
            id: old.id || `q_${idx + 1}`,
            code,
            name,
            shortName,
            defaultBox,
            color: old.color || DEFAULT_QUALITY_CATALOG[idx % DEFAULT_QUALITY_CATALOG.length].color,
            badgeClass: old.badgeClass || DEFAULT_QUALITY_CATALOG[idx % DEFAULT_QUALITY_CATALOG.length].badgeClass,
            active,
            legacyCodes: old.legacyCodes || []
          });
        }
      });
      if (updatedQuals.length > 0) {
        this.qualities = updatedQuals;
      }
    }

    const calChips = document.querySelectorAll('#cfgCalibresGrid .cfg-calibre-chip');
    if (calChips.length > 0) {
      const updatedCalibres = [];
      calChips.forEach(chip => {
        const code = (chip.querySelector('.cfg-cal-code')?.value || '').trim().toUpperCase();
        const label = (chip.querySelector('.cfg-cal-label')?.value || '').trim();
        const active = chip.querySelector('.cfg-cal-active')?.checked !== false;
        if (code) {
          const numStr = code.replace(/^0+/, '') || code;
          updatedCalibres.push({
            code,
            label: label || `Calibre ${numStr}`,
            numeric: numStr,
            active
          });
        }
      });
      if (updatedCalibres.length > 0) {
        this.calibres = updatedCalibres;
      }
    }

    const q1 = this.qualities.find(q => q.id === 'cat1') || this.qualities[0];
    const q2 = this.qualities.find(q => q.id === 'cat2') || this.qualities[1];
    if (q1 && VALID_PRIMERA_OPTIONS.includes(q1.defaultBox)) {
      localStorage.setItem(PackingOptions.storageKeyPrimera, q1.defaultBox);
    }
    if (q2 && VALID_SEGUNDA_OPTIONS.includes(q2.defaultBox)) {
      localStorage.setItem(PackingOptions.storageKeySegunda, q2.defaultBox);
    }

    this.saveToLocalStorage();
    this.saveToSupabase();
    this.syncAllDependentUI();
    showToast(`✅ Configuración guardada: ${this.getExpectedLength()}d (${this.qualities.filter(q => q.active !== false).length} calidades · ${this.calibres.filter(c => c.active !== false).length} calibres).`, 'success');
  },

  resetDefaults() {
    if (!confirm('¿Restablecer Calidades (Categoría 1, Cat 2, Arañadita, Industria), Calibres (3 al 10) y Estructura (1d+2d+4d+4d) por defecto?')) return;
    this.schema = JSON.parse(JSON.stringify(DEFAULT_BARCODE_SCHEMA));
    this.qualities = JSON.parse(JSON.stringify(DEFAULT_QUALITY_CATALOG));
    this.calibres = JSON.parse(JSON.stringify(DEFAULT_CALIBRE_CATALOG));
    this.saveToLocalStorage();
    this.saveToSupabase();
    this.syncAllDependentUI();
    showToast('Valores predeterminados restablecidos.', 'info');
  },

  syncAllDependentUI() {
    this.renderSettingsUI();
    PackingOptions.syncUI();
    this.syncManualModalOptions();
    if (typeof DashboardManager !== 'undefined') {
      DashboardManager.syncCatalogFilters();
      if (DashboardManager._initialized) DashboardManager.applyFiltersAndRender();
    }
  },

  syncManualModalOptions() {
    const selCal = document.getElementById('manualSelectCalidad');
    if (selCal) {
      const current = selCal.value;
      const activeQuals = this.getActiveQualities();
      selCal.innerHTML = activeQuals.map((q, idx) =>
        `<option value="${escapeHtml(q.code)}" ${q.code === current || (!current && idx === 0) ? 'selected' : ''}>${escapeHtml(q.code)} - ${escapeHtml(q.name)} (${escapeHtml(q.defaultBox)})</option>`
      ).join('');
    }
    const selCalibre = document.getElementById('manualSelectCalibre');
    if (selCalibre) {
      const current = selCalibre.value;
      const activeCals = this.getActiveCalibres();
      selCalibre.innerHTML = activeCals.map((c, idx) =>
        `<option value="${escapeHtml(c.code)}" ${c.code === current || (!current && idx === 0) ? 'selected' : ''}>${escapeHtml(c.label)} (${escapeHtml(c.code)})</option>`
      ).join('') + `<option value="00">Sin calibre (00)</option>`;
    }
  },

  init() {
    this.loadFromLocalStorage();
    this.syncAllDependentUI();
    this.bindUIEvents();
    this.loadFromSupabase();
  },

  bindUIEvents() {
    const btnSave = document.getElementById('btnSaveCatalogConfig');
    if (btnSave) {
      btnSave.addEventListener('click', () => this.saveFromSettingsUI());
    }
    const btnReset = document.getElementById('btnResetCatalogConfig');
    if (btnReset) {
      btnReset.addEventListener('click', () => this.resetDefaults());
    }
    const btnAddQual = document.getElementById('btnAddQualityRow');
    if (btnAddQual) {
      btnAddQual.addEventListener('click', () => this.addQualityRow());
    }
    const btnAddCal = document.getElementById('btnAddCalibreRow');
    if (btnAddCal) {
      btnAddCal.addEventListener('click', () => this.addCalibreRow());
    }
    ['cfgBarcodeOrderPreset', 'cfgSegLenCalidad', 'cfgSegLenCalibre', 'cfgSegLenEmpacador', 'cfgSegLenCorrelativo'].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('input', () => this.previewDraftSchema());
        el.addEventListener('change', () => this.previewDraftSchema());
      }
    });
  },

  previewDraftSchema() {
    const prevSchema = JSON.parse(JSON.stringify(this.schema));
    const orderStr = document.getElementById('cfgBarcodeOrderPreset')?.value || this.schema.order.join(',');
    this.schema.order = orderStr.split(',');
    this.schema.lengths = {
      calidad: Math.max(1, Math.min(4, parseInt(document.getElementById('cfgSegLenCalidad')?.value, 10) || 1)),
      calibre: Math.max(0, Math.min(4, parseInt(document.getElementById('cfgSegLenCalibre')?.value, 10) ?? 2)),
      empacador: Math.max(1, Math.min(6, parseInt(document.getElementById('cfgSegLenEmpacador')?.value, 10) || 4)),
      correlativo: Math.max(0, Math.min(8, parseInt(document.getElementById('cfgSegLenCorrelativo')?.value, 10) ?? 4))
    };
    this.renderSchemaPreview();
    this.schema = prevSchema;
  }
};

const PackingOptions = {
  storageKeyPrimera: 'vete_envase_primera',
  storageKeySegunda: 'vete_envase_segunda',
  storageKeyTercera: 'vete_envase_tercera',

  getPrimera() {
    const q1 = PickingCatalogConfig.qualities.find(q => q.id === 'cat1');
    if (q1 && q1.defaultBox) return q1.defaultBox;
    const saved = localStorage.getItem(this.storageKeyPrimera);
    if (VALID_PRIMERA_OPTIONS.includes(saved)) return saved;
    return 'Caja 10 kgs.';
  },

  getSegunda() {
    const q2 = PickingCatalogConfig.qualities.find(q => q.id === 'cat2');
    if (q2 && q2.defaultBox) return q2.defaultBox;
    const saved = localStorage.getItem(this.storageKeySegunda);
    if (VALID_SEGUNDA_OPTIONS.includes(saved)) return saved;
    return 'Caja 10 kgs.';
  },

  getTercera() {
    const q3 = PickingCatalogConfig.qualities.find(q => q.id === 'arana' || q.code === '3');
    if (q3 && q3.defaultBox && VALID_TERCERA_OPTIONS.includes(q3.defaultBox)) return q3.defaultBox;
    const saved = localStorage.getItem(this.storageKeyTercera);
    if (VALID_TERCERA_OPTIONS.includes(saved)) return saved;
    return 'Arañita';
  },

  setPrimera(val) {
    if (!VALID_PRIMERA_OPTIONS.includes(val)) return;
    localStorage.setItem(this.storageKeyPrimera, val);
    const q1 = PickingCatalogConfig.qualities.find(q => q.id === 'cat1');
    if (q1) q1.defaultBox = val;
    PickingCatalogConfig.saveToLocalStorage();
    PickingCatalogConfig.renderQualitiesTable();
    this.syncUI();
    this.saveToSupabase();
    PickingCatalogConfig.saveToSupabase();
  },

  setSegunda(val) {
    if (!VALID_SEGUNDA_OPTIONS.includes(val)) return;
    localStorage.setItem(this.storageKeySegunda, val);
    const q2 = PickingCatalogConfig.qualities.find(q => q.id === 'cat2');
    if (q2) q2.defaultBox = val;
    PickingCatalogConfig.saveToLocalStorage();
    PickingCatalogConfig.renderQualitiesTable();
    this.syncUI();
    this.saveToSupabase();
    PickingCatalogConfig.saveToSupabase();
  },

  setTercera(val) {
    if (!VALID_TERCERA_OPTIONS.includes(val)) return;
    localStorage.setItem(this.storageKeyTercera, val);
    const q3 = PickingCatalogConfig.qualities.find(q => q.id === 'arana' || q.code === '3');
    if (q3) q3.defaultBox = val;
    PickingCatalogConfig.saveToLocalStorage();
    PickingCatalogConfig.renderQualitiesTable();
    this.syncUI();
    this.saveToSupabase();
    PickingCatalogConfig.saveToSupabase();
  },

  handleRemoteUpdate(rawVal) {
    if (!rawVal) return;
    let p = null;
    let s = null;
    let t = null;
    try {
      if (typeof rawVal === 'string' && rawVal.trim().startsWith('{')) {
        const parsed = JSON.parse(rawVal);
        p = parsed.primera;
        s = parsed.segunda;
        t = parsed.tercera;
      } else if (typeof rawVal === 'string') {
        if (rawVal.includes('14') || rawVal.includes('13 LIBRAS')) p = 'Caja 14 kgs.';
        else if (rawVal.includes('BOLSA') || rawVal.includes('20')) s = 'Caja 14 kgs.';
      }
    } catch (_) {}

    if (p === 'CAJA 10 KG') p = 'Caja 10 kgs.';
    if (p === 'CAJA 13 LIBRAS') p = 'Caja 14 kgs.';
    if (s === 'CAJA 10 KG') s = 'Caja 10 kgs.';
    if (s === 'BOLSA 20 KG') s = 'Caja 14 kgs.';

    let changed = false;
    if (p && VALID_PRIMERA_OPTIONS.includes(p)) {
      if (localStorage.getItem(this.storageKeyPrimera) !== p) {
        localStorage.setItem(this.storageKeyPrimera, p);
        const q1 = PickingCatalogConfig.qualities.find(q => q.id === 'cat1');
        if (q1) q1.defaultBox = p;
        changed = true;
      }
    }
    if (s && VALID_SEGUNDA_OPTIONS.includes(s)) {
      if (localStorage.getItem(this.storageKeySegunda) !== s) {
        localStorage.setItem(this.storageKeySegunda, s);
        const q2 = PickingCatalogConfig.qualities.find(q => q.id === 'cat2');
        if (q2) q2.defaultBox = s;
        changed = true;
      }
    }
    if (t && VALID_TERCERA_OPTIONS.includes(t)) {
      if (localStorage.getItem(this.storageKeyTercera) !== t) {
        localStorage.setItem(this.storageKeyTercera, t);
        const q3 = PickingCatalogConfig.qualities.find(q => q.id === 'arana' || q.code === '3');
        if (q3) q3.defaultBox = t;
        changed = true;
      }
    }
    if (changed) {
      this.syncUI();
    }
  },

  async saveToSupabase() {
    if (!AppState.supabaseClient || !AppState.supabaseConnected) return;
    const payloadStr = JSON.stringify({
      primera: this.getPrimera(),
      segunda: this.getSegunda(),
      tercera: this.getTercera()
    });
    try {
      await AppState.supabaseClient
        .from('configuracion')
        .upsert({
          id: 'envase_jornada',
          nombre_empresa: payloadStr,
          updated_at: new Date().toISOString()
        });
    } catch (e) {
      console.warn('Excepción guardando envases en Supabase:', e);
    }
  },

  async loadFromSupabase() {
    if (!AppState.supabaseClient || !AppState.supabaseConnected) return;
    try {
      const { data, error } = await AppState.supabaseClient
        .from('configuracion')
        .select('id, nombre_empresa')
        .eq('id', 'envase_jornada')
        .maybeSingle();

      if (!error && data && data.nombre_empresa) {
        this.handleRemoteUpdate(data.nombre_empresa);
      }
    } catch (e) {
      console.warn('Error leyendo envases desde Supabase:', e);
    }
  },

  getDetailsForQuality(qualityCode) {
    const qCode = String(qualityCode || '').trim().toUpperCase();
    const matched = PickingCatalogConfig.getQualityByCode(qCode, true);
    if (matched) {
      let boxName = matched.defaultBox || 'Caja 10 kgs.';
      if (matched.id === 'cat1') boxName = this.getPrimera();
      else if (matched.id === 'cat2') boxName = this.getSegunda();
      else if (matched.id === 'arana' || matched.code === '3') boxName = this.getTercera();
      return {
        calidad: matched.name,
        qualityCode: matched.code,
        calidadCorto: matched.shortName || matched.name,
        qualityId: matched.id,
        boxName,
        boxCode: boxNameToCode(boxName),
        fullName: `${matched.name} · ${boxName}`
      };
    }

    const fallback = PickingCatalogConfig.qualities[0] || DEFAULT_QUALITY_CATALOG[0];
    const boxName = this.getPrimera();
    return {
      calidad: fallback.name,
      qualityCode: qCode || fallback.code,
      calidadCorto: fallback.shortName || fallback.name,
      qualityId: fallback.id,
      boxName,
      boxCode: boxNameToCode(boxName),
      fullName: `${fallback.name} · ${boxName}`
    };
  },

  getDetails() {
    return this.getDetailsForQuality(PickingCatalogConfig.qualities[0]?.code || '1');
  },

  getActive() {
    return this.getSummaryText();
  },

  getSummaryText() {
    const q1 = PickingCatalogConfig.qualities[0] || { shortName: 'Cat 1' };
    const q2 = PickingCatalogConfig.qualities[1] || { shortName: 'Cat 2' };
    return `${q1.shortName}: ${this.getPrimera()} | ${q2.shortName}: ${this.getSegunda()} | Cat 3: ${this.getTercera()}`;
  },

  syncUI() {
    const primera = this.getPrimera();
    const segunda = this.getSegunda();
    const tercera = this.getTercera();
    const q1 = PickingCatalogConfig.qualities[0] || { name: 'Categoría 1', shortName: 'Cat 1', code: '1' };
    const q2 = PickingCatalogConfig.qualities[1] || { name: 'Cat 2', shortName: 'Cat 2', code: '2' };
    const q3 = PickingCatalogConfig.qualities.find(q => q.id === 'arana' || q.code === '3') || { code: '3' };

    const kpiVal = document.getElementById('kpiEnvaseActivo');
    if (kpiVal) {
      kpiVal.innerHTML = `
        <span class="envase-line-1">${escapeHtml(q1.shortName)}: <strong>${escapeHtml(primera)}</strong></span>
        <span class="envase-line-2">${escapeHtml(q2.shortName)}: <strong>${escapeHtml(segunda)}</strong></span>
        <span class="envase-line-3">Cat 3: <strong>${escapeHtml(tercera)}</strong></span>
      `;
      kpiVal.title = `${q1.name} (${q1.code}): ${primera} · ${q2.name} (${q2.code}): ${segunda} · Categoría Tercera (${q3.code}): ${tercera}`;
    }

    const lbl1 = document.querySelector('label[for="selectEnvasePrimera"]');
    if (lbl1) lbl1.innerHTML = `<i class="fa-solid fa-medal"></i> ${escapeHtml(q1.name)} (${escapeHtml(q1.code)}):`;
    const lbl2 = document.querySelector('label[for="selectEnvaseSegunda"]');
    if (lbl2) lbl2.innerHTML = `<i class="fa-solid fa-tags"></i> ${escapeHtml(q2.name)} (${escapeHtml(q2.code)}):`;
    const lbl3 = document.querySelector('label[for="selectEnvaseTercera"]');
    if (lbl3) lbl3.innerHTML = `<i class="fa-solid fa-layer-group"></i> Categoría Tercera (${escapeHtml(q3.code)}):`;

    const selPrimera = document.getElementById('selectEnvasePrimera');
    if (selPrimera && selPrimera.value !== primera) selPrimera.value = primera;
    const selSegunda = document.getElementById('selectEnvaseSegunda');
    if (selSegunda && selSegunda.value !== segunda) selSegunda.value = segunda;
    const selTercera = document.getElementById('selectEnvaseTercera');
    if (selTercera && selTercera.value !== tercera) selTercera.value = tercera;
  },

  init() {
    this.syncUI();
    const selPrimera = document.getElementById('selectEnvasePrimera');
    if (selPrimera) {
      selPrimera.value = this.getPrimera();
      selPrimera.addEventListener('change', (e) => {
        this.setPrimera(e.target.value);
        showToast(`📦 ${PickingCatalogConfig.qualities[0]?.name || 'Categoría 1'} fijada: ${e.target.value}`, 'success');
      });
    }

    const selSegunda = document.getElementById('selectEnvaseSegunda');
    if (selSegunda) {
      selSegunda.value = this.getSegunda();
      selSegunda.addEventListener('change', (e) => {
        this.setSegunda(e.target.value);
        showToast(`📦 ${PickingCatalogConfig.qualities[1]?.name || 'Cat 2'} fijada: ${e.target.value}`, 'success');
      });
    }

    const selTercera = document.getElementById('selectEnvaseTercera');
    if (selTercera) {
      selTercera.value = this.getTercera();
      selTercera.addEventListener('change', (e) => {
        this.setTercera(e.target.value);
        showToast(`📦 Categoría Tercera fijada: ${e.target.value}`, 'success');
      });
    }

    this.loadFromSupabase();
  }
};

// ==============================================================================
// 2C. PARÁMETROS OPERATIVOS SINCRONIZADOS CON SUPABASE (TOLERANCIA MS, TARIFA, LÍNEA)
// ==============================================================================
const OperativeParamsConfig = {
  CLOUD_DOC_ID: 'parametros_operativos_v1',
  _syncTimer: null,
  _isSaving: false,
  _pendingSave: false,

  getToleranceMs() {
    const val = Number(APP_CONFIG.TOLERANCIA_DUPLICADO_MS);
    return (Number.isFinite(val) && val >= 0) ? val : 2000;
  },

  scheduleCloudSync(delayMs = 150) {
    if (this._syncTimer) clearTimeout(this._syncTimer);
    this._syncTimer = setTimeout(() => {
      this.saveToSupabase();
    }, delayMs);
  },

  applyObject(obj = {}, options = {}) {
    if (!obj || typeof obj !== 'object') return;
    if (obj.tarifaBase !== undefined) {
      const tarifa = parseFloat(obj.tarifaBase);
      if (Number.isFinite(tarifa) && tarifa >= 0) {
        APP_CONFIG.TARIFA_BASE = tarifa;
        try {
          localStorage.setItem('magaretto_tarifa_base', tarifa);
          localStorage.setItem('vete_tarifa_base', tarifa);
        } catch (_) {}
      }
    }
    if (obj.toleranciaDuplicadoMs !== undefined) {
      const ms = parseInt(obj.toleranciaDuplicadoMs, 10);
      if (!isNaN(ms) && ms >= 0 && ms <= 60000) {
        APP_CONFIG.TOLERANCIA_DUPLICADO_MS = ms;
        try {
          localStorage.setItem('magaretto_tolerancia_dup', ms);
          localStorage.setItem('vete_tolerancia_dup', ms);
        } catch (_) {}
      }
    }
    if (obj.lineaEmpaque) {
      const linea = String(obj.lineaEmpaque).trim();
      if (linea) {
        APP_CONFIG.LINEA_EMPAQUE = linea;
        try {
          localStorage.setItem('magaretto_linea', linea);
          localStorage.setItem('vete_linea', linea);
        } catch (_) {}
      }
    }

    if (typeof TestBarcodePresets !== 'undefined') {
      let presetsChanged = false;
      if (typeof obj.testPresetsMasterEnabled === 'boolean' && TestBarcodePresets.masterEnabled !== obj.testPresetsMasterEnabled) {
        TestBarcodePresets.masterEnabled = obj.testPresetsMasterEnabled;
        presetsChanged = true;
      }
      if (obj.testPresetsEnabledMap && typeof obj.testPresetsEnabledMap === 'object') {
        TestBarcodePresets.presets.forEach(p => {
          if (typeof obj.testPresetsEnabledMap[p.id] === 'boolean' && TestBarcodePresets.enabledMap[p.id] !== obj.testPresetsEnabledMap[p.id]) {
            TestBarcodePresets.enabledMap[p.id] = obj.testPresetsEnabledMap[p.id];
            presetsChanged = true;
          }
        });
      }
      if (presetsChanged) {
        TestBarcodePresets.saveState();
        TestBarcodePresets.render();
      }
    }

    if (typeof obj.modoPrueba === 'boolean') {
      const prevMode = !!APP_CONFIG.MODO_PRUEBA;
      if (prevMode !== obj.modoPrueba) {
        if (typeof setTestMode === 'function') {
          setTestMode(obj.modoPrueba, {
            syncCloud: false,
            fromRemote: !!options.fromRemote,
            silentToast: !options.fromRemote
          });
        } else {
          APP_CONFIG.MODO_PRUEBA = obj.modoPrueba;
          AppState.testMode = obj.modoPrueba;
          try {
            localStorage.setItem('magaretto_modo_prueba', obj.modoPrueba ? 'true' : 'false');
          } catch (_) {}
          if (typeof updateTestModeUI === 'function') updateTestModeUI();
        }
      }
    }

    if (typeof syncSettingsInputs === 'function') syncSettingsInputs();
    if (typeof updateAllDashboardStats === 'function') updateAllDashboardStats();
  },

  handleRemoteUpdate(rawVal) {
    if (!rawVal) return;
    try {
      const parsed = typeof rawVal === 'string' ? JSON.parse(rawVal) : rawVal;
      this.applyObject(parsed, { fromRemote: true });
    } catch (e) {
      console.warn('Error procesando parámetros operativos remotos:', e);
    }
  },

  async loadFromSupabase() {
    if (!AppState.supabaseClient || !AppState.supabaseConnected) return false;
    try {
      const { data, error } = await AppState.supabaseClient
        .from('configuracion')
        .select('id, nombre_empresa')
        .eq('id', this.CLOUD_DOC_ID)
        .maybeSingle();

      if (!error && data && data.nombre_empresa) {
        this.handleRemoteUpdate(data.nombre_empresa);
        return true;
      }
      return false;
    } catch (e) {
      console.warn('Error leyendo parámetros operativos desde Supabase:', e);
      return false;
    }
  },

  async saveToSupabase() {
    if (!AppState.supabaseClient || !AppState.supabaseConnected) return false;
    if (this._isSaving) {
      this._pendingSave = true;
      return false;
    }
    this._isSaving = true;
    const ms = this.getToleranceMs();
    const payload = {
      tarifaBase: APP_CONFIG.TARIFA_BASE,
      toleranciaDuplicadoMs: ms,
      lineaEmpaque: APP_CONFIG.LINEA_EMPAQUE,
      modoPrueba: !!APP_CONFIG.MODO_PRUEBA,
      testPresetsMasterEnabled: (typeof TestBarcodePresets !== 'undefined') ? !!TestBarcodePresets.masterEnabled : true,
      testPresetsEnabledMap: (typeof TestBarcodePresets !== 'undefined') ? { ...TestBarcodePresets.enabledMap } : {},
      updatedAt: new Date().toISOString()
    };
    try {
      const { error } = await AppState.supabaseClient
        .from('configuracion')
        .upsert({
          id: this.CLOUD_DOC_ID,
          nombre_empresa: JSON.stringify(payload),
          tarifa_por_caja_default: Number(APP_CONFIG.TARIFA_BASE) || 1600,
          tolerancia_duplicado_segundos: Math.max(0, Math.round(ms / 1000)),
          updated_at: payload.updatedAt
        });
      if (error) {
        console.warn('Error guardando parámetros en Supabase:', error);
        return false;
      }
      return true;
    } catch (e) {
      console.warn('Excepción guardando parámetros en Supabase:', e);
      return false;
    } finally {
      this._isSaving = false;
      if (this._pendingSave) {
        this._pendingSave = false;
        this.scheduleCloudSync(120);
      }
    }
  }
};

// Helper para extraer el código de empleado de un registro o código de barra
function extractEmpCodeFromRecord(r) {
  if (!r) return '0000';
  if (r.codigo_empleado_extraido) return String(r.codigo_empleado_extraido).trim();
  const parsed = parseVeteBarcode(r.codigo_barra_leido || '');
  return parsed.empCode || '0000';
}

// Parser Configurable de Código de Barras:
// Por defecto (11 dígitos): [Calidad 1d][Calibre 2d][Empacador 4d][Correlativo 4d]
// Mantiene compatibilidad con formatos previos (7d, 10d, 6d) cuando legacyFallback está activo.
function parseVeteBarcode(rawBarcode) {
  const clean = String(rawBarcode || '').trim().replace(/[^0-9a-zA-Z]/g, '').toUpperCase();
  const schema = PickingCatalogConfig.schema || DEFAULT_BARCODE_SCHEMA;
  const L = schema.lengths || DEFAULT_BARCODE_SCHEMA.lengths;
  const expectedLen = (L.calidad || 0) + (L.calibre || 0) + (L.empacador || 0) + (L.correlativo || 0);

  // 1. Formato configurable principal (ej: Calidad 1d + Calibre 2d + Empacador 4d + Correlativo 4d = 11 dígitos)
  const isLegacy3DigitPrefix = clean.startsWith('000') || clean.startsWith('002') || clean.startsWith('003');
  if (clean.length === expectedLen && !(schema.legacyFallback && isLegacy3DigitPrefix && L.calidad === 1)) {
    let offset = 0;
    const parts = {};
    schema.order.forEach(seg => {
      const segLen = L[seg] || 0;
      parts[seg] = segLen > 0 ? clean.substr(offset, segLen) : '';
      offset += segLen;
    });

    const matchedQuality = PickingCatalogConfig.getQualityByCode(parts.calidad, false);
    const matchedCalibre = parts.calibre ? PickingCatalogConfig.getCalibreByCode(parts.calibre) : null;
    const calibreRequired = (L.calibre || 0) > 0 && schema.validateCalibre !== false;
    const isCalibreValid = !calibreRequired || Boolean(matchedCalibre) || parts.calibre === '00';
    const isQualityValid = Boolean(matchedQuality);
    const qualityDetails = PackingOptions.getDetailsForQuality(matchedQuality ? matchedQuality.code : parts.calidad);

    return {
      isValid: isQualityValid && isCalibreValid,
      isConfigurableFormat: true,
      invalidQuality: !isQualityValid,
      invalidCalibre: !isCalibreValid,
      fullCode: clean,
      empCode: parts.empacador || '0000',
      barcodeQualityCode: parts.calidad,
      qualityCode: isQualityValid ? qualityDetails.qualityCode : parts.calidad,
      qualityId: qualityDetails.qualityId,
      calidadNombre: isQualityValid ? qualityDetails.calidad : `Calidad ${parts.calidad}`,
      calidadCorto: isQualityValid ? qualityDetails.calidadCorto : parts.calidad,
      calibreCode: matchedCalibre ? matchedCalibre.code : (parts.calibre || ''),
      calibreLabel: matchedCalibre ? matchedCalibre.label : (parts.calibre === '00' ? 'Sin Calibre' : (parts.calibre ? `Calibre ${parts.calibre.replace(/^0+/, '') || parts.calibre}` : '')),
      correlativo: parts.correlativo || '',
      boxTypeCode: qualityDetails.boxCode,
      tipoCajaNombre: qualityDetails.boxName,
      tipoCajaCorto: qualityDetails.boxName,
      envaseCompleto: qualityDetails.fullName
    };
  }

  // 2. Compatibilidad con formatos anteriores si está habilitada
  if (schema.legacyFallback !== false) {
    if (clean.length === 7 || (clean.length > 7 && isLegacy3DigitPrefix)) {
      const barcodeQualityCode = clean.substring(0, 3);
      const empCode = clean.substring(3, 7);
      const qualityDetails = PackingOptions.getDetailsForQuality(barcodeQualityCode);
      return {
        isValid: true,
        isLegacy: true,
        fullCode: clean,
        empCode,
        barcodeQualityCode,
        qualityCode: qualityDetails.qualityCode,
        qualityId: qualityDetails.qualityId,
        calidadNombre: qualityDetails.calidad,
        calidadCorto: qualityDetails.calidadCorto,
        calibreCode: '',
        calibreLabel: '',
        correlativo: clean.length > 7 ? clean.substring(7) : '',
        boxTypeCode: qualityDetails.boxCode,
        tipoCajaNombre: qualityDetails.boxName,
        tipoCajaCorto: qualityDetails.boxName,
        envaseCompleto: qualityDetails.fullName
      };
    }

    if (clean.length === 10) {
      const empCode = clean.substring(0, 4);
      const barcodeQualityCode = clean.substring(4, 6);
      const correlativo = clean.substring(6, 10);
      const qualityDetails = PackingOptions.getDetailsForQuality(barcodeQualityCode);
      return {
        isValid: true,
        isLegacy: true,
        fullCode: clean,
        empCode,
        barcodeQualityCode,
        qualityCode: qualityDetails.qualityCode,
        qualityId: qualityDetails.qualityId,
        calidadNombre: qualityDetails.calidad,
        calidadCorto: qualityDetails.calidadCorto,
        calibreCode: '',
        calibreLabel: '',
        correlativo,
        boxTypeCode: qualityDetails.boxCode,
        tipoCajaNombre: qualityDetails.boxName,
        tipoCajaCorto: qualityDetails.boxName,
        envaseCompleto: qualityDetails.fullName
      };
    }

    if (clean.length === 6) {
      const empCode = clean.substring(0, 4);
      const barcodeQualityCode = clean.substring(4, 6);
      const qualityDetails = PackingOptions.getDetailsForQuality(barcodeQualityCode);
      return {
        isValid: true,
        isLegacy: true,
        fullCode: clean,
        empCode,
        barcodeQualityCode,
        qualityCode: qualityDetails.qualityCode,
        qualityId: qualityDetails.qualityId,
        calidadNombre: qualityDetails.calidad,
        calidadCorto: qualityDetails.calidadCorto,
        calibreCode: '',
        calibreLabel: '',
        correlativo: '',
        boxTypeCode: qualityDetails.boxCode,
        tipoCajaNombre: qualityDetails.boxName,
        tipoCajaCorto: qualityDetails.boxName,
        envaseCompleto: qualityDetails.fullName
      };
    }
  }

  // 3. Fallback si escanean código no estándar (solo aceptado en Modo Prueba)
  const fallbackEmp = clean.padStart(L.empacador || 4, '0').slice(-(L.empacador || 4));
  const qualityDetails = PackingOptions.getDetailsForQuality(PickingCatalogConfig.qualities[0]?.code || '1');
  return {
    isValid: false,
    fullCode: clean,
    empCode: fallbackEmp,
    barcodeQualityCode: PickingCatalogConfig.qualities[0]?.code || '1',
    qualityCode: qualityDetails.qualityCode,
    qualityId: qualityDetails.qualityId,
    calidadNombre: qualityDetails.calidad,
    calidadCorto: qualityDetails.calidadCorto,
    calibreCode: '',
    calibreLabel: '',
    correlativo: '',
    boxTypeCode: qualityDetails.boxCode,
    tipoCajaNombre: qualityDetails.boxName,
    tipoCajaCorto: qualityDetails.boxName,
    envaseCompleto: qualityDetails.fullName
  };
}

// Alias para mantener compatibilidad en todo el código
const parseAgroBarcode = parseVeteBarcode;

// ==============================================================================
// 1C. CONTROL DE PESO Y DEVOLUCIÓN DE CAJAS (SOLO ADMINISTRATIVOS)
//     Permite escanear una caja con bajo peso en balanza, ver de quién es,
//     borrar el escaneo si ya estaba registrada y marcar la devolución hasta
//     que vuelva a pasar por la línea (reingreso automático o manual).
// ==============================================================================
const BoxReturnManager = window.BoxReturnManager = {
  storageKey: 'magaretto_devoluciones_v1',
  returns: [],
  currentLookup: null,
  filterMode: 'pendiente', // 'pendiente' | 'todas'

  isOpen() {
    const modal = document.getElementById('modalReturnBox');
    return !!(modal && modal.classList.contains('open'));
  },

  loadFromLocalStorage() {
    try {
      const raw = localStorage.getItem(this.storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) this.returns = parsed;
      }
    } catch (e) {
      console.warn('Error leyendo devoluciones locales:', e);
    }
  },

  saveToLocalStorage() {
    try {
      const capped = (this.returns || []).slice(0, 200);
      localStorage.setItem(this.storageKey, JSON.stringify(capped));
    } catch (e) {
      console.warn('Error guardando devoluciones locales:', e);
    }
  },

  handleRemoteUpdate(rawVal) {
    if (!rawVal) return;
    try {
      const parsed = typeof rawVal === 'string' ? JSON.parse(rawVal) : rawVal;
      if (Array.isArray(parsed)) {
        this.returns = parsed;
        this.saveToLocalStorage();
        this.updatePendingBadge();
        this.renderHistoryList();
      }
    } catch (e) {
      console.warn('Error procesando devoluciones remotas:', e);
    }
  },

  async loadFromSupabase() {
    if (!AppState.supabaseClient || !AppState.supabaseConnected) return;
    try {
      const { data, error } = await AppState.supabaseClient
        .from('configuracion')
        .select('id, nombre_empresa')
        .eq('id', 'devoluciones_log')
        .maybeSingle();

      if (!error && data && data.nombre_empresa) {
        this.handleRemoteUpdate(data.nombre_empresa);
      }
    } catch (e) {
      console.warn('Error leyendo devoluciones desde Supabase:', e);
    }
  },

  async saveToSupabase() {
    if (!AppState.supabaseClient || !AppState.supabaseConnected) return;
    try {
      const capped = (this.returns || []).slice(0, 200);
      await AppState.supabaseClient
        .from('configuracion')
        .upsert({
          id: 'devoluciones_log',
          nombre_empresa: JSON.stringify(capped),
          updated_at: new Date().toISOString()
        });
    } catch (e) {
      console.warn('Error guardando devoluciones en Supabase:', e);
    }
  },

  getPendingCount() {
    return (this.returns || []).filter(r => r.status === 'pendiente').length;
  },

  updatePendingBadge() {
    const count = this.getPendingCount();
    ['returnPendingBadgeTop', 'returnPendingBadgeScanner', 'returnPendingCountHeader'].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.textContent = count;
        if (id !== 'returnPendingCountHeader') {
          el.style.display = count > 0 ? 'inline-flex' : 'none';
        }
      }
    });
  },

  openModal() {
    const modal = document.getElementById('modalReturnBox');
    if (!modal) return;
    this.currentLookup = null;
    const input = document.getElementById('returnBoxBarcodeInput');
    const weightInput = document.getElementById('returnBoxWeightInput');
    const noteInput = document.getElementById('returnBoxNoteInput');
    if (input) input.value = '';
    if (weightInput) weightInput.value = '';
    if (noteInput) noteInput.value = '';
    this.renderLookupPlaceholder();
    this.renderHistoryList();
    this.updatePendingBadge();
    modal.classList.add('open');
    setTimeout(() => {
      if (input) input.focus();
    }, 80);
  },

  closeModal() {
    const modal = document.getElementById('modalReturnBox');
    if (modal) modal.classList.remove('open');
    this.currentLookup = null;
  },

  renderLookupPlaceholder() {
    const box = document.getElementById('returnBoxLookupResult');
    const btnConfirm = document.getElementById('btnConfirmReturnBox');
    if (btnConfirm) btnConfirm.disabled = true;
    if (!box) return;
    box.innerHTML = `
      <div style="text-align:center; padding:1.5rem 1rem; color:var(--text-muted); border:1px dashed var(--border-color, rgba(255,255,255,0.15)); border-radius:10px;">
        <i class="fa-solid fa-barcode" style="font-size:1.8rem; opacity:0.5; margin-bottom:0.45rem; display:block;"></i>
        <div style="font-weight:600; color:var(--text-secondary);">Escaneá o ingresá el código de barras de la caja</div>
        <div style="font-size:0.8rem; margin-top:4px;">El sistema mostrará el empacador, calidad, calibre, correlativo y verificará si ya fue escaneada para descontarla.</div>
      </div>
    `;
  },

  findMatchingLocalScans(cleanCode, empCode, correlativo) {
    const poolMap = new Map();
    const allSources = [
      ...(AppState.todayScans || []),
      ...(AppState.recentScans || []),
      ...(AppState.historicalScansMeta || [])
    ];
    const normCode = String(cleanCode || '').trim().toUpperCase();
    const normEmp = String(empCode || '').replace(/\D/g, '').padStart(4, '0');
    const normCorr = String(correlativo || '').trim().toUpperCase();

    allSources.forEach(s => {
      if (!s || !s.id) return;
      const sBarcode = String(s.codigo_barra_leido || '').trim().toUpperCase();
      const det = PickingCatalogConfig.extractRecordDetails(s);
      const sEmp = String(det.empCode || '').replace(/\D/g, '').padStart(4, '0');
      const sCorr = String(det.correlativo || '').trim().toUpperCase();

      const exactBarcodeMatch = sBarcode && sBarcode === normCode;
      const empCorrMatch = normCorr && normEmp && sEmp === normEmp && sCorr === normCorr;
      if (exactBarcodeMatch || empCorrMatch) {
        poolMap.set(s.id, s);
      }
    });
    return Array.from(poolMap.values()).sort((a, b) => new Date(b.fecha_hora) - new Date(a.fecha_hora));
  },

  async lookupBarcode(rawCode) {
    const cleanCode = String(rawCode || '').trim().replace(/[^0-9a-zA-Z]/g, '').toUpperCase();
    if (!cleanCode) return;

    const input = document.getElementById('returnBoxBarcodeInput');
    if (input) input.value = cleanCode;

    const parsed = parseVeteBarcode(cleanCode);
    const normEmp = String(parsed.empCode || '').replace(/\D/g, '').padStart(4, '0');
    const emp = (AppState.employees || []).find(e =>
      String(e.codigo_empleado || '').replace(/\D/g, '').padStart(4, '0') === normEmp ||
      String(e.codigo_empleado || '').trim().toUpperCase() === String(parsed.empCode || '').toUpperCase()
    );

    let matchedScans = this.findMatchingLocalScans(cleanCode, parsed.empCode, parsed.correlativo);

    // Verificar también en vivo en Supabase por si otra PC/escáner la registró recién
    if (AppState.supabaseConnected && AppState.supabaseClient) {
      try {
        const { data } = await AppState.supabaseClient
          .from('registros_cajas')
          .select('*')
          .eq('codigo_barra_leido', cleanCode)
          .order('fecha_hora', { ascending: false })
          .limit(10);
        if (Array.isArray(data) && data.length > 0) {
          const merged = new Map();
          matchedScans.forEach(s => merged.set(s.id, s));
          data.forEach(d => merged.set(d.id, d));
          matchedScans = Array.from(merged.values()).sort((a, b) => new Date(b.fecha_hora) - new Date(a.fecha_hora));
        }
      } catch (e) {
        console.warn('Error consultando caja en Supabase:', e);
      }
    }

    const existingPendingReturn = (this.returns || []).find(r =>
      r.status === 'pendiente' &&
      ((r.codigo_barra && r.codigo_barra === cleanCode) ||
       (parsed.correlativo && r.emp_code === parsed.empCode && r.correlativo === parsed.correlativo))
    );

    this.currentLookup = {
      cleanCode,
      parsed,
      employee: emp || null,
      empName: emp ? emp.nombre_completo : (matchedScans[0]?.empleado_nombre_snapshot || `Operario ${parsed.empCode}`),
      empDni: emp?.dni_rut || '-',
      matchedScans,
      existingPendingReturn
    };

    this.renderLookupResult();
  },

  renderLookupResult() {
    const box = document.getElementById('returnBoxLookupResult');
    const btnConfirm = document.getElementById('btnConfirmReturnBox');
    if (!box) return;

    if (!this.currentLookup) {
      this.renderLookupPlaceholder();
      return;
    }

    const { cleanCode, parsed, empName, empDni, matchedScans, existingPendingReturn } = this.currentLookup;
    const hasScan = matchedScans.length > 0;
    const firstScan = matchedScans[0] || null;
    const scanDateStr = firstScan && firstScan.fecha_hora
      ? `${new Date(firstScan.fecha_hora).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })} (${new Date(firstScan.fecha_hora).toLocaleDateString('es-AR')})`
      : '';

    const statusBanner = hasScan
      ? `<div style="padding:10px 12px; border-radius:8px; background:rgba(245,158,11,0.14); border:1px solid rgba(245,158,11,0.45); color:#fbbf24; font-size:0.86rem; display:flex; align-items:flex-start; gap:10px;">
           <i class="fa-solid fa-triangle-exclamation" style="margin-top:2px;"></i>
           <div>
             <strong>YA ESCANEADA EN PRODUCCIÓN (${matchedScans.length} ${matchedScans.length === 1 ? 'registro' : 'registros'}):</strong>
             Escaneada el ${escapeHtml(scanDateStr)} en <strong>${escapeHtml(firstScan.linea_empaque || 'Zona 1')}</strong>.
             Al confirmar devolución <strong>se borrará ese escaneo</strong> para descontarla y permitir que vuelva a pasar.
           </div>
         </div>`
      : `<div style="padding:10px 12px; border-radius:8px; background:rgba(59,130,246,0.12); border:1px solid rgba(59,130,246,0.35); color:#93c5fd; font-size:0.86rem; display:flex; align-items:flex-start; gap:10px;">
           <i class="fa-solid fa-circle-info" style="margin-top:2px;"></i>
           <div>
             <strong>NO FIGURA ESCANEADA EN PRODUCCIÓN ACTUALMENTE</strong> (o ya fue eliminada).
             Podés igual marcar la devolución para avisar/registrar al empacador y controlar su reingreso.
           </div>
         </div>`;

    const pendingWarn = existingPendingReturn
      ? `<div style="padding:8px 12px; border-radius:8px; background:rgba(239,68,68,0.14); border:1px solid rgba(239,68,68,0.4); color:#fca5a5; font-size:0.82rem;">
           <i class="fa-solid fa-clock-rotate-left"></i> <strong>Aviso:</strong> Esta caja ya tiene una devolución marcada como <em>Pendiente</em> desde ${new Date(existingPendingReturn.returned_at).toLocaleTimeString('es-AR')}.
         </div>`
      : '';

    box.innerHTML = `
      <div style="display:flex; flex-direction:column; gap:10px; padding:12px; border-radius:10px; background:var(--bg-elevated, rgba(255,255,255,0.03)); border:1px solid var(--border-color, rgba(255,255,255,0.1));">
        ${statusBanner}
        ${pendingWarn}
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(170px, 1fr)); gap:8px;">
          <div style="padding:8px 10px; border-radius:8px; background:rgba(0,0,0,0.18);">
            <div style="font-size:0.7rem; color:var(--text-muted); text-transform:uppercase; font-weight:700;">Empacador</div>
            <div style="font-weight:800; font-size:1rem; color:var(--text-primary);">${escapeHtml(empName)}</div>
            <div style="font-size:0.75rem; color:var(--accent-primary); font-family:var(--font-mono); font-weight:700;">Cód: ${escapeHtml(parsed.empCode)} · DNI: ${escapeHtml(empDni)}</div>
          </div>
          <div style="padding:8px 10px; border-radius:8px; background:rgba(0,0,0,0.18);">
            <div style="font-size:0.7rem; color:var(--text-muted); text-transform:uppercase; font-weight:700;">Calidad y Calibre</div>
            <div style="font-weight:800; font-size:0.95rem; color:var(--text-primary);">${escapeHtml(parsed.calidadNombre)} (${escapeHtml(parsed.qualityCode)})</div>
            <div style="font-size:0.8rem; color:var(--status-success); font-weight:700;">${escapeHtml(parsed.calibreLabel || 'Sin Calibre')} · ${escapeHtml(parsed.tipoCajaNombre)}</div>
          </div>
          <div style="padding:8px 10px; border-radius:8px; background:rgba(0,0,0,0.18);">
            <div style="font-size:0.7rem; color:var(--text-muted); text-transform:uppercase; font-weight:700;">Correlativo y Barra</div>
            <div style="font-weight:800; font-size:1rem; color:var(--accent-primary); font-family:var(--font-mono);">#${escapeHtml(parsed.correlativo || '----')}</div>
            <div style="font-size:0.75rem; color:var(--text-muted); font-family:var(--font-mono);">${escapeHtml(cleanCode)}</div>
          </div>
        </div>
      </div>
    `;

    if (btnConfirm) {
      btnConfirm.disabled = false;
      btnConfirm.innerHTML = hasScan
        ? `<i class="fa-solid fa-rotate-left"></i> Confirmar Devolución y Borrar Escaneo (${matchedScans.length})`
        : `<i class="fa-solid fa-rotate-left"></i> Marcar Caja como Devuelta`;
    }
  },

  async confirmReturn() {
    if (!this.currentLookup) {
      showToast('Escaneá primero el código de barra de la caja.', 'warning');
      return;
    }

    const { cleanCode, parsed, empName, matchedScans } = this.currentLookup;
    const weightVal = (document.getElementById('returnBoxWeightInput')?.value || '').trim();
    const reasonVal = document.getElementById('returnBoxReasonSelect')?.value || 'Bajo peso en balanza';
    const noteVal = (document.getElementById('returnBoxNoteInput')?.value || '').trim();
    const fullMotivo = noteVal ? `${reasonVal} · ${noteVal}` : reasonVal;

    // 1. Borrar los registros existentes de esta caja en memoria, IndexedDB, cooldown y Supabase
    if (matchedScans.length > 0) {
      const idsToDelete = new Set(matchedScans.map(s => s.id).filter(Boolean));
      const normCode = cleanCode.toUpperCase();

      const removedHist = (typeof DB !== 'undefined' && typeof DB._removeHistoricalRecords === 'function')
        ? DB._removeHistoricalRecords(s => idsToDelete.has(s.id) || String(s.codigo_barra_leido || '').toUpperCase() === normCode)
        : 0;
      AppState.todayScans = (AppState.todayScans || []).filter(s => !idsToDelete.has(s.id) && String(s.codigo_barra_leido || '').toUpperCase() !== normCode);
      AppState.recentScans = (AppState.recentScans || []).filter(s => !idsToDelete.has(s.id) && String(s.codigo_barra_leido || '').toUpperCase() !== normCode);
      if (!removedHist) {
        AppState.historicalScansMeta = (AppState.historicalScansMeta || []).filter(s => !idsToDelete.has(s.id) && String(s.codigo_barra_leido || '').toUpperCase() !== normCode);
      }

      if (typeof PickingCatalogConfig !== 'undefined') {
        PickingCatalogConfig.clearCorrelativoGuard(parsed.empCode, parsed.correlativo);
        PickingCatalogConfig.rebuildCorrelativoIndex('both');
      }

      if (typeof MultiZoneScannerManager !== 'undefined' && MultiZoneScannerManager.lastTimeByScopeKey) {
        Object.keys(MultiZoneScannerManager.lastTimeByScopeKey).forEach(k => {
          if (k.endsWith(`__${cleanCode}`) || k.endsWith(`__${normCode}`)) {
            delete MultiZoneScannerManager.lastTimeByScopeKey[k];
          }
        });
      }

      if (DB && DB.db) {
        try {
          const tx = DB.db.transaction(['scans_queue'], 'readwrite');
          const store = tx.objectStore('scans_queue');
          const req = store.getAll();
          req.onsuccess = () => {
            (req.result || []).forEach(item => {
              if (idsToDelete.has(item.id) || String(item.codigo_barra_leido || '').toUpperCase() === normCode) {
                if (item.local_id) store.delete(item.local_id);
              }
            });
          };
        } catch (_) {}
      }

      if (AppState.supabaseConnected && AppState.supabaseClient) {
        try {
          const remoteIds = Array.from(idsToDelete).filter(id => !String(id).startsWith('scan_') && !String(id).startsWith('waste_'));
          if (remoteIds.length > 0) {
            await AppState.supabaseClient.from('registros_cajas').delete().in('id', remoteIds);
          }
          // Respaldo adicional por código exacto sin restricción de fecha para liberar la caja en cualquier jornada
          await AppState.supabaseClient
            .from('registros_cajas')
            .delete()
            .eq('codigo_barra_leido', normCode)
            .not('codigo_calidad', 'in', '("DS","DESCARTE")');
        } catch (err) {
          console.warn('Error borrando registro devuelto en Supabase:', err);
        }
      }
    }

    // 2. Registrar la devolución marcada por el administrativo
    const returnEntry = {
      id: 'ret_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
      codigo_barra: cleanCode,
      emp_code: parsed.empCode,
      emp_name: empName,
      calidad: parsed.calidadNombre,
      calibre: parsed.calibreLabel || parsed.calibreCode || '',
      correlativo: parsed.correlativo || '',
      envase: parsed.tipoCajaNombre || '',
      peso_observado: weightVal,
      motivo: fullMotivo,
      had_existing_scan: matchedScans.length > 0,
      deleted_count: matchedScans.length,
      returned_by: AppState.currentUser?.nombre_completo || AppState.currentUser?.username || 'Administrativo',
      returned_at: new Date().toISOString(),
      status: 'pendiente',
      reentered_at: null
    };

    this.returns.unshift(returnEntry);
    this.saveToLocalStorage();
    this.saveToSupabase();
    this.updatePendingBadge();
    this.renderHistoryList();
    updateAllDashboardStats();
    renderLiveScansList();

    if (typeof AudioPlayer !== 'undefined') AudioPlayer.playSuccessBeep();
    const deletedMsg = matchedScans.length > 0
      ? `Escaneo eliminado (${matchedScans.length}) para permitir su reingreso.`
      : 'Registrada en control de devoluciones.';
    showToast(`↩️ Caja #${parsed.correlativo || cleanCode} devuelta a ${empName}. ${deletedMsg}`, 'warning');

    // Resetear input listo para escanear otra caja
    this.currentLookup = null;
    const input = document.getElementById('returnBoxBarcodeInput');
    const weightIn = document.getElementById('returnBoxWeightInput');
    const noteIn = document.getElementById('returnBoxNoteInput');
    if (input) { input.value = ''; input.focus(); }
    if (weightIn) weightIn.value = '';
    if (noteIn) noteIn.value = '';
    this.renderLookupPlaceholder();
  },

  markReenteredIfPending(empCode, correlativo, cleanCode, timestampIso) {
    const normEmp = String(empCode || '').replace(/\D/g, '').padStart(4, '0');
    const normCorr = String(correlativo || '').trim().toUpperCase();
    const normCode = String(cleanCode || '').trim().toUpperCase();

    let updated = false;
    (this.returns || []).forEach(r => {
      if (r.status !== 'pendiente') return;
      const rEmp = String(r.emp_code || '').replace(/\D/g, '').padStart(4, '0');
      const rCorr = String(r.correlativo || '').trim().toUpperCase();
      const rCode = String(r.codigo_barra || '').trim().toUpperCase();
      if ((normCode && rCode === normCode) || (normCorr && normEmp && rEmp === normEmp && rCorr === normCorr)) {
        r.status = 'reingresada';
        r.reentered_at = timestampIso || new Date().toISOString();
        updated = true;
      }
    });

    if (updated) {
      this.saveToLocalStorage();
      this.saveToSupabase();
      this.updatePendingBadge();
      if (this.isOpen()) this.renderHistoryList();
      showToast(`🔄 Caja devuelta #${normCorr || normCode} volvió a pasar y quedó marcada como Reingresada.`, 'success');
    }
    return updated;
  },

  markManualReentered(returnId) {
    const item = (this.returns || []).find(r => r.id === returnId);
    if (!item) return;
    item.status = 'reingresada';
    item.reentered_at = new Date().toISOString();
    this.saveToLocalStorage();
    this.saveToSupabase();
    this.updatePendingBadge();
    this.renderHistoryList();
    showToast(`✅ Devolución #${item.correlativo || item.codigo_barra} marcada como reingresada.`, 'success');
  },

  deleteReturnEntry(returnId) {
    this.returns = (this.returns || []).filter(r => r.id !== returnId);
    this.saveToLocalStorage();
    this.saveToSupabase();
    this.updatePendingBadge();
    this.renderHistoryList();
  },

  setFilterMode(mode) {
    this.filterMode = mode;
    const btnPend = document.getElementById('btnFilterReturnsPending');
    const btnAll = document.getElementById('btnFilterReturnsAll');
    if (btnPend) btnPend.classList.toggle('btn-primary', mode === 'pendiente');
    if (btnPend) btnPend.classList.toggle('btn-secondary', mode !== 'pendiente');
    if (btnAll) btnAll.classList.toggle('btn-primary', mode === 'todas');
    if (btnAll) btnAll.classList.toggle('btn-secondary', mode !== 'todas');
    this.renderHistoryList();
  },

  renderHistoryList() {
    const tbody = document.getElementById('returnBoxHistoryBody');
    if (!tbody) return;

    const list = this.filterMode === 'pendiente'
      ? (this.returns || []).filter(r => r.status === 'pendiente')
      : (this.returns || []);

    if (list.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" style="text-align:center; padding:1.4rem; color:var(--text-muted);">
            ${this.filterMode === 'pendiente' ? 'No hay cajas devueltas pendientes de reingreso.' : 'No hay devoluciones registradas aún.'}
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = list.slice(0, 40).map(r => {
      const retDate = new Date(r.returned_at);
      const timeStr = isNaN(retDate.getTime()) ? '-' : retDate.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
      const isPending = r.status === 'pendiente';
      const reTimeStr = r.reentered_at ? new Date(r.reentered_at).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }) : '';
      const statusBadge = isPending
        ? `<span class="ui-badge ui-badge-warning"><i class="fa-solid fa-clock"></i> Pendiente</span>`
        : `<span class="ui-badge ui-badge-success"><i class="fa-solid fa-check"></i> Reingresada ${reTimeStr}</span>`;

      return `
        <tr>
          <td style="font-family:var(--font-mono); font-size:0.8rem;">
            <div><strong>#${escapeHtml(r.correlativo || '-')}</strong></div>
            <div style="color:var(--text-muted); font-size:0.72rem;">${escapeHtml(r.codigo_barra)}</div>
          </td>
          <td>
            <div style="font-weight:700; font-size:0.85rem;">${escapeHtml(r.emp_name)}</div>
            <div style="font-size:0.72rem; color:var(--accent-primary); font-family:var(--font-mono);">Cód: ${escapeHtml(r.emp_code)}</div>
          </td>
          <td style="font-size:0.8rem;">
            <div>${escapeHtml(r.calidad)} · <strong>${escapeHtml(r.calibre || '-')}</strong></div>
            <div style="font-size:0.72rem; color:var(--text-muted);">${escapeHtml(r.motivo)}${r.peso_observado ? ` (${escapeHtml(r.peso_observado)})` : ''}</div>
          </td>
          <td style="font-size:0.78rem; color:var(--text-secondary);">
            <div>${timeStr}</div>
            <div style="font-size:0.7rem; color:var(--text-muted);">${r.had_existing_scan ? 'Escaneo borrado ✓' : 'Sin escaneo previo'}</div>
          </td>
          <td>${statusBadge}</td>
          <td style="text-align:right; white-space:nowrap;">
            ${isPending ? `<button type="button" class="btn-secondary btn-sm" style="padding:3px 8px; font-size:0.74rem;" onclick="BoxReturnManager.markManualReentered('${r.id}')" title="Marcar manualmente que la caja volvió a pasar"><i class="fa-solid fa-check"></i> Reingresó</button>` : ''}
            <button type="button" class="btn-action-sm btn-delete-user" onclick="BoxReturnManager.deleteReturnEntry('${r.id}')" title="Eliminar del historial">
              <i class="fa-solid fa-trash"></i>
            </button>
          </td>
        </tr>
      `;
    }).join('');
  },

  init() {
    this.loadFromLocalStorage();
    this.updatePendingBadge();

    ['btnTopbarReturnBox', 'btnScannerReturnBox'].forEach(id => {
      const btn = document.getElementById(id);
      if (btn) btn.addEventListener('click', () => this.openModal());
    });

    const btnClose = document.getElementById('btnCloseReturnBoxModal');
    const btnCancel = document.getElementById('btnCancelReturnBoxModal');
    [btnClose, btnCancel].forEach(b => {
      if (b) b.addEventListener('click', () => this.closeModal());
    });

    const modal = document.getElementById('modalReturnBox');
    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) this.closeModal();
      });
    }

    const input = document.getElementById('returnBoxBarcodeInput');
    if (input) {
      let autoLookupTimer = null;
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          clearTimeout(autoLookupTimer);
          this.lookupBarcode(input.value);
        }
      });
      input.addEventListener('input', () => {
        clearTimeout(autoLookupTimer);
        const clean = String(input.value || '').trim().replace(/[^0-9a-zA-Z]/g, '');
        if (clean.length >= (PickingCatalogConfig.getExpectedLength() || 11)) {
          autoLookupTimer = setTimeout(() => this.lookupBarcode(clean), 160);
        }
      });
    }

    const btnLookup = document.getElementById('btnLookupReturnBox');
    if (btnLookup && input) {
      btnLookup.addEventListener('click', () => this.lookupBarcode(input.value));
    }

    const btnCam = document.getElementById('btnCameraReturnBox');
    if (btnCam) {
      btnCam.addEventListener('click', () => MobileCameraScanner.open());
    }

    const btnConfirm = document.getElementById('btnConfirmReturnBox');
    if (btnConfirm) {
      btnConfirm.addEventListener('click', () => this.confirmReturn());
    }

    const btnPend = document.getElementById('btnFilterReturnsPending');
    const btnAll = document.getElementById('btnFilterReturnsAll');
    if (btnPend) btnPend.addEventListener('click', () => this.setFilterMode('pendiente'));
    if (btnAll) btnAll.addEventListener('click', () => this.setFilterMode('todas'));

    this.loadFromSupabase();
  }
};

// Empleados iniciales de respaldo con códigos de 4 dígitos (con IDs exactos sincronizados con Supabase)
const INITIAL_FALLBACK_EMPLOYEES = [
  { id: '49280d93-4242-465b-91c3-bca5c911dfa8', codigo_empleado: '0101', nombre: 'Juan Carlos', apellido: 'Mendoza', nombre_completo: 'Juan Carlos Mendoza', dni_rut: '28.450.123', telefono: '+54 9 261 455-1122', tarifa_personalizada: 1600.00, activo: true },
  { id: '0689de4c-abf0-4cd1-9c71-9b5be0dcdf87', codigo_empleado: '0102', nombre: 'María Elena', apellido: 'Gómez', nombre_completo: 'María Elena Gómez', dni_rut: '30.124.789', telefono: '+54 9 261 455-2233', tarifa_personalizada: 1600.00, activo: true },
  { id: '5f9525b6-529f-4313-bcd1-562e3a5d274a', codigo_empleado: '0103', nombre: 'Pedro Antonio', apellido: 'López', dni_rut: '27.890.456', telefono: '+54 9 261 455-3344', tarifa_personalizada: 1600.00, activo: true },
  { id: '657e0343-60cb-4875-87f9-f13941c2aeaf', codigo_empleado: '0104', nombre: 'Rosaura', apellido: 'Benítez', dni_rut: '32.654.987', telefono: '+54 9 261 455-4455', tarifa_personalizada: 1600.00, activo: true },
  { id: '887f1a90-5456-4f6b-b3f9-a1e648b7165a', codigo_empleado: '0121', nombre: 'Carlos', apellido: 'Rodríguez (Ejemplo 0121)', nombre_completo: 'Carlos Rodríguez (Ejemplo 0121)', dni_rut: '31.852.963', telefono: '+54 9 261 455-7788', tarifa_personalizada: 1600.00, activo: true },
  { id: '0f3d7414-1348-4fa2-835d-e2c033611776', codigo_empleado: '2010', nombre: 'Operario 2010', apellido: '(Línea de Empaque)', nombre_completo: 'Operario 2010 (Línea de Empaque)', dni_rut: '35.201.002', telefono: '+54 9 261 455-2010', tarifa_personalizada: 1600.00, activo: true }
];

// ==============================================================================
// 2. MOTOR DE SONIDO (WEB AUDIO API) - BEEP FUERTE Y POTENTE (< 5ms LATENCIA)
// ==============================================================================
class SoundEngine {
  constructor() {
    this.audioCtx = null;
  }

  _initContext() {
    if (!this.audioCtx) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      this.audioCtx = new AudioContextClass();
    }
    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume();
    }
  }

  /**
   * Beep de Éxito: Tono agudo (1200Hz y armónico 1800Hz), claro y penetrante para plantas de empaque ruidosas
   */
  playSuccessBeep() {
    try {
      this._initContext();
      const ctx = this.audioCtx;
      const now = ctx.currentTime;
      const vol = APP_CONFIG.AUDIO_VOLUME;

      // Oscilador 1: Tono Principal (1200 Hz)
      const osc1 = ctx.createOscillator();
      const gain1 = ctx.createGain();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(1200, now);
      osc1.frequency.exponentialRampToValueAtTime(1400, now + 0.1);

      gain1.gain.setValueAtTime(0, now);
      gain1.gain.linearRampToValueAtTime(vol * 0.9, now + 0.015);
      gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.13);

      // Oscilador 2: Armónico de Brillo (1800 Hz)
      const osc2 = ctx.createOscillator();
      const gain2 = ctx.createGain();
      osc2.type = 'triangle';
      osc2.frequency.setValueAtTime(1800, now);
      gain2.gain.setValueAtTime(0, now);
      gain2.gain.linearRampToValueAtTime(vol * 0.4, now + 0.015);
      gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.11);

      osc1.connect(gain1);
      gain1.connect(ctx.destination);
      osc2.connect(gain2);
      gain2.connect(ctx.destination);

      osc1.start(now);
      osc2.start(now);
      osc1.stop(now + 0.14);
      osc2.stop(now + 0.14);
    } catch (e) {
      console.warn('Audio Context no pudo reproducir tono:', e);
    }
  }

  /**
   * Tono de Error / Desconocido: Doble tono grave tipo zumbador (280Hz)
   */
  playErrorBeep() {
    try {
      this._initContext();
      const ctx = this.audioCtx;
      const now = ctx.currentTime;
      const vol = APP_CONFIG.AUDIO_VOLUME;

      // Dos pulsos de advertencia graves
      [0, 0.15].forEach(offset => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(260, now + offset);

        gain.gain.setValueAtTime(0, now + offset);
        gain.gain.linearRampToValueAtTime(vol * 0.8, now + offset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.11);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + offset);
        osc.stop(now + offset + 0.12);
      });
    } catch (e) {
      console.warn('Audio error beep falló:', e);
    }
  }

  /**
   * Alarma Sonora de Duplicado de Correlativo (Alerta de Alta Urgencia):
   * 3 pulsos potentes y penetrantes tipo sirena industrial descendente (880Hz -> 320Hz)
   * Diseñado específicamente para alertar al operador en caso de doble picking
   */
  playDuplicateAlertSound() {
    try {
      this._initContext();
      const ctx = this.audioCtx;
      const now = ctx.currentTime;
      const vol = APP_CONFIG.AUDIO_VOLUME;

      [0, 0.15, 0.30].forEach(offset => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(880, now + offset);
        osc.frequency.exponentialRampToValueAtTime(320, now + offset + 0.12);

        gain.gain.setValueAtTime(0, now + offset);
        gain.gain.linearRampToValueAtTime(vol * 0.95, now + offset + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.13);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + offset);
        osc.stop(now + offset + 0.14);
      });
    } catch (e) {
      console.warn('Audio duplicate alert falló:', e);
    }
  }

  playDuplicateBeep() {
    this.playDuplicateAlertSound();
  }
}

const AudioPlayer = new SoundEngine();

// ==============================================================================
// 3. GESTOR MULTI-ZONA (3 LÍNEAS / ZONAS x 4 ESCÁNERES = 12 ESCÁNERES EN 1 PC)
// ==============================================================================
const MultiZoneScannerManager = {
  storageKey: 'magaretto_zones_config_v1',
  stationStorageKey: 'magaretto_station_id_v1',
  remoteCacheKey: 'magaretto_remote_stations_v1',
  CLOUD_DOC_ID: 'multi_zone_scanners_v1',
  REMOTE_LIVE_TTL_MS: 6 * 60 * 1000,
  TOTAL_SCANNERS: 12,
  SCANNER_DEFS: [
    { id: 1,  code: '1L1', zoneId: 'zona_1', line: 1, side: 'Izquierda', position: 1, location: 'Línea 1 · Izquierda 1', shortLoc: 'Izq 1', legacyPrefix: 'S1' },
    { id: 2,  code: '1L2', zoneId: 'zona_1', line: 1, side: 'Izquierda', position: 2, location: 'Línea 1 · Izquierda 2', shortLoc: 'Izq 2', legacyPrefix: 'S2' },
    { id: 3,  code: '1R1', zoneId: 'zona_1', line: 1, side: 'Derecha',   position: 1, location: 'Línea 1 · Derecha 1',   shortLoc: 'Der 1', legacyPrefix: 'S3' },
    { id: 4,  code: '1R2', zoneId: 'zona_1', line: 1, side: 'Derecha',   position: 2, location: 'Línea 1 · Derecha 2',   shortLoc: 'Der 2', legacyPrefix: 'S4' },
    { id: 5,  code: '2L1', zoneId: 'zona_2', line: 2, side: 'Izquierda', position: 1, location: 'Línea 2 · Izquierda 1', shortLoc: 'Izq 1', legacyPrefix: 'S5' },
    { id: 6,  code: '2L2', zoneId: 'zona_2', line: 2, side: 'Izquierda', position: 2, location: 'Línea 2 · Izquierda 2', shortLoc: 'Izq 2', legacyPrefix: 'S6' },
    { id: 7,  code: '2R1', zoneId: 'zona_2', line: 2, side: 'Derecha',   position: 1, location: 'Línea 2 · Derecha 1',   shortLoc: 'Der 1', legacyPrefix: 'S7' },
    { id: 8,  code: '2R2', zoneId: 'zona_2', line: 2, side: 'Derecha',   position: 2, location: 'Línea 2 · Derecha 2',   shortLoc: 'Der 2', legacyPrefix: 'S8' },
    { id: 9,  code: '3L1', zoneId: 'zona_3', line: 3, side: 'Izquierda', position: 1, location: 'Línea 3 · Izquierda 1', shortLoc: 'Izq 1', legacyPrefix: 'S9' },
    { id: 10, code: '3L2', zoneId: 'zona_3', line: 3, side: 'Izquierda', position: 2, location: 'Línea 3 · Izquierda 2', shortLoc: 'Izq 2', legacyPrefix: 'S10' },
    { id: 11, code: '3R1', zoneId: 'zona_3', line: 3, side: 'Derecha',   position: 1, location: 'Línea 3 · Derecha 1',   shortLoc: 'Der 1', legacyPrefix: 'S11' },
    { id: 12, code: '3R2', zoneId: 'zona_3', line: 3, side: 'Derecha',   position: 2, location: 'Línea 3 · Derecha 2',   shortLoc: 'Der 2', legacyPrefix: 'S12' }
  ],
  ZONES: [
    { id: 'zona_1', name: 'Zona 1', shortName: 'Z1', scanners: [1, 2, 3, 4], color: '#60A5FA' },
    { id: 'zona_2', name: 'Zona 2', shortName: 'Z2', scanners: [5, 6, 7, 8], color: '#22C55E' },
    { id: 'zona_3', name: 'Zona 3', shortName: 'Z3', scanners: [9, 10, 11, 12], color: '#A78BFA' }
  ],
  config: {
    prefixes: { 1: 'S1', 2: 'S2', 3: 'S3', 4: 'S4', 5: 'S5', 6: 'S6', 7: 'S7', 8: 'S8', 9: 'S9', 10: 'S10', 11: 'S11', 12: 'S12' },
    duplicateScope: 'zone', // 'zone' | 'scanner'
    autoRouteSimultaneous: true,
    activeZoneId: 'zona_1',
    serialAssignments: {} // { [scannerId]: { portIndex, usbVendorId, usbProductId, pairedAt } }
  },
  lastTimeByScopeKey: {},
  cooldownMetaByZone: {}, // { zona_1: { code, expiresAt, lastLabel } }
  serialConnections: {},
  serialReaders: {},
  portSessions: new Map(), // Map<SerialPort, PortSession>
  inFlightOpens: new Set(), // Set<SerialPort>
  scannerRuntime: {}, // { [scannerId]: { lastCode, lastRawCode, lastAt, lastError } }
  remoteStations: {},
  autoReconnectPaused: false,
  _tickerInterval: null,
  _heartbeatInterval: null,
  _reconnectInterval: null,
  _initialized: false,
  _serialEventsBound: false,
  _reconnectTimeout: null,
  _cloudSyncTimer: null,
  _isSavingCloud: false,
  _lastCloudSyncSignature: '',
  _lastCloudSyncAt: 0,
  _portSeq: 0,

  getScannerDef(scannerIdOrCode) {
    if (!scannerIdOrCode) return null;
    const num = Number(scannerIdOrCode);
    if (!isNaN(num) && num >= 1 && num <= this.TOTAL_SCANNERS) {
      return this.SCANNER_DEFS.find(d => d.id === num) || null;
    }
    const upper = String(scannerIdOrCode).trim().toUpperCase();
    return this.SCANNER_DEFS.find(d => d.code === upper) || null;
  },

  canManageScanners() {
    return Boolean(typeof AppState !== 'undefined' && AppState.currentUser && AppState.currentUser.rol === 'Admin Escáneres');
  },

  getStationId() {
    try {
      let sid = localStorage.getItem(this.stationStorageKey);
      if (!sid) {
        sid = 'st_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
        localStorage.setItem(this.stationStorageKey, sid);
      }
      return sid;
    } catch (_) {
      if (!this._fallbackStationId) {
        this._fallbackStationId = 'st_' + Math.random().toString(36).slice(2, 9);
      }
      return this._fallbackStationId;
    }
  },

  getStationLabel() {
    const user = (typeof AppState !== 'undefined' && AppState.currentUser) ? AppState.currentUser : null;
    const who = (user && (user.nombre_completo || user.username)) ? String(user.nombre_completo || user.username).trim() : 'Estación Web';
    const ua = (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '';
    let osLabel = 'PC';
    if (/Windows/i.test(ua)) osLabel = 'Windows';
    else if (/Macintosh|Mac OS/i.test(ua)) osLabel = 'Mac';
    else if (/Android/i.test(ua)) osLabel = 'Android';
    else if (/Linux/i.test(ua)) osLabel = 'Linux';
    return `${who} (${osLabel})`;
  },

  init() {
    this.loadConfig();
    if (!this._initialized) {
      this._initialized = true;
      this.bindUIEvents();
      this.bindSerialEvents();
      this.startCooldownTicker();
      this.startCloudHeartbeat();
      this.startReconnectMonitor();
      this.setupUnloadCleanup();
    }
    this.syncSettingsUI();
    this.refreshZoneCounts();
    this.renderRemoteStationsBanner();
    if (typeof AppState !== 'undefined' && AppState.supabaseClient && AppState.supabaseConnected) {
      this.loadFromSupabase();
    }
    // Recuperar automáticamente todos los puertos previamente autorizados al iniciar
    if (this._reconnectTimeout) clearTimeout(this._reconnectTimeout);
    if (this.canManageScanners()) {
      this.autoReconnectPaused = false;
      this._reconnectTimeout = setTimeout(() => this.autoConnectSerialPorts({ silentIfZero: true }), 450);
    }
  },

  bindSerialEvents() {
    if (this._serialEventsBound) return;
    this._serialEventsBound = true;

    if ('serial' in navigator && typeof navigator.serial.addEventListener === 'function') {
      navigator.serial.addEventListener('connect', (event) => {
        if (!this.canManageScanners() || this.autoReconnectPaused) return;
        const port = (event && (event.target || event.port)) || null;
        console.log('🔌 Web Serial: dispositivo USB conectado');
        setTimeout(() => {
          if (port) {
            this.tryOpenSession(port, null, { reason: 'usb-connect' });
          }
          this.autoConnectSerialPorts({ silentIfZero: true, reason: 'usb-connect' });
        }, 450);
        // Segundo intento diferido por si Windows demora en inicializar el puerto CDC
        setTimeout(() => {
          if (this.canManageScanners() && !this.autoReconnectPaused) {
            this.autoConnectSerialPorts({ silentIfZero: true, silentToast: true, reason: 'usb-connect-retry' });
          }
        }, 1600);
      });

      navigator.serial.addEventListener('disconnect', (event) => {
        const port = (event && (event.target || event.port)) || null;
        console.warn('🔌 Web Serial: dispositivo USB desconectado');
        if (port) {
          this.handlePortDisconnected(port, { notify: true });
        }
      });
    }

    window.addEventListener('focus', () => {
      if (this.canManageScanners() && !this.autoReconnectPaused) {
        this.autoConnectSerialPorts({ silentIfZero: true, silentToast: true, reason: 'window-focus' });
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.canManageScanners() && !this.autoReconnectPaused) {
        this.autoConnectSerialPorts({ silentIfZero: true, silentToast: true, reason: 'visibility' });
      }
    });
  },

  startReconnectMonitor() {
    if (this._reconnectInterval) clearInterval(this._reconnectInterval);
    this._reconnectInterval = setInterval(async () => {
      if (!('serial' in navigator)) return;
      if (!this.canManageScanners() || this.autoReconnectPaused) return;
      try {
        const ports = await navigator.serial.getPorts();
        if (!Array.isArray(ports) || ports.length === 0) return;
        let reopened = 0;
        for (const port of ports) {
          if (!this.portSessions.has(port) && !this.inFlightOpens.has(port) && !(port.readable && port.readable.locked)) {
            const ok = await this.tryOpenSession(port, null, { maxAttempts: 1, silent: true });
            if (ok) reopened++;
          }
        }
        if (reopened > 0) {
          this.syncSettingsUI();
          this.scheduleCloudSync(300);
          showToast(`🔄 ${reopened} puerto(s) USB-COM recuperado(s) automáticamente.`, 'success');
        }
      } catch (_) {}
    }, 5000);
  },

  setupUnloadCleanup() {
    window.addEventListener('beforeunload', () => {
      this.portSessions.forEach(session => {
        session.closing = true;
        if (session.trailingTimer) clearTimeout(session.trailingTimer);
        if (session.reader) {
          try { session.reader.cancel(); } catch (_) {}
        }
      });
    });

    // Si el navegador postergó la apertura sin gesto previo, reintentar en el primer clic
    let gestureTriggered = false;
    document.addEventListener('click', () => {
      if (gestureTriggered || !this.canManageScanners() || this.autoReconnectPaused) return;
      gestureTriggered = true;
      this.autoConnectSerialPorts({ silentIfZero: true, silentToast: true, reason: 'user-gesture' });
    }, { passive: true });
  },

  loadConfig() {
    try {
      const raw = localStorage.getItem(this.storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          if (parsed.prefixes && typeof parsed.prefixes === 'object') {
            for (let id = 1; id <= this.TOTAL_SCANNERS; id++) {
              const p = String(parsed.prefixes[id] || `S${id}`).trim().toUpperCase();
              this.config.prefixes[id] = p || `S${id}`;
            }
          }
          if (parsed.duplicateScope === 'scanner' || parsed.duplicateScope === 'zone') {
            this.config.duplicateScope = parsed.duplicateScope;
          }
          if (typeof parsed.autoRouteSimultaneous === 'boolean') {
            this.config.autoRouteSimultaneous = parsed.autoRouteSimultaneous;
          }
          if (this.getZoneMeta(parsed.activeZoneId)) {
            this.config.activeZoneId = parsed.activeZoneId;
          }
          if (parsed.serialAssignments && typeof parsed.serialAssignments === 'object') {
            this.config.serialAssignments = parsed.serialAssignments;
          }
        }
      }
      const rawRemote = localStorage.getItem(this.remoteCacheKey);
      if (rawRemote) {
        const parsedRemote = JSON.parse(rawRemote);
        if (parsedRemote && typeof parsedRemote === 'object') {
          this.remoteStations = parsedRemote;
        }
      }
    } catch (e) {
      console.warn('Error cargando config de zonas:', e);
    }
  },

  saveConfig(nextConfig = {}) {
    if (nextConfig.prefixes) {
      for (let id = 1; id <= this.TOTAL_SCANNERS; id++) {
        const val = String(nextConfig.prefixes[id] || `S${id}`).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
        this.config.prefixes[id] = val || `S${id}`;
      }
    }
    if (nextConfig.duplicateScope === 'scanner' || nextConfig.duplicateScope === 'zone') {
      this.config.duplicateScope = nextConfig.duplicateScope;
    }
    if (typeof nextConfig.autoRouteSimultaneous === 'boolean') {
      this.config.autoRouteSimultaneous = nextConfig.autoRouteSimultaneous;
    }
    if (nextConfig.activeZoneId && this.getZoneMeta(nextConfig.activeZoneId)) {
      this.config.activeZoneId = nextConfig.activeZoneId;
    }
    if (nextConfig.serialAssignments && typeof nextConfig.serialAssignments === 'object') {
      this.config.serialAssignments = nextConfig.serialAssignments;
    }
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.config));
    } catch (_) {}
    this.syncSettingsUI();
    this.refreshZoneCounts();
  },

  getZoneMeta(zoneId) {
    return this.ZONES.find(z => z.id === zoneId) || null;
  },

  getScannerZone(scannerId) {
    const sid = Number(scannerId);
    return this.ZONES.find(z => z.scanners.includes(sid)) || this.ZONES[0];
  },

  getDefaultScannerForZone(zoneId) {
    const z = this.getZoneMeta(zoneId) || this.ZONES[0];
    return z.scanners[0];
  },

  buildPrefixEntries() {
    const entries = [];

    // 1. Prefijos físicos permanentes (1L1..3R2) - prioridad máxima e inmutable
    this.SCANNER_DEFS.forEach(def => {
      const z = this.getZoneMeta(def.zoneId) || this.ZONES[0];
      entries.push({
        prefix: def.code,
        scannerCode: def.code,
        zoneId: def.zoneId,
        zoneName: z.name,
        location: def.location,
        scannerId: def.id,
        source: 'hardware',
        sepOptional: true
      });
    });

    // 2. Prefijos configurables por lector (compatibilidad con lectores Gadnic existentes)
    for (let id = 1; id <= this.TOTAL_SCANNERS; id++) {
      const p = String(this.config.prefixes[id] || `S${id}`).trim().toUpperCase();
      if (p) {
        const def = this.getScannerDef(id);
        const z = this.getScannerZone(id);
        entries.push({
          prefix: p,
          scannerCode: def ? def.code : `E${id}`,
          zoneId: z.id,
          zoneName: z.name,
          location: def ? def.location : z.name,
          scannerId: id,
          source: 'configured',
          sepOptional: true
        });
      }
    }

    // 3. Aliases estándar Gadnic compatibles (S1..S12, E1..E12)
    for (let id = 1; id <= this.TOTAL_SCANNERS; id++) {
      const def = this.getScannerDef(id);
      const z = this.getScannerZone(id);
      const loc = def ? def.location : z.name;
      const code = def ? def.code : `E${id}`;
      entries.push({ prefix: `S${id}`, scannerCode: code, zoneId: z.id, zoneName: z.name, location: loc, scannerId: id, source: 'legacy', sepOptional: true });
      entries.push({ prefix: `E${id}`, scannerCode: code, zoneId: z.id, zoneName: z.name, location: loc, scannerId: id, source: 'legacy', sepOptional: true });
    }

    // 4. Aliases de zona (compatibilidad previa)
    this.ZONES.forEach((z, idx) => {
      const num = idx + 1;
      const def = this.getScannerDef(z.scanners[0]);
      const code = def ? def.code : `E${z.scanners[0]}`;
      entries.push({ prefix: `ZONA${num}`, scannerCode: code, zoneId: z.id, zoneName: z.name, location: z.name, scannerId: z.scanners[0], source: 'zone', sepOptional: true });
      entries.push({ prefix: `Z${num}`, scannerCode: code, zoneId: z.id, zoneName: z.name, location: z.name, scannerId: z.scanners[0], source: 'zone', sepOptional: true });
      entries.push({ prefix: `${num}-`, scannerCode: code, zoneId: z.id, zoneName: z.name, location: z.name, scannerId: z.scanners[0], source: 'zone', sepOptional: true });
      entries.push({ prefix: `${num}:`, scannerCode: code, zoneId: z.id, zoneName: z.name, location: z.name, scannerId: z.scanners[0], source: 'zone', sepOptional: true });
      entries.push({ prefix: `${num}#`, scannerCode: code, zoneId: z.id, zoneName: z.name, location: z.name, scannerId: z.scanners[0], source: 'zone', sepOptional: true });
    });

    // Deduplicar conservando prioridad (hardware > configurado > legacy > zona) y ordenar de mayor a menor longitud
    const seen = new Map();
    entries.forEach(e => {
      if (!seen.has(e.prefix)) seen.set(e.prefix, e);
    });
    return Array.from(seen.values()).sort((a, b) => b.prefix.length - a.prefix.length);
  },

  detectUnknownPrefix(upperChunk) {
    const u = String(upperChunk || '').trim().toUpperCase();
    if (!u || /^\d+$/.test(u)) return null;
    // Prefijo de 3 caracteres tipo línea/lado/pos inválido (ej: 9L1..., 4R2..., 1X1...)
    const threeCharLineMatch = u.match(/^([0-9][A-Z][0-9])[-:_#]?([0-9A-Z]{3,})$/);
    if (threeCharLineMatch) {
      return threeCharLineMatch[1];
    }
    // Prefijo con separador explícito (ej: G9-0000112, ABC:123456)
    const sepMatch = u.match(/^([A-Z0-9]{1,5})[-:_#]([0-9A-Z]{4,})$/);
    if (sepMatch && /[A-Z]/.test(sepMatch[1])) {
      return sepMatch[1];
    }
    // Prefijo alfabético seguido de cuerpo numérico de caja (ej: XYZ123456789)
    const alphaPrefixMatch = u.match(/^([A-Z]{1,4})(\d{4,})$/);
    if (alphaPrefixMatch) {
      return alphaPrefixMatch[1];
    }
    return null;
  },

  matchPrefixAtStart(str, prefixEntries) {
    const upper = String(str || '').toUpperCase();
    for (let i = 0; i < prefixEntries.length; i++) {
      const entry = prefixEntries[i];
      if (upper.startsWith(entry.prefix)) {
        let rest = upper.slice(entry.prefix.length);
        // Remover separador opcional después del prefijo (ej: 1L1-0000121, S1-0000121)
        if (/^[-:_#]/.test(rest)) {
          rest = rest.slice(1);
        }
        if (rest.length >= 4) {
          return { entry, bodyStartOffset: upper.length - rest.length, rest };
        }
      }
    }
    return null;
  },

  parseSingleChunk(chunk, prefixEntries) {
    const tokens = [];
    const upper = String(chunk || '').trim().toUpperCase();
    if (!upper) return tokens;

    // 1. Intentar separar múltiples códigos prefijados concatenados (ej: 1L100001212R10000121 o S1...S3...)
    let pos = 0;
    const firstMatch = this.matchPrefixAtStart(upper, prefixEntries);
    if (firstMatch) {
      while (pos < upper.length) {
        const sub = upper.slice(pos);
        const m = this.matchPrefixAtStart(sub, prefixEntries);
        if (!m) break;

        const bodyStart = pos + m.bodyStartOffset;
        let nextPrefixPos = upper.length;

        // Buscar siguiente prefijo válido a partir de al menos 6 caracteres del cuerpo
        for (let scanIdx = bodyStart + 6; scanIdx < upper.length; scanIdx++) {
          const tail = upper.slice(scanIdx);
          const nextM = this.matchPrefixAtStart(tail, prefixEntries);
          if (nextM && /^[0-9A-Z]{6,}/.test(nextM.rest)) {
            nextPrefixPos = scanIdx;
            break;
          }
        }

        const rawCodeBody = upper.slice(bodyStart, nextPrefixPos).replace(/[^0-9A-Z]/g, '');
        if (rawCodeBody) {
          tokens.push({
            rawToken: upper.slice(pos, nextPrefixPos),
            cleanCode: rawCodeBody,
            matchedPrefix: m.entry.prefix,
            scannerCode: m.entry.scannerCode,
            location: m.entry.location,
            zoneId: m.entry.zoneId,
            zoneName: m.entry.zoneName,
            scannerId: m.entry.scannerId,
            hadExplicitZone: true,
            unknownPrefix: null
          });
        }
        pos = nextPrefixPos;
      }
      if (tokens.length > 0) return tokens;
    }

    // 2. Detectar prefijos desconocidos antes de pasar código numérico
    const unknownPrefix = this.detectUnknownPrefix(upper);
    const clean = upper.replace(/[^0-9A-Z]/g, '');
    if (unknownPrefix) {
      tokens.push({
        rawToken: upper,
        cleanCode: clean,
        matchedPrefix: null,
        scannerCode: null,
        location: null,
        zoneId: null,
        zoneName: null,
        scannerId: null,
        hadExplicitZone: false,
        unknownPrefix
      });
      return tokens;
    }

    // 3. Sin prefijo explícito: verificar si hay múltiples códigos VETE de 7 dígitos pegados (ej: 00001210000121)
    if (clean.length >= 14 && clean.length % 7 === 0 && /^(?:(?:000|002|003)\d{4}){2,}$/.test(clean)) {
      for (let i = 0; i < clean.length; i += 7) {
        const part = clean.slice(i, i + 7);
        tokens.push({
          rawToken: part,
          cleanCode: part,
          matchedPrefix: null,
          scannerCode: null,
          location: null,
          zoneId: null,
          zoneName: null,
          scannerId: null,
          hadExplicitZone: false,
          unknownPrefix: null
        });
      }
      return tokens;
    }

    // 4. Token único sin prefijo (código numérico directo o prueba manual)
    if (clean) {
      tokens.push({
        rawToken: upper,
        cleanCode: clean,
        matchedPrefix: null,
        scannerCode: null,
        location: null,
        zoneId: null,
        zoneName: null,
        scannerId: null,
        hadExplicitZone: false,
        unknownPrefix: null
      });
    }
    return tokens;
  },

  parseBurst(rawBuffer) {
    const text = String(rawBuffer || '').trim();
    if (!text) return [];
    const prefixEntries = this.buildPrefixEntries();
    const rawChunks = text.split(/[\r\n,;|+\s]+/).filter(Boolean);
    const allTokens = [];
    rawChunks.forEach(chunk => {
      const parsed = this.parseSingleChunk(chunk, prefixEntries);
      parsed.forEach(tok => allTokens.push(tok));
    });
    return allTokens;
  },

  getDedupScopeKey(zoneId, scannerId, cleanCode) {
    if (this.config.duplicateScope === 'scanner' && scannerId) {
      return `scanner_${scannerId}__${cleanCode}`;
    }
    return `${zoneId}__${cleanCode}`;
  },

  resolveZoneForScan(tokenInfo, cleanCode, now, options = {}) {
    const toleranceMs = (typeof APP_CONFIG.TOLERANCIA_DUPLICADO_MS === 'number' && !isNaN(APP_CONFIG.TOLERANCIA_DUPLICADO_MS) && APP_CONFIG.TOLERANCIA_DUPLICADO_MS >= 0)
      ? APP_CONFIG.TOLERANCIA_DUPLICADO_MS
      : 2000;
    let targetZoneId = options.zoneId || (tokenInfo && tokenInfo.zoneId) || this.config.activeZoneId || 'zona_1';
    let targetScannerId = options.scannerId || (tokenInfo && tokenInfo.scannerId) || this.getDefaultScannerForZone(targetZoneId);
    const hadExplicitZone = Boolean(options.zoneId || (tokenInfo && tokenInfo.hadExplicitZone));
    let autoRouted = false;

    // Si llega sin prefijo de zona y la zona activa está dentro de la ventana anti-duplicado para ese código,
    // asumir lectura simultánea en otra zona y derivar a la primera zona libre (Zona 1 -> Zona 2 -> Zona 3).
    if (!hadExplicitZone && !options.ignoreDuplicate && this.config.autoRouteSimultaneous) {
      const primaryKey = this.getDedupScopeKey(targetZoneId, targetScannerId, cleanCode);
      const primaryElapsed = now - (this.lastTimeByScopeKey[primaryKey] || 0);
      if (primaryElapsed < toleranceMs) {
        const startIdx = this.ZONES.findIndex(z => z.id === targetZoneId);
        for (let step = 1; step < this.ZONES.length; step++) {
          const candidate = this.ZONES[(Math.max(0, startIdx) + step) % this.ZONES.length];
          const candidateScanner = candidate.scanners[0];
          const candKey = this.getDedupScopeKey(candidate.id, candidateScanner, cleanCode);
          const candElapsed = now - (this.lastTimeByScopeKey[candKey] || 0);
          if (candElapsed >= toleranceMs) {
            targetZoneId = candidate.id;
            targetScannerId = candidateScanner;
            autoRouted = true;
            break;
          }
        }
      }
    }

    const zoneMeta = this.getZoneMeta(targetZoneId) || this.ZONES[0];
    const resolvedScannerId = targetScannerId || zoneMeta.scanners[0];
    const scannerDef = this.getScannerDef(resolvedScannerId);
    const scannerCode = (tokenInfo && tokenInfo.scannerCode) || (scannerDef ? scannerDef.code : `E${resolvedScannerId}`);
    const locationLabel = (tokenInfo && tokenInfo.location) || (scannerDef ? scannerDef.location : zoneMeta.name);
    const dedupScopeKey = this.getDedupScopeKey(zoneMeta.id, resolvedScannerId, cleanCode);
    const deviceLabel = options.origenDispositivo
      ? options.origenDispositivo
      : `Escáner ${scannerCode} (${locationLabel})`;

    return {
      zoneId: zoneMeta.id,
      zoneName: zoneMeta.name,
      scannerId: resolvedScannerId,
      scannerCode,
      locationLabel,
      deviceLabel,
      hadExplicitZone,
      autoRouted,
      dedupScopeKey
    };
  },

  isDuplicate(dedupScopeKey, now, toleranceVal) {
    const lastTime = this.lastTimeByScopeKey[dedupScopeKey] || 0;
    const elapsedMs = now - lastTime;
    const defaultTol = (typeof APP_CONFIG.TOLERANCIA_DUPLICADO_MS === 'number' && !isNaN(APP_CONFIG.TOLERANCIA_DUPLICADO_MS) && APP_CONFIG.TOLERANCIA_DUPLICADO_MS >= 0)
      ? APP_CONFIG.TOLERANCIA_DUPLICADO_MS
      : 2000;
    let tolMs = (toleranceVal === undefined || toleranceVal === null) ? defaultTol : Number(toleranceVal);
    if (isNaN(tolMs) || tolMs < 0) tolMs = defaultTol;

    const blocked = tolMs > 0 && lastTime > 0 && elapsedMs < tolMs;
    const remainingMs = Math.max(0, tolMs - elapsedMs);
    const elapsedSec = (elapsedMs / 1000).toFixed(1);
    const remainingSec = (remainingMs / 1000).toFixed(1);

    return {
      blocked,
      elapsedMs,
      remainingMs,
      elapsedSec,
      remainingSec,
      toleranceMs: tolMs
    };
  },

  markScanned(resolved, cleanCode, now, meta = {}) {
    this.lastTimeByScopeKey[resolved.dedupScopeKey] = now;
    AppState.lastScannedTimeByCode[resolved.dedupScopeKey] = now;

    const tolMs = (typeof APP_CONFIG.TOLERANCIA_DUPLICADO_MS === 'number' && !isNaN(APP_CONFIG.TOLERANCIA_DUPLICADO_MS) && APP_CONFIG.TOLERANCIA_DUPLICADO_MS >= 0)
      ? APP_CONFIG.TOLERANCIA_DUPLICADO_MS
      : 2000;
    this.cooldownMetaByZone[resolved.zoneId] = {
      code: cleanCode,
      empName: meta.empName || '',
      expiresAt: now + tolMs
    };

    const def = this.getScannerDef(resolved.scannerId);
    const scannerCode = resolved.scannerCode || (def ? def.code : `E${resolved.scannerId}`);
    if (resolved.scannerId) {
      this.scannerRuntime[resolved.scannerId] = {
        lastCode: cleanCode,
        lastRawCode: meta.rawCode || cleanCode,
        lastAt: now,
        lastError: ''
      };
    }

    const lastEl = document.getElementById(`zoneLastScan_${resolved.zoneId}`);
    if (lastEl) {
      const timeStr = new Date(now).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      lastEl.textContent = `${meta.empName || cleanCode} · ${scannerCode} (${timeStr})`;
    }

    this.notifyZoneResult(resolved.zoneId, resolved.scannerId, 'ok');
    this.updateCooldownBadges();
    this.updateSerialUI(resolved.scannerId, !!this.serialConnections[resolved.scannerId], !!(this.config.serialAssignments && this.config.serialAssignments[resolved.scannerId]));
  },

  notifyZoneResult(zoneId, scannerId, status) {
    const card = document.getElementById(`zoneCard_${zoneId}`);
    if (card) {
      card.classList.remove('zone-flash-ok', 'zone-flash-dup');
      void card.offsetWidth;
      card.classList.add(status === 'duplicate' ? 'zone-flash-dup' : 'zone-flash-ok');
    }
    if (scannerId) {
      const pill = document.getElementById(`scannerPill${scannerId}`);
      if (pill) {
        pill.classList.remove('active-pulse');
        void pill.offsetWidth;
        pill.classList.add('active-pulse');
        setTimeout(() => pill.classList.remove('active-pulse'), 850);
      }
    }
  },

  setActiveZone(zoneId) {
    if (!this.getZoneMeta(zoneId)) return;
    this.config.activeZoneId = zoneId;
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.config));
    } catch (_) {}
    this.ZONES.forEach(z => {
      const card = document.getElementById(`zoneCard_${z.id}`);
      if (card) card.classList.toggle('is-default', z.id === zoneId);
    });
  },

  resolveScannerIdFromRecord(scan) {
    if (!scan) return 0;
    const orig = String(scan.origen_dispositivo || '');
    const codeMatch = orig.match(/\b([1-3][LR][12])\b/i);
    if (codeMatch) {
      const def = this.getScannerDef(codeMatch[1]);
      if (def) return def.id;
    }
    const escMatch = orig.match(/esc[áa]ner\s+(\d+)/i);
    return escMatch ? parseInt(escMatch[1], 10) : 0;
  },

  refreshZoneCounts() {
    const counts = { zona_1: 0, zona_2: 0, zona_3: 0 };
    const latest = { zona_1: null, zona_2: null, zona_3: null };
    const latestByScanner = {};

    (AppState.todayScans || []).forEach(s => {
      const linea = String(s.linea_empaque || '').toLowerCase();
      const orig = String(s.origen_dispositivo || '').toLowerCase();
      let zKey = 'zona_1';
      const escNum = this.resolveScannerIdFromRecord(s);
      if (linea.includes('zona 2') || linea.includes('línea 2') || orig.includes('zona 2') || orig.includes('línea 2') || (escNum >= 5 && escNum <= 8)) {
        zKey = 'zona_2';
      } else if (linea.includes('zona 3') || linea.includes('línea 3') || orig.includes('zona 3') || orig.includes('línea 3') || (escNum >= 9 && escNum <= 12)) {
        zKey = 'zona_3';
      }
      counts[zKey]++;
      if (!latest[zKey]) latest[zKey] = s;
      if (escNum >= 1 && escNum <= this.TOTAL_SCANNERS && !latestByScanner[escNum]) {
        latestByScanner[escNum] = s;
      }
    });

    // Completar última lectura de cada escáner desde historial de hoy si aún no hay lectura en memoria
    Object.entries(latestByScanner).forEach(([idStr, scan]) => {
      const id = Number(idStr);
      const dt = new Date(scan.fecha_hora || 0).getTime();
      const cur = this.scannerRuntime[id];
      if (!cur || (dt && dt > (cur.lastAt || 0))) {
        this.scannerRuntime[id] = {
          lastCode: scan.codigo_barra_leido || '',
          lastRawCode: scan.codigo_barra_leido || '',
          lastAt: dt || Date.now(),
          lastError: ''
        };
      }
    });

    this.ZONES.forEach(z => {
      const countEl = document.getElementById(`zoneCount_${z.id}`);
      if (countEl) countEl.textContent = counts[z.id].toLocaleString('es-AR');

      const lastEl = document.getElementById(`zoneLastScan_${z.id}`);
      if (lastEl && latest[z.id]) {
        const dt = new Date(latest[z.id].fecha_hora || Date.now());
        const t = isNaN(dt.getTime()) ? '' : dt.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        lastEl.textContent = `${latest[z.id].empleado_nombre_snapshot || latest[z.id].codigo_barra_leido} (${t})`;
      }

      const card = document.getElementById(`zoneCard_${z.id}`);
      if (card) card.classList.toggle('is-default', z.id === this.config.activeZoneId);
    });

    for (let id = 1; id <= this.TOTAL_SCANNERS; id++) {
      const lbl = document.getElementById(`scannerPrefixLbl${id}`);
      if (lbl) lbl.textContent = this.config.prefixes[id] || `S${id}`;
      const isConnected = !!this.serialConnections[id];
      const isSaved = !!(this.config.serialAssignments && this.config.serialAssignments[id]);
      this.updateSerialUI(id, isConnected, isSaved);
    }
  },

  updateCooldownBadges() {
    const now = Date.now();
    this.ZONES.forEach(z => {
      const badge = document.getElementById(`zoneCooldown_${z.id}`);
      if (!badge) return;
      const meta = this.cooldownMetaByZone[z.id];
      if (meta && meta.expiresAt > now) {
        const rem = Math.ceil((meta.expiresAt - now) / 1000);
        badge.textContent = `Anti-dup ${meta.code}: ${rem}s`;
        badge.classList.add('cooling');
      } else {
        badge.textContent = 'LISTO';
        badge.classList.remove('cooling');
      }
    });
  },

  startCooldownTicker() {
    if (this._tickerInterval) clearInterval(this._tickerInterval);
    this._tickerInterval = setInterval(() => this.updateCooldownBadges(), 500);
  },

  syncSettingsUI() {
    for (let id = 1; id <= this.TOTAL_SCANNERS; id++) {
      const input = document.getElementById(`cfgScanner${id}Prefix`);
      if (input) input.value = this.config.prefixes[id] || `S${id}`;
      const lbl = document.getElementById(`scannerPrefixLbl${id}`);
      if (lbl) lbl.textContent = this.config.prefixes[id] || `S${id}`;
    }
    const scopeSel = document.getElementById('cfgDuplicateScope');
    if (scopeSel) scopeSel.value = this.config.duplicateScope;
    const autoChk = document.getElementById('cfgAutoRouteNoPrefix');
    if (autoChk) autoChk.checked = this.config.autoRouteSimultaneous;
    const modeChip = document.getElementById('multiZoneModeChip');
    if (modeChip) {
      modeChip.textContent = this.config.duplicateScope === 'scanner'
        ? 'Anti-duplicado por escáner individual'
        : 'Anti-duplicado independiente por zona';
    }

    // Reflejar estado de los 12 lectores (locales identificados, pendientes, desconectados y remotos)
    const assignments = this.config.serialAssignments || {};
    for (let id = 1; id <= this.TOTAL_SCANNERS; id++) {
      const isConnected = !!this.serialConnections[id];
      const isSaved = !!assignments[id];
      this.updateSerialUI(id, isConnected, isSaved);
    }
    this.renderPendingPortsBar();
    this.renderRemoteStationsBanner();
  },

  getSnapshotSignature(snap) {
    if (!snap || typeof snap !== 'object') return '';
    return JSON.stringify({
      connectedIds: Array.isArray(snap.connectedIds) ? snap.connectedIds : [],
      pendingCount: Number(snap.pendingCount) || 0,
      savedIds: Array.isArray(snap.savedIds) ? snap.savedIds : []
    });
  },

  startCloudHeartbeat() {
    if (this._heartbeatInterval) clearInterval(this._heartbeatInterval);
    this._heartbeatInterval = setInterval(() => {
      if (this.canManageScanners() && AppState.supabaseClient && AppState.supabaseConnected) {
        const snap = this.buildLocalStationSnapshot();
        const sig = this.getSnapshotSignature(snap);
        const hasActivePorts = snap.connectedIds.length > 0 || snap.pendingCount > 0;
        const hasAnyActivity = hasActivePorts || snap.savedIds.length > 0;
        const sigChanged = sig !== this._lastCloudSyncSignature;
        const keepaliveDue = hasActivePorts && (Date.now() - (this._lastCloudSyncAt || 0) >= 120000);
        if ((sigChanged && (hasAnyActivity || Boolean(this._lastCloudSyncSignature))) || keepaliveDue) {
          this.saveToSupabase({ silent: true });
        }
      }
      this.renderPendingPortsBar();
      this.renderRemoteStationsBanner();
    }, 25000);
  },

  buildLocalStationSnapshot() {
    const connectedIds = Object.keys(this.serialConnections || {})
      .map(Number)
      .filter(n => !isNaN(n) && n >= 1 && n <= this.TOTAL_SCANNERS)
      .sort((a, b) => a - b);
    const pendingCount = Array.from(this.portSessions.values()).filter(s => !s.closing && !s.identifiedScannerId).length;
    const savedIds = Object.keys(this.config.serialAssignments || {})
      .map(Number)
      .filter(n => !isNaN(n) && n >= 1 && n <= this.TOTAL_SCANNERS)
      .sort((a, b) => a - b);
    return {
      stationId: this.getStationId(),
      stationLabel: this.getStationLabel(),
      userName: (AppState.currentUser && AppState.currentUser.username) ? AppState.currentUser.username : '',
      connectedIds,
      pendingCount,
      savedIds,
      updatedAt: Date.now()
    };
  },

  getPrimaryGalponStation() {
    const stations = this.remoteStations || {};
    const now = Date.now();
    let best = null;
    Object.values(stations).forEach(st => {
      if (!st || typeof st !== 'object') return;
      const connected = Array.isArray(st.connectedIds) ? st.connectedIds.map(Number) : [];
      const pendingCount = Number(st.pendingCount) || 0;
      const updatedAt = Number(st.updatedAt) || 0;
      const ageMs = now - updatedAt;
      if (ageMs > this.REMOTE_LIVE_TTL_MS) return;
      if (connected.length === 0 && pendingCount === 0) return;

      const isGalponUser = String(st.userName || '').toLowerCase() === 'galpon';
      const bestIsGalpon = best ? (String(best.userName || '').toLowerCase() === 'galpon') : false;
      if (!best || (isGalponUser && !bestIsGalpon) || (isGalponUser === bestIsGalpon && updatedAt > best.updatedAt)) {
        best = { ...st, connectedIds: connected, pendingCount, updatedAt, ageMs };
      }
    });
    return best;
  },

  getRemoteScannerState(scannerId) {
    const sid = Number(scannerId);
    const myId = this.getStationId();
    const st = this.getPrimaryGalponStation();
    if (!st || st.stationId === myId) return null;
    if (st.connectedIds.includes(sid)) {
      return { state: 'online', station: st };
    }
    return null;
  },

  formatAgeLabel(ms) {
    const secs = Math.max(0, Math.floor((ms || 0) / 1000));
    if (secs < 10) return 'ahora';
    if (secs < 60) return `hace ${secs}s`;
    const mins = Math.floor(secs / 60);
    if (mins < 60) return `hace ${mins}m`;
    const hrs = Math.floor(mins / 60);
    return `hace ${hrs}h`;
  },

  renderRemoteStationsBanner() {
    const banner = document.getElementById('remoteScannersBanner');
    const dot = document.getElementById('remoteScannersDot');
    const textEl = document.getElementById('remoteScannersBannerText');
    const chip = document.getElementById('multiZoneRemoteChip');

    const myId = this.getStationId();
    const isManager = this.canManageScanners();
    const localConnectedIds = Object.keys(this.serialConnections || {}).map(Number).filter(n => n > 0).sort((a, b) => a - b);
    const localPendingCount = Array.from(this.portSessions.values()).filter(s => !s.closing && !s.identifiedScannerId).length;
    const galponStation = this.getPrimaryGalponStation();
    const idToCode = (id) => {
      const def = this.getScannerDef(id);
      return def ? def.code : `E${id}`;
    };

    if (chip) {
      if (isManager || localConnectedIds.length > 0 || localPendingCount > 0) {
        const totalDisconnected = Math.max(0, this.TOTAL_SCANNERS - localConnectedIds.length);
        if (localConnectedIds.length > 0 || localPendingCount > 0) {
          const pendBit = localPendingCount > 0 ? ` · 🟡 ${localPendingCount} sin sincr.` : '';
          chip.textContent = `🟢 ${localConnectedIds.length}/12 en línea${pendBit} · 🔴 ${totalDisconnected}`;
          chip.classList.add('has-active');
        } else {
          chip.textContent = '🔴 0/12 conectados';
          chip.classList.remove('has-active');
        }
      } else if (galponStation) {
        const pendBit = galponStation.pendingCount > 0 ? ` · 🟡 ${galponStation.pendingCount} sin sincr.` : '';
        chip.textContent = `🟢 Galpón: ${galponStation.connectedIds.length}/12 en línea${pendBit}`;
        chip.classList.add('has-active');
      } else {
        chip.textContent = '🔴 Galpón: 0/12 conectados';
        chip.classList.remove('has-active');
      }
    }

    if (!banner || !textEl) return;

    const lines = [];
    if (isManager) {
      if (localConnectedIds.length > 0 || localPendingCount > 0) {
        const parts = [];
        parts.push(`<strong>🟢 ${localConnectedIds.length}/12 sincronizados a su línea</strong>${localConnectedIds.length > 0 ? ': ' + localConnectedIds.map(idToCode).join(', ') : ''}`);
        if (localPendingCount > 0) {
          parts.push(`<strong>⚠️ ${localPendingCount} puerto(s) USB conectado(s) sin sincronizar a línea</strong> (dispará una caja o elegí su línea abajo)`);
        }
        lines.push(`<div class="remote-station-line"><span class="remote-station-badge local-badge">🖥️ PC Galpón</span> ${parts.join(' · ')}</div>`);
      } else {
        lines.push('<div class="remote-station-line"><span class="remote-station-badge local-badge">🖥️ PC Galpón</span> <span>🔴 Sin lectores USB conectados en este momento. Hacé clic en <strong>Autorizar USB</strong> o <strong>Reconectar Todos</strong>.</span></div>');
      }
    } else if (galponStation) {
      const ageTxt = this.formatAgeLabel(galponStation.ageMs);
      const syncTxt = galponStation.connectedIds.length > 0
        ? `<strong>🟢 ${galponStation.connectedIds.length}/12 sincronizados (${ageTxt}):</strong> ${galponStation.connectedIds.map(idToCode).join(', ')}`
        : `<strong>🟡 0/12 sincronizados (${ageTxt})</strong>`;
      const pendTxt = galponStation.pendingCount > 0
        ? ` · <strong>⚠️ ${galponStation.pendingCount} puerto(s) USB conectado(s) en el Galpón sin sincronizar a línea</strong>`
        : '';
      lines.push(`<div class="remote-station-line"><span class="remote-station-badge">🖥️ Galpón</span> ${syncTxt}${pendTxt}</div>`);
    } else {
      lines.push('<div class="remote-station-line"><span class="remote-station-badge">🖥️ Galpón</span> <span>🔴 Sin lectores activos reportados en los últimos minutos.</span></div>');
    }

    const activeOnline = isManager ? (localConnectedIds.length > 0 || localPendingCount > 0) : Boolean(galponStation && galponStation.stationId !== myId);
    textEl.innerHTML = lines.join('');
    banner.classList.toggle('has-remote-online', !isManager && Boolean(galponStation));
    if (dot) {
      dot.className = 'remote-scanners-status-dot ' + (isManager ? (activeOnline ? 'online' : '') : (galponStation ? 'remote' : ''));
    }
  },

  handleRemoteUpdate(rawVal) {
    if (!rawVal) return;
    try {
      const parsed = typeof rawVal === 'string' ? JSON.parse(rawVal) : rawVal;
      if (!parsed || typeof parsed !== 'object') return;

      if (parsed.sharedConfig && typeof parsed.sharedConfig === 'object') {
        const sc = parsed.sharedConfig;
        if (sc.prefixes && typeof sc.prefixes === 'object') {
          for (let id = 1; id <= this.TOTAL_SCANNERS; id++) {
            const p = String(sc.prefixes[id] || `S${id}`).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
            this.config.prefixes[id] = p || `S${id}`;
          }
        }
        if (sc.duplicateScope === 'scanner' || sc.duplicateScope === 'zone') {
          this.config.duplicateScope = sc.duplicateScope;
        }
        if (typeof sc.autoRouteSimultaneous === 'boolean') {
          this.config.autoRouteSimultaneous = sc.autoRouteSimultaneous;
        }
        try {
          localStorage.setItem(this.storageKey, JSON.stringify(this.config));
        } catch (_) {}
      }

      if (parsed.stations && typeof parsed.stations === 'object') {
        this.remoteStations = parsed.stations;
        try {
          localStorage.setItem(this.remoteCacheKey, JSON.stringify(this.remoteStations));
        } catch (_) {}
      }

      this.syncSettingsUI();
      this.refreshZoneCounts();
    } catch (e) {
      console.warn('Error procesando estado remoto de escáneres:', e);
    }
  },

  async loadFromSupabase(options = {}) {
    if (!AppState.supabaseClient || !AppState.supabaseConnected) return false;
    try {
      const { data, error } = await AppState.supabaseClient
        .from('configuracion')
        .select('id, nombre_empresa, updated_at')
        .eq('id', this.CLOUD_DOC_ID)
        .maybeSingle();

      if (!error && data && data.nombre_empresa) {
        this.handleRemoteUpdate(data.nombre_empresa);
        if (options.forceToast) {
          showToast('Estado de escáneres actualizado desde Supabase.', 'success');
        }
        return true;
      }
      this.renderRemoteStationsBanner();
      if (options.forceToast) {
        showToast('Sincronizado con Supabase (sin datos previos de otros equipos).', 'info');
      }
      return false;
    } catch (e) {
      console.warn('Error leyendo escáneres desde Supabase:', e);
      return false;
    }
  },

  scheduleCloudSync(delayMs = 350) {
    if (this._cloudSyncTimer) clearTimeout(this._cloudSyncTimer);
    this._cloudSyncTimer = setTimeout(() => {
      this.saveToSupabase({ silent: true });
    }, delayMs);
  },

  async saveToSupabase(options = {}) {
    if (!AppState.supabaseClient || !AppState.supabaseConnected) return false;
    if (this._isSavingCloud) {
      this._pendingCloudSync = options;
      return false;
    }
    this._isSavingCloud = true;
    try {
      // Leer fila actual primero para preservar las estaciones de otras PCs
      let existingDoc = null;
      try {
        const { data } = await AppState.supabaseClient
          .from('configuracion')
          .select('id, nombre_empresa')
          .eq('id', this.CLOUD_DOC_ID)
          .maybeSingle();
        if (data && data.nombre_empresa) {
          existingDoc = JSON.parse(data.nombre_empresa);
        }
      } catch (_) {}

      const now = Date.now();
      const mergedStations = {};
      const mySnap = this.canManageScanners() ? this.buildLocalStationSnapshot() : null;
      const myUserLower = mySnap ? String(mySnap.userName || '').toLowerCase() : '';
      const sourceStations = (existingDoc && existingDoc.stations && typeof existingDoc.stations === 'object')
        ? existingDoc.stations
        : (this.remoteStations || {});

      // Conservar solo estaciones activas recientes y limpiar sesiones viejas duplicadas del Galpón
      Object.entries(sourceStations).forEach(([k, st]) => {
        if (!st || typeof st !== 'object') return;
        const ageMs = now - (Number(st.updatedAt) || 0);
        const stUserLower = String(st.userName || '').toLowerCase();
        if (mySnap && (k === mySnap.stationId || (myUserLower && stUserLower === myUserLower))) {
          return;
        }
        if (ageMs <= this.REMOTE_LIVE_TTL_MS && ((Array.isArray(st.connectedIds) && st.connectedIds.length > 0) || (Number(st.pendingCount) || 0) > 0)) {
          mergedStations[k] = st;
        }
      });

      if (mySnap) {
        if (mySnap.connectedIds.length > 0 || mySnap.pendingCount > 0 || mySnap.savedIds.length > 0) {
          mergedStations[mySnap.stationId] = mySnap;
        }
      }

      const sharedConfig = (options.includeSharedConfig || !existingDoc || !existingDoc.sharedConfig)
        ? {
            prefixes: { ...this.config.prefixes },
            duplicateScope: this.config.duplicateScope,
            autoRouteSimultaneous: this.config.autoRouteSimultaneous
          }
        : existingDoc.sharedConfig;

      const payloadObj = {
        version: 1,
        sharedConfig,
        stations: mergedStations,
        updatedAt: new Date().toISOString()
      };

      const { error } = await AppState.supabaseClient
        .from('configuracion')
        .upsert({
          id: this.CLOUD_DOC_ID,
          nombre_empresa: JSON.stringify(payloadObj),
          updated_at: payloadObj.updatedAt
        });

      if (!error) {
        const savedSnap = mySnap || this.buildLocalStationSnapshot();
        this._lastCloudSyncSignature = this.getSnapshotSignature(savedSnap);
        this._lastCloudSyncAt = Date.now();
        this.remoteStations = mergedStations;
        try {
          localStorage.setItem(this.remoteCacheKey, JSON.stringify(mergedStations));
        } catch (_) {}
        this.syncSettingsUI();
        return true;
      }
      if (!options.silent) {
        console.warn('Error guardando estado de escáneres en Supabase:', error);
      }
      return false;
    } catch (e) {
      if (!options.silent) console.warn('Excepción guardando escáneres en Supabase:', e);
      return false;
    } finally {
      this._isSavingCloud = false;
      if (this._pendingCloudSync) {
        const nextOpts = this._pendingCloudSync;
        this._pendingCloudSync = null;
        this.scheduleCloudSync(300);
      }
    }
  },

  async clearRemoteStations() {
    if (!this.canManageScanners()) {
      showToast('🔒 Solo el rol "Admin Escáneres" puede administrar o limpiar escáneres.', 'warning');
      return;
    }
    const myId = this.getStationId();
    const otherCount = Object.keys(this.remoteStations || {}).filter(k => k !== myId).length;
    if (otherCount === 0) {
      showToast('No hay estaciones remotas registradas para limpiar.', 'info');
      return;
    }
    if (!confirm('¿Limpiar el historial de escáneres de otros equipos en Supabase?\n(Si otra PC sigue abierta y conectada, volverá a aparecer automáticamente en su próximo latido.)')) {
      return;
    }
    const nextStations = {};
    const localSnap = this.buildLocalStationSnapshot();
    if (localSnap.connectedIds.length > 0 || localSnap.savedIds.length > 0) {
      nextStations[myId] = localSnap;
    }
    this.remoteStations = nextStations;
    try {
      localStorage.setItem(this.remoteCacheKey, JSON.stringify(nextStations));
    } catch (_) {}

    if (AppState.supabaseClient && AppState.supabaseConnected) {
      const payloadObj = {
        version: 1,
        sharedConfig: {
          prefixes: { ...this.config.prefixes },
          duplicateScope: this.config.duplicateScope,
          autoRouteSimultaneous: this.config.autoRouteSimultaneous
        },
        stations: nextStations,
        updatedAt: new Date().toISOString()
      };
      await AppState.supabaseClient
        .from('configuracion')
        .upsert({
          id: this.CLOUD_DOC_ID,
          nombre_empresa: JSON.stringify(payloadObj),
          updated_at: payloadObj.updatedAt
        });
    }
    this.syncSettingsUI();
    showToast('Historial remoto limpiado en Supabase.', 'success');
  },

  findPendingSessionForScanner(scannerId) {
    for (const session of this.portSessions.values()) {
      if (!session.closing && session.identifiedScannerId === null && session.tentativeScannerId === Number(scannerId)) {
        return session;
      }
    }
    return null;
  },

  findIdentifiedSession(scannerId, excludeSession = null) {
    for (const session of this.portSessions.values()) {
      if (!session.closing && session !== excludeSession && session.identifiedScannerId === Number(scannerId)) {
        return session;
      }
    }
    return null;
  },

  syncSerialMapsFromSessions() {
    const nextConns = {};
    const nextReaders = {};
    this.portSessions.forEach(session => {
      if (session.closing) return;
      if (session.identifiedScannerId) {
        nextConns[session.identifiedScannerId] = session.port;
        if (session.reader) nextReaders[session.identifiedScannerId] = session.reader;
      }
    });
    this.serialConnections = nextConns;
    this.serialReaders = nextReaders;
  },

  renderPendingPortsBar() {
    const bars = [
      document.getElementById('pendingSerialPortsBar'),
      document.getElementById('pendingSerialPortsBarCfg')
    ].filter(Boolean);
    if (bars.length === 0) return;

    const pending = [];
    const errors = [];
    this.portSessions.forEach(session => {
      if (session.closing) return;
      if (session.status === 'error' && session.lastError) {
        errors.push(session);
      } else if (!session.identifiedScannerId) {
        pending.push(session);
      }
    });

    if (pending.length === 0 && errors.length === 0) {
      bars.forEach(bar => {
        bar.style.display = 'none';
        bar.innerHTML = '';
        bar.classList.remove('has-error');
      });
      return;
    }

    const fmtPortDesc = (s) => {
      const vid = s.usbVendorId ? `0x${s.usbVendorId.toString(16).toUpperCase()}` : 'USB';
      const pid = s.usbProductId ? `0x${s.usbProductId.toString(16).toUpperCase()}` : 'CDC';
      return `Puerto #${s.seq} (${vid}:${pid})`;
    };

    const buildSlotOptionsHtml = () => {
      const groups = [
        { label: 'Línea 1', ids: [1, 2, 3, 4] },
        { label: 'Línea 2', ids: [5, 6, 7, 8] },
        { label: 'Línea 3', ids: [9, 10, 11, 12] }
      ];
      return '<option value="">— Asignar a línea —</option>' + groups.map(g => {
        const opts = g.ids.map(id => {
          const def = this.getScannerDef(id);
          const busy = Boolean(this.serialConnections[id]);
          return `<option value="${id}">${escapeHtml(def ? `${def.code} · ${def.shortLoc}` : `E${id}`)}${busy ? ' (🟢 en uso)' : ''}</option>`;
        }).join('');
        return `<optgroup label="${escapeHtml(g.label)}">${opts}</optgroup>`;
      }).join('');
    };

    const now = Date.now();
    const canManage = this.canManageScanners();
    const optionsHtml = buildSlotOptionsHtml();
    const chips = [];

    pending.forEach(s => {
      const recentlyRead = s.lastReadAt && (now - s.lastReadAt) < 7000;
      const lastReadHtml = s.lastRawRead
        ? `<span class="pending-last-read-tag">Últ: <code>${escapeHtml(String(s.lastRawRead).slice(-14))}</code></span>`
        : '';
      const selectHtml = canManage
        ? `<select class="pending-assign-select" data-port-seq="${s.seq}" title="Asignar este puerto USB sin prefijo a su línea">${optionsHtml}</select>`
        : '';
      chips.push(
        `<div class="pending-serial-chip${recentlyRead ? ' is-just-read' : ''}">` +
          `<span>🟡 <strong>${escapeHtml(fmtPortDesc(s))}</strong> · Sin sincronizar</span>` +
          `${lastReadHtml}` +
          `${selectHtml}` +
        `</div>`
      );
    });

    errors.forEach(s => {
      chips.push(`<div class="pending-serial-chip is-error">⚠️ ${escapeHtml(fmtPortDesc(s))}: ${escapeHtml(s.lastError)}</div>`);
    });

    const html = `
      <div class="pending-serial-bar-title">
        <strong>${pending.length} puerto(s) USB conectado(s) sin sincronizar a línea:</strong>
        <span style="font-weight:400; color:var(--text-muted); font-size:0.78em;">Dispará una caja para ver cuál puerto parpadea o elegí su línea (ej. 3L1–3R2)</span>
      </div>
      <div class="pending-serial-chips-wrap">${chips.join('')}</div>
    `;

    bars.forEach(bar => {
      bar.classList.toggle('has-error', errors.length > 0);
      bar.innerHTML = html;
      bar.style.display = 'flex';
    });
  },

  assignPortToScanner(portSeq, targetScannerId) {
    if (!this.canManageScanners()) {
      showToast('🔒 Solo el rol "Admin Escáneres" puede sincronizar puertos.', 'warning');
      return false;
    }
    const seq = Number(portSeq);
    const targetId = Number(targetScannerId);
    if (!seq || !targetId || targetId < 1 || targetId > this.TOTAL_SCANNERS) return false;

    let session = null;
    for (const s of this.portSessions.values()) {
      if (!s.closing && s.seq === seq) {
        session = s;
        break;
      }
    }
    if (!session) {
      showToast(`No se encontró activo el Puerto #${seq}.`, 'warning');
      this.renderPendingPortsBar();
      return false;
    }

    const def = this.getScannerDef(targetId);
    const prevOwner = this.findIdentifiedSession(targetId, session);
    if (prevOwner) {
      prevOwner.identifiedScannerId = null;
      prevOwner.tentativeScannerId = null;
      prevOwner.manualBound = false;
      prevOwner.status = 'pending';
    }

    const prevScannerOfSession = session.identifiedScannerId;
    session.identifiedScannerId = targetId;
    session.tentativeScannerId = null;
    session.manualBound = true;
    session.status = 'identified';
    session.lastError = '';
    this.syncSerialMapsFromSessions();

    if (!this.config.serialAssignments) this.config.serialAssignments = {};
    this.config.serialAssignments[targetId] = {
      portIndex: Math.max(0, session.seq - 1),
      usbVendorId: session.usbVendorId || 0,
      usbProductId: session.usbProductId || 0,
      scannerCode: def ? def.code : `E${targetId}`,
      manualBound: true,
      pairedAt: Date.now()
    };
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.config));
    } catch (_) {}

    if (prevScannerOfSession && prevScannerOfSession !== targetId) {
      this.updateSerialUI(prevScannerOfSession, false, !!(this.config.serialAssignments && this.config.serialAssignments[prevScannerOfSession]));
    }
    this.updateSerialUI(targetId, true, true);
    this.renderPendingPortsBar();
    this.renderRemoteStationsBanner();
    this.scheduleCloudSync(200);
    showToast(`🟢 Puerto #${seq} sincronizado a ${def ? `${def.code} (${def.location})` : `Escáner ${targetId}`}.`, 'success');
    return true;
  },

  async autoConnectSerialPorts(options = {}) {
    if (!('serial' in navigator)) return;
    if (options.manual) {
      this.autoReconnectPaused = false;
    }
    if (!this.canManageScanners()) {
      this.resetUnconnectedUI();
      this.renderPendingPortsBar();
      this.renderRemoteStationsBanner();
      return;
    }
    try {
      // Breve espera para asegurar que el sistema operativo y Chrome liberen los sockets COM del reload previo
      if (!options.skipSettleDelay) {
        await new Promise(r => setTimeout(r, 350));
      }
      const ports = await navigator.serial.getPorts();
      if (!ports || ports.length === 0) {
        this.resetUnconnectedUI();
        this.renderPendingPortsBar();
        this.renderRemoteStationsBanner();
        return;
      }

      let newlyOpened = 0;
      for (const port of ports) {
        if (this.portSessions.has(port) || this.inFlightOpens.has(port) || (port.readable && port.readable.locked)) {
          continue;
        }
        const ok = await this.tryOpenSession(port, null, {
          maxAttempts: options.manual ? 2 : 1,
          silent: true
        });
        if (ok) newlyOpened++;
      }

      this.syncSerialMapsFromSessions();
      this.resetUnconnectedUI();
      this.renderPendingPortsBar();
      this.renderRemoteStationsBanner();

      if (newlyOpened > 0 && !options.silentToast) {
        showToast(`🟡 ${newlyOpened} puerto(s) USB-COM abierto(s) automáticamente. Escaneá cualquier código para identificar cada lector por prefijo.`, 'success');
      } else if (options.manual && newlyOpened === 0) {
        const activeCount = Array.from(this.portSessions.values()).filter(s => !s.closing).length;
        showToast(
          activeCount > 0
            ? `Los ${activeCount} puerto(s) autorizados ya están abiertos y escuchando.`
            : 'No se encontraron nuevos puertos autorizados. Usá "Autorizar USB" para agregar un lector.',
          'info'
        );
      }

      if (newlyOpened > 0) {
        this.scheduleCloudSync(350);
      }
    } catch (err) {
      console.warn('Error en autoConnectSerialPorts:', err);
      this.resetUnconnectedUI();
      this.renderPendingPortsBar();
    }
  },

  resetUnconnectedUI() {
    const assignments = this.config.serialAssignments || {};
    for (let id = 1; id <= this.TOTAL_SCANNERS; id++) {
      if (!this.serialConnections[id]) {
        this.updateSerialUI(id, false, !!assignments[id]);
      }
    }
  },

  async tryOpenSession(port, tentativeScannerId = null, opts = {}) {
    if (!port) return false;
    if (this.portSessions.has(port)) {
      const existing = this.portSessions.get(port);
      if (tentativeScannerId && !existing.identifiedScannerId) {
        if (opts.bindManual) {
          this.assignPortToScanner(existing.seq, tentativeScannerId);
        } else {
          existing.tentativeScannerId = Number(tentativeScannerId);
          this.updateSerialUI(tentativeScannerId, false, true);
          this.renderPendingPortsBar();
        }
      }
      return true;
    }
    if (this.inFlightOpens.has(port) || (port.readable && port.readable.locked)) {
      return false;
    }

    this.inFlightOpens.add(port);
    const maxAttempts = opts.maxAttempts || 2;
    try {
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          const ok = await this.openSessionAndListen(port, tentativeScannerId, opts);
          if (ok) return true;
        } catch (err) {
          console.warn(`Intento ${attempt} al abrir puerto serial:`, err);
          if (attempt < maxAttempts) {
            await new Promise(r => setTimeout(r, 550));
          }
        }
      }
      return false;
    } finally {
      this.inFlightOpens.delete(port);
    }
  },

  async openSessionAndListen(port, tentativeScannerId = null, opts = {}) {
    if (this.portSessions.has(port)) return true;
    if (!port.readable) {
      await port.open({ baudRate: 9600 });
    }
    const info = (port.getInfo && typeof port.getInfo === 'function') ? port.getInfo() : {};
    this._portSeq += 1;
    const session = {
      seq: this._portSeq,
      port,
      reader: null,
      usbVendorId: info.usbVendorId || 0,
      usbProductId: info.usbProductId || 0,
      identifiedScannerId: null,
      tentativeScannerId: tentativeScannerId ? Number(tentativeScannerId) : null,
      status: 'pending',
      lastError: '',
      lastRawRead: '',
      lastReadAt: 0,
      buffer: '',
      trailingTimer: null,
      connectedAt: Date.now(),
      closing: false
    };

    this.portSessions.set(port, session);
    this.syncSerialMapsFromSessions();
    if (session.tentativeScannerId) {
      this.updateSerialUI(session.tentativeScannerId, false, true);
    }
    this.renderPendingPortsBar();
    this.renderRemoteStationsBanner();

    if (!opts.silent) {
      const def = session.tentativeScannerId ? this.getScannerDef(session.tentativeScannerId) : null;
      showToast(
        def
          ? `🟡 Puerto abierto para ${def.code} (pendiente de identificación por prefijo).`
          : `🟡 Puerto USB #${session.seq} conectado (pendiente de identificación).`,
        'info'
      );
    }

    this.runReaderLoop(session).catch(err => {
      console.warn(`Error en loop de lectura Puerto #${session.seq}:`, err);
    });
    return true;
  },

  handlePortLine(session, rawLine) {
    const cleanLine = String(rawLine || '').replace(/[\x00\x02\x03]/g, '').trim();
    if (!cleanLine || session.closing) return;

    session.lastRawRead = cleanLine;
    session.lastReadAt = Date.now();
    const tokens = this.parseBurst(cleanLine);
    if (tokens.length === 0) return;

    tokens.forEach(tok => {
      // 1. Bloquear prefijos desconocidos para evitar asignaciones incorrectas o códigos corruptos
      if (tok.unknownPrefix) {
        session.status = 'error';
        session.lastError = `Prefijo desconocido (${tok.unknownPrefix})`;
        this.renderPendingPortsBar();
        if (typeof AudioPlayer !== 'undefined') AudioPlayer.playErrorBeep();
        showToast(`⚠️ Prefijo desconocido "${tok.unknownPrefix}" en Puerto #${session.seq}. Configurá 1L1–3R2 o S1–S12.`, 'warning');
        if (typeof ObservedScansManager !== 'undefined') {
          ObservedScansManager.captureRejectedScan({
            codigo_barra_leido: tok.cleanCode || cleanLine,
            codigo_raw: cleanLine,
            motivo_rechazo: 'prefijo_desconocido',
            detalle_motivo: `Prefijo desconocido "${tok.unknownPrefix}" en Puerto #${session.seq}`,
            linea_empaque: APP_CONFIG.LINEA_EMPAQUE || 'Zona 1',
            origen_dispositivo: `Puerto USB #${session.seq} (Prefijo ${tok.unknownPrefix})`
          });
        }
        return;
      }

      // 2. Identificación automática por los primeros caracteres del prefijo (1L1..3R2 o Gadnic S1..S12)
      if (tok.hadExplicitZone && tok.scannerId) {
        const targetId = Number(tok.scannerId);
        const def = this.getScannerDef(targetId);
        const otherActive = this.findIdentifiedSession(targetId, session);

        if (otherActive) {
          session.status = 'error';
          session.lastError = `Prefijo ${def ? def.code : targetId} duplicado (ya activo en Puerto #${otherActive.seq})`;
          this.renderPendingPortsBar();
          if (typeof AudioPlayer !== 'undefined') AudioPlayer.playErrorBeep();
          showToast(`⚠️ Conflicto de prefijo duplicado: ${def ? def.code : `E${targetId}`} ya está conectado en otro puerto COM.`, 'error');
          return;
        }

        const wasNewlyIdentified = session.identifiedScannerId !== targetId;
        if (wasNewlyIdentified) {
          const prevId = session.identifiedScannerId;
          session.identifiedScannerId = targetId;
          session.tentativeScannerId = null;
          session.status = 'identified';
          session.lastError = '';
          this.syncSerialMapsFromSessions();

          if (!this.config.serialAssignments) this.config.serialAssignments = {};
          this.config.serialAssignments[targetId] = {
            portIndex: Math.max(0, session.seq - 1),
            usbVendorId: session.usbVendorId || 0,
            usbProductId: session.usbProductId || 0,
            scannerCode: def ? def.code : `E${targetId}`,
            pairedAt: Date.now()
          };
          try {
            localStorage.setItem(this.storageKey, JSON.stringify(this.config));
          } catch (_) {}

          if (prevId && prevId !== targetId) {
            this.updateSerialUI(prevId, false, !!(this.config.serialAssignments && this.config.serialAssignments[prevId]));
          }
          showToast(`🟢 Escáner ${def ? `${def.code} (${def.location})` : targetId} conectado e identificado.`, 'success');
        } else {
          session.status = 'identified';
          session.lastError = '';
        }

        this.scannerRuntime[targetId] = {
          lastCode: tok.cleanCode,
          lastRawCode: cleanLine,
          lastAt: Date.now(),
          lastError: ''
        };
        this.updateSerialUI(targetId, true, true);
        this.renderPendingPortsBar();
        this.renderRemoteStationsBanner();
        if (wasNewlyIdentified) {
          this.scheduleCloudSync(250);
        }

        const zoneMeta = this.getZoneMeta(tok.zoneId) || this.getScannerZone(targetId);
        handleBarcodeScanned(tok.cleanCode, {
          _fromBurst: true,
          _parsedToken: tok,
          zoneId: tok.zoneId || zoneMeta.id,
          scannerId: targetId,
          scannerCode: def ? def.code : `E${targetId}`,
          locationLabel: def ? def.location : zoneMeta.name,
          hadExplicitZone: true,
          origenDispositivo: `Escáner ${def ? def.code : targetId} · ${def ? def.location : zoneMeta.name} (COM)`
        });
        return;
      }

      // 3. Lectura sin prefijo (lector Gadnic sin prefijo programado): usar vínculo identificado/tentativo o zona activa
      const boundId = session.identifiedScannerId || session.tentativeScannerId || 0;
      if (boundId) {
        const def = this.getScannerDef(boundId);
        const zone = this.getScannerZone(boundId);
        this.scannerRuntime[boundId] = {
          lastCode: tok.cleanCode,
          lastRawCode: cleanLine,
          lastAt: Date.now(),
          lastError: ''
        };
        this.updateSerialUI(boundId, !!this.serialConnections[boundId], true);
        handleBarcodeScanned(tok.cleanCode, {
          _fromBurst: true,
          _parsedToken: tok,
          zoneId: zone.id,
          scannerId: boundId,
          scannerCode: def ? def.code : `E${boundId}`,
          locationLabel: def ? def.location : zone.name,
          hadExplicitZone: true,
          origenDispositivo: `Escáner ${def ? def.code : boundId} COM (${def ? def.location : zone.name})`
        });
      } else {
        this.renderPendingPortsBar();
        handleBarcodeScanned(tok.cleanCode, {
          _fromBurst: true,
          _parsedToken: tok,
          origenDispositivo: `Puerto USB #${session.seq} (Pendiente ID)`
        });
      }
    });
  },

  async runReaderLoop(session) {
    const port = session.port;
    const reader = port.readable.getReader();
    session.reader = reader;
    this.syncSerialMapsFromSessions();
    const decoder = new TextDecoder('utf-8');
    session.buffer = '';

    const flushPendingBuffer = () => {
      const leftover = String(session.buffer || '').trim();
      if (leftover) {
        session.buffer = '';
        this.handlePortLine(session, leftover);
      }
    };

    try {
      while (!session.closing) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          session.buffer += decoder.decode(value, { stream: true });
          // Soportar terminadores CR (\r), LF (\n) y CR+LF (\r\n) en el buffer independiente de cada puerto
          const lines = session.buffer.split(/\r\n|\r|\n|\t|\x03/);
          session.buffer = lines.pop() || '';
          for (const line of lines) {
            if (line && line.trim()) {
              this.handlePortLine(session, line);
            }
          }

          if (session.trailingTimer) clearTimeout(session.trailingTimer);
          if (session.buffer.trim().length >= 4) {
            session.trailingTimer = setTimeout(flushPendingBuffer, 100);
          }
        }
      }
    } catch (err) {
      if (err && err.name !== 'AbortError' && !session.closing) {
        console.warn(`Puerto serial #${session.seq} cerrado o desconectado:`, err);
      }
    } finally {
      if (session.trailingTimer) clearTimeout(session.trailingTimer);
      try {
        reader.releaseLock();
      } catch (_) {}
      this.cleanupClosedSession(session);
    }
  },

  cleanupClosedSession(session, opts = {}) {
    if (!session) return;
    const wasIdentified = session.identifiedScannerId;
    const wasTentative = session.tentativeScannerId;
    session.closing = true;
    session.reader = null;
    if (session.trailingTimer) {
      clearTimeout(session.trailingTimer);
      session.trailingTimer = null;
    }
    this.portSessions.delete(session.port);
    this.syncSerialMapsFromSessions();

    if (wasIdentified) {
      const isSaved = !!(this.config.serialAssignments && this.config.serialAssignments[wasIdentified]);
      this.updateSerialUI(wasIdentified, false, isSaved);
      if (opts.notify) {
        const def = this.getScannerDef(wasIdentified);
        showToast(`🔴 Escáner ${def ? def.code : wasIdentified} desconectado. Esperando reconexión...`, 'warning');
      }
    } else if (wasTentative) {
      this.updateSerialUI(wasTentative, false, !!(this.config.serialAssignments && this.config.serialAssignments[wasTentative]));
    }
    this.renderPendingPortsBar();
    this.renderRemoteStationsBanner();
    this.scheduleCloudSync(250);
  },

  async handlePortDisconnected(port, opts = {}) {
    const session = this.portSessions.get(port);
    if (!session) return;
    session.closing = true;
    if (session.reader) {
      try { await session.reader.cancel(); } catch (_) {}
    }
    this.cleanupClosedSession(session, opts);
  },

  formatShortTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  },

  updateSerialUI(scannerId, isConnected, isSaved = false) {
    const def = this.getScannerDef(scannerId);
    const scannerCode = def ? def.code : `E${scannerId}`;
    const scannerLoc = def ? def.location : `Escáner ${scannerId}`;
    const btn = document.getElementById(`btnPairSerial_${scannerId}`);
    const card = document.getElementById(`scannerPill${scannerId}`);
    const statusEl = document.getElementById(`scannerStatus${scannerId}`);
    const lastReadEl = document.getElementById(`scannerLastRead${scannerId}`);
    const btnMini = document.getElementById(`btnReconnectScanner_${scannerId}`);
    const canManage = this.canManageScanners();

    const pendingSession = !isConnected ? this.findPendingSessionForScanner(scannerId) : null;
    const remote = (!isConnected && !pendingSession) ? this.getRemoteScannerState(scannerId) : null;
    const gadnicPfx = this.config.prefixes[scannerId] || `S${scannerId}`;
    const rt = this.scannerRuntime[scannerId] || null;

    if (lastReadEl) {
      if (rt && rt.lastCode) {
        const t = this.formatShortTime(rt.lastAt);
        lastReadEl.textContent = t ? `${rt.lastCode} · ${t}` : rt.lastCode;
        lastReadEl.title = `Última lectura (${scannerCode}): ${rt.lastRawCode || rt.lastCode}`;
      } else {
        lastReadEl.textContent = 'Sin lecturas';
        lastReadEl.title = '';
      }
    }

    if (btn) {
      btn.classList.remove('paired', 'pairing', 'remote-paired', 'remote-saved', 'is-readonly');
      btn.disabled = !canManage;
      if (!canManage) btn.classList.add('is-readonly');

      if (isConnected) {
        btn.classList.add('paired');
        btn.innerHTML = canManage
          ? `<i class="fa-solid fa-link-slash"></i> 🟢 ${scannerCode}`
          : `<i class="fa-solid fa-circle-check"></i> 🟢 ${scannerCode}`;
        btn.title = canManage
          ? `${scannerCode} (${scannerLoc}) conectado y sincronizado. Clic para desconectar.`
          : `${scannerCode} conectado en Galpón (solo lectura).`;
      } else if (pendingSession) {
        btn.classList.add('pairing');
        btn.innerHTML = `<i class="fa-solid fa-hourglass-half"></i> 🟡 ${scannerCode}`;
        btn.title = `${scannerCode} conectado pendiente de sincronización.`;
      } else if (remote && remote.state === 'online') {
        btn.classList.add('remote-paired');
        btn.innerHTML = `<i class="fa-solid fa-circle-check"></i> 🟢 ${scannerCode} · Conectado`;
        btn.title = canManage
          ? `${scannerCode} conectado en Galpón (${this.formatAgeLabel(remote.station.ageMs)}). Clic para vincular aquí.`
          : `${scannerCode} conectado y sincronizado en Galpón (${this.formatAgeLabel(remote.station.ageMs)}).`;
      } else {
        btn.innerHTML = `<i class="fa-solid fa-plug"></i> 🔴 ${scannerCode}`;
        btn.title = canManage
          ? `${scannerCode} (${scannerLoc}) desconectado. Clic para conectar o asignar puerto.`
          : `${scannerCode} desconectado en Galpón.`;
      }
    }

    if (card) {
      card.classList.remove(
        'serial-connected',
        'serial-pending',
        'remote-connected',
        'remote-saved',
        'is-readonly',
        'state-connected',
        'state-pending',
        'state-disconnected',
        'state-remote',
        'state-error'
      );
      if (!canManage) card.classList.add('is-readonly');
      const lastReadSuffix = (rt && rt.lastCode) ? ` · Última lectura: ${rt.lastCode} (${this.formatShortTime(rt.lastAt)})` : '';

      if (isConnected) {
        card.classList.add('state-connected', 'serial-connected');
        if (statusEl) statusEl.textContent = '🟢 Conectado';
        card.title = canManage
          ? `🟢 ${scannerCode} · ${scannerLoc} — Conectado y sincronizado${lastReadSuffix}. Clic para desconectar.`
          : `🟢 ${scannerCode} · ${scannerLoc} — Conectado en Galpón${lastReadSuffix}.`;
      } else if (pendingSession) {
        card.classList.add('state-pending', 'serial-pending');
        if (statusEl) statusEl.textContent = '🟡 Pendiente';
        card.title = `🟡 ${scannerCode} · Puerto conectado pendiente de sincronización.`;
      } else if (remote && remote.state === 'online') {
        card.classList.add('state-connected', 'serial-connected');
        if (statusEl) statusEl.textContent = '🟢 Conectado';
        card.title = `🟢 ${scannerCode} · ${scannerLoc} — Conectado en Galpón (${this.formatAgeLabel(remote.station.ageMs)})${lastReadSuffix}.`;
      } else {
        card.classList.add('state-disconnected');
        if (statusEl) statusEl.textContent = '🔴 Desconectado';
        card.title = canManage
          ? `🔴 ${scannerCode} · ${scannerLoc} — Desconectado${lastReadSuffix}. Clic para conectar.`
          : `🔴 ${scannerCode} · ${scannerLoc} — Desconectado${lastReadSuffix}.`;
      }
    }

    if (btnMini) {
      btnMini.title = isConnected
        ? `Reintentar / reautorizar ${scannerCode}`
        : `Reconectar o autorizar lector ${scannerCode}`;
    }
  },

  async disconnectSerialScanner(scannerId) {
    if (!this.canManageScanners()) {
      showToast('🔒 Solo el rol "Admin Escáneres" puede desconectar escáneres.', 'warning');
      return;
    }
    const targetId = Number(scannerId);
    const targets = [];
    this.portSessions.forEach(session => {
      if (session.identifiedScannerId === targetId || session.tentativeScannerId === targetId) {
        targets.push(session);
      }
    });

    for (const session of targets) {
      session.closing = true;
      if (session.trailingTimer) clearTimeout(session.trailingTimer);
      try {
        if (session.reader) await session.reader.cancel();
      } catch (e) {
        console.warn('Error cancelando reader serial:', e);
      }
      try {
        if (session.port) await session.port.close();
      } catch (e) {
        console.warn('Error cerrando puerto serial:', e);
      }
      this.portSessions.delete(session.port);
    }

    this.syncSerialMapsFromSessions();
    if (this.config.serialAssignments && this.config.serialAssignments[targetId]) {
      delete this.config.serialAssignments[targetId];
      this.saveConfig();
    }
    this.updateSerialUI(targetId, false, false);
    this.renderPendingPortsBar();
    this.renderRemoteStationsBanner();
    this.scheduleCloudSync(250);
    const def = this.getScannerDef(targetId);
    showToast(`🔴 Escáner ${def ? def.code : targetId} desconectado.`, 'info');
  },

  async disconnectAllScanners() {
    if (!this.canManageScanners()) {
      showToast('🔒 Solo el rol "Admin Escáneres" puede desconectar escáneres.', 'warning');
      return;
    }
    this.autoReconnectPaused = true;
    const openSessions = Array.from(this.portSessions.values());
    const assignedIds = Object.keys(this.config.serialAssignments || {});
    if (openSessions.length === 0 && assignedIds.length === 0) {
      showToast('No hay escáneres COM conectados o guardados en este equipo.', 'info');
      return;
    }

    for (const session of openSessions) {
      session.closing = true;
      if (session.trailingTimer) clearTimeout(session.trailingTimer);
      try {
        if (session.reader) await session.reader.cancel();
      } catch (_) {}
      try {
        if (session.port) await session.port.close();
      } catch (_) {}
      this.portSessions.delete(session.port);
    }

    this.serialConnections = {};
    this.serialReaders = {};
    this.config.serialAssignments = {};
    this.saveConfig();
    this.resetUnconnectedUI();
    this.renderPendingPortsBar();
    this.renderRemoteStationsBanner();
    this.scheduleCloudSync(200);
    showToast('Todos los escáneres seriales han sido desconectados.', 'success');
  },

  async reconnectSingleScanner(scannerId) {
    if (!this.canManageScanners()) {
      showToast('🔒 Solo el rol "Admin Escáneres" puede reconectar o autorizar escáneres.', 'warning');
      return;
    }
    if (!('serial' in navigator)) {
      showToast('Web Serial requiere Chrome/Edge en HTTPS o localhost.', 'warning');
      return;
    }
    this.autoReconnectPaused = false;
    const def = this.getScannerDef(scannerId);
    const codeLabel = def ? def.code : `E${scannerId}`;

    // 1. Intentar recuperar puertos autorizados cerrados primero
    await this.autoConnectSerialPorts({ skipSettleDelay: true, silentToast: true });

    if (this.serialConnections[scannerId]) {
      showToast(`🟢 ${codeLabel} (${def ? def.location : ''}) ya está conectado e identificado.`, 'success');
      return;
    }

    // 2. Si aún no está conectado, abrir diálogo de autorización manual para nuevo puerto USB
    await this.authorizeNewPort(scannerId);
  },

  async authorizeNewPort(optionalScannerId = null) {
    if (!this.canManageScanners()) {
      showToast('🔒 Solo el rol "Admin Escáneres" puede autorizar escáneres.', 'warning');
      return;
    }
    if (!('serial' in navigator)) {
      showToast('Web Serial requiere Chrome/Edge en HTTPS o localhost. En red local usá prefijos 1L1–3R2 o S1–S12.', 'warning');
      return;
    }
    this.autoReconnectPaused = false;
    try {
      const port = await navigator.serial.requestPort();
      const ok = await this.tryOpenSession(port, optionalScannerId, {
        maxAttempts: 2,
        silent: false,
        bindManual: Boolean(optionalScannerId)
      });
      if (ok && optionalScannerId) {
        const session = this.portSessions.get(port);
        if (session && !session.identifiedScannerId) {
          this.assignPortToScanner(session.seq, optionalScannerId);
        }
      }
      this.scheduleCloudSync(250);
    } catch (err) {
      if (err && err.name !== 'NotFoundError') {
        showToast(`No se pudo abrir puerto USB-COM: ${err.message}`, 'error');
      }
    }
  },

  async toggleSerialPairing(scannerId) {
    if (!this.canManageScanners()) {
      showToast('🔒 Solo lectura: únicamente el rol "Admin Escáneres" puede conectar o desconectar escáneres.', 'warning');
      return;
    }
    const def = this.getScannerDef(scannerId);
    const codeLabel = def ? def.code : `E${scannerId}`;
    if (this.serialConnections[scannerId]) {
      if (confirm(`¿Desea desconectar el lector ${codeLabel} (${def ? def.location : ''})?`)) {
        await this.disconnectSerialScanner(scannerId);
      }
      return;
    }
    const remote = this.getRemoteScannerState(scannerId);
    if (remote && remote.state === 'online') {
      if (!confirm(`El lector ${codeLabel} figura conectado en ${remote.station.stationLabel}.\n¿Desea autorizar o reconectar un puerto USB-COM en este equipo?`)) {
        return;
      }
    }
    await this.reconnectSingleScanner(scannerId);
  },

  async handlePillClick(scannerId) {
    const def = this.getScannerDef(scannerId);
    const codeLabel = def ? `${def.code} (${def.location})` : `Escáner ${scannerId}`;
    if (!this.canManageScanners()) {
      const remote = this.getRemoteScannerState(scannerId);
      const isLoc = !!this.serialConnections[scannerId];
      const msg = isLoc
        ? `${codeLabel} conectado localmente (solo lectura para tu rol).`
        : (remote && remote.state === 'online'
            ? `${codeLabel} conectado en ${remote.station.stationLabel} (solo lectura).`
            : `🔒 Solo el rol "Admin Escáneres" puede conectar o desconectar escáneres.`);
      showToast(msg, 'info');
      return;
    }
    if (this.serialConnections[scannerId]) {
      if (confirm(`${codeLabel} está conectado por puerto COM.\n¿Desea desconectarlo?`)) {
        await this.disconnectSerialScanner(scannerId);
      }
    } else {
      await this.reconnectSingleScanner(scannerId);
    }
  },

  async pairSerialScanner(scannerId) {
    return this.authorizeNewPort(scannerId);
  },

  runSimultaneousTest() {
    const activeEmp = (AppState.employees || []).find(e => e.activo !== false) || (AppState.employees || [])[0];
    if (!activeEmp) {
      showToast('Registre al menos un empacador activo para probar lecturas simultáneas.', 'warning');
      return;
    }
    const empCode4 = String(activeEmp.codigo_empleado || '').replace(/\D/g, '').padStart(4, '0').substring(0, 4);
    const L = PickingCatalogConfig.schema?.lengths || DEFAULT_BARCODE_SCHEMA.lengths;
    const order = PickingCatalogConfig.schema?.order || DEFAULT_BARCODE_SCHEMA.order;
    const qCode = PickingCatalogConfig.getActiveQualities()[0]?.code || '1';
    const calCode = PickingCatalogConfig.getActiveCalibres()[0]?.code || '05';
    const corrRand = String(Math.floor(1000 + Math.random() * 8999)).padStart(L.correlativo || 4, '0').slice(-(L.correlativo || 4));
    const segMap = {
      calidad: qCode.padStart(L.calidad || 1, '0').slice(-(L.calidad || 1)),
      calibre: calCode.padStart(L.calibre || 2, '0').slice(-(L.calibre || 2)),
      empacador: empCode4.padStart(L.empacador || 4, '0').slice(-(L.empacador || 4)),
      correlativo: corrRand
    };
    const sameBarcode = order.map(s => (L[s] || 0) > 0 ? segMap[s] : '').join('');
    const z2Scanner = this.ZONES[1]?.scanners[0] || 5;
    const p1 = this.config.prefixes[1] || 'S1';
    const pZ2 = this.config.prefixes[z2Scanner] || `S${z2Scanner}`;
    const burst = `${p1}${sameBarcode}${pZ2}${sameBarcode}`;

    dispatchBarcodeBurst(burst, {});
    showToast(`⚡ Prueba simultánea: mismo código ${sameBarcode} enviado a Zona 1 (E1) y Zona 2 (E${z2Scanner}).`, 'success');
  },

  bindUIEvents() {
    this.ZONES.forEach(z => {
      const card = document.getElementById(`zoneCard_${z.id}`);
      if (card) {
        card.addEventListener('click', (e) => {
          if (e.target.closest('input, button')) return;
          this.setActiveZone(z.id);
        });
      }

      const quickInput = document.getElementById(`zoneInput_${z.id}`);
      if (quickInput) {
        quickInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            const code = quickInput.value.trim();
            if (code) {
              dispatchBarcodeBurst(code, {
                zoneId: z.id,
                scannerId: z.scanners[0],
                hadExplicitZone: true
              });
              quickInput.value = '';
            }
          }
        });
      }
    });

    const btnSaveZones = document.getElementById('btnSaveZonesConfig');
    if (btnSaveZones) {
      btnSaveZones.addEventListener('click', async () => {
        const prefixes = {};
        const usedMap = new Map();
        for (let id = 1; id <= this.TOTAL_SCANNERS; id++) {
          const val = String(document.getElementById(`cfgScanner${id}Prefix`)?.value || `S${id}`).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '') || `S${id}`;
          const hwOwner = this.getScannerDef(val);
          if (hwOwner && hwOwner.id !== id) {
            showToast(`⚠️ El prefijo "${val}" pertenece de forma fija a ${hwOwner.code} (${hwOwner.location}). No se puede asignar a otro lector.`, 'warning');
            return;
          }
          if (usedMap.has(val)) {
            showToast(`⚠️ Prefijo duplicado "${val}" entre Escáner ${usedMap.get(val)} y Escáner ${id}. Usá prefijos únicos.`, 'warning');
            return;
          }
          usedMap.set(val, id);
          prefixes[id] = val;
        }
        const duplicateScope = document.getElementById('cfgDuplicateScope')?.value || 'zone';
        const autoRouteSimultaneous = document.getElementById('cfgAutoRouteNoPrefix')?.checked !== false;

        // Registrar explícitamente los puertos COM activos solo si el rol tiene permiso de escáneres
        if (this.canManageScanners()) {
          if (!this.config.serialAssignments) this.config.serialAssignments = {};
          const allPorts = ('serial' in navigator) ? await navigator.serial.getPorts().catch(() => []) : [];
          for (const id in this.serialConnections) {
            const port = this.serialConnections[id];
            const def = this.getScannerDef(id);
            let portIdx = allPorts.indexOf(port);
            if (portIdx === -1) portIdx = Number(id) - 1;
            const info = (port.getInfo && typeof port.getInfo === 'function') ? port.getInfo() : {};
            this.config.serialAssignments[id] = {
              portIndex: portIdx >= 0 ? portIdx : 0,
              usbVendorId: info.usbVendorId || 0,
              usbProductId: info.usbProductId || 0,
              scannerCode: def ? def.code : `E${id}`,
              pairedAt: Date.now()
            };
          }
        }

        this.saveConfig({ prefixes, duplicateScope, autoRouteSimultaneous, serialAssignments: this.config.serialAssignments });
        const cloudOk = await this.saveToSupabase({ includeSharedConfig: true, silent: false });
        if (cloudOk) {
          showToast('Configuración de zonas y escáneres guardada y sincronizada en Supabase.', 'success');
        } else {
          showToast('Configuración de zonas guardada localmente (sin conexión a Supabase).', 'warning');
        }
      });
    }

    const btnSyncRemote = document.getElementById('btnSyncRemoteScanners');
    if (btnSyncRemote) {
      btnSyncRemote.addEventListener('click', () => this.loadFromSupabase({ forceToast: true }));
    }
    const btnClearLocalCfg = document.getElementById('btnClearLocalScannersCfg');
    if (btnClearLocalCfg) {
      btnClearLocalCfg.addEventListener('click', () => {
        if (confirm('¿Desconectar y limpiar todos los puertos COM guardados en este equipo?')) {
          this.disconnectAllScanners();
        }
      });
    }
    const btnClearRemote = document.getElementById('btnClearRemoteScanners');
    if (btnClearRemote) {
      btnClearRemote.addEventListener('click', () => this.clearRemoteStations());
    }

    for (let id = 1; id <= this.TOTAL_SCANNERS; id++) {
      const btnSerial = document.getElementById(`btnPairSerial_${id}`);
      if (btnSerial) {
        btnSerial.addEventListener('click', () => this.toggleSerialPairing(id));
      }
      const pill = document.getElementById(`scannerPill${id}`);
      if (pill) {
        pill.style.cursor = 'pointer';
        pill.addEventListener('click', () => this.handlePillClick(id));
      }
    }

    const btnSim = document.getElementById('btnTestSimultaneousScans');
    if (btnSim) {
      btnSim.addEventListener('click', () => this.runSimultaneousTest());
    }

    ['pendingSerialPortsBar', 'pendingSerialPortsBarCfg'].forEach(barId => {
      const bar = document.getElementById(barId);
      if (bar) {
        bar.addEventListener('change', (e) => {
          const sel = e.target.closest('.pending-assign-select[data-port-seq]');
          if (!sel || !sel.value) return;
          this.assignPortToScanner(sel.dataset.portSeq, sel.value);
        });
      }
    });
  }
};

function dispatchBarcodeBurst(rawInput, baseOptions = {}) {
  const tokens = MultiZoneScannerManager.parseBurst(rawInput);
  if (tokens.length === 0) return Promise.resolve([]);
  return Promise.all(tokens.map(tok => handleBarcodeScanned(tok.cleanCode, {
    ...baseOptions,
    _fromBurst: true,
    _parsedToken: tok,
    zoneId: baseOptions.zoneId || tok.zoneId || undefined,
    scannerId: baseOptions.scannerId || tok.scannerId || undefined
  })));
}

// ==============================================================================
// 3A. DRIVER DE CAPTURA PARA PISTOLA LECTORA DE CÓDIGOS DE BARRA USB
// ==============================================================================
class BarcodeScannerDriver {
  constructor(onScanCallback) {
    this.onScan = onScanCallback;
    this.buffer = '';
    this.lastKeyTime = Date.now();
    this.trailingTimer = null;
    this.initGlobalListener();
  }

  initGlobalListener() {
    // Interceptor global de pulsaciones de teclado (emulación de pistolas HID)
    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      // No capturar teclado si no hay sesión activa o si el login / algún modal está abierto
      const loginOverlay = document.getElementById('authLoginOverlay');
      const isLoginOpen = !AppState.currentUser || (loginOverlay && !loginOverlay.classList.contains('hidden'));
      if (isLoginOpen) return;

      const isAnyModalOpen = document.querySelector('.modal-backdrop.open') ||
        (document.getElementById('duplicateAlertModal')?.style.display === 'flex') ||
        (document.getElementById('mobileCameraModal')?.style.display === 'flex') ||
        (document.getElementById('searchPaletteModal')?.style.display === 'flex');
      if (isAnyModalOpen) return;

      const activeEl = document.activeElement;
      const isTypingInInput = activeEl &&
        (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'SELECT') &&
        activeEl.id !== 'barcodeInput';

      // Si el usuario está editando un formulario o un input de zona dedicado, no interceptar
      if (isTypingInInput) return;
      if (AppState.activeTab !== 'tab-scanner' && (!activeEl || activeEl.id !== 'barcodeInput')) return;

      const currentTime = Date.now();
      const timeDiff = currentTime - this.lastKeyTime;

      // Tolerancia amplia entre caracteres (1000ms): evita que una pequeña pausa o salto de USB corte el código
      if (timeDiff > 1000 && this.buffer.length > 0 && e.key !== 'Enter' && e.key !== 'Tab') {
        this.buffer = ''; // Resetear buffer si hubo pausa manual prolongada
      }

      this.lastKeyTime = currentTime;

      const isTerminalKey = (e.key === 'Enter' || e.key === 'Tab');

      if (isTerminalKey) {
        if (this.trailingTimer) {
          clearTimeout(this.trailingTimer);
          this.trailingTimer = null;
        }
        // Fin de lectura por la pistola o entrada en el campo de escaneo
        const inputEl = document.getElementById('barcodeInput');
        const inputVal = inputEl ? inputEl.value.trim() : '';
        const scannedCode = inputVal || this.buffer.trim();
        if (scannedCode) {
          e.preventDefault();
          e.stopPropagation();
          this.processBarcode(scannedCode);
        }
        this.buffer = '';
        if (inputEl) {
          inputEl.value = '';
        }
      } else if (e.key.length === 1) {
        // Carácter alfanumérico o separador de prefijo de zona
        this.buffer += e.key;

        // Auto-detección para escáneres configurados en modo "Sin sufijo" (no envían Enter ni Tab):
        // Si llegaron caracteres y se detiene por 120ms, procesar el código acumulado
        if (this.trailingTimer) clearTimeout(this.trailingTimer);
        this.trailingTimer = setTimeout(() => {
          if (this.buffer.trim().length >= 4) {
            const code = this.buffer.trim();
            this.buffer = '';
            const inputEl = document.getElementById('barcodeInput');
            if (inputEl && inputEl.value) inputEl.value = '';
            this.processBarcode(code);
          }
        }, 120);
      }
    });

    // Auto-focus continuo en el campo de escaneo al hacer clic en cualquier lugar seguro (solo en PC)
    document.addEventListener('click', (e) => {
      if (!AppState.currentUser) return;
      const loginOverlay = document.getElementById('authLoginOverlay');
      if (loginOverlay && !loginOverlay.classList.contains('hidden')) return;
      if (AppState.activeTab === 'tab-scanner') {
        if (MobileCameraScanner.isMobile()) return; // En móvil no auto-enfocar para no forzar la cámara ni el teclado
        const isModalOpen = document.querySelector('.modal-backdrop.open') ||
                            (document.getElementById('duplicateAlertModal')?.style.display === 'flex') ||
                            (document.getElementById('mobileCameraModal')?.style.display === 'flex') ||
                            (document.getElementById('searchPaletteModal')?.style.display === 'flex');
        const isButton = e.target.closest('button, input, select, a, .zone-card');
        if (!isModalOpen && !isButton) {
          const barcodeInput = document.getElementById('barcodeInput');
          if (barcodeInput) barcodeInput.focus();
        }
      }
    });
  }

  processBarcode(rawCode) {
    const cleanCode = String(rawCode || '').trim().toUpperCase();
    if (!cleanCode) return;
    if (cleanCode.length > 7 || cleanCode.includes(' ') || cleanCode.includes('-') || cleanCode.includes(':')) {
      dispatchBarcodeBurst(cleanCode);
    } else {
      this.onScan(cleanCode);
    }
  }
}

// ==============================================================================
// 3B. ESCÁNER DE CÓDIGOS DE BARRA CON CÁMARA (CELULARES Y DISPOSITIVOS MÓVILES)
// ==============================================================================
const MobileCameraScanner = {
  html5QrCode: null,
  isScanning: false,
  lastScanTime: 0,
  lastScanCode: '',
  availableCameras: [],
  currentCameraIndex: 0,
  torchActive: false,
  mode: 'scan',

  isMobile() {
    const ua = navigator.userAgent || '';
    const isMobileUA = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua);
    const isTouchScreen = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
    const isNarrowScreen = window.innerWidth <= 820;
    return isMobileUA || (isTouchScreen && isNarrowScreen);
  },

  syncModeUI() {
    const titleEl = document.getElementById('mobileCameraTitle');
    const tipEl = document.getElementById('mobileCameraTipText');
    const contWrap = document.getElementById('chkContinuousScan')?.closest('.camera-continuous-toggle');
    const isLookup = this.mode === 'lookup';
    if (titleEl) {
      titleEl.textContent = isLookup ? 'Consulta de Código (Sin Registro)' : 'Lector de Cámara';
    }
    if (tipEl) {
      tipEl.textContent = isLookup
        ? 'Apunte al código para consultar si ya pasó (no se registrará)'
        : 'Apunte al código de barra de la caja';
    }
    if (contWrap) {
      contWrap.style.display = isLookup ? 'none' : '';
    }
  },

  async open(options = {}) {
    const modal = document.getElementById('mobileCameraModal');
    if (!modal) return;
    this.mode = (options && options.mode === 'lookup') ? 'lookup' : 'scan';
    this.syncModeUI();
    modal._openedAt = Date.now();
    modal.style.display = 'flex';

    if (this.isScanning) return;

    if (!window.Html5Qrcode) {
      showToast('Cargando módulo de cámara, reintente en un instante...', 'warning');
      return;
    }

    try {
      const supportedFormats = [
        Html5QrcodeSupportedFormats.CODE_128,
        Html5QrcodeSupportedFormats.CODE_39,
        Html5QrcodeSupportedFormats.EAN_13,
        Html5QrcodeSupportedFormats.EAN_8,
        Html5QrcodeSupportedFormats.UPC_A,
        Html5QrcodeSupportedFormats.UPC_E,
        Html5QrcodeSupportedFormats.QR_CODE
      ];
      if (!this.html5QrCode) {
        // formatsToSupport y BarcodeDetector nativo deben pasarse al constructor de Html5Qrcode
        this.html5QrCode = new Html5Qrcode("cameraVideoViewport", {
          formatsToSupport: supportedFormats,
          experimentalFeatures: {
            useBarCodeDetectorIfSupported: true
          },
          verbose: false
        });
      }

      // Enumerar cámaras físicas disponibles
      try {
        const cameras = await Html5Qrcode.getCameras();
        if (cameras && cameras.length > 0) {
          this.availableCameras = cameras;
          // Priorizar cámara trasera ('back', 'rear', 'environment', 'trasera')
          const backIdx = cameras.findIndex(c => /back|rear|environment|trasera|posterior/i.test(c.label));
          this.currentCameraIndex = backIdx >= 0 ? backIdx : 0;
          const btnSwitch = document.getElementById('btnSwitchCamera');
          if (btnSwitch) btnSwitch.style.display = cameras.length > 1 ? 'flex' : 'none';
        }
      } catch (camErr) {
        console.warn('Enumeración de cámaras fallida o bloqueada:', camErr);
      }

      const selectedCamId = this.availableCameras.length > 0
        ? this.availableCameras[this.currentCameraIndex].id
        : null;
      const cameraConfig = selectedCamId || { facingMode: "environment" };

      const scanConfig = {
        fps: 20,
        qrbox: (viewfinderWidth, viewfinderHeight) => {
          const w = Math.min(viewfinderWidth * 0.92, 420);
          const h = Math.min(viewfinderHeight * 0.55, 220);
          return { width: Math.floor(w), height: Math.floor(h) };
        },
        videoConstraints: {
          ...(selectedCamId ? { deviceId: { exact: selectedCamId } } : { facingMode: "environment" }),
          width: { ideal: 1280 },
          height: { ideal: 720 }
        }
      };

      await this.html5QrCode.start(
        cameraConfig,
        scanConfig,
        (decodedText, decodedResult) => {
          this.onCodeDetected(decodedText);
        },
        () => {} // Ignorar frames sin código
      );

      this.isScanning = true;

      // Habilitar botón de linterna si el hardware lo soporta
      try {
        const track = this.html5QrCode.getRunningTrack();
        const capabilities = track?.getCapabilities ? track.getCapabilities() : {};
        const btnTorch = document.getElementById('btnToggleTorch');
        if (btnTorch) {
          btnTorch.style.display = capabilities.torch ? 'flex' : 'none';
        }
      } catch (_) {}

    } catch (err) {
      console.error('Error al iniciar cámara:', err);
      showToast('No se pudo acceder a la cámara. Conceda permisos de cámara en el navegador.', 'danger');
      this.close();
    }
  },

  onCodeDetected(decodedText) {
    const now = Date.now();
    const clean = String(decodedText || '').trim();
    if (!clean) return;

    // Evitar ráfagas repetidas en menos de 1.8 segundos del mismo código
    if (now - this.lastScanTime < 1800 && this.lastScanCode === clean) {
      return;
    }
    this.lastScanTime = now;
    this.lastScanCode = clean;

    // Vibración háptica en celulares
    if ('vibrate' in navigator) {
      try { navigator.vibrate([90]); } catch (_) {}
    }

    // Feedback visual en la cámara
    const feedbackEl = document.getElementById('cameraScanFeedback');
    const feedbackText = document.getElementById('cameraFeedbackText');
    if (feedbackEl && feedbackText) {
      feedbackText.innerText = this.mode === 'lookup' ? `Consultando: ${clean}` : `Leído: ${clean}`;
      feedbackEl.style.display = 'flex';
      setTimeout(() => { if (feedbackEl) feedbackEl.style.display = 'none'; }, 1500);
    }

    // Modo consulta: NO registrar la caja, solo cerrar cámara y mostrar información
    if (this.mode === 'lookup') {
      this.close();
      if (typeof CodeLookupManager !== 'undefined') {
        CodeLookupManager.openAndLookup(clean);
      }
      return;
    }

    // Procesar código leído por cámara
    handleBarcodeScanned(clean, { origenDispositivo: 'Cámara Celular' });

    // Si está abierto el modal de devolución por peso o NO está activado escaneo continuo, cerrar cámara
    const chkCont = document.getElementById('chkContinuousScan');
    if ((typeof BoxReturnManager !== 'undefined' && BoxReturnManager.isOpen()) || (chkCont && !chkCont.checked)) {
      this.close();
    }
  },

  async close() {
    const modal = document.getElementById('mobileCameraModal');
    if (modal) modal.style.display = 'none';

    if (this.html5QrCode && this.isScanning) {
      try {
        await this.html5QrCode.stop();
      } catch (e) {
        console.warn('Error deteniendo cámara:', e);
      }
    }
    this.isScanning = false;
    this.torchActive = false;
    this.mode = 'scan';
    this.syncModeUI();
    const btnTorch = document.getElementById('btnToggleTorch');
    if (btnTorch) btnTorch.style.color = '#cbd5e1';
  },

  async toggleTorch() {
    if (!this.html5QrCode || !this.isScanning) return;
    try {
      this.torchActive = !this.torchActive;
      await this.html5QrCode.applyVideoConstraints({
        advanced: [{ torch: this.torchActive }]
      });
      const btnTorch = document.getElementById('btnToggleTorch');
      if (btnTorch) {
        btnTorch.style.color = this.torchActive ? '#fef08a' : '#cbd5e1';
      }
    } catch (e) {
      console.warn('No se pudo conmutar la linterna:', e);
    }
  },

  async switchCamera() {
    if (this.availableCameras.length <= 1 || !this.isScanning) return;
    const savedMode = this.mode;
    this.currentCameraIndex = (this.currentCameraIndex + 1) % this.availableCameras.length;
    await this.close();
    await this.open({ mode: savedMode });
  }
};

// ==============================================================================
// 3C. CONSULTA DE CÓDIGOS POR CÁMARA O MANUAL (SOLO LECTURA, NO REGISTRA)
// ==============================================================================
const CodeLookupManager = {
  initialized: false,
  _lookupSeq: 0,

  init() {
    if (this.initialized) return;
    this.initialized = true;

    const btnTrigger = document.getElementById('btnLookupCodeCamera');
    const modal = document.getElementById('codeLookupModal');
    const btnClose = document.getElementById('btnCloseCodeLookupModal');
    const btnCancel = document.getElementById('btnCancelCodeLookupModal');
    const btnScanAnother = document.getElementById('btnCodeLookupScanAnother');
    const btnOpenCam = document.getElementById('btnCodeLookupOpenCam');
    const form = document.getElementById('codeLookupManualForm');
    const input = document.getElementById('codeLookupManualInput');

    if (btnTrigger) {
      btnTrigger.addEventListener('click', () => {
        MobileCameraScanner.open({ mode: 'lookup' });
      });
    }

    const closeModal = () => this.close();
    if (btnClose) btnClose.addEventListener('click', closeModal);
    if (btnCancel) btnCancel.addEventListener('click', closeModal);
    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) closeModal();
      });
    }

    const reopenCamLookup = () => {
      this.close();
      MobileCameraScanner.open({ mode: 'lookup' });
    };
    if (btnScanAnother) btnScanAnother.addEventListener('click', reopenCamLookup);
    if (btnOpenCam) btnOpenCam.addEventListener('click', reopenCamLookup);

    if (form && input) {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const code = input.value.trim();
        if (code) this.lookup(code);
      });
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && modal && modal.style.display === 'flex') {
        this.close();
      }
    });
  },

  openModal() {
    const modal = document.getElementById('codeLookupModal');
    if (!modal) return;
    modal.style.display = 'flex';
  },

  close() {
    const modal = document.getElementById('codeLookupModal');
    if (modal) modal.style.display = 'none';
  },

  async openAndLookup(rawCode) {
    this.openModal();
    await this.lookup(rawCode);
  },

  findLocalMatches(cleanCode, parsed) {
    const pool = new Map();
    const sources = [
      ...(AppState.todayScans || []),
      ...(AppState.recentScans || []),
      ...(AppState.historicalScansMeta || [])
    ];
    const normCode = String(cleanCode || '').toUpperCase();
    const normEmp = String(parsed?.empCode || '').replace(/\D/g, '').padStart(4, '0');
    const normCorr = String(parsed?.correlativo || '').trim().toUpperCase();

    sources.forEach(s => {
      if (!s) return;
      const sBarcode = String(s.codigo_barra_leido || '').trim().toUpperCase();
      const det = (typeof PickingCatalogConfig !== 'undefined') ? PickingCatalogConfig.extractRecordDetails(s) : {};
      const sEmp = String(det.empCode || s.codigo_empleado_extraido || '').replace(/\D/g, '').padStart(4, '0');
      const sCorr = String(det.correlativo || s.numero_correlativo || '').trim().toUpperCase();

      const exactMatch = sBarcode && sBarcode === normCode;
      const corrMatch = normCorr && normEmp && sEmp === normEmp && sCorr === normCorr;
      if (exactMatch || corrMatch) {
        const key = s.id || `${sBarcode}_${s.fecha_hora}`;
        pool.set(key, s);
      }
    });

    return Array.from(pool.values()).sort((a, b) => new Date(b.fecha_hora || 0) - new Date(a.fecha_hora || 0));
  },

  async lookup(rawCode) {
    const cleanCode = String(rawCode || '').trim().replace(/[^0-9a-zA-Z]/g, '').toUpperCase();
    if (!cleanCode) return;

    const seq = ++this._lookupSeq;
    const input = document.getElementById('codeLookupManualInput');
    if (input) input.value = cleanCode;

    const container = document.getElementById('codeLookupResultContainer');
    if (container) {
      container.innerHTML = `
        <div class="code-lookup-placeholder">
          <i class="fa-solid fa-spinner fa-spin"></i>
          <span>Consultando código ${escapeHtml(cleanCode)}...</span>
        </div>
      `;
    }

    const parsed = (typeof parseVeteBarcode === 'function')
      ? parseVeteBarcode(cleanCode)
      : { empCode: '', calidadNombre: '-', calibreLabel: '', tipoCajaNombre: '-', correlativo: '' };

    const normEmp = String(parsed.empCode || '').replace(/\D/g, '').padStart(4, '0');
    const emp = (AppState.employees || []).find(e =>
      String(e.codigo_empleado || '').replace(/\D/g, '').padStart(4, '0') === normEmp ||
      String(e.codigo_empleado || '').trim().toUpperCase() === String(parsed.empCode || '').toUpperCase()
    );

    let matches = this.findLocalMatches(cleanCode, parsed);

    if (AppState.supabaseConnected && AppState.supabaseClient) {
      try {
        const { data, error } = await AppState.supabaseClient
          .from('registros_cajas')
          .select('*')
          .eq('codigo_barra_leido', cleanCode)
          .order('fecha_hora', { ascending: false })
          .limit(10);

        if (!error && Array.isArray(data) && data.length > 0) {
          const merged = new Map();
          matches.forEach(m => merged.set(m.id || `${m.codigo_barra_leido}_${m.fecha_hora}`, m));
          data.forEach(d => merged.set(d.id || `${d.codigo_barra_leido}_${d.fecha_hora}`, d));
          matches = Array.from(merged.values()).sort((a, b) => new Date(b.fecha_hora || 0) - new Date(a.fecha_hora || 0));
        }

        // Si también hay empacador + correlativo, buscar si pasó con ese correlativo en Supabase
        if (parsed.correlativo && normEmp) {
          const empCandidates = Array.from(new Set([normEmp, String(parsed.empCode || '').trim()])).filter(Boolean);
          const { data: corrData } = await AppState.supabaseClient
            .from('registros_cajas')
            .select('*')
            .in('codigo_empleado_extraido', empCandidates)
            .eq('numero_correlativo', parsed.correlativo)
            .order('fecha_hora', { ascending: false })
            .limit(10);

          if (Array.isArray(corrData) && corrData.length > 0) {
            const merged = new Map();
            matches.forEach(m => merged.set(m.id || `${m.codigo_barra_leido}_${m.fecha_hora}`, m));
            corrData.forEach(d => merged.set(d.id || `${d.codigo_barra_leido}_${d.fecha_hora}`, d));
            matches = Array.from(merged.values()).sort((a, b) => new Date(b.fecha_hora || 0) - new Date(a.fecha_hora || 0));
          }
        }
      } catch (err) {
        console.warn('Error consultando código en Supabase:', err);
      }
    }

    if (seq !== this._lookupSeq) return;

    this.renderResult({
      cleanCode,
      parsed,
      employee: emp || null,
      matches
    });
  },

  renderResult({ cleanCode, parsed, employee, matches }) {
    const container = document.getElementById('codeLookupResultContainer');
    if (!container) return;

    const passed = matches.length > 0;
    const latest = passed ? matches[0] : null;
    const empName = employee
      ? employee.nombre_completo
      : (latest?.empleado_nombre_snapshot || (parsed.empCode ? `Operario ${parsed.empCode}` : 'No identificado'));
    const empCodeDisplay = employee?.codigo_empleado || parsed.empCode || latest?.codigo_empleado_extraido || '-';
    const empDniDisplay = employee?.dni_rut || '-';

    const latestDetails = latest && typeof PickingCatalogConfig !== 'undefined'
      ? PickingCatalogConfig.extractRecordDetails(latest)
      : null;

    const qualityStr = latestDetails?.qualityName || parsed.calidadNombre || '-';
    const calibreStr = latestDetails?.calibreLabel || parsed.calibreLabel || (parsed.calibreCode ? `Calibre ${parsed.calibreCode}` : 'Sin calibre');
    const envaseStr = latestDetails?.boxName || parsed.tipoCajaNombre || latest?.nombre_tipo_caja || '-';
    const corrStr = latestDetails?.correlativo || parsed.correlativo || '-';

    let statusHtml = '';
    if (passed) {
      const dt = new Date(latest.fecha_hora || Date.now());
      const timeStr = dt.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const dateStr = dt.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });
      statusHtml = `
        <div class="code-lookup-status-card is-passed">
          <div class="code-lookup-status-icon"><i class="fa-solid fa-circle-check"></i></div>
          <div>
            <div class="code-lookup-status-title">YA PASÓ (${matches.length} ${matches.length === 1 ? 'registro' : 'registros'})</div>
            <div class="code-lookup-status-desc">
              Último paso: <strong>${escapeHtml(dateStr)} ${escapeHtml(timeStr)}</strong> ·
              ${escapeHtml(latest.turno || 'Mañana')} ·
              ${escapeHtml(latest.linea_empaque || 'Línea 1')} (${escapeHtml(latest.origen_dispositivo || 'Pistola')})
            </div>
          </div>
        </div>
      `;
    } else {
      statusHtml = `
        <div class="code-lookup-status-card is-not-passed">
          <div class="code-lookup-status-icon"><i class="fa-solid fa-circle-info"></i></div>
          <div>
            <div class="code-lookup-status-title">NO PASÓ TODAVÍA</div>
            <div class="code-lookup-status-desc">
              Este código no figura registrado en producción. La consulta no lo registró como pasado.
            </div>
          </div>
        </div>
      `;
    }

    const historyHtml = passed ? `
      <div class="code-lookup-history-list">
        <div class="code-lookup-history-header">Registros encontrados (${matches.length})</div>
        ${matches.slice(0, 5).map(m => {
          const dt = new Date(m.fecha_hora || Date.now());
          const t = dt.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
          const d = dt.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });
          return `
            <div class="code-lookup-history-row">
              <span><strong>${escapeHtml(d)} ${escapeHtml(t)}</strong> · ${escapeHtml(m.turno || 'Mañana')}</span>
              <span>${escapeHtml(m.linea_empaque || 'Línea 1')} · ${escapeHtml(m.origen_dispositivo || 'Pistola')}</span>
            </div>
          `;
        }).join('')}
      </div>
    ` : '';

    container.innerHTML = `
      ${statusHtml}
      <div class="code-lookup-details-grid">
        <div class="code-lookup-detail-item">
          <div class="code-lookup-detail-label">Código de Barra</div>
          <div class="code-lookup-detail-val mono">${escapeHtml(cleanCode)}</div>
        </div>
        <div class="code-lookup-detail-item">
          <div class="code-lookup-detail-label">Correlativo</div>
          <div class="code-lookup-detail-val mono">${corrStr !== '-' ? `#${escapeHtml(corrStr)}` : '-'}</div>
        </div>
        <div class="code-lookup-detail-item">
          <div class="code-lookup-detail-label">Empacador</div>
          <div class="code-lookup-detail-val">${escapeHtml(empName)}</div>
        </div>
        <div class="code-lookup-detail-item">
          <div class="code-lookup-detail-label">Cód. Empacador / DNI</div>
          <div class="code-lookup-detail-val">${escapeHtml(empCodeDisplay)} · DNI ${escapeHtml(empDniDisplay)}</div>
        </div>
        <div class="code-lookup-detail-item">
          <div class="code-lookup-detail-label">Calidad</div>
          <div class="code-lookup-detail-val">${escapeHtml(qualityStr)}</div>
        </div>
        <div class="code-lookup-detail-item">
          <div class="code-lookup-detail-label">Calibre / Envase</div>
          <div class="code-lookup-detail-val">${escapeHtml(calibreStr)} · ${escapeHtml(envaseStr)}</div>
        </div>
      </div>
      ${historyHtml}
    `;
  }
};

window.CodeLookupManager = CodeLookupManager;

// ==============================================================================
// 4. MOTOR DE BASE DE DATOS SUPABASE & COLA OFFLINE (INDEXEDDB)
// ==============================================================================
class DatabaseEngine {
  constructor() {
    this._pendingCloudScans = new Map();
    this._empLookupPromises = new Map();
    this._missingEmpCache = new Map();
    this._lastEmployeesFingerprint = '';
    this._realtimeChannel = null;
    this._realtimeRetryTimer = null;
    this._needsResyncOnSubscribe = false;
    this._lastTargetDateLocal = getLocalDateString(new Date());
    this.initSupabaseClient();
    this.initIndexedDb();
    this.startSyncWorker();
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('offline', () => {
        this._needsResyncOnSubscribe = true;
      });
      window.addEventListener('online', () => {
        if (!AppState.supabaseConnected) {
          this.testConnection();
        } else {
          this._needsResyncOnSubscribe = false;
          this.loadTodayScans(false);
          this.loadLocalEmployees({ onlyIfChanged: true });
          this.ensureRealtimeConnected();
          if (typeof AsistenciaManager !== 'undefined' && typeof AsistenciaManager.setupRealtime === 'function') {
            AsistenciaManager.setupRealtime(true);
          }
          if (typeof FincaManager !== 'undefined' && typeof FincaManager.setupRealtime === 'function') {
            FincaManager.setupRealtime(true);
          }
        }
      });
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && AppState.supabaseClient) {
          if (!AppState.supabaseConnected) {
            this.testConnection();
          } else {
            this.ensureRealtimeConnected();
          }
        }
      });
    }
  }

  initSupabaseClient() {
    try {
      if (window.supabase && APP_CONFIG.SUPABASE_URL && APP_CONFIG.SUPABASE_KEY) {
        AppState.supabaseClient = window.supabase.createClient(
          APP_CONFIG.SUPABASE_URL,
          APP_CONFIG.SUPABASE_KEY,
          {
            auth: { persistSession: false },
            realtime: { params: { eventsPerSecond: 10 } }
          }
        );
        this.testConnection();
      } else {
        console.warn('Supabase JS SDK no disponible o credenciales no configuradas.');
      }
    } catch (err) {
      console.error('Error inicializando Supabase Client:', err);
      this.updateConnectionStatus(false, 'Error de Configuración');
    }
  }

  async testConnection() {
    if (!AppState.supabaseClient) {
      this.updateConnectionStatus(false, 'Sin Cliente Supabase');
      return false;
    }
    try {
      // Probar consulta rápida a la tabla de empleados
      const { data, error } = await AppState.supabaseClient
        .from('empleados')
        .select('id, codigo_empleado, nombre_completo, tarifa_personalizada, activo')
        .limit(10);

      if (error) {
        // Puede que la tabla aún no esté creada en Supabase
        if (error.code === 'PGRST205' || error.message.includes('not find the table')) {
          this.updateConnectionStatus(false, 'Tablas Pendientes en SQL Editor');
          showToast('Ejecuta el script SQL en Supabase para crear las tablas.', 'warning');
        } else if (error.code === '42501' || (error.message && error.message.includes('permission denied'))) {
          this.updateConnectionStatus(false, 'Permisos SQL Pendientes');
          showToast('⚠️ Permisos de Supabase pendientes: ejecuta solucion_permisos.sql en el SQL Editor.', 'error');
        } else {
          this.updateConnectionStatus(false, 'Error: ' + error.message);
        }
        AppState.supabaseConnected = false;
        return false;
      }

      AppState.supabaseConnected = true;
      this.updateConnectionStatus(true, 'Base de Datos En Línea');
      await this.loadLocalEmployees();
      await this.loadJornaleros();
      await PickingCatalogConfig.loadFromSupabase();
      if (typeof LabelStudio !== 'undefined') {
        await LabelStudio.loadTemplatesFromSupabase();
        if (typeof LabelStudio.loadCorrelativosFromSupabase === 'function') {
          await LabelStudio.loadCorrelativosFromSupabase();
        }
      }
      await PackingOptions.loadFromSupabase();
      if (typeof ProducerModule !== 'undefined') await ProducerModule.loadActiveFromSupabase();
      if (typeof OperativeParamsConfig !== 'undefined') await OperativeParamsConfig.loadFromSupabase();
      if (typeof BoxReturnManager !== 'undefined') await BoxReturnManager.loadFromSupabase();
      if (typeof ObservedScansManager !== 'undefined') await ObservedScansManager.loadFromSupabase();
      if (typeof MultiZoneScannerManager !== 'undefined') {
        await MultiZoneScannerManager.loadFromSupabase();
        const hasLocal = Object.keys(MultiZoneScannerManager.serialConnections || {}).length > 0 ||
          Object.keys(MultiZoneScannerManager.config.serialAssignments || {}).length > 0;
        if (hasLocal) MultiZoneScannerManager.scheduleCloudSync(400);
      }
      await this.loadTodayScans(true);
      if (typeof window !== 'undefined' && window.FincaManager) {
        await window.FincaManager.loadAllFromSupabase();
      }
      if (typeof StockGalponManager !== 'undefined') {
        await StockGalponManager.loadFromSupabase();
      }
      if (typeof ProducerModule !== 'undefined') ProducerModule.renderAll();
      if (typeof StockGalponManager !== 'undefined') StockGalponManager.renderAll();
      this._needsResyncOnSubscribe = false;
      this.setupRealtimeSubscriptions();
      this.startSyncWorker();
      return true;
    } catch (e) {
      this.updateConnectionStatus(false, 'Sin Conexión');
      AppState.supabaseConnected = false;
      return false;
    }
  }

  updateConnectionStatus(isOnline, message) {
    const badge = document.getElementById('connectionBadge');
    const dot = document.getElementById('connectionDot');
    const text = document.getElementById('connectionText');

    if (!badge || !dot || !text) return;

    if (isOnline) {
      dot.className = 'status-dot';
      text.innerText = message || 'Base de Datos En Línea';
      badge.title = 'Conectado en tiempo real con Supabase.';
    } else {
      dot.className = 'status-dot offline';
      text.innerText = message || 'Base de Datos Desconectada';
      badge.title = 'Guardando escaneos localmente. Se sincronizarán al reconectar.';
    }
  }

  // Inicializar almacenamiento offline robusto con IndexedDB
  initIndexedDb() {
    const request = indexedDB.open('VetePickingDB', 1);
    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains('scans_queue')) {
        const store = db.createObjectStore('scans_queue', { keyPath: 'local_id', autoIncrement: true });
        store.createIndex('synced', 'synced', { unique: false });
      }
      if (!db.objectStoreNames.contains('local_employees')) {
        db.createObjectStore('local_employees', { keyPath: 'codigo_empleado' });
      }
    };
    request.onsuccess = (event) => {
      this.db = event.target.result;
      // Preservar cola offline pendiente y actualizar estado del indicador
      try {
        const checkTx = this.db.transaction(['scans_queue'], 'readonly');
        const reqAll = checkTx.objectStore('scans_queue').getAll();
        reqAll.onsuccess = () => {
          const pending = (reqAll.result || []).filter(item => !item.synced);
          this.updateSyncBadge(pending.length === 0);
          if (pending.length > 0 && AppState.supabaseConnected && AppState.supabaseClient && !this._isFlushing) {
            this.flushPendingQueue();
          }
        };
      } catch (e) {}
      this.loadLocalEmployees();
      this.loadJornaleros();
    };
  }

  buildEmployeesFingerprint(list) {
    if (!Array.isArray(list)) return '';
    return list.map(e =>
      `${e?.id || ''}:${e?.codigo_empleado || ''}:${e?.tipo_personal || 'empacador'}:${e?.activo !== false ? 1 : 0}:${e?.nombre || ''}:${e?.apellido || ''}:${e?.nombre_completo || ''}:${e?.domicilio || ''}:${e?.tarifa_personalizada ?? ''}`
    ).join('|');
  }

  buildJornalerosFingerprint(list) {
    if (!Array.isArray(list)) return '';
    return list.map(j =>
      `${j?.id || ''}:${j?.activo !== false ? 1 : 0}:${j?.nombre_completo || ''}:${j?.dni_rut || ''}:${j?.telefono || ''}:${j?.domicilio || ''}`
    ).join('|');
  }

  matchEmployeeInList(list, targetEmpCode, cleanCode = '', isConfigurableFormat = true) {
    if (!Array.isArray(list) || list.length === 0) return null;
    const targetNorm = String(targetEmpCode || '').trim().toUpperCase();
    if (!targetNorm) return null;
    const isTargetPureDigits = /^[0-9]+$/.test(targetNorm);
    const targetDigits = isTargetPureDigits ? targetNorm.padStart(4, '0') : '';

    // 1. Coincidencia exacta primero (evita colisiones tipo J011 vs 0011)
    let matched = list.find(emp => {
      if (!emp) return false;
      const empCodeNorm = String(emp.codigo_empleado || '').trim().toUpperCase();
      return empCodeNorm === targetNorm || empCodeNorm === `BAC-${targetNorm}`;
    });

    // 2. Coincidencia numérica con ceros a la izquierda solo si AMBOS códigos son puramente numéricos
    if (!matched && isTargetPureDigits) {
      matched = list.find(emp => {
        if (!emp) return false;
        const empCodeNorm = String(emp.codigo_empleado || '').trim().toUpperCase();
        if (!/^[0-9]+$/.test(empCodeNorm)) return false;
        return empCodeNorm.padStart(4, '0') === targetDigits;
      });
    }

    // 3. Coincidencia por nombre solo si el código buscado no es numérico puro
    if (!matched && !isTargetPureDigits && targetNorm.length >= 3) {
      matched = list.find(emp =>
        emp && emp.nombre_completo && emp.nombre_completo.toUpperCase().includes(targetNorm)
      );
    }

    if (!matched && !isConfigurableFormat && cleanCode && targetNorm) {
      const upperClean = String(cleanCode).toUpperCase();
      matched = list.find(emp => {
        if (!emp || !emp.codigo_empleado) return false;
        const empCodeNorm = String(emp.codigo_empleado).trim().toUpperCase();
        if (isTargetPureDigits && !/^[0-9]+$/.test(empCodeNorm)) return false;
        return upperClean.startsWith(empCodeNorm) || empCodeNorm.startsWith(targetNorm);
      }) || null;
    }
    return matched || null;
  }

  async loadLocalEmployees(options = {}) {
    // Intentar primero desde Supabase
    if (AppState.supabaseClient && (AppState.supabaseConnected || options.forceCloud)) {
      try {
        const { data, error } = await AppState.supabaseClient
          .from('empleados')
          .select('*')
          .order('nombre_completo', { ascending: true });

        if (!error && Array.isArray(data) && data.length > 0) {
          AppState.supabaseConnected = true;
          const nextFp = this.buildEmployeesFingerprint(data);
          AppState.employees = data;
          this.saveEmployeesToLocalStorage(data);

          if (this._missingEmpCache && this._missingEmpCache.size > 0) {
            data.forEach(emp => {
              const norm = normalizeEmployeeCode(emp.codigo_empleado);
              if (norm) this._missingEmpCache.delete(norm);
            });
          }

          if (options.onlyIfChanged && nextFp === this._lastEmployeesFingerprint) {
            return false;
          }
          this._lastEmployeesFingerprint = nextFp;

          renderEmployeesTable();
          populateEmployeeSelects();
          renderEmployeeAccumulatedList();
          if (typeof DescarteManager !== 'undefined') DescarteManager.populateEmployees();
          if (typeof DashboardManager !== 'undefined') DashboardManager.populateEmployeeFilter();
          if (typeof LabelStudio !== 'undefined' && LabelStudio.initialized) {
            LabelStudio.refreshVariantSelectors();
            LabelStudio.generateBatch();
          }
          return true;
        }
      } catch (e) {
        if (!options.onlyIfChanged) {
          console.warn('Error cargando empleados desde Supabase, usando respaldo local:', e);
        }
      }
    }

    if (options.onlyIfChanged) return false;

    // Respaldo desde LocalStorage / Fallback
    const cached = localStorage.getItem('vete_cached_employees');
    if (cached) {
      try {
        AppState.employees = JSON.parse(cached);
      } catch (e) {
        AppState.employees = INITIAL_FALLBACK_EMPLOYEES;
      }
    } else {
      AppState.employees = INITIAL_FALLBACK_EMPLOYEES;
      this.saveEmployeesToLocalStorage(INITIAL_FALLBACK_EMPLOYEES);
    }
    this._lastEmployeesFingerprint = this.buildEmployeesFingerprint(AppState.employees);
    renderEmployeesTable();
    populateEmployeeSelects();
    renderEmployeeAccumulatedList();
    if (typeof DescarteManager !== 'undefined') DescarteManager.populateEmployees();
    if (typeof DashboardManager !== 'undefined') DashboardManager.populateEmployeeFilter();
    if (typeof LabelStudio !== 'undefined' && LabelStudio.initialized) {
      LabelStudio.refreshVariantSelectors();
      LabelStudio.generateBatch();
    }
    return false;
  }

  async findOrFetchEmployeeByCode(rawEmpCode, cleanCode = '', isConfigurableFormat = true) {
    const syncHit = this.matchEmployeeInList(AppState.employees, rawEmpCode, cleanCode, isConfigurableFormat);
    if (syncHit) return syncHit;

    if (!AppState.supabaseClient || (!AppState.supabaseConnected && typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return null;
    }

    const normKey = normalizeEmployeeCode(rawEmpCode);
    if (!normKey) return null;

    const lastMissTs = this._missingEmpCache.get(normKey);
    if (lastMissTs && (Date.now() - lastMissTs) < 8000) {
      return null;
    }

    if (!this._empLookupPromises.has(normKey)) {
      const lookupPromise = (async () => {
        try {
          await this.loadLocalEmployees({ forceCloud: true, onlyIfChanged: true });
          const refreshedHit = this.matchEmployeeInList(AppState.employees, rawEmpCode, cleanCode, isConfigurableFormat);
          if (refreshedHit) {
            this._missingEmpCache.delete(normKey);
            return refreshedHit;
          }
          this._missingEmpCache.set(normKey, Date.now());
          return null;
        } catch (err) {
          console.warn('Error consultando empacador en Supabase:', err);
          return null;
        } finally {
          this._empLookupPromises.delete(normKey);
        }
      })();
      this._empLookupPromises.set(normKey, lookupPromise);
    }

    return this._empLookupPromises.get(normKey);
  }

  saveEmployeesToLocalStorage(emps) {
    const cleanList = Array.isArray(emps)
      ? emps.filter(e => e && e.id && !String(e.id).startsWith('local_'))
      : [];
    localStorage.setItem('vete_cached_employees', JSON.stringify(cleanList));
  }

  async saveEmployee(employeeData) {
    if (!AppState.supabaseClient) {
      showToast('❌ No hay conexión con Supabase: no se guardó el empacador. Verificá tu red y reintentá.', 'error');
      return false;
    }

    const normalizedCode = normalizeEmployeeCode(employeeData.codigo_empleado);
    employeeData.codigo_empleado = normalizedCode;
    const isExistingCloudId = Boolean(employeeData.id && !String(employeeData.id).startsWith('local_'));

    try {
      const tipoPersonal = (String(employeeData?.tipo_personal || 'empacador').trim().toLowerCase() === 'jornalizado') ? 'jornalizado' : 'empacador';
      const domicilioVal = (employeeData.domicilio || '').trim() || null;
      const cleanFirst = String(employeeData.nombre || '').trim();
      const cleanLast = String(employeeData.apellido || '').trim();
      const computedFull = [cleanFirst, cleanLast].filter(Boolean).join(' ') || String(employeeData.nombre_completo || '').trim();
      employeeData.nombre = cleanFirst || computedFull;
      employeeData.apellido = cleanLast;
      employeeData.nombre_completo = computedFull;

      if (isExistingCloudId) {
        const { error } = await AppState.supabaseClient
          .from('empleados')
          .update({
            codigo_empleado: normalizedCode,
            nombre: employeeData.nombre,
            apellido: cleanLast || null,
            nombre_completo: computedFull,
            dni_rut: employeeData.dni_rut,
            telefono: employeeData.telefono,
            domicilio: domicilioVal,
            tipo_personal: tipoPersonal,
            tarifa_personalizada: employeeData.tarifa_personalizada,
            activo: employeeData.activo,
            updated_at: new Date().toISOString()
          })
          .eq('id', employeeData.id);
        if (error) throw error;
      } else {
        const { data, error } = await AppState.supabaseClient
          .from('empleados')
          .insert([{
            codigo_empleado: normalizedCode,
            nombre: employeeData.nombre,
            apellido: cleanLast || null,
            nombre_completo: computedFull,
            dni_rut: employeeData.dni_rut,
            telefono: employeeData.telefono,
            domicilio: domicilioVal,
            tipo_personal: tipoPersonal,
            tarifa_personalizada: employeeData.tarifa_personalizada,
            activo: employeeData.activo
          }])
          .select();
        if (error) throw error;
        if (!data || !data[0] || !data[0].id) {
          throw new Error('Supabase no devolvió el registro creado');
        }
        employeeData.id = data[0].id;
      }
      employeeData.tipo_personal = tipoPersonal;
      employeeData.domicilio = domicilioVal;
      AppState.supabaseConnected = true;
    } catch (err) {
      console.error('Error guardando empleado en Supabase:', err);
      if (err && (err.code === '23505' || String(err.message || '').toLowerCase().includes('duplicate'))) {
        showToast(`El código ${normalizedCode} ya existe en la base de datos.`, 'error');
        return false;
      }
      showToast(`❌ No se guardó en la nube (error Supabase: ${err.message || 'sin conexión'}). Reintentá para no perder el alta.`, 'error');
      return false;
    }

    // Actualizar memoria y caché local únicamente tras confirmación real en Supabase
    this._missingEmpCache.delete(normalizedCode);
    const cleanEmployees = (AppState.employees || []).filter(e => e && !String(e.id || '').startsWith('local_'));
    const existingIndex = cleanEmployees.findIndex(e => String(e.id) === String(employeeData.id) || normalizeEmployeeCode(e.codigo_empleado) === normalizedCode);
    if (existingIndex >= 0) {
      cleanEmployees[existingIndex] = employeeData;
    } else {
      cleanEmployees.push(employeeData);
    }
    AppState.employees = cleanEmployees;
    this._lastEmployeesFingerprint = this.buildEmployeesFingerprint(AppState.employees);

    this.saveEmployeesToLocalStorage(AppState.employees);
    renderEmployeesTable();
    populateEmployeeSelects();
    if (typeof DescarteManager !== 'undefined') DescarteManager.populateEmployees();
    if (typeof DashboardManager !== 'undefined') DashboardManager.populateEmployeeFilter();
    if (typeof LabelStudio !== 'undefined' && LabelStudio.initialized) {
      LabelStudio.refreshVariantSelectors();
      LabelStudio.generateBatch();
    }
    return true;
  }

  async loadJornaleros(options = {}) {
    if (AppState.supabaseClient && (AppState.supabaseConnected || options.forceCloud)) {
      try {
        const { data, error } = await AppState.supabaseClient
          .from('jornaleros')
          .select('*')
          .order('nombre_completo', { ascending: true });

        if (!error && Array.isArray(data)) {
          const nextFp = this.buildJornalerosFingerprint(data);
          AppState.jornaleros = data;
          try { localStorage.setItem('magaretto_cached_jornaleros', JSON.stringify(data)); } catch (_) {}

          if (options.onlyIfChanged && nextFp === this._lastJornalerosFingerprint) {
            return false;
          }
          this._lastJornalerosFingerprint = nextFp;
          renderJornalerosTable();
          if (typeof AsistenciaManager !== 'undefined') AsistenciaManager.renderEmployeeOptions();
          return true;
        }
      } catch (e) {
        if (!options.onlyIfChanged) {
          console.warn('Error cargando jornaleros desde Supabase:', e);
        }
      }
    }

    if (options.onlyIfChanged) return false;
    try {
      const cached = localStorage.getItem('magaretto_cached_jornaleros');
      AppState.jornaleros = cached ? JSON.parse(cached) : [];
    } catch (_) {
      AppState.jornaleros = [];
    }
    this._lastJornalerosFingerprint = this.buildJornalerosFingerprint(AppState.jornaleros);
    renderJornalerosTable();
    if (typeof AsistenciaManager !== 'undefined') AsistenciaManager.renderEmployeeOptions();
    return false;
  }

  async saveJornalero(jorData) {
    if (!AppState.supabaseClient) {
      showToast('❌ No hay conexión con Supabase: no se guardó el jornalero.', 'error');
      return false;
    }
    const payload = {
      nombre_completo: String(jorData.nombre_completo || '').trim(),
      dni_rut: (jorData.dni_rut || '').trim() || null,
      telefono: (jorData.telefono || '').trim() || null,
      domicilio: (jorData.domicilio || '').trim() || null,
      activo: jorData.activo !== false,
      updated_at: new Date().toISOString()
    };

    try {
      if (jorData.id) {
        const { error } = await AppState.supabaseClient
          .from('jornaleros')
          .update(payload)
          .eq('id', jorData.id);
        if (error) throw error;
      } else {
        const { data, error } = await AppState.supabaseClient
          .from('jornaleros')
          .insert([payload])
          .select();
        if (error) throw error;
        if (data && data[0] && data[0].id) jorData.id = data[0].id;
      }
      await this.loadJornaleros({ forceCloud: true });
      return true;
    } catch (err) {
      console.error('Error guardando jornalero en Supabase:', err);
      showToast(`❌ Error guardando jornalero: ${err.message || 'sin conexión'}`, 'error');
      return false;
    }
  }

  // --- GESTIÓN DE USUARIOS DEL SISTEMA (RBAC) ---
  async loadUsers() {
    if (AppState.supabaseConnected && AppState.supabaseClient) {
      try {
        const { data, error } = await AppState.supabaseClient
          .from('usuarios_sistema')
          .select('id, username, nombre_completo, rol, activo, created_at')
          .order('created_at', { ascending: true });

        if (!error && data && data.length > 0) {
          AppState.users = data;
          this.saveUsersToLocalStorage(data);
          renderUsersTable();
          return;
        }
      } catch (e) {
        console.warn('Error cargando usuarios desde Supabase, usando respaldo local:', e);
      }
    }

    const cached = localStorage.getItem('vete_cached_users');
    if (cached) {
      try {
        AppState.users = JSON.parse(cached);
      } catch (e) {
        AppState.users = DEFAULT_SYSTEM_USERS;
      }
    } else {
      AppState.users = DEFAULT_SYSTEM_USERS;
      this.saveUsersToLocalStorage(DEFAULT_SYSTEM_USERS);
    }
    renderUsersTable();
  }

  saveUsersToLocalStorage(usersList) {
    localStorage.setItem('vete_cached_users', JSON.stringify(usersList));
  }

  async saveUser(userData) {
    if (AppState.supabaseConnected && AppState.supabaseClient) {
      try {
        if (userData.id && !String(userData.id).startsWith('local_') && !String(userData.id).startsWith('user-')) {
          const updateObj = {
            username: userData.username,
            nombre_completo: userData.nombre_completo,
            rol: userData.rol,
            activo: userData.activo,
            updated_at: new Date().toISOString()
          };
          if (userData.password_hash) {
            updateObj.password_hash = userData.password_hash;
          }
          const { error } = await AppState.supabaseClient
            .from('usuarios_sistema')
            .update(updateObj)
            .eq('id', userData.id);
          if (error) throw error;
        } else {
          const { data, error } = await AppState.supabaseClient
            .from('usuarios_sistema')
            .insert([{
              username: userData.username,
              nombre_completo: userData.nombre_completo,
              password_hash: userData.password_hash,
              rol: userData.rol,
              activo: userData.activo
            }])
            .select();
          if (error) throw error;
          if (data && data[0]) userData.id = data[0].id;
        }
      } catch (e) {
        console.warn('Error guardando usuario en Supabase, guardando localmente:', e);
      }
    }

    const idx = AppState.users.findIndex(u => (userData.id && u.id === userData.id) || u.username.toLowerCase() === userData.username.toLowerCase());
    if (idx >= 0) {
      AppState.users[idx] = { ...AppState.users[idx], ...userData };
    } else {
      AppState.users.push({
        id: userData.id || `local_user_${Date.now()}`,
        ...userData,
        created_at: new Date().toISOString()
      });
    }

    this.saveUsersToLocalStorage(AppState.users);
    renderUsersTable();
    return true;
  }

  async deleteUser(userId) {
    if (AppState.supabaseConnected && AppState.supabaseClient) {
      try {
        await AppState.supabaseClient.from('usuarios_sistema').delete().eq('id', userId);
      } catch (e) {
        console.warn('Error eliminando usuario en Supabase:', e);
      }
    }
    AppState.users = AppState.users.filter(u => u.id !== userId);
    this.saveUsersToLocalStorage(AppState.users);
    renderUsersTable();
  }

  _commitLocalScanRecord(scanRecord) {
    if (!scanRecord) return;
    if (scanRecord.id) {
      this._pendingCloudScans.set(scanRecord.id, { record: scanRecord, createdAt: Date.now() });
    }
    const existsToday = scanRecord.id && AppState.todayScans.some(r => r && r.id === scanRecord.id);
    if (!existsToday) {
      AppState.todayScans.unshift(scanRecord);
    }
    const existsRecent = scanRecord.id && AppState.recentScans.some(r => r && r.id === scanRecord.id);
    if (!existsRecent) {
      AppState.recentScans.unshift(scanRecord);
      if (AppState.recentScans.length > 30) AppState.recentScans.pop();
    }
  }

  // Guardar un nuevo escaneo de caja solo tras confirmación atómica (o cola offline si no hay red)
  async recordScan(scanRecord) {
    if (AppState.supabaseConnected && AppState.supabaseClient) {
      const pushRes = await this.pushScanToSupabase(scanRecord);
      if (pushRes.status === 'duplicate') {
        return { status: 'duplicate', inserted: false, record: null, reason: pushRes.reason };
      }
      if (pushRes.status === 'inserted') {
        const persistedRecord = pushRes.record || scanRecord;
        this._commitLocalScanRecord(persistedRecord);
        return { status: 'inserted', inserted: true, record: persistedRecord };
      }
      // Falla de red/transitoria: guardar en memoria y encolar en IndexedDB para sincronizar luego
      this._commitLocalScanRecord(scanRecord);
      this.enqueueScanForSync(scanRecord);
      return { status: 'queued_offline', inserted: true, record: scanRecord };
    }

    // Sin conexión a Supabase: encolar localmente
    this._commitLocalScanRecord(scanRecord);
    this.enqueueScanForSync(scanRecord);
    return { status: 'queued_offline', inserted: true, record: scanRecord };
  }

  enqueueScanForSync(scanRecord) {
    if (!this.db) return;
    try {
      const tx = this.db.transaction(['scans_queue'], 'readwrite');
      const store = tx.objectStore('scans_queue');
      store.add({ ...scanRecord, synced: false });
    } catch (e) {
      console.warn('Error encolando en IndexedDB:', e);
    }
  }

  buildSupabasePayload(scanRecord) {
    let rawCal = String(scanRecord.codigo_calidad || '1').trim().toUpperCase();
    let safeCalidad = rawCal || '1';
    if (rawCal === 'DESCARTE' || rawCal === 'DS') safeCalidad = 'DS';
    else if (rawCal.length > 20) safeCalidad = rawCal.substring(0, 20);

    const safeTipoCaja = String(scanRecord.codigo_tipo_caja || '10KG').substring(0, 16);
    let validEmpId = null;
    const targetEmpCode = scanRecord.codigo_empleado_extraido || extractEmpCodeFromRecord(scanRecord);

    const allEmps = (AppState.employees && AppState.employees.length > 0) ? AppState.employees : INITIAL_FALLBACK_EMPLOYEES;
    const emp = allEmps.find(e =>
      (targetEmpCode && e.codigo_empleado === targetEmpCode) ||
      (scanRecord.empleado_id && e.id === scanRecord.empleado_id)
    );

    if (emp && emp.id && !String(emp.id).startsWith('local_') && !String(emp.id).startsWith('waste_')) {
      validEmpId = emp.id;
    }

    const payload = {
      empleado_id: validEmpId,
      codigo_barra_leido: scanRecord.codigo_barra_leido,
      codigo_empleado_extraido: targetEmpCode,
      codigo_calidad: safeCalidad,
      nombre_calidad: scanRecord.nombre_calidad || (safeCalidad === 'DS' ? 'Descarte' : 'Categoría 1'),
      codigo_tipo_caja: safeTipoCaja,
      nombre_tipo_caja: scanRecord.nombre_tipo_caja || (safeCalidad === 'DS' ? 'Descarte' : 'Caja 10 kgs.'),
      numero_correlativo: scanRecord.numero_correlativo ? String(scanRecord.numero_correlativo).substring(0, 10) : null,
      empleado_nombre_snapshot: scanRecord.empleado_nombre_snapshot || (emp ? emp.nombre_completo : 'Empacador ' + targetEmpCode),
      tarifa_aplicada: scanRecord.tarifa_aplicada !== undefined ? scanRecord.tarifa_aplicada : (safeCalidad === 'DS' ? 0.00 : APP_CONFIG.TARIFA_BASE),
      fecha_hora: scanRecord.fecha_hora,
      fecha_dia: scanRecord.fecha_dia,
      turno: scanRecord.turno || 'Mañana',
      linea_empaque: scanRecord.linea_empaque || (safeCalidad === 'DS' ? 'Línea Descarte' : 'Línea 1'),
      origen_dispositivo: scanRecord.origen_dispositivo || (safeCalidad === 'DS' ? 'Registro Manual Descarte' : 'Pistola USB')
    };

    if (scanRecord.calibre) {
      payload.calibre = String(scanRecord.calibre).substring(0, 12);
    }
    const isUUID = (v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
    if (scanRecord.productor_id && isUUID(String(scanRecord.productor_id))) {
      payload.productor_id = String(scanRecord.productor_id);
    }
    if (scanRecord.productor_nombre) {
      payload.productor_nombre = String(scanRecord.productor_nombre).trim().substring(0, 160);
    }
    return payload;
  }

  async insertRecordsWithFallback(payloadList, withSelect = false) {
    let current = payloadList.map(p => ({ ...p }));
    const runInsert = async (rows) => {
      const q = AppState.supabaseClient.from('registros_cajas').insert(rows);
      return withSelect ? await q.select() : await q;
    };

    let res = await runInsert(current);

    // Fallback 1: si la columna calibre aún no fue agregada en Supabase (PGRST204 / 42703)
    if (res.error && (res.error.code === 'PGRST204' || res.error.code === '42703' || (res.error.message && res.error.message.toLowerCase().includes('calibre')))) {
      current = current.map(({ calibre, ...rest }) => rest);
      res = await runInsert(current);
    }

    // Fallback 2: si falla por Foreign Key (el empleado_id no existe en Supabase)
    if (res.error && (res.error.code === '23503' || (res.error.message && res.error.message.includes('foreign key')))) {
      current = current.map(p => ({ ...p, empleado_id: null }));
      res = await runInsert(current);
    }

    // Fallback 3: si la base de datos tuviera restricción de longitud (22001)
    if (res.error && res.error.code === '22001') {
      current = current.map(p => ({
        ...p,
        codigo_calidad: String(p.codigo_calidad || '1').substring(0, 2),
        codigo_tipo_caja: String(p.codigo_tipo_caja || '10KG').substring(0, 8)
      }));
      res = await runInsert(current);
    }

    return res;
  }

  buildAtomicRpcParams(payload) {
    return {
      p_empleado_id: payload.empleado_id || null,
      p_codigo_barra_leido: payload.codigo_barra_leido || '',
      p_codigo_empleado_extraido: payload.codigo_empleado_extraido || null,
      p_codigo_calidad: payload.codigo_calidad || '1',
      p_nombre_calidad: payload.nombre_calidad || 'Categoría 1',
      p_codigo_tipo_caja: payload.codigo_tipo_caja || '10KG',
      p_nombre_tipo_caja: payload.nombre_tipo_caja || 'Caja 10 kgs.',
      p_numero_correlativo: payload.numero_correlativo || null,
      p_empleado_nombre_snapshot: payload.empleado_nombre_snapshot || 'Empacador',
      p_tarifa_aplicada: payload.tarifa_aplicada !== undefined ? payload.tarifa_aplicada : 0,
      p_fecha_hora: payload.fecha_hora || new Date().toISOString(),
      p_fecha_dia: payload.fecha_dia || getLocalDateString(),
      p_turno: payload.turno || 'Mañana',
      p_linea_empaque: payload.linea_empaque || 'Línea 1',
      p_origen_dispositivo: payload.origen_dispositivo || 'Pistola USB',
      p_productor_id: payload.productor_id || null,
      p_productor_nombre: payload.productor_nombre || null
    };
  }

  async pushScanToSupabase(scanRecord) {
    if (!AppState.supabaseConnected || !AppState.supabaseClient) {
      this.updateSyncBadge(false);
      return { status: 'error', inserted: false, record: scanRecord };
    }

    try {
      const payload = this.buildSupabasePayload(scanRecord);
      let rpcFallbackNeeded = typeof AppState.supabaseClient.rpc !== 'function';

      if (!rpcFallbackNeeded) {
        const { data, error } = await AppState.supabaseClient.rpc(
          'registrar_caja_atomica',
          this.buildAtomicRpcParams(payload)
        );

        if (error) {
          const msg = String(error.message || '').toLowerCase();
          if (error.code === 'PGRST202' || error.code === '42883' || msg.includes('registrar_caja_atomica')) {
            rpcFallbackNeeded = true;
          } else if (error.code === '23505') {
            this.updateSyncBadge(true);
            return { status: 'duplicate', inserted: false, record: null, reason: 'unique_violation' };
          } else {
            throw error;
          }
        } else {
          const rpcRes = Array.isArray(data) ? data[0] : data;
          if (rpcRes && typeof rpcRes.inserted === 'boolean') {
            if (!rpcRes.inserted) {
              console.log('ℹ️ Lectura duplicada ignorada atómicamente por PostgreSQL:', scanRecord.codigo_barra_leido);
              this.updateSyncBadge(true);
              return { status: 'duplicate', inserted: false, record: null, reason: rpcRes.reason || 'duplicate_conflict' };
            }
            if (rpcRes.record && typeof rpcRes.record === 'object') {
              Object.assign(scanRecord, rpcRes.record, {
                calibre: scanRecord.calibre || '',
                nombre_calibre: scanRecord.nombre_calibre || '',
                es_prueba: !!scanRecord.es_prueba
              });
            }
            console.log('✅ Escaneo persistido atómicamente en Supabase:', scanRecord.codigo_barra_leido);
            this.updateSyncBadge(true);
            return { status: 'inserted', inserted: true, record: scanRecord };
          }
          rpcFallbackNeeded = true;
        }
      }

      if (rpcFallbackNeeded) {
        const { data, error } = await this.insertRecordsWithFallback([payload], true);
        if (error) {
          if (error.code === '23505') {
            this.updateSyncBadge(true);
            return { status: 'duplicate', inserted: false, record: null, reason: 'unique_violation' };
          }
          console.error('Error insertando escaneo en Supabase:', error);
          throw error;
        }
        if (data && data[0]) {
          Object.assign(scanRecord, data[0], {
            calibre: scanRecord.calibre || '',
            nombre_calibre: scanRecord.nombre_calibre || '',
            es_prueba: !!scanRecord.es_prueba
          });
        }
        console.log('✅ Escaneo persistido en Supabase en tiempo real:', scanRecord.codigo_barra_leido);
        this.updateSyncBadge(true);
        return { status: 'inserted', inserted: true, record: scanRecord };
      }
    } catch (e) {
      console.warn('Error subiendo escaneo a Supabase (reintentará en segundo plano):', e);
      this.updateSyncBadge(false);
      return { status: 'error', inserted: false, record: scanRecord, error: e };
    }
  }

  updateSyncBadge(allSynced) {
    const badge = document.getElementById('syncQueueCounter');
    if (!badge) return;
    if (allSynced) {
      badge.innerHTML = '<i class="fa-solid fa-cloud-arrow-up"></i> Sincronizado';
      badge.style.color = 'var(--status-success)';
    } else {
      badge.innerHTML = '<i class="fa-solid fa-clock-rotate-left"></i> Encolado Localmente';
      badge.style.color = 'var(--status-warning)';
    }
  }

  // Paginación automática para superar el límite por defecto de 1.000 filas de Supabase PostgREST
  async fetchAllSupabaseRows(buildQueryFn, pageSize = 1000) {
    const allRows = [];
    let from = 0;
    while (true) {
      const query = buildQueryFn().range(from, from + pageSize - 1);
      const { data, error } = await query;
      if (error) return { data: null, error };
      if (!data || data.length === 0) break;
      allRows.push(...data);
      if (data.length < pageSize) break;
      from += pageSize;
    }
    return { data: allRows, error: null };
  }

  // Worker ligero de respaldo: verifica salud WebSocket y vacía cola offline SOLO si hay pendientes en IndexedDB
  startSyncWorker() {
    if (this._syncWorkerInterval) clearInterval(this._syncWorkerInterval);
    this._syncWorkerInterval = setInterval(() => {
      if (!AppState.supabaseConnected || !AppState.supabaseClient) return;
      this.ensureRealtimeConnected();
      if (this.db && !this._isFlushing) {
        try {
          const tx = this.db.transaction(['scans_queue'], 'readonly');
          const store = tx.objectStore('scans_queue');
          const countReq = store.count();
          countReq.onsuccess = () => {
            if ((countReq.result || 0) > 0) {
              this.flushPendingQueue();
            }
          };
        } catch (_) {}
      }
    }, 15000);
  }

  async flushPendingQueue() {
    if (!this.db || !AppState.supabaseConnected || !AppState.supabaseClient || this._isFlushing) return;
    this._isFlushing = true;

    try {
      const tx = this.db.transaction(['scans_queue'], 'readonly');
      const store = tx.objectStore('scans_queue');
      const request = store.getAll();

      request.onsuccess = async () => {
        try {
          const pendingItems = (request.result || []).filter(item => !item.synced);
          if (pendingItems.length === 0) {
            this.updateSyncBadge(true);
            return;
          }

          const BATCH_SIZE = 250;
          let allOk = true;
          for (let i = 0; i < pendingItems.length; i += BATCH_SIZE) {
            const chunk = pendingItems.slice(i, i + BATCH_SIZE);
            const payloads = chunk.map(item => this.buildSupabasePayload(item));
            const { error } = await this.insertRecordsWithFallback(payloads, false);
            if (!error) {
              // Eliminar solo el lote ya confirmado en Supabase
              const delTx = this.db.transaction(['scans_queue'], 'readwrite');
              const delStore = delTx.objectStore('scans_queue');
              chunk.forEach(item => {
                if (item.local_id !== undefined) delStore.delete(item.local_id);
              });
              continue;
            }

            if (error.code === '23505') {
              // Al menos una caja del lote ya existe en Supabase: reintentar ítem por ítem de forma atómica
              for (const item of chunk) {
                const res = await this.pushScanToSupabase(item);
                if (res.status === 'inserted' || res.status === 'duplicate') {
                  if (item.local_id !== undefined) {
                    const delTx = this.db.transaction(['scans_queue'], 'readwrite');
                    delTx.objectStore('scans_queue').delete(item.local_id);
                  }
                } else {
                  allOk = false;
                  break;
                }
              }
              if (!allOk) break;
              continue;
            }

            console.warn('Error en batch sync (lote ' + (Math.floor(i / BATCH_SIZE) + 1) + '):', error);
            allOk = false;
            break;
          }

          this.updateSyncBadge(allOk);
        } catch (insertErr) {
          console.warn('Error en batch sync:', insertErr);
          this.updateSyncBadge(false);
        } finally {
          this._isFlushing = false;
        }
      };

      request.onerror = () => {
        this._isFlushing = false;
      };
    } catch (e) {
      console.warn('Sync flush error:', e);
      this._isFlushing = false;
    }
  }

  ensureRealtimeConnected() {
    if (!AppState.supabaseClient || !AppState.supabaseConnected) return;
    const chState = this._realtimeChannel && this._realtimeChannel.state;
    const isHealthy = Boolean(
      this._realtimeSubscribed &&
      this._realtimeChannel &&
      (chState === 'joined' || chState === 'joining')
    );
    if (!isHealthy) {
      this._needsResyncOnSubscribe = true;
      if (this._realtimeChannel && typeof AppState.supabaseClient.removeChannel === 'function') {
        try { AppState.supabaseClient.removeChannel(this._realtimeChannel); } catch (_) {}
      }
      this._realtimeChannel = null;
      this._realtimeSubscribed = false;
      this.setupRealtimeSubscriptions();
    }
    if (typeof AsistenciaManager !== 'undefined' && typeof AsistenciaManager.setupRealtime === 'function') {
      AsistenciaManager.setupRealtime();
    }
    if (typeof FincaManager !== 'undefined' && typeof FincaManager.setupRealtime === 'function') {
      FincaManager.setupRealtime();
    }
  }

  _adjustEmployeeBoxTotals(rec, delta) {
    if (!rec || !delta) return;
    if (!AppState.employeeBoxTotals) AppState.employeeBoxTotals = {};
    const empTotals = AppState.employeeBoxTotals;
    const empCode = rec.codigo_empleado_extraido || (typeof extractEmpCodeFromRecord === 'function' ? extractEmpCodeFromRecord(rec) : '');
    const empName = (rec.empleado_nombre_snapshot || '').toLowerCase().trim();
    if (rec.empleado_id) {
      empTotals[rec.empleado_id] = Math.max(0, (empTotals[rec.empleado_id] || 0) + delta);
    }
    if (empCode) {
      empTotals[empCode] = Math.max(0, (empTotals[empCode] || 0) + delta);
    }
    if (empName) {
      empTotals[empName] = Math.max(0, (empTotals[empName] || 0) + delta);
    }
  }

  _isMatchingScanRecord(existing, target) {
    if (!existing || !target) return false;
    if (existing.id && target.id && String(existing.id) === String(target.id)) return true;
    const exId = String(existing.id || '');
    const isTemp = exId.startsWith('scan_') || exId.startsWith('waste_') || exId.startsWith('local_');
    if (!isTemp) return false;
    if (!existing.codigo_barra_leido || existing.codigo_barra_leido !== target.codigo_barra_leido) return false;
    const exTs = new Date(existing.fecha_hora || 0).getTime();
    const tgTs = new Date(target.fecha_hora || 0).getTime();
    return !isNaN(exTs) && !isNaN(tgTs) && exTs === tgTs;
  }

  _removeHistoricalRecords(predicate) {
    if (!Array.isArray(AppState.historicalScansMeta) || typeof predicate !== 'function') return 0;
    const kept = [];
    let removedCount = 0;
    for (const r of AppState.historicalScansMeta) {
      if (r && predicate(r)) {
        removedCount++;
        AppState.totalHistoricalScans = Math.max(0, (AppState.totalHistoricalScans || 0) - 1);
        this._adjustEmployeeBoxTotals(r, -1);
      } else {
        kept.push(r);
      }
    }
    if (removedCount > 0) {
      AppState.historicalScansMeta = kept;
    }
    return removedCount;
  }

  _sortScansDesc(list) {
    return list.sort((a, b) => new Date(b?.fecha_hora || 0).getTime() - new Date(a?.fecha_hora || 0).getTime());
  }

  scheduleRealtimeBoxUiRefresh() {
    if (this._realtimeUiTimer) clearTimeout(this._realtimeUiTimer);
    this._realtimeUiTimer = setTimeout(() => {
      updateAllDashboardStats();
      renderLiveScansList();
      renderEmployeeAccumulatedList();
      renderEmployeesTable();
      if (AppState.activeTab === 'tab-productores' && typeof ProducerModule !== 'undefined') {
        ProducerModule.renderTable();
      }
      if (typeof StockGalponManager !== 'undefined') {
        if (AppState.activeTab === 'tab-stock-cargas') {
          StockGalponManager.renderAll();
        } else {
          StockGalponManager.updateSidebarBadge();
        }
      }
      if (AppState.activeTab === 'tab-waste' && typeof DescarteManager !== 'undefined' && typeof DescarteManager.renderTable === 'function') {
        DescarteManager.renderTable();
      }
      if (AppState.activeTab === 'tab-box-history' && typeof BoxHistoryManager !== 'undefined' && BoxHistoryManager.currentPage === 1) {
        BoxHistoryManager.loadPage(1, { silent: true });
      }
    }, 150);
  }

  applyRealtimeBoxChange(payload) {
    if (!payload) return;
    const eventType = String(payload.eventType || (payload.new ? 'INSERT' : (payload.old ? 'DELETE' : ''))).toUpperCase();
    const today = new Date();
    const utcDateStr = today.toISOString().split('T')[0];
    const localDateStr = getLocalDateString(today);
    const targetDates = new Set([utcDateStr, localDateStr]);

    if (this._lastTargetDateLocal && this._lastTargetDateLocal !== localDateStr) {
      AppState.todayScans = (AppState.todayScans || []).filter(r => r && (!r.fecha_dia || targetDates.has(String(r.fecha_dia).slice(0, 10))));
    }
    this._lastTargetDateLocal = localDateStr;

    if (!Array.isArray(AppState.todayScans)) AppState.todayScans = [];
    if (!Array.isArray(AppState.recentScans)) AppState.recentScans = [];
    if (!Array.isArray(AppState.historicalScansMeta)) AppState.historicalScansMeta = [];

    let histIndexNeedsRebuild = false;

    if (eventType === 'INSERT') {
      const rec = payload.new;
      if (!rec || !rec.id) return;
      const recId = String(rec.id);
      if (this._pendingCloudScans) this._pendingCloudScans.delete(recId);

      const rowDate = rec.fecha_dia ? String(rec.fecha_dia).slice(0, 10) : '';
      const isToday = !rowDate || targetDates.has(rowDate);

      if (isToday) {
        const idxToday = AppState.todayScans.findIndex(r => this._isMatchingScanRecord(r, rec));
        if (idxToday >= 0) {
          AppState.todayScans[idxToday] = { ...AppState.todayScans[idxToday], ...rec };
        } else {
          const newTs = new Date(rec.fecha_hora || 0).getTime();
          const headTs = AppState.todayScans.length > 0 ? new Date(AppState.todayScans[0]?.fecha_hora || 0).getTime() : 0;
          AppState.todayScans.unshift(rec);
          if (AppState.todayScans.length > 1 && newTs < headTs) {
            this._sortScansDesc(AppState.todayScans);
          }
        }
      }

      const idxRecent = AppState.recentScans.findIndex(r => this._isMatchingScanRecord(r, rec));
      if (idxRecent >= 0) {
        AppState.recentScans[idxRecent] = { ...AppState.recentScans[idxRecent], ...rec };
      } else {
        AppState.recentScans.unshift(rec);
        this._sortScansDesc(AppState.recentScans);
        if (AppState.recentScans.length > 30) {
          AppState.recentScans = AppState.recentScans.slice(0, 30);
        }
      }

      const idxHist = AppState.historicalScansMeta.findIndex(r => this._isMatchingScanRecord(r, rec));
      if (idxHist >= 0) {
        AppState.historicalScansMeta[idxHist] = { ...AppState.historicalScansMeta[idxHist], ...rec };
      } else {
        AppState.historicalScansMeta.unshift(rec);
        AppState.totalHistoricalScans = (AppState.totalHistoricalScans || 0) + 1;
        this._adjustEmployeeBoxTotals(rec, 1);
        if (typeof PickingCatalogConfig !== 'undefined') {
          PickingCatalogConfig.indexCorrelativoRecord(rec);
        }
      }

      if (typeof DescarteManager !== 'undefined' && typeof DescarteManager.applyRealtimeChange === 'function') {
        DescarteManager.applyRealtimeChange('INSERT', rec, null);
      }
    } else if (eventType === 'UPDATE') {
      const rec = payload.new;
      const oldRec = payload.old || {};
      const recId = rec && rec.id ? String(rec.id) : (oldRec.id ? String(oldRec.id) : '');
      if (!recId || !rec) return;

      const rowDate = rec.fecha_dia ? String(rec.fecha_dia).slice(0, 10) : '';
      const isToday = !rowDate || targetDates.has(rowDate);
      const idxToday = AppState.todayScans.findIndex(r => r && String(r.id) === recId);
      if (isToday) {
        if (idxToday >= 0) {
          AppState.todayScans[idxToday] = { ...AppState.todayScans[idxToday], ...rec };
        } else {
          AppState.todayScans.unshift(rec);
          this._sortScansDesc(AppState.todayScans);
        }
      } else if (idxToday >= 0) {
        AppState.todayScans.splice(idxToday, 1);
      }

      const idxRecent = AppState.recentScans.findIndex(r => r && String(r.id) === recId);
      if (idxRecent >= 0) {
        AppState.recentScans[idxRecent] = { ...AppState.recentScans[idxRecent], ...rec };
        this._sortScansDesc(AppState.recentScans);
      }

      const idxHist = AppState.historicalScansMeta.findIndex(r => r && String(r.id) === recId);
      if (idxHist >= 0) {
        const prevHist = AppState.historicalScansMeta[idxHist];
        if (
          prevHist.empleado_id !== rec.empleado_id ||
          prevHist.codigo_empleado_extraido !== rec.codigo_empleado_extraido ||
          prevHist.empleado_nombre_snapshot !== rec.empleado_nombre_snapshot
        ) {
          this._adjustEmployeeBoxTotals(prevHist, -1);
          this._adjustEmployeeBoxTotals(rec, 1);
        }
        AppState.historicalScansMeta[idxHist] = { ...prevHist, ...rec };
        histIndexNeedsRebuild = true;
      }

      if (typeof DescarteManager !== 'undefined' && typeof DescarteManager.applyRealtimeChange === 'function') {
        DescarteManager.applyRealtimeChange('UPDATE', rec, oldRec);
      }
    } else if (eventType === 'DELETE') {
      const oldRec = payload.old || {};
      const recId = oldRec.id ? String(oldRec.id) : '';
      if (!recId) return;

      const prevToday = AppState.todayScans.find(r => r && String(r.id) === recId);
      const prevRecent = AppState.recentScans.find(r => r && String(r.id) === recId);
      const idxHist = AppState.historicalScansMeta.findIndex(r => r && String(r.id) === recId);
      const prevHist = idxHist >= 0 ? AppState.historicalScansMeta[idxHist] : null;
      const sampleRec = prevHist || prevToday || prevRecent || oldRec;

      AppState.todayScans = AppState.todayScans.filter(r => r && String(r.id) !== recId);
      AppState.recentScans = AppState.recentScans.filter(r => r && String(r.id) !== recId);

      if (idxHist >= 0) {
        AppState.historicalScansMeta.splice(idxHist, 1);
        AppState.totalHistoricalScans = Math.max(0, (AppState.totalHistoricalScans || 0) - 1);
        this._adjustEmployeeBoxTotals(prevHist, -1);
        histIndexNeedsRebuild = true;
      }

      if (typeof PickingCatalogConfig !== 'undefined' && sampleRec) {
        const det = PickingCatalogConfig.extractRecordDetails(sampleRec);
        PickingCatalogConfig.clearCorrelativoGuard(det.empCode, det.correlativo);
      }

      if (typeof DescarteManager !== 'undefined' && typeof DescarteManager.applyRealtimeChange === 'function') {
        DescarteManager.applyRealtimeChange('DELETE', null, oldRec);
      }
    }

    if (typeof PickingCatalogConfig !== 'undefined') {
      PickingCatalogConfig.rebuildCorrelativoIndex(histIndexNeedsRebuild ? 'both' : 'dia');
    }

    this.scheduleRealtimeBoxUiRefresh();
    if (AppState.activeTab === 'tab-labels' && typeof LabelStudio !== 'undefined' && LabelStudio.mainTab !== 'designer' && typeof LabelStudio.scheduleAuditRefresh === 'function') {
      LabelStudio.scheduleAuditRefresh(2500);
    }
  }

  applyRealtimeEmployeeChange(payload) {
    if (!payload) return;
    const eventType = String(payload.eventType || (payload.new ? 'INSERT' : (payload.old ? 'DELETE' : ''))).toUpperCase();
    if (!Array.isArray(AppState.employees)) AppState.employees = [];

    if (eventType === 'DELETE') {
      const oldId = payload.old && payload.old.id ? String(payload.old.id) : '';
      if (!oldId) {
        this.loadLocalEmployees();
        return;
      }
      AppState.employees = AppState.employees.filter(e => e && String(e.id) !== oldId);
    } else {
      const rec = payload.new;
      if (!rec || !rec.id) {
        this.loadLocalEmployees();
        return;
      }
      const recId = String(rec.id);
      const normCode = normalizeEmployeeCode(rec.codigo_empleado);
      if (normCode && this._missingEmpCache) this._missingEmpCache.delete(normCode);
      const idx = AppState.employees.findIndex(e => e && (
        String(e.id) === recId ||
        (String(e.id || '').startsWith('local_') && normCode && normalizeEmployeeCode(e.codigo_empleado) === normCode)
      ));
      if (idx >= 0) {
        AppState.employees[idx] = { ...AppState.employees[idx], ...rec };
      } else {
        AppState.employees.push(rec);
      }
      AppState.employees.sort((a, b) => String(a?.nombre_completo || '').localeCompare(String(b?.nombre_completo || '')));
    }

    this._lastEmployeesFingerprint = this.buildEmployeesFingerprint(AppState.employees);
    this.saveEmployeesToLocalStorage(AppState.employees);
    renderEmployeesTable();
    populateEmployeeSelects();
    renderEmployeeAccumulatedList();
    if (typeof DescarteManager !== 'undefined') DescarteManager.populateEmployees();
    if (typeof DashboardManager !== 'undefined') DashboardManager.populateEmployeeFilter();
    if (typeof LabelStudio !== 'undefined' && LabelStudio.initialized) {
      LabelStudio.refreshVariantSelectors();
      LabelStudio.generateBatch();
    }
  }

  applyRealtimeJornaleroChange(payload) {
    if (!payload) return;
    const eventType = String(payload.eventType || (payload.new ? 'INSERT' : (payload.old ? 'DELETE' : ''))).toUpperCase();
    if (!Array.isArray(AppState.jornaleros)) AppState.jornaleros = [];

    if (eventType === 'DELETE') {
      const oldId = payload.old && payload.old.id ? String(payload.old.id) : '';
      if (!oldId) {
        this.loadJornaleros({ forceCloud: true });
        return;
      }
      AppState.jornaleros = AppState.jornaleros.filter(j => j && String(j.id) !== oldId);
    } else {
      const rec = payload.new;
      if (!rec || !rec.id) {
        this.loadJornaleros({ forceCloud: true });
        return;
      }
      const recId = String(rec.id);
      const idx = AppState.jornaleros.findIndex(j => j && String(j.id) === recId);
      if (idx >= 0) {
        AppState.jornaleros[idx] = { ...AppState.jornaleros[idx], ...rec };
      } else {
        AppState.jornaleros.push(rec);
      }
      AppState.jornaleros.sort((a, b) => String(a?.nombre_completo || '').localeCompare(String(b?.nombre_completo || '')));
    }

    this._lastJornalerosFingerprint = this.buildJornalerosFingerprint(AppState.jornaleros);
    try { localStorage.setItem('magaretto_cached_jornaleros', JSON.stringify(AppState.jornaleros)); } catch (_) {}
    renderJornalerosTable();
    if (typeof AsistenciaManager !== 'undefined') AsistenciaManager.renderEmployeeOptions();
  }

  applyRealtimeProductorChange(payload) {
    if (!payload || typeof AppState.finca === 'undefined') return;
    const eventType = String(payload.eventType || (payload.new ? 'INSERT' : (payload.old ? 'DELETE' : ''))).toUpperCase();
    if (!Array.isArray(AppState.finca.productores)) AppState.finca.productores = [];

    if (eventType === 'DELETE') {
      const oldId = payload.old && payload.old.id ? String(payload.old.id) : '';
      if (!oldId) {
        if (typeof FincaManager !== 'undefined' && typeof FincaManager.loadProductoresFromSupabase === 'function') {
          FincaManager.loadProductoresFromSupabase();
        }
        return;
      }
      AppState.finca.productores = AppState.finca.productores.filter(p => p && String(p.id) !== oldId);
      if (typeof FincaManager !== 'undefined') {
        FincaManager.saveToLocalStorage();
        FincaManager.populateSelects();
        FincaManager.renderProductoresTable();
      }
      if (typeof ProducerModule !== 'undefined') {
        if (ProducerModule.activeProducer && String(ProducerModule.activeProducer.id) === oldId) {
          ProducerModule.activeProducer = null;
          ProducerModule.saveLocalActiveProducer(null);
        }
        ProducerModule.renderAll();
      }
      return;
    }

    const rec = payload.new;
    if (!rec || !rec.id) {
      if (typeof FincaManager !== 'undefined' && typeof FincaManager.loadProductoresFromSupabase === 'function') {
        FincaManager.loadProductoresFromSupabase();
      }
      return;
    }
    const recId = String(rec.id);
    const idx = AppState.finca.productores.findIndex(p => p && String(p.id) === recId);
    if (idx >= 0) {
      AppState.finca.productores[idx] = { ...AppState.finca.productores[idx], ...rec };
    } else {
      AppState.finca.productores.push(rec);
    }
    AppState.finca.productores.sort((a, b) => String(a?.nombre || '').localeCompare(String(b?.nombre || '')));

    if (typeof FincaManager !== 'undefined') {
      FincaManager.saveToLocalStorage();
      FincaManager.populateSelects();
      FincaManager.renderProductoresTable();
    }
    if (typeof ProducerModule !== 'undefined') {
      ProducerModule.onProducerSaved(rec);
    }
  }

  applyRealtimeUserChange(payload) {
    if (!AppState.currentUser || !isAdminLikeRole(AppState.currentUser.rol)) return;
    if (!payload) return;
    const eventType = String(payload.eventType || (payload.new ? 'INSERT' : (payload.old ? 'DELETE' : ''))).toUpperCase();
    if (!Array.isArray(AppState.users)) AppState.users = [];

    if (eventType === 'DELETE') {
      const oldId = payload.old && payload.old.id ? String(payload.old.id) : '';
      if (!oldId) {
        this.loadUsers();
        return;
      }
      AppState.users = AppState.users.filter(u => u && String(u.id) !== oldId);
    } else {
      const rec = payload.new;
      if (!rec || !rec.id) {
        this.loadUsers();
        return;
      }
      const safeUser = {
        id: rec.id,
        username: rec.username,
        nombre_completo: rec.nombre_completo,
        rol: rec.rol,
        activo: rec.activo,
        created_at: rec.created_at
      };
      const recId = String(rec.id);
      const uname = String(rec.username || '').toLowerCase();
      const idx = AppState.users.findIndex(u => u && (
        String(u.id) === recId ||
        (uname && String(u.username || '').toLowerCase() === uname && (String(u.id || '').startsWith('local_') || String(u.id || '').startsWith('user-')))
      ));
      if (idx >= 0) {
        AppState.users[idx] = { ...AppState.users[idx], ...safeUser };
      } else {
        AppState.users.push(safeUser);
      }
      AppState.users.sort((a, b) => new Date(a?.created_at || 0).getTime() - new Date(b?.created_at || 0).getTime());
    }

    this.saveUsersToLocalStorage(AppState.users);
    renderUsersTable();
  }

  // Supabase Realtime para que todos los dispositivos reflejen cambios instantáneamente
  setupRealtimeSubscriptions() {
    if (!AppState.supabaseClient || this._realtimeSubscribed) return;
    this._realtimeSubscribed = true;

    try {
      const channel = AppState.supabaseClient
        .channel('vete-live-all-devices')
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'registros_cajas' },
          (payload) => {
            this.applyRealtimeBoxChange(payload);
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'configuracion' },
          (payload) => {
            console.log('⚡ Realtime: cambio en configuracion detectado:', payload);
            if (payload.new && payload.new.id === 'envase_jornada') {
              PackingOptions.handleRemoteUpdate(payload.new.nombre_empresa);
            } else if (payload.new && payload.new.id === 'productor_jornada') {
              if (typeof ProducerModule !== 'undefined') ProducerModule.handleRemoteActiveUpdate(payload.new.nombre_empresa);
            } else if (payload.new && payload.new.id === 'picking_catalog') {
              PickingCatalogConfig.handleRemoteUpdate(payload.new.nombre_empresa);
            } else if (payload.new && payload.new.id === 'label_templates_v1') {
              if (typeof LabelStudio !== 'undefined' && typeof LabelStudio.handleRemoteUpdate === 'function') {
                LabelStudio.handleRemoteUpdate(payload.new.nombre_empresa);
              }
            } else if (payload.new && payload.new.id === 'devoluciones_log') {
              if (typeof BoxReturnManager !== 'undefined') BoxReturnManager.handleRemoteUpdate(payload.new.nombre_empresa);
            } else if (typeof MultiZoneScannerManager !== 'undefined' && payload.new && payload.new.id === MultiZoneScannerManager.CLOUD_DOC_ID) {
              MultiZoneScannerManager.handleRemoteUpdate(payload.new.nombre_empresa);
            } else if (typeof OperativeParamsConfig !== 'undefined' && payload.new && payload.new.id === OperativeParamsConfig.CLOUD_DOC_ID) {
              OperativeParamsConfig.handleRemoteUpdate(payload.new.nombre_empresa);
            } else if (typeof StockGalponManager !== 'undefined' && payload.new && payload.new.id === StockGalponManager.CLOUD_DOC_ID) {
              StockGalponManager.handleRemoteUpdate(payload.new.nombre_empresa);
            }
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'etiquetas_correlativos_empleado' },
          (payload) => {
            if (typeof LabelStudio !== 'undefined' && typeof LabelStudio.handleRemoteCorrelativoUpdate === 'function') {
              LabelStudio.handleRemoteCorrelativoUpdate(payload);
            }
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'escaneos_observados' },
          () => {
            if (typeof ObservedScansManager !== 'undefined') {
              ObservedScansManager.loadFromSupabase({ silent: true });
            }
            if (AppState.activeTab === 'tab-labels' && typeof LabelStudio !== 'undefined' && LabelStudio.mainTab !== 'designer' && typeof LabelStudio.scheduleAuditRefresh === 'function') {
              LabelStudio.scheduleAuditRefresh(600);
            }
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'etiquetas_lotes_impresion' },
          () => {
            if (AppState.activeTab === 'tab-labels' && typeof LabelStudio !== 'undefined' && LabelStudio.mainTab !== 'designer' && typeof LabelStudio.scheduleAuditRefresh === 'function') {
              LabelStudio.scheduleAuditRefresh(400);
            }
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'etiquetas_emitidas' },
          () => {
            if (AppState.activeTab === 'tab-labels' && typeof LabelStudio !== 'undefined' && LabelStudio.mainTab !== 'designer' && typeof LabelStudio.scheduleAuditRefresh === 'function') {
              LabelStudio.scheduleAuditRefresh(400);
            }
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'empleados' },
          (payload) => {
            this.applyRealtimeEmployeeChange(payload);
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'jornaleros' },
          (payload) => {
            this.applyRealtimeJornaleroChange(payload);
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'finca_productores' },
          (payload) => {
            this.applyRealtimeProductorChange(payload);
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'usuarios_sistema' },
          (payload) => {
            this.applyRealtimeUserChange(payload);
          }
        )
        .subscribe((status) => {
          console.log('📡 Supabase Realtime Channel Status:', status);
          if (status === 'SUBSCRIBED') {
            if (this._needsResyncOnSubscribe) {
              this._needsResyncOnSubscribe = false;
              this.loadTodayScans(false);
              this.loadLocalEmployees({ onlyIfChanged: true });
              if (typeof PackingOptions !== 'undefined') PackingOptions.loadFromSupabase();
              if (typeof ProducerModule !== 'undefined') ProducerModule.loadActiveFromSupabase();
              if (typeof OperativeParamsConfig !== 'undefined') OperativeParamsConfig.loadFromSupabase();
              if (typeof MultiZoneScannerManager !== 'undefined') MultiZoneScannerManager.loadFromSupabase();
              if (typeof StockGalponManager !== 'undefined') StockGalponManager.loadFromSupabase();
              if (typeof ObservedScansManager !== 'undefined') {
                ObservedScansManager.loadFromSupabase({ silent: true });
              }
            }
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
            this._needsResyncOnSubscribe = true;
            this._realtimeSubscribed = false;
            if (this._realtimeChannel && AppState.supabaseClient && typeof AppState.supabaseClient.removeChannel === 'function') {
              try { AppState.supabaseClient.removeChannel(this._realtimeChannel); } catch (_) {}
            }
            this._realtimeChannel = null;
            if (this._realtimeRetryTimer) clearTimeout(this._realtimeRetryTimer);
            this._realtimeRetryTimer = setTimeout(() => {
              this.setupRealtimeSubscriptions();
            }, 5000);
          }
        });
      this._realtimeChannel = channel;
    } catch (e) {
      this._realtimeSubscribed = false;
      console.warn('Realtime subscription error:', e);
    }
  }

  // Cargar estadísticas de hoy (y opcionalmente históricos) desde Supabase
  async loadTodayScans(includeHistorical = false) {
    if (this._isLoadingToday) return;
    this._isLoadingToday = true;
    const today = new Date();
    const utcDateStr = today.toISOString().split('T')[0];
    const localDateStr = getLocalDateString(today);
    const targetDates = Array.from(new Set([utcDateStr, localDateStr]));
    this._lastTargetDateLocal = localDateStr;
    const todayScanColumns = 'id, empleado_id, codigo_barra_leido, codigo_empleado_extraido, codigo_calidad, nombre_calidad, codigo_tipo_caja, nombre_tipo_caja, numero_correlativo, empleado_nombre_snapshot, tarifa_aplicada, fecha_hora, fecha_dia, turno, linea_empaque, origen_dispositivo, productor_id, productor_nombre, duplicado_historico_previo';

    try {
      if (AppState.supabaseConnected && AppState.supabaseClient) {
        // 1. Escaneos de la jornada de hoy (paginado para >1000 cajas/día)
        const { data: todayData, error: todayErr } = await this.fetchAllSupabaseRows(() =>
          AppState.supabaseClient
            .from('registros_cajas')
            .select(todayScanColumns)
            .in('fecha_dia', targetDates)
            .order('fecha_hora', { ascending: false })
        );

        if (!todayErr && todayData) {
          // Conservar escaneos locales aún en vuelo hacia Supabase para no borrar duplicados ni parpadear contadores
          const mergedToday = [...todayData];
          const existingIds = new Set(mergedToday.map(r => r && r.id).filter(Boolean));
          const nowTs = Date.now();
          if (this._pendingCloudScans && this._pendingCloudScans.size > 0) {
            this._pendingCloudScans.forEach((entry, tempId) => {
              if (!entry || !entry.record || (nowTs - (entry.createdAt || 0) > 60000)) {
                this._pendingCloudScans.delete(tempId);
                return;
              }
              const rec = entry.record;
              if (rec.fecha_dia && !targetDates.includes(rec.fecha_dia)) return;
              const alreadyInCloud = (rec.id && existingIds.has(rec.id)) || mergedToday.some(r =>
                r.codigo_barra_leido === rec.codigo_barra_leido &&
                r.fecha_hora === rec.fecha_hora
              );
              if (!alreadyInCloud) {
                mergedToday.unshift(rec);
              }
            });
          }
          AppState.todayScans = mergedToday;
          if (typeof PickingCatalogConfig !== 'undefined') {
            PickingCatalogConfig.rebuildCorrelativoIndex('dia');
          }
        }

        // 2. Últimos escaneos globales recientes (para mostrar actividad real si hoy aún no se escaneó)
        const { data: recentData, error: recentErr } = await AppState.supabaseClient
          .from('registros_cajas')
          .select(todayScanColumns)
          .order('fecha_hora', { ascending: false })
          .limit(30);

        if (!recentErr && recentData) {
          AppState.recentScans = recentData;
        }

        // 3. Totales acumulados históricos solo al iniciar o cuando se solicite explícitamente
        if (includeHistorical || !this._historicalLoadedOnce) {
          await this.loadHistoricalTotals();
          this._historicalLoadedOnce = true;
        }

        // 4. Actualizar interfaces
        updateAllDashboardStats();
        renderLiveScansList();
        renderEmployeeAccumulatedList();
        renderEmployeesTable();
        if (AppState.activeTab === 'tab-productores' && typeof ProducerModule !== 'undefined') {
          ProducerModule.renderTable();
        }
        if (typeof StockGalponManager !== 'undefined') {
          if (AppState.activeTab === 'tab-stock-cargas') {
            StockGalponManager.renderAll();
          } else {
            StockGalponManager.updateSidebarBadge();
          }
        }

        if (typeof DescarteManager !== 'undefined' && typeof DescarteManager.renderTable === 'function') {
          DescarteManager.renderTable();
        }

        if (AppState.todayScans.length > 0) {
          refreshHeroCardIfVisible(true);
        }
      }
    } catch (e) {
      console.warn('Error cargando escaneos desde Supabase:', e);
    } finally {
      this._isLoadingToday = false;
    }
  }

  async loadHistoricalTotals() {
    if (!AppState.supabaseConnected || !AppState.supabaseClient) return;
    try {
      const { data, error } = await this.fetchAllSupabaseRows(() =>
        AppState.supabaseClient
          .from('registros_cajas')
          .select('id, empleado_id, codigo_empleado_extraido, codigo_barra_leido, empleado_nombre_snapshot, fecha_dia, fecha_hora, numero_correlativo, codigo_calidad, nombre_calidad, nombre_tipo_caja, origen_dispositivo, duplicado_historico_previo, productor_id, productor_nombre, es_prueba')
          .order('fecha_hora', { ascending: false })
      );

      if (!error && data) {
        AppState.historicalScansMeta = data;
        AppState.totalHistoricalScans = data.length;
        const empTotals = {};
        data.forEach(r => {
          const empCode = r.codigo_empleado_extraido || extractEmpCodeFromRecord(r);
          const empName = (r.empleado_nombre_snapshot || '').toLowerCase().trim();
          if (r.empleado_id) {
            empTotals[r.empleado_id] = (empTotals[r.empleado_id] || 0) + 1;
          }
          if (empCode) {
            empTotals[empCode] = (empTotals[empCode] || 0) + 1;
          }
          if (empName) {
            empTotals[empName] = (empTotals[empName] || 0) + 1;
          }
        });
        AppState.employeeBoxTotals = empTotals;
        if (typeof PickingCatalogConfig !== 'undefined') {
          PickingCatalogConfig.rebuildCorrelativoIndex('historico');
        }
      }
    } catch (err) {
      console.warn('Error calculando totales históricos:', err);
    }
  }
}

const DB = new DatabaseEngine();

// ==============================================================================
// GESTOR DE CARTEL MODAL DE ALERTA: CAJA DUPLICADA (PICKING DUPLICADO)
// ==============================================================================
function isGalponQuietDuplicateMode() {
  const u = (typeof AppState !== 'undefined' && AppState.currentUser) ? AppState.currentUser : null;
  if (!u) return false;
  const uname = String(u.username || '').trim().toLowerCase();
  return uname === 'galpon' || u.rol === 'Admin Escáneres';
}

function showDuplicateAlertModal(barcode10d, duplicateRecord, parsed) {
  if (isGalponQuietDuplicateMode()) return;
  const modal = document.getElementById('duplicateAlertModal');
  if (!modal) return;

  const elCorr = document.getElementById('dupAlertCorrelativo');
  const elBar = document.getElementById('dupAlertBarcode');
  const elEmp = document.getElementById('dupAlertEmpName');
  const elTime = document.getElementById('dupAlertTimestamp');
  const elProd = document.getElementById('dupAlertProduct');

  const p = parsed || parseAgroBarcode(barcode10d);
  const recDetails = duplicateRecord ? PickingCatalogConfig.extractRecordDetails(duplicateRecord) : null;
  const corr = p?.correlativo || recDetails?.correlativo || '----';

  if (elBar) elBar.innerText = barcode10d || '----------';
  if (elCorr) elCorr.innerText = `#${corr}`;

  let empName = duplicateRecord?.empleado_nombre_snapshot;
  if (!empName && duplicateRecord?.empleado_id) {
    const foundEmp = AppState.employees.find(e => e.id === duplicateRecord.empleado_id);
    if (foundEmp) empName = foundEmp.nombre_completo;
  }
  if (!empName && duplicateRecord?.codigo_empleado_extraido) {
    const foundEmp = AppState.employees.find(e => e.codigo_empleado === duplicateRecord.codigo_empleado_extraido);
    if (foundEmp) empName = foundEmp.nombre_completo;
  }
  if (!empName && p?.empCode) {
    const foundEmp = AppState.employees.find(e => e.codigo_empleado === p.empCode);
    if (foundEmp) empName = foundEmp.nombre_completo;
  }
  if (elEmp) elEmp.innerText = `${empName || 'Empacador'} (Cód: ${p?.empCode || recDetails?.empCode || '----'})`;

  if (elTime) {
    if (duplicateRecord?.fecha_hora) {
      const d = new Date(duplicateRecord.fecha_hora);
      elTime.innerText = `${d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })} (${d.toLocaleDateString('es-AR')})`;
    } else {
      elTime.innerText = 'Jornada actual';
    }
  }

  if (elProd) {
    const qualTxt = duplicateRecord?.nombre_calidad || p?.calidadNombre || 'Categoría 1';
    const calTxt = recDetails?.calibreLabel || p?.calibreLabel || '';
    const box = duplicateRecord?.nombre_tipo_caja || p?.tipoCajaNombre || PackingOptions.getPrimera();
    elProd.innerText = `${qualTxt}${calTxt ? ' · ' + calTxt : ''} · ${box}`;
  }

  modal._openedAt = Date.now();
  modal.style.display = 'flex';

  const btnAck = document.getElementById('btnDismissDuplicateAlert');
  if (btnAck) {
    setTimeout(() => btnAck.focus(), 60);
  }
}

function dismissDuplicateAlertModal() {
  const modal = document.getElementById('duplicateAlertModal');
  if (modal && modal.style.display !== 'none') {
    modal.style.display = 'none';
    const barcodeInput = document.getElementById('barcodeInput');
    if (barcodeInput) {
      barcodeInput.value = '';
      barcodeInput.focus();
    }
  }
}

// ==============================================================================
// 5. LÓGICA DE PROCESAMIENTO DE ESCANEO DE CÓDIGO DE BARRAS (6 DÍGITOS VETE)
//    Estructura: [4d Personal][2d Calidad: 01 Primera, 02 Segunda, 03 Araña]
//    Sin duplicados bloqueados en la jornada: respeta la Tolerancia Anti-Duplicado (Segundos)
// ==============================================================================
const IN_FLIGHT_PICKING_BOX_IDS = new Set();
if (typeof window !== 'undefined') window.IN_FLIGHT_PICKING_BOX_IDS = IN_FLIGHT_PICKING_BOX_IDS;

async function handleBarcodeScanned(barcode, options = {}) {
  if (!options._fromBurst && typeof MultiZoneScannerManager !== 'undefined') {
    const burstTokens = MultiZoneScannerManager.parseBurst(barcode);
    if (burstTokens.length > 1 || (burstTokens.length === 1 && (burstTokens[0].zoneId || burstTokens[0].unknownPrefix) && !options.zoneId)) {
      return Promise.all(burstTokens.map(tok => handleBarcodeScanned(tok.cleanCode, {
        ...options,
        _fromBurst: true,
        _parsedToken: tok,
        zoneId: options.zoneId || tok.zoneId,
        scannerId: options.scannerId || tok.scannerId
      })));
    }
  }

  const now = Date.now();
  const currentDate = new Date();
  const rawToken = options._parsedToken || null;
  if (rawToken && rawToken.unknownPrefix) {
    AudioPlayer.playErrorBeep();
    triggerHeroFlash('error', barcode, `Prefijo desconocido: ${rawToken.unknownPrefix}`, null, 0, 0, currentDate);
    showToast(`⚠️ Prefijo desconocido "${rawToken.unknownPrefix}". Configurá un prefijo válido (1L1–3R2 o S1–S12).`, 'warning');
    if (typeof ObservedScansManager !== 'undefined') {
      ObservedScansManager.captureRejectedScan({
        codigo_barra_leido: rawToken.cleanCode || String(barcode || '').trim().toUpperCase(),
        codigo_raw: String(barcode || ''),
        motivo_rechazo: 'prefijo_desconocido',
        detalle_motivo: `Prefijo desconocido "${rawToken.unknownPrefix}"`,
        linea_empaque: APP_CONFIG.LINEA_EMPAQUE || 'Zona 1',
        origen_dispositivo: options.origenDispositivo || 'Pistola USB',
        fecha_hora: currentDate.toISOString(),
        fecha_dia: getLocalDateString(currentDate)
      });
    }
    return { status: 'unknown_prefix' };
  }
  const cleanCode = String(rawToken ? rawToken.cleanCode : (barcode || '')).trim().replace(/[^0-9a-zA-Z]/g, '').toUpperCase();
  if (!cleanCode) return { status: 'ignored_empty' };

  // Si el administrativo tiene abierto el modal de Control de Peso / Devolución, derivar ahí el escaneo
  if (!options.isManual && typeof BoxReturnManager !== 'undefined' && BoxReturnManager.isOpen()) {
    BoxReturnManager.lookupBarcode(cleanCode);
    return { status: 'routed_box_return' };
  }

  // NIVEL 1: Bloqueo inmediato y sincrónico en memoria compartido entre todos los escáneres (independiente de fecha)
  // Se bloquea por código de caja completo y también por (empacador, correlativo) antes de cualquier await.
  const todayDia = getLocalDateString(currentDate);
  const parsed = parseVeteBarcode(cleanCode);
  const boxLockKey = cleanCode;
  const corrLockKey = (!APP_CONFIG.MODO_PRUEBA && !options.ignoreDuplicate && parsed.empCode && parsed.correlativo)
    ? `corr__${String(parsed.empCode).replace(/\D/g, '').padStart(4, '0')}__${String(parsed.correlativo).trim().toUpperCase()}`
    : null;
  if (!options.ignoreDuplicate && (IN_FLIGHT_PICKING_BOX_IDS.has(boxLockKey) || (corrLockKey && IN_FLIGHT_PICKING_BOX_IDS.has(corrLockKey)))) {
    return { status: 'ignored_in_flight', boxId: cleanCode };
  }
  IN_FLIGHT_PICKING_BOX_IDS.add(boxLockKey);
  if (corrLockKey) IN_FLIGHT_PICKING_BOX_IDS.add(corrLockKey);

  try {
    // Resolver Zona de Marcado (Zona 1/2/3), Escáner y Clave Anti-Duplicado
    const resolved = (typeof MultiZoneScannerManager !== 'undefined')
      ? MultiZoneScannerManager.resolveZoneForScan(rawToken, cleanCode, now, options)
      : {
          zoneId: 'zona_1',
          zoneName: APP_CONFIG.LINEA_EMPAQUE,
          scannerId: 1,
          deviceLabel: options.origenDispositivo || 'Pistola USB Inalámbrica',
          hadExplicitZone: false,
          autoRouted: false,
          dedupScopeKey: `zona_1__${cleanCode}`
        };

    // Si el modal de alerta previa estaba en pantalla, descartarlo
    dismissDuplicateAlertModal();

    // 1. PARSEAR ESTRUCTURA CONFIGURABLE (ya parseada en `parsed` arriba)

    // 2. FILTRO ANTI-DUPLICADO POR REBOTE DE SENSORES EN MILISEGUNDOS (IGNORAR SILENCIOSAMENTE)
    const configuredTolMs = (typeof APP_CONFIG.TOLERANCIA_DUPLICADO_MS === 'number' && !isNaN(APP_CONFIG.TOLERANCIA_DUPLICADO_MS) && APP_CONFIG.TOLERANCIA_DUPLICADO_MS >= 0)
      ? APP_CONFIG.TOLERANCIA_DUPLICADO_MS
      : 2000;
    const effectiveTolMs = APP_CONFIG.MODO_PRUEBA ? 350 : configuredTolMs;
    const dupInfo = (typeof MultiZoneScannerManager !== 'undefined')
      ? MultiZoneScannerManager.isDuplicate(resolved.dedupScopeKey, now, effectiveTolMs)
      : { blocked: false, elapsedMs: 99999, remainingMs: 0, elapsedSec: '99', remainingSec: '0', toleranceMs: effectiveTolMs };

    if (!options.ignoreDuplicate && dupInfo.blocked) {
      // Nivel 3: Las doble lecturas de sensores se ignoran silenciosamente sin sonidos ni alertas
      return { status: 'duplicate', reason: 'sensor_debounce', boxId: cleanCode };
    }

    // Determinar turno actual para registrar trazabilidad incluso si se rechaza
    const currentHour = currentDate.getHours();
    let turno = 'Mañana';
    if (currentHour >= 14 && currentHour < 22) turno = 'Tarde';
    else if (currentHour >= 22 || currentHour < 6) turno = 'Noche';

    // 2B. VALIDAR CALIDAD Y CALIBRE CONFIGURADOS (salvo en Modo Prueba)
    if (!APP_CONFIG.MODO_PRUEBA && !parsed.isValid) {
      AudioPlayer.playErrorBeep();
      if (parsed.invalidQuality) {
        const msg = `Calidad "${parsed.barcodeQualityCode}" no configurada (${resolved.zoneName})`;
        triggerHeroFlash('error', cleanCode, msg, null, 0, 0, currentDate, parsed, resolved);
        showToast(`❌ Calidad "${parsed.barcodeQualityCode}" no configurada en el catálogo.`, 'error');
        if (typeof ObservedScansManager !== 'undefined') {
          ObservedScansManager.captureRejectedScan({
            codigo_barra_leido: cleanCode,
            codigo_raw: String(barcode || cleanCode),
            motivo_rechazo: 'calidad_invalida',
            detalle_motivo: msg,
            parsed,
            linea_empaque: resolved.zoneName,
            origen_dispositivo: resolved.deviceLabel,
            fecha_hora: currentDate.toISOString(),
            fecha_dia: todayDia,
            turno
          });
        }
        return { status: 'invalid_quality', boxId: cleanCode };
      }
      if (parsed.invalidCalibre) {
        const validCals = PickingCatalogConfig.getActiveCalibres().map(c => c.numeric).join(', ');
        const msg = `Calibre "${parsed.calibreCode}" fuera de catálogo (${resolved.zoneName})`;
        triggerHeroFlash('error', cleanCode, msg, null, 0, 0, currentDate, parsed, resolved);
        showToast(`❌ Calibre "${parsed.calibreCode}" no permitido. Habilitados: ${validCals}.`, 'error');
        if (typeof ObservedScansManager !== 'undefined') {
          ObservedScansManager.captureRejectedScan({
            codigo_barra_leido: cleanCode,
            codigo_raw: String(barcode || cleanCode),
            motivo_rechazo: 'calibre_invalido',
            detalle_motivo: msg,
            parsed,
            linea_empaque: resolved.zoneName,
            origen_dispositivo: resolved.deviceLabel,
            fecha_hora: currentDate.toISOString(),
            fecha_dia: todayDia,
            turno
          });
        }
        return { status: 'invalid_calibre', boxId: cleanCode };
      }
      const expLen = PickingCatalogConfig.getExpectedLength();
      const msg = `Formato de código inválido (${cleanCode.length}d, esperado ${expLen}d)`;
      triggerHeroFlash('error', cleanCode, msg, null, 0, 0, currentDate, parsed, resolved);
      showToast(`❌ Formato inválido (${cleanCode.length} dígitos). Esperado: ${expLen} dígitos o Modo Prueba.`, 'error');
      if (typeof ObservedScansManager !== 'undefined') {
        ObservedScansManager.captureRejectedScan({
          codigo_barra_leido: cleanCode,
          codigo_raw: String(barcode || cleanCode),
          motivo_rechazo: 'formato_invalido',
          detalle_motivo: msg,
          parsed,
          linea_empaque: resolved.zoneName,
          origen_dispositivo: resolved.deviceLabel,
          fecha_hora: currentDate.toISOString(),
          fecha_dia: todayDia,
          turno
        });
      }
      return { status: 'invalid_format', boxId: cleanCode };
    }

    // 3. IDENTIFICAR AL EMPLEADO ASOCIADO (4 dígitos configurables; si falta en caché local, verificar en Supabase)
    let matchedEmployee = (typeof DB !== 'undefined' && typeof DB.findOrFetchEmployeeByCode === 'function')
      ? await DB.findOrFetchEmployeeByCode(parsed.empCode, cleanCode, parsed.isConfigurableFormat)
      : (() => {
          let hit = AppState.employees.find(emp => {
            const empCodeNorm = String(emp.codigo_empleado || '').trim().toUpperCase();
            const targetNorm = String(parsed.empCode || '').trim().toUpperCase();
            const targetDigits = targetNorm.replace(/\D/g, '');
            const empDigits = empCodeNorm.replace(/\D/g, '');
            return empCodeNorm === targetNorm ||
                   empCodeNorm === `BAC-${targetNorm}` ||
                   (empDigits && targetDigits && empDigits.padStart(4, '0') === targetDigits.padStart(4, '0')) ||
                   (emp.nombre_completo && emp.nombre_completo.toUpperCase().includes(targetNorm));
          });
          if (!hit && !parsed.isConfigurableFormat) {
            hit = AppState.employees.find(emp =>
              cleanCode.toUpperCase().startsWith(String(emp.codigo_empleado).toUpperCase()) ||
              String(emp.codigo_empleado).toUpperCase().startsWith(parsed.empCode.toUpperCase())
            );
          }
          return hit || null;
        })();

    // 4. MODO DE PRUEBA: Si no coincide ningún empleado, auto-asignar para aceptar CUALQUIER código
    if (!matchedEmployee && APP_CONFIG.MODO_PRUEBA) {
      if (options.preferredEmpCode) {
        matchedEmployee = (AppState.employees && AppState.employees.find(emp =>
          String(emp.codigo_empleado || '').trim().toUpperCase() === String(options.preferredEmpCode).trim().toUpperCase()
        )) || null;
      }
      if (!matchedEmployee) {
        matchedEmployee = (AppState.employees && AppState.employees.find(emp => emp.activo !== false)) ||
                          (INITIAL_FALLBACK_EMPLOYEES && INITIAL_FALLBACK_EMPLOYEES[0]) || {
                            id: '49280d93-4242-465b-91c3-bca5c911dfa8',
                            codigo_empleado: '0101',
                            nombre_completo: 'Juan Carlos Mendoza (Modo Prueba)',
                            tarifa_personalizada: 1600.00,
                            activo: true
                          };
      }
      parsed.empCode = matchedEmployee.codigo_empleado || options.preferredEmpCode || '0101';
    }

    // 5. CASO: EMPLEADO DESCONOCIDO
    if (!matchedEmployee) {
      AudioPlayer.playErrorBeep();
      const msg = `Empleado "${parsed.empCode}" no registrado (${resolved.zoneName})`;
      triggerHeroFlash('error', cleanCode, msg, null, 0, 0, currentDate, parsed, resolved);
      showToast(`❌ Empleado "${parsed.empCode}" no registrado en ${resolved.zoneName} (Código: ${cleanCode}). Guardado en Observadas.`, 'error');
      if (typeof ObservedScansManager !== 'undefined') {
        ObservedScansManager.captureRejectedScan({
          codigo_barra_leido: cleanCode,
          codigo_raw: String(barcode || cleanCode),
          motivo_rechazo: 'empleado_no_registrado',
          detalle_motivo: msg,
          parsed,
          linea_empaque: resolved.zoneName,
          origen_dispositivo: resolved.deviceLabel,
          fecha_hora: currentDate.toISOString(),
          fecha_dia: todayDia,
          turno
        });
      }
      return { status: 'unknown_employee', boxId: cleanCode };
    }

    // 6. CASO: EMPLEADO INACTIVO
    if (matchedEmployee.activo === false) {
      AudioPlayer.playErrorBeep();
      const msg = `Empleado inactivo: ${matchedEmployee.nombre_completo}`;
      triggerHeroFlash('error', cleanCode, msg, matchedEmployee, 0, 0, currentDate, parsed, resolved);
      showToast(`⚠️ El empleado ${matchedEmployee.nombre_completo} está marcado como INACTIVO. Guardado en Observadas.`, 'warning');
      if (typeof ObservedScansManager !== 'undefined') {
        ObservedScansManager.captureRejectedScan({
          codigo_barra_leido: cleanCode,
          codigo_raw: String(barcode || cleanCode),
          motivo_rechazo: 'empleado_inactivo',
          detalle_motivo: msg,
          parsed,
          linea_empaque: resolved.zoneName,
          origen_dispositivo: resolved.deviceLabel,
          fecha_hora: currentDate.toISOString(),
          fecha_dia: todayDia,
          turno
        });
      }
      return { status: 'inactive_employee', boxId: cleanCode };
    }

    // 6B. CONTROL LOCAL EN MEMORIA DE DUPLICIDAD POR EMPACADOR + CORRELATIVO (SOLO SILENCIOSO EN SENSORES)
    if (!APP_CONFIG.MODO_PRUEBA && !options.ignoreDuplicate && parsed.correlativo) {
      const dupCorrRecord = PickingCatalogConfig.findDuplicateCorrelativo(parsed.empCode, parsed.correlativo);
      if (dupCorrRecord) {
        if (options.isManual && !isGalponQuietDuplicateMode()) {
          AudioPlayer.playDuplicateAlertSound();
          showDuplicateAlertModal(cleanCode, dupCorrRecord, parsed);
          showToast(`🚫 Duplicado bloqueado: ${matchedEmployee.nombre_completo} (${parsed.empCode}) ya registró el correlativo #${parsed.correlativo}.`, 'error');
          triggerHeroFlash('duplicate', cleanCode, `Correlativo #${parsed.correlativo} duplicado para ${matchedEmployee.nombre_completo}`, matchedEmployee, 0, 0, currentDate, parsed, resolved);
        }
        return { status: 'duplicate', reason: 'correlativo_guard', boxId: cleanCode };
      }
    }

    // Calcular tarifa para este empleado
    const appliedRate = (matchedEmployee.tarifa_personalizada && matchedEmployee.tarifa_personalizada > 0)
      ? parseFloat(matchedEmployee.tarifa_personalizada)
      : APP_CONFIG.TARIFA_BASE;

    const activeProd = (typeof ProducerModule !== 'undefined') ? ProducerModule.getActiveProducer() : null;
    const isValidProdUuid = activeProd && typeof activeProd.id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(activeProd.id);

    const newRecord = {
      id: 'scan_' + now + '_' + Math.random().toString(36).substr(2, 5),
      empleado_id: matchedEmployee.id,
      codigo_barra_leido: cleanCode || barcode,
      codigo_empleado_extraido: parsed.empCode,
      codigo_calidad: parsed.qualityCode,
      nombre_calidad: parsed.calidadNombre,
      calibre: parsed.calibreCode || '',
      nombre_calibre: parsed.calibreLabel || '',
      codigo_tipo_caja: parsed.boxTypeCode,
      nombre_tipo_caja: parsed.tipoCajaNombre,
      empleado_nombre_snapshot: matchedEmployee.nombre_completo,
      tarifa_aplicada: appliedRate,
      fecha_hora: currentDate.toISOString(),
      fecha_dia: todayDia,
      turno: turno,
      linea_empaque: resolved.zoneName,
      origen_dispositivo: resolved.deviceLabel,
      numero_correlativo: parsed.correlativo || '',
      productor_id: isValidProdUuid ? activeProd.id : null,
      productor_nombre: activeProd ? (activeProd.nombre || activeProd.razon_social || null) : null,
      es_prueba: !!APP_CONFIG.MODO_PRUEBA
    };

    // NIVEL 2: Inserción atómica en PostgreSQL (ON CONFLICT DO NOTHING, sin SELECT previo).
    // Contadores, estadísticas, sonido y UI se ejecutan ÚNICAMENTE si la inserción es exitosa.
    const saveResult = await DB.recordScan(newRecord);
    if (!saveResult || !saveResult.inserted) {
      // Nivel 3: Si otra línea o sesión registró la caja primero, ignorar silenciosamente sin sonidos ni alertas
      return {
        status: 'duplicate',
        reason: (saveResult && saveResult.reason) || 'atomic_conflict',
        boxId: cleanCode
      };
    }

    const persistedRecord = saveResult.record || newRecord;

    // 7. REGISTRO CONFIRMADO: ACTUALIZAR ESTADÍSTICAS, CONTADORES, SONIDO E INTERFAZ
    AudioPlayer.playSuccessBeep();
    if (typeof MultiZoneScannerManager !== 'undefined') {
      MultiZoneScannerManager.markScanned(resolved, cleanCode, now, { empName: matchedEmployee.nombre_completo });
    } else {
      AppState.lastScannedTimeByCode[resolved.dedupScopeKey] = now;
    }

    if (!Array.isArray(AppState.historicalScansMeta)) AppState.historicalScansMeta = [];
    const existingHistIdx = AppState.historicalScansMeta.findIndex(r => DB._isMatchingScanRecord(r, persistedRecord));
    if (existingHistIdx >= 0) {
      AppState.historicalScansMeta[existingHistIdx] = { ...AppState.historicalScansMeta[existingHistIdx], ...persistedRecord };
    } else {
      AppState.historicalScansMeta.unshift(persistedRecord);
      AppState.totalHistoricalScans = (AppState.totalHistoricalScans || 0) + 1;
      DB._adjustEmployeeBoxTotals(persistedRecord, 1);
    }
    if (typeof PickingCatalogConfig !== 'undefined') {
      PickingCatalogConfig.indexCorrelativoRecord(persistedRecord);
    }

    // Si la caja había sido devuelta por bajo peso, marcar automáticamente su reingreso al volver a pasar
    if (!APP_CONFIG.MODO_PRUEBA && typeof BoxReturnManager !== 'undefined') {
      BoxReturnManager.markReenteredIfPending(parsed.empCode, parsed.correlativo, cleanCode, persistedRecord.fecha_hora);
    }

    // Calcular conteo y acumulado exacto del día de este empleado
    const empTodayScans = getEmployeeScansToday(matchedEmployee);
    const empTotalBoxes = empTodayScans.length;
    const empTotalEarnings = empTodayScans.reduce((sum, s) => sum + (parseFloat(s.tarifa_aplicada) || 0), 0);

    // Actualizar Tarjeta Gigante del Operador con Animación y Zona/Escáner
    const heroActionText = APP_CONFIG.MODO_PRUEBA
      ? `🧪 MODO PRUEBA · ${resolved.zoneName.toUpperCase()}`
      : `CAJA REGISTRADA · ${resolved.zoneName.toUpperCase()}`;
    triggerHeroFlash('success', cleanCode, heroActionText, matchedEmployee, empTotalBoxes, empTotalEarnings, currentDate, parsed, resolved);

    // Actualizar todos los tableros y KPIs
    updateAllDashboardStats();
    renderLiveScansList();

    return {
      status: saveResult.status || 'inserted',
      inserted: true,
      boxId: cleanCode,
      record: persistedRecord
    };
  } finally {
    IN_FLIGHT_PICKING_BOX_IDS.delete(boxLockKey);
    if (corrLockKey) IN_FLIGHT_PICKING_BOX_IDS.delete(corrLockKey);
  }
}

// Inicializar el Driver del Lector de Código de Barras
const BarcodeScanner = new BarcodeScannerDriver(handleBarcodeScanned);

// ==============================================================================
// 5B. CONTROL DEL MODO DE PRUEBA (ACEPTAR CUALQUIER CÓDIGO DE BARRA)
// ==============================================================================
function setTestMode(enable, options = {}) {
  const nextVal = !!enable;
  APP_CONFIG.MODO_PRUEBA = nextVal;
  AppState.testMode = nextVal;
  try {
    localStorage.setItem('magaretto_modo_prueba', nextVal ? 'true' : 'false');
  } catch (_) {}

  updateTestModeUI();

  if (options.syncCloud !== false && !options.fromRemote && typeof OperativeParamsConfig !== 'undefined') {
    OperativeParamsConfig.scheduleCloudSync(120);
  }

  if (!options.silentToast) {
    if (options.fromRemote) {
      showToast(
        nextVal
          ? '🧪 Modo de Prueba ACTIVADO desde otro equipo (Realtime).'
          : 'Modo de Prueba DESACTIVADO desde otro equipo (Realtime).',
        nextVal ? 'warning' : 'info'
      );
    } else if (nextVal) {
      showToast('🧪 Modo de Prueba ACTIVADO en todas las sesiones (Supabase Realtime).', 'success');
    } else {
      showToast('Modo de Prueba DESACTIVADO en todas las sesiones.', 'info');
    }
  }
}

let _lastTestModeToggleTime = 0;
function toggleTestMode(e) {
  if (e) {
    if (e.preventDefault) e.preventDefault();
    if (e.stopPropagation) e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
  }
  const now = Date.now();
  if (now - _lastTestModeToggleTime < 400) {
    // Evitar doble ejecución en el mismo clic
    return;
  }
  _lastTestModeToggleTime = now;
  setTestMode(!APP_CONFIG.MODO_PRUEBA);
}

// Exponer en window para llamadas directas onclick y compatibilidad global
window.setTestMode = setTestMode;
window.toggleTestMode = toggleTestMode;
window.clearTestScans = clearTestScans;
window.deleteSingleScan = deleteSingleScan;
window.updateTestModeUI = updateTestModeUI;

// ==============================================================================
// 5C. PRESETS DE 3 CÓDIGOS DE PRUEBA (ACTIVABLES / DESACTIVABLES COMO REALES)
// ==============================================================================
const TestBarcodePresets = {
  storageKey: 'magaretto_test_presets_v1',
  masterKey: 'magaretto_test_presets_enabled_v1',
  presets: [
    {
      id: 'p1_0000112_z1',
      code: '0000112',
      label: 'Carlos Rodríguez (0121)',
      preferredEmpCode: '0121',
      zoneId: 'zona_1',
      zoneLabel: 'Zona 1',
      scannerId: 1
    },
    {
      id: 'p2_00020100003_z1',
      code: '00020100003',
      label: 'Operario 2010 (#0003)',
      preferredEmpCode: '2010',
      zoneId: 'zona_1',
      zoneLabel: 'Zona 1',
      scannerId: 1
    },
    {
      id: 'p3_0000112_z2',
      code: '0000112',
      label: 'Carlos Rodríguez (0121)',
      preferredEmpCode: '0121',
      zoneId: 'zona_2',
      zoneLabel: 'Zona 2',
      scannerId: 5
    }
  ],
  enabledMap: {
    p1_0000112_z1: true,
    p2_00020100003_z1: true,
    p3_0000112_z2: true
  },
  masterEnabled: true,

  loadState() {
    try {
      const m = localStorage.getItem(this.masterKey);
      if (m === 'false') this.masterEnabled = false;
      else if (m === 'true') this.masterEnabled = true;

      const raw = localStorage.getItem(this.storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          this.presets.forEach(p => {
            if (typeof parsed[p.id] === 'boolean') {
              this.enabledMap[p.id] = parsed[p.id];
            }
          });
        }
      }
    } catch (_) {}
  },

  saveState() {
    try {
      localStorage.setItem(this.masterKey, this.masterEnabled ? 'true' : 'false');
      localStorage.setItem(this.storageKey, JSON.stringify(this.enabledMap));
    } catch (_) {}
  },

  render() {
    const strip = document.getElementById('testPresetStrip');
    const grid = document.getElementById('testPresetsGrid');
    const btnMaster = document.getElementById('btnToggleTestPresets');
    const txtMaster = document.getElementById('testPresetsMasterText');

    if (btnMaster) {
      btnMaster.classList.toggle('is-off', !this.masterEnabled);
      if (txtMaster) txtMaster.textContent = this.masterEnabled ? 'ON' : 'OFF';
    }
    if (strip) {
      strip.style.display = (APP_CONFIG.MODO_PRUEBA && this.masterEnabled) ? 'flex' : 'none';
    }
    if (!grid) return;

    grid.innerHTML = this.presets.map(p => {
      const isActive = this.enabledMap[p.id] !== false;
      return `
        <div class="test-preset-chip${isActive ? '' : ' is-disabled'}">
          <label class="test-preset-toggle-lbl" title="Activar o desactivar este código en el simulador">
            <input type="checkbox" class="ui-checkbox" data-preset-id="${p.id}" ${isActive ? 'checked' : ''} onchange="TestBarcodePresets.toggleSingle('${p.id}', this.checked)">
            <div class="test-preset-meta">
              <span class="test-preset-title">${escapeHtml(p.label)}</span>
              <span class="test-preset-sub">${escapeHtml(p.code)} · ${escapeHtml(p.zoneLabel)}</span>
            </div>
          </label>
          <button type="button" class="btn-fire-preset" ${isActive ? '' : 'disabled'} onclick="fireSingleTestPreset('${p.id}')" title="Simular escaneo real de ${escapeHtml(p.code)} en ${escapeHtml(p.zoneLabel)}">
            <i class="fa-solid fa-play"></i> Probar
          </button>
        </div>
      `;
    }).join('');
  },

  toggleSingle(presetId, enabled) {
    this.enabledMap[presetId] = !!enabled;
    this.saveState();
    this.render();
    if (typeof OperativeParamsConfig !== 'undefined') {
      OperativeParamsConfig.scheduleCloudSync(150);
    }
  },

  toggleMaster() {
    this.masterEnabled = !this.masterEnabled;
    this.saveState();
    this.render();
    if (typeof OperativeParamsConfig !== 'undefined') {
      OperativeParamsConfig.scheduleCloudSync(150);
    }
  },

  firePreset(presetId) {
    const p = this.presets.find(x => x.id === presetId);
    if (!p || this.enabledMap[p.id] === false) return;
    if (!APP_CONFIG.MODO_PRUEBA) setTestMode(true);
    dispatchBarcodeBurst(p.code, {
      zoneId: p.zoneId,
      scannerId: p.scannerId,
      hadExplicitZone: true,
      preferredEmpCode: p.preferredEmpCode,
      origenDispositivo: `Escáner ${p.scannerId} · Prueba (${p.zoneLabel})`
    });
  },

  fireAllActive() {
    const active = this.presets.filter(p => this.enabledMap[p.id] !== false);
    if (active.length === 0) {
      showToast('Activá al menos uno de los 3 códigos para disparar la prueba.', 'warning');
      return;
    }
    if (!APP_CONFIG.MODO_PRUEBA) setTestMode(true);
    active.forEach((p, idx) => {
      setTimeout(() => {
        dispatchBarcodeBurst(p.code, {
          zoneId: p.zoneId,
          scannerId: p.scannerId,
          hadExplicitZone: true,
          preferredEmpCode: p.preferredEmpCode,
          origenDispositivo: `Escáner ${p.scannerId} · Prueba (${p.zoneLabel})`
        });
      }, idx * 80);
    });
    showToast(`⚡ Simulando ${active.length} código(s) de prueba...`, 'success');
  }
};

function toggleTestPresetsPanel(e) {
  if (e && e.preventDefault) e.preventDefault();
  TestBarcodePresets.toggleMaster();
}
function fireSingleTestPreset(presetId) {
  TestBarcodePresets.firePreset(presetId);
}
function fireActiveTestPresets(e) {
  if (e && e.preventDefault) e.preventDefault();
  TestBarcodePresets.fireAllActive();
}

window.TestBarcodePresets = TestBarcodePresets;
window.toggleTestPresetsPanel = toggleTestPresetsPanel;
window.fireSingleTestPreset = fireSingleTestPreset;
window.fireActiveTestPresets = fireActiveTestPresets;

async function deleteSingleScan(scanId) {
  if (!scanId) return;
  const scan = (AppState.todayScans || []).find(s => s.id === scanId) || (AppState.recentScans || []).find(s => s.id === scanId);
  const desc = scan ? `${scan.empleado_nombre_snapshot || 'Caja'} (${scan.codigo_barra_leido})` : 'este escaneo';
  if (!confirm(`¿Eliminar definitivamente ${desc} de la base de datos?`)) return;

  // Actualización optimista de UI
  if (typeof DB !== 'undefined' && typeof DB._removeHistoricalRecords === 'function') {
    DB._removeHistoricalRecords(s => String(s.id) === String(scanId));
  } else {
    AppState.historicalScansMeta = (AppState.historicalScansMeta || []).filter(s => s.id !== scanId);
  }
  AppState.todayScans = (AppState.todayScans || []).filter(s => s.id !== scanId);
  AppState.recentScans = (AppState.recentScans || []).filter(s => s.id !== scanId);
  if (typeof PickingCatalogConfig !== 'undefined') {
    if (scan) {
      const det = PickingCatalogConfig.extractRecordDetails(scan);
      PickingCatalogConfig.clearCorrelativoGuard(det.empCode, det.correlativo);
    }
    PickingCatalogConfig.rebuildCorrelativoIndex('both');
  }
  updateAllDashboardStats();
  renderLiveScansList();

  try {
    if (AppState.supabaseConnected && AppState.supabaseClient) {
      const { error } = await AppState.supabaseClient
        .from('registros_cajas')
        .delete()
        .eq('id', scanId);
      if (error) {
        console.error('Error eliminando escaneo de Supabase:', error);
        showToast(`Error al borrar en Supabase: ${error.message}`, 'error');
        await DB.loadTodayScans();
        return;
      }
    }

    // Limpiar de cola IndexedDB si estaba offline
    if (DB && DB.db) {
      try {
        const tx = DB.db.transaction(['scans_queue'], 'readwrite');
        const store = tx.objectStore('scans_queue');
        const getAllReq = store.getAll();
        getAllReq.onsuccess = () => {
          (getAllReq.result || []).forEach(item => {
            if (item.id === scanId && item.local_id) {
              store.delete(item.local_id);
            }
          });
        };
      } catch (_) {}
    }

    showToast('🗑️ Escaneo eliminado definitivamente de la base de datos.', 'success');
  } catch (err) {
    console.error('Error en deleteSingleScan:', err);
    showToast('Error al eliminar el escaneo: ' + (err.message || err), 'error');
  }
}

function updateTestModeUI() {
  const isTest = !!APP_CONFIG.MODO_PRUEBA;

  // 1. Botón en la barra compacta del escáner
  const btnToggle = document.getElementById('btnToggleTestMode');
  const txtToggle = document.getElementById('testModeStatusText');
  if (btnToggle) {
    btnToggle.classList.toggle('active', isTest);
    if (txtToggle) txtToggle.textContent = isTest ? 'ON' : 'OFF';
  }

  // 2. Botón en el topbar
  const topbarBtn = document.getElementById('btnTopbarTestMode');
  const topbarTxt = document.getElementById('topbarTestModeText');
  if (topbarBtn) {
    topbarBtn.classList.toggle('active', isTest);
    if (topbarTxt) topbarTxt.textContent = isTest ? 'ON' : 'OFF';
  }

  // 3. Banner informativo en la mesa del escáner
  const banner = document.getElementById('testModeBanner');
  if (banner) {
    banner.style.display = isTest ? 'flex' : 'none';
  }

  // 4. Checkbox en configuración
  const chk = document.getElementById('cfgModoPrueba');
  if (chk && chk.checked !== isTest) {
    chk.checked = isTest;
  }

  // 5. Renderizar los 3 códigos precargados activables/desactivables dentro de Modo Prueba
  if (typeof TestBarcodePresets !== 'undefined') {
    TestBarcodePresets.render();
  }
}

async function clearTestScans(e) {
  if (e && e.preventDefault) e.preventDefault();

  const testScansCount = (AppState.todayScans || []).filter(s => s.es_prueba).length;
  const totalScans = (AppState.todayScans || []).length;
  const totalRecent = (AppState.recentScans || []).length;

  if (totalScans === 0 && totalRecent === 0) {
    showToast('No hay escaneos para limpiar en la base de datos.', 'info');
    return;
  }

  let deleteMode = 'tests'; // 'tests' | 'all_today'
  let confirmMsg = '';

  if (testScansCount > 0) {
    confirmMsg = `¿Desea eliminar definitivamente las ${testScansCount} cajas de prueba de la base de datos en Supabase?`;
    deleteMode = 'tests';
  } else if (totalScans > 0) {
    confirmMsg = `No hay cajas marcadas con bandera de prueba.\n\n¿Desea eliminar definitivamente las ${totalScans} cajas de hoy de la base de datos para comenzar una jornada limpia?`;
    deleteMode = 'all_today';
  } else {
    confirmMsg = `No hay cajas escaneadas hoy, pero hay ${totalRecent} movimientos recientes.\n¿Desea limpiar los registros de prueba recientes de la base de datos?`;
    deleteMode = 'tests';
  }

  if (!confirm(confirmMsg)) return;

  const btnClear = document.getElementById('btnClearTestScans');
  if (btnClear) {
    btnClear.disabled = true;
    btnClear.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Limpiando...';
  }

  try {
    const today = new Date();
    const utcDateStr = today.toISOString().split('T')[0];
    const localDateStr = today.toLocaleDateString('en-CA');
    const targetDates = Array.from(new Set([utcDateStr, localDateStr]));

    if (AppState.supabaseConnected && AppState.supabaseClient) {
      if (deleteMode === 'tests') {
        const testIds = (AppState.todayScans || [])
          .concat(AppState.recentScans || [])
          .filter(s => s.es_prueba)
          .map(s => s.id);

        if (testIds.length > 0) {
          const { error } = await AppState.supabaseClient
            .from('registros_cajas')
            .delete()
            .in('id', testIds);
          if (error) console.error('Error borrando tests por ID en Supabase:', error);
        }

        // También borrar cualquier registro con es_prueba = true en la tabla
        await AppState.supabaseClient
          .from('registros_cajas')
          .delete()
          .eq('es_prueba', true);

      } else {
        // Borrar todos los registros de la jornada de hoy
        const { error } = await AppState.supabaseClient
          .from('registros_cajas')
          .delete()
          .in('fecha_dia', targetDates);
        if (error) console.error('Error borrando hoy en Supabase:', error);
      }
    }

    // Limpiar cola IndexedDB
    if (DB && DB.db) {
      try {
        const tx = DB.db.transaction(['scans_queue'], 'readwrite');
        tx.objectStore('scans_queue').clear();
      } catch (e) {}
    }

    // Limpiar cache localStorage si existiera
    try {
      localStorage.removeItem('vete_cached_scans');
    } catch (_) {}

    // Limpiar memoria
    if (deleteMode === 'tests') {
      AppState.todayScans = (AppState.todayScans || []).filter(s => !s.es_prueba);
      AppState.recentScans = (AppState.recentScans || []).filter(s => !s.es_prueba);
    } else {
      AppState.todayScans = [];
      AppState.recentScans = [];
    }

    // Reiniciar anti-duplicados en memoria
    AppState.lastScannedTimeByCode = {};
    if (typeof MultiZoneScannerManager !== 'undefined') {
      MultiZoneScannerManager.lastTimeByScopeKey = {};
      MultiZoneScannerManager.cooldownMetaByZone = {};
      MultiZoneScannerManager.refreshZoneCounts();
    }

    // Limpiar hero card si mostraba scan previo
    const heroContent = document.getElementById('lastScanContent');
    const heroEmpty = document.getElementById('lastScanEmpty');
    if (heroContent && heroEmpty) {
      heroContent.classList.remove('visible');
      heroEmpty.style.display = 'block';
    }

    // Recargar desde Supabase para confirmar sincronización absoluta
    await DB.loadTodayScans();
    showToast('🧹 Escaneos eliminados definitivamente de la base de datos.', 'success');
  } catch (err) {
    console.error('Error en clearTestScans:', err);
    showToast('Ocurrió un error al limpiar los escaneos: ' + (err.message || err), 'error');
  } finally {
    if (btnClear) {
      btnClear.disabled = false;
      btnClear.innerHTML = '<i class="fa-solid fa-trash-can"></i> Limpiar Pruebas';
    }
  }
}

function initTestModeControls() {
  if (typeof TestBarcodePresets !== 'undefined') {
    TestBarcodePresets.loadState();
  }
  const chkCfg = document.getElementById('cfgModoPrueba');
  if (chkCfg) {
    chkCfg.checked = !!APP_CONFIG.MODO_PRUEBA;
    chkCfg.addEventListener('change', (e) => setTestMode(e.target.checked));
  }

  // Atajo de teclado global Alt+T para alternar Modo Prueba rápidamente
  document.addEventListener('keydown', (e) => {
    if (e.altKey && (e.key === 't' || e.key === 'T')) {
      e.preventDefault();
      toggleTestMode(e);
    }
  });

  updateTestModeUI();
}

// ==============================================================================
// 6. RENDERIZADO VISUAL Y TABLEROS DE INFORMACIÓN
// ==============================================================================

// Helper unificado para calcular todas las cajas escaneadas hoy por un empleado
function getEmployeeScansToday(emp) {
  if (!emp) return [];
  const empId = String(emp.id || '');
  const empCode = String(emp.codigo_empleado || '').trim().toUpperCase();
  const empName = String(emp.nombre_completo || '').trim().toLowerCase();

  return AppState.todayScans.filter(s => {
    // 1. Coincidencia por ID
    if (s.empleado_id && String(s.empleado_id) === empId) return true;
    
    // 2. Coincidencia por código de empleado extraído de 4 dígitos (ej: "0121")
    if (s.codigo_empleado_extraido && String(s.codigo_empleado_extraido).trim().toUpperCase() === empCode) return true;

    // 3. Coincidencia por código de empleado extraído del código de barra
    const bcEmp = extractEmpCodeFromRecord(s);
    if (bcEmp && bcEmp.toUpperCase() === empCode) return true;

    // 4. Coincidencia por nombre completo del empacador
    if (s.empleado_nombre_snapshot && String(s.empleado_nombre_snapshot).trim().toLowerCase() === empName) return true;

    return false;
  });
}

// Helper unificado para obtener el total acumulado histórico de cajas por empleado
function getEmployeeHistoricalBoxes(emp) {
  if (!emp) return 0;
  const totals = AppState.employeeBoxTotals || {};
  const empId = String(emp.id || '');
  const empCode = String(emp.codigo_empleado || '').trim();
  const empName = (emp.nombre_completo || '').toLowerCase().trim();

  if (empId && totals[empId] !== undefined) return totals[empId];
  if (empCode && totals[empCode] !== undefined) return totals[empCode];
  if (empName && totals[empName] !== undefined) return totals[empName];
  return 0;
}

// Helper para formatear fecha corta en formato DD/MM/YY (ej: 22/08/26)
function getFormattedDateShort(date = new Date()) {
  const d = new Date(date);
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = String(d.getFullYear()).slice(-2);
  return `${day}/${month}/${year}`;
}

// Animación y Actualización de la Tarjeta Gigante de Última Caja (Con Desglose 8 Dígitos)
function triggerHeroFlash(status, barcode, message, employee = null, empBoxes = 0, empEarnings = 0, dateObj = new Date(), parsed = null, zoneMeta = null) {
  const heroCard = document.getElementById('lastScanHeroCard');
  const emptyState = document.getElementById('lastScanEmpty');
  const contentState = document.getElementById('lastScanContent');
  const statusBadge = document.getElementById('heroStatusBadge');
  const heroTimestamp = document.getElementById('heroTimestamp');
  const heroEmpName = document.getElementById('heroEmployeeName');
  const heroCodeText = document.getElementById('heroCodeText');
  const heroDniText = document.getElementById('heroDniText');
  const heroAccumText = document.getElementById('heroAccumText');
  const heroEmpBoxCount = document.getElementById('heroEmpBoxCount');
  const heroBarcodeRead = document.getElementById('heroBarcodeRead');
  const heroEmpDateShift = document.getElementById('heroEmpDateShift');

  if (!heroCard || !emptyState || !contentState) return;

  // Remover clases previas
  heroCard.classList.remove('success-flash', 'error-flash');
  void heroCard.offsetWidth; // Forzar reflow para reiniciar la animación CSS

  emptyState.style.display = 'none';
  contentState.classList.add('visible');

  const timeStr = dateObj.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  heroTimestamp.innerText = timeStr;
  const zoneBadgeHtml = zoneMeta && (zoneMeta.deviceLabel || zoneMeta.zoneName)
    ? `<span class="ui-badge ui-badge-info"><i class="fa-solid fa-diagram-project"></i> ${escapeHtml(zoneMeta.deviceLabel || zoneMeta.zoneName)}</span>`
    : '';

  if (status === 'success' && employee) {
    const formattedDate = getFormattedDateShort(dateObj);
    const boxWord = empBoxes === 1 ? 'caja' : 'cajas';
    const p = parsed || parseVeteBarcode(barcode);

    heroCard.classList.add('success-flash');
    statusBadge.className = 'scan-status-badge success' + (APP_CONFIG.MODO_PRUEBA ? ' test-mode' : '');
    statusBadge.innerHTML = (APP_CONFIG.MODO_PRUEBA ? '<i class="fa-solid fa-flask"></i> ' : '<i class="fa-solid fa-circle-check"></i> ') + message;
    heroEmpName.innerText = employee.nombre_completo + (APP_CONFIG.MODO_PRUEBA ? ' (Modo Prueba)' : '');
    
    // Desglose completo: Empacador, Calidad, Calibre, Correlativo, Envase y Zona
    heroCodeText.innerHTML = `
      ${APP_CONFIG.MODO_PRUEBA ? '<span class="ui-badge ui-badge-warning" style="background:rgba(245,158,11,0.15); color:#b45309; border:1px solid #f59e0b; font-weight:700;"><i class="fa-solid fa-flask"></i> CÓDIGO DE PRUEBA</span>' : ''}
      <span class="ui-badge ui-badge-neutral"><i class="fa-solid fa-user-tag"></i> Emp: <strong>${escapeHtml(p.empCode)}</strong></span>
      <span class="ui-badge ui-badge-info">
        <i class="fa-solid fa-leaf"></i> ${escapeHtml(p.calidadNombre)} (<strong>${escapeHtml(p.qualityCode)}</strong>)
      </span>
      ${p.calibreCode ? `<span class="ui-badge ui-badge-success"><i class="fa-solid fa-ruler-horizontal"></i> ${escapeHtml(p.calibreLabel || ('Calibre ' + p.calibreCode))}</span>` : ''}
      ${p.correlativo ? `<span class="ui-badge ui-badge-violet"><i class="fa-solid fa-hashtag"></i> Corr: <strong>#${escapeHtml(p.correlativo)}</strong></span>` : ''}
      <span class="ui-badge ui-badge-warning">
        <i class="fa-solid fa-box"></i> ${escapeHtml(p.tipoCajaNombre)}
      </span>
      ${zoneBadgeHtml}
    `;
    
    heroDniText.innerText = employee.dni_rut ? `DNI: ${employee.dni_rut}` : '';
    
    // Frase requerida de alta visibilidad: Juan Carlos Mendoza 10 cajas - 22/08/26
    if (heroAccumText) {
      heroAccumText.innerHTML = `<span style="color:var(--text-primary); font-weight:700; font-size:1rem;">${escapeHtml(employee.nombre_completo)}</span> <span class="ui-badge ui-badge-violet" style="font-family:var(--font-mono); font-weight:700; font-size:0.9rem;">${empBoxes} ${boxWord}</span> <span style="color:var(--text-muted); font-weight:600; font-size:0.85rem;">- ${formattedDate}</span>`;
    }

    if (heroEmpBoxCount) heroEmpBoxCount.innerText = `${empBoxes}`;
    if (heroEmpDateShift) heroEmpDateShift.innerText = `${formattedDate}`;
    if (heroBarcodeRead) {
      heroBarcodeRead.innerHTML = `<span style="font-family:var(--font-mono); font-weight:700; color:var(--accent-primary);">${escapeHtml(barcode)}</span>`;
    }
  } else if (status === 'duplicate') {
    const p = parsed || parseVeteBarcode(barcode);
    heroCard.classList.add('error-flash');
    statusBadge.className = 'scan-status-badge duplicate';
    statusBadge.innerHTML = '<i class="fa-solid fa-clock"></i> ' + message;
    const isCorrDup = Boolean(employee) || /correlativo/i.test(String(message || ''));
    if (isCorrDup) {
      heroEmpName.innerHTML = `<span style="color:var(--status-warning); font-weight:700;">${employee ? escapeHtml(employee.nombre_completo) : 'CAJA DUPLICADA'}</span>`;
      heroCodeText.innerHTML = `
        <span class="ui-badge ui-badge-warning">
          <i class="fa-solid fa-ban"></i> Correlativo #${escapeHtml(p?.correlativo || '----')} ya registrado · No se vuelve a sumar
        </span>
        ${zoneBadgeHtml}
      `;
      heroDniText.innerText = 'Control de duplicidad activo';
      if (heroAccumText) heroAccumText.innerHTML = `<span style="color:var(--status-warning); font-weight:600;">🚫 Esta caja ya fue registrada previamente.</span>`;
    } else {
      heroEmpName.innerHTML = `<span style="color:var(--status-warning); font-weight:700;">TOLERANCIA ANTI-DUPLICADO</span>`;
      const tolMs = (typeof APP_CONFIG.TOLERANCIA_DUPLICADO_MS === 'number' && !isNaN(APP_CONFIG.TOLERANCIA_DUPLICADO_MS) && APP_CONFIG.TOLERANCIA_DUPLICADO_MS >= 0)
        ? APP_CONFIG.TOLERANCIA_DUPLICADO_MS
        : 2000;
      const tolLabel = tolMs === 0 ? '0 ms' : (tolMs < 1000 ? `${tolMs}ms` : `${(tolMs / 1000).toFixed(1)}s`);
      heroCodeText.innerHTML = `
        <span class="ui-badge ui-badge-warning">
          <i class="fa-solid fa-hourglass-half"></i> Espera ${tolLabel} entre lecturas consecutivas en esta zona
        </span>
        ${zoneBadgeHtml}
      `;
      heroDniText.innerText = `Anti-rebote activo (${tolLabel})`;
      if (heroAccumText) heroAccumText.innerHTML = `<span style="color:var(--status-warning); font-weight:600;">⏱️ Escaneo muy rápido. Otras zonas siguen libres para leer el mismo código.</span>`;
    }
    if (heroBarcodeRead) heroBarcodeRead.innerHTML = `<span style="color:var(--status-warning); font-family:var(--font-mono); font-weight:700;">${escapeHtml(barcode)}</span>`;
  } else {
    heroCard.classList.add('error-flash');
    statusBadge.className = 'scan-status-badge error';
    statusBadge.innerHTML = '<i class="fa-solid fa-circle-xmark"></i> ' + message;
    heroEmpName.innerText = 'CÓDIGO NO IDENTIFICADO';
    heroCodeText.innerText = barcode;
    heroDniText.innerText = '';
    if (heroAccumText) heroAccumText.innerText = '-';
    if (heroEmpBoxCount) heroEmpBoxCount.innerText = '-';
    if (heroBarcodeRead) heroBarcodeRead.innerText = barcode;
  }
}

// Actualizar Tarjeta Gigante si ya está visible o al cargar escaneos iniciales
function refreshHeroCardIfVisible(forceShow = false) {
  const contentState = document.getElementById('lastScanContent');
  const emptyState = document.getElementById('lastScanEmpty');
  if (!contentState) return;
  if (!forceShow && !contentState.classList.contains('visible')) return;
  if (!AppState.todayScans || AppState.todayScans.length === 0) return;

  const lastScan = AppState.todayScans[0];
  if (!lastScan) return;

  const targetCode = lastScan.codigo_empleado_extraido || extractEmpCodeFromRecord(lastScan);
  const emp = AppState.employees.find(e => 
    (targetCode && e.codigo_empleado === targetCode) ||
    (lastScan.empleado_id && e.id === lastScan.empleado_id) ||
    (lastScan.empleado_nombre_snapshot && e.nombre_completo === lastScan.empleado_nombre_snapshot)
  );

  const displayEmp = emp || {
    id: lastScan.empleado_id,
    codigo_empleado: targetCode || '0000',
    nombre_completo: lastScan.empleado_nombre_snapshot || `Operario ${targetCode || ''}`
  };

  const empScans = getEmployeeScansToday(displayEmp);
  const empBoxes = empScans.length;
  const empEarnings = empScans.reduce((sum, s) => sum + (parseFloat(s.tarifa_aplicada) || 0), 0);
  const scanDate = new Date(lastScan.fecha_hora || Date.now());
  const parsed = parseVeteBarcode(lastScan.codigo_barra_leido);

  if (forceShow) {
    if (emptyState) emptyState.style.display = 'none';
    contentState.classList.add('visible');
  }

  triggerHeroFlash('success', lastScan.codigo_barra_leido, 'CAJA REGISTRADA CORRECTAMENTE', displayEmp, empBoxes, empEarnings, scanDate, parsed, {
    zoneName: lastScan.linea_empaque || 'Zona 1',
    deviceLabel: lastScan.origen_dispositivo || lastScan.linea_empaque || 'Zona 1'
  });
}

// Renderizar el Acumulado de Cajas por Empleado Hoy (Números Gigantes de Alta Visibilidad, Sin Importes)
function renderEmployeeAccumulatedList() {
  const container = document.getElementById('empAccumulatedList');
  const badge = document.getElementById('liveScanCountBadge');
  if (!container) return;

  const formattedDate = getFormattedDateShort(new Date());
  const totalTodayScans = AppState.todayScans.length;
  const totalHist = AppState.totalHistoricalScans || 0;
  if (badge) {
    badge.innerText = totalTodayScans > 0 
      ? `${totalTodayScans} cajas hoy` 
      : `0 hoy • ${totalHist} en total`;
  }

  // Calcular la suma exacta de cajas por cada empleado el día de hoy y su total histórico
  const empStats = AppState.employees.map(emp => {
    const scans = getEmployeeScansToday(emp);
    const histTotal = getEmployeeHistoricalBoxes(emp);
    return {
      ...emp,
      boxes: scans.length,
      historicalBoxes: histTotal
    };
  });

  // Ordenar: primero los que tienen más cajas acumuladas hoy; si están en 0 hoy, ordenar por histórico
  empStats.sort((a, b) => (b.boxes - a.boxes) || (b.historicalBoxes - a.historicalBoxes) || a.nombre_completo.localeCompare(b.nombre_completo));

  if (empStats.length === 0) {
    container.innerHTML = `
      <div style="text-align:center; padding:3rem 1rem; color:var(--text-muted);">
        <i class="fa-solid fa-users" style="font-size:2rem; margin-bottom:0.5rem; display:block;"></i>
        No hay empleados registrados.
      </div>`;
    return;
  }

  const maxBoxes = empStats[0]?.boxes || 0;

  container.innerHTML = empStats.map((emp, index) => {
    const isLeader = emp.boxes > 0 && emp.boxes === maxBoxes;
    const hasBoxes = emp.boxes > 0;
    const hasHistorical = emp.historicalBoxes > 0;
    const initials = (emp.nombre_completo || 'E')
      .split(' ')
      .map(n => n[0])
      .slice(0, 2)
      .join('')
      .toUpperCase();

    const boxWord = emp.boxes === 1 ? 'caja' : 'cajas';

    return `
      <div class="emp-accum-item ${hasBoxes ? 'has-boxes' : ''} ${isLeader ? 'leader' : ''}">
        <div class="emp-accum-left">
          <div class="emp-accum-avatar ${isLeader ? 'leader-avatar' : ''}">${initials}</div>
          <div style="min-width:0;">
            <div class="emp-accum-name-line">
              <span>${escapeHtml(emp.nombre_completo)}</span>
              ${isLeader ? '<span style="font-size:0.9rem;" title="Líder del turno">🥇</span>' : ''}
            </div>
            <div class="emp-accum-meta-sub">
              <span style="font-family:var(--font-mono); font-weight:600; color:var(--accent-primary);"><i class="fa-solid fa-barcode"></i> ${escapeHtml(emp.codigo_empleado)}</span>
              <span>• ${emp.boxes} hoy</span>
              ${hasHistorical ? `<span style="color:var(--status-success); font-weight:600;">• ${emp.historicalBoxes} en total</span>` : ''}
              ${emp.dni_rut ? `<span>• DNI: ${escapeHtml(emp.dni_rut)}</span>` : ''}
            </div>
          </div>
        </div>
        <div class="emp-accum-big-count ${hasBoxes ? 'active-count' : (hasHistorical ? 'active-count' : 'zero-badge')} ${isLeader ? 'leader-badge' : ''}" title="${escapeHtml(emp.nombre_completo)}: ${emp.boxes} cajas hoy • ${emp.historicalBoxes} histórico">
          <span class="count-num">${hasBoxes ? emp.boxes : emp.historicalBoxes}</span>
          <span class="count-unit">${hasBoxes ? boxWord : 'total'}</span>
        </div>
      </div>
    `;
  }).join('');
}

// Formatear badge del escáner/dispositivo origen para el Historial en Vivo
function formatLiveScannerOrigin(scan) {
  const rawOrigin = String(scan?.origen_dispositivo || '').trim();
  const rawZone = String(scan?.linea_empaque || '').trim();
  const codeMatch = rawOrigin.match(/\b([1-3][LR][12])\b/i);
  const escNumMatch = rawOrigin.match(/esc[áa]ner\s+(\d+)/i);
  const scannerCode = codeMatch ? codeMatch[1].toUpperCase() : '';
  const def = (scannerCode && typeof MultiZoneScannerManager !== 'undefined')
    ? MultiZoneScannerManager.getScannerDef(scannerCode)
    : null;
  const scannerNum = def ? def.id : (escNumMatch ? parseInt(escNumMatch[1], 10) : 0);

  let zoneClass = 'zone-1';
  const zoneText = `${rawOrigin} ${rawZone}`.toLowerCase();
  if ((scannerNum >= 5 && scannerNum <= 8) || zoneText.includes('zona 2') || zoneText.includes('línea 2')) {
    zoneClass = 'zone-2';
  } else if ((scannerNum >= 9 && scannerNum <= 12) || zoneText.includes('zona 3') || zoneText.includes('línea 3')) {
    zoneClass = 'zone-3';
  }

  let icon = 'fa-barcode';
  let label = rawOrigin || rawZone || 'Pistola USB';

  if (scannerCode) {
    const isCom = /\bcom\b/i.test(rawOrigin);
    const isTest = /prueba/i.test(rawOrigin);
    icon = isCom ? 'fa-plug' : (isTest ? 'fa-flask' : 'fa-barcode');
    if (isCom) {
      label = `Escáner ${scannerCode} (COM)`;
    } else if (isTest) {
      label = `Escáner ${scannerCode} (Prueba)`;
    } else {
      label = `Escáner ${scannerCode}`;
    }
  } else if (scannerNum > 0) {
    const isCom = /\bcom\b/i.test(rawOrigin);
    const isTest = /prueba/i.test(rawOrigin);
    icon = isCom ? 'fa-plug' : (isTest ? 'fa-flask' : 'fa-barcode');
    if (isCom) {
      label = `Escáner ${scannerNum} (COM)`;
    } else if (isTest) {
      label = `Escáner ${scannerNum} (Prueba)`;
    } else {
      label = `Escáner ${scannerNum}`;
    }
  } else if (/prueba/i.test(rawOrigin)) {
    icon = 'fa-flask';
    label = rawOrigin;
  } else if (/c[áa]mara/i.test(rawOrigin)) {
    icon = 'fa-camera';
    label = 'Cámara';
  } else if (/manual/i.test(rawOrigin)) {
    icon = 'fa-hand';
    label = 'Manual';
  } else if (!rawOrigin) {
    label = 'Pistola USB';
  }

  return {
    label,
    icon,
    zoneClass,
    title: rawOrigin ? `Origen: ${rawOrigin}` : 'Origen: Pistola USB'
  };
}

// Renderizar la lista de últimas cajas escaneadas (Stream en vivo)
function renderLiveScansList() {
  const container = document.getElementById('liveScansList');
  const badge = document.getElementById('liveScanCountBadge');
  if (!container) return;

  const totalToday = AppState.todayScans.length;
  const totalHist = AppState.totalHistoricalScans || 0;
  if (badge) {
    badge.innerText = totalToday > 0 ? `${totalToday} cajas hoy` : `0 hoy • ${totalHist} en total`;
  }

  // Si hoy no hay escaneos, mostrar los últimos movimientos guardados en la nube
  const displayScans = (AppState.todayScans.length > 0) ? AppState.todayScans : AppState.recentScans;

  if (displayScans.length === 0) {
    container.innerHTML = `
      <div style="text-align:center; padding:3rem 1rem; color:var(--text-muted);">
        <i class="fa-solid fa-list-check" style="font-size:2rem; margin-bottom:0.5rem; display:block;"></i>
        No hay escaneos registrados aún en la base de datos.
      </div>`;
    return;
  }

  const isShowingHistoricalNotice = (AppState.todayScans.length === 0 && AppState.recentScans.length > 0);
  const noticeHtml = isShowingHistoricalNotice ? `
    <div class="ui-notice-banner" style="margin:0.6rem; padding:0.6rem 0.85rem;">
      <div class="ui-notice-banner-text" style="font-size:0.78rem;">
        <i class="fa-solid fa-clock-rotate-left"></i>
        <span>Sin escaneos hoy. Mostrando últimos movimientos guardados en Supabase:</span>
      </div>
    </div>
  ` : '';

  container.innerHTML = noticeHtml + displayScans.map((scan, idx) => {
    const scanDate = new Date(scan.fecha_hora || Date.now());
    const time = scanDate.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
    const dateStr = getFormattedDateShort(scanDate);
    const displayTimestamp = isShowingHistoricalNotice ? `${dateStr} ${time}` : time;

    const initials = (scan.empleado_nombre_snapshot || 'E')
      .split(' ')
      .map(n => n[0])
      .slice(0, 2)
      .join('')
      .toUpperCase();

    const details = PickingCatalogConfig.extractRecordDetails(scan);
    const calBadgeColor = details.quality?.color || 'var(--status-info)';
    const calShort = escapeHtml(details.qualityShort || details.qualityName);
    const calibreTxt = details.calibreLabel ? ` · ${escapeHtml(details.calibreLabel)}` : '';
    const corrTxt = details.correlativo ? ` · #${escapeHtml(details.correlativo)}` : '';
    const boxLabel = escapeHtml(details.boxName || 'Caja');
    const scannerInfo = formatLiveScannerOrigin(scan);

    return `
      <div class="scan-log-item">
        <div class="log-emp-info">
          <div class="emp-avatar-circle">${initials}</div>
          <div>
            <div class="log-emp-name">${escapeHtml(scan.empleado_nombre_snapshot)}</div>
            <div class="log-emp-code">
              <i class="fa-solid fa-barcode"></i> ${escapeHtml(scan.codigo_barra_leido)}
              <span class="live-scanner-chip ${scannerInfo.zoneClass}" title="${escapeHtml(scannerInfo.title)}">
                <i class="fa-solid ${scannerInfo.icon}"></i> ${escapeHtml(scannerInfo.label)}
              </span>
              <span style="color:var(--text-muted); font-size:0.7rem;">(${escapeHtml(scan.linea_empaque || 'Zona 1')} • ${scan.turno}${corrTxt})</span>
            </div>
          </div>
        </div>
        <div class="log-meta-info" style="display:flex; align-items:center; gap:8px;">
          <div>
            <div class="log-price-badge" style="color:${calBadgeColor}; font-weight:600; font-size:0.75rem;"><i class="fa-solid fa-box"></i> ${calShort}${calibreTxt} · ${boxLabel}</div>
            <div class="log-time" style="font-size:0.75rem;">${displayTimestamp}</div>
          </div>
          <button type="button" class="btn-delete-scan-row" title="Eliminar este escaneo" onclick="event.stopPropagation(); deleteSingleScan('${scan.id}')">
            <i class="fa-solid fa-trash-can"></i>
          </button>
        </div>
      </div>
    `;
  }).join('');
}

// Actualizar todos los KPIs superiores y métricas de producción
function updateAllDashboardStats() {
  const totalBoxes = AppState.todayScans.length;
  const totalNomina = AppState.todayScans.reduce((acc, s) => acc + (parseFloat(s.tarifa_aplicada) || 0), 0);

  // Conteo de empacadores únicos con al menos 1 caja hoy
  const uniqueEmps = new Set();
  const empCounts = {};
  let leaderName = '-';
  let leaderBoxes = 0;

  AppState.employees.forEach(emp => {
    const count = getEmployeeScansToday(emp).length;
    if (count > 0) {
      uniqueEmps.add(emp.nombre_completo);
      empCounts[emp.nombre_completo] = count;
      if (count > leaderBoxes) {
        leaderBoxes = count;
        leaderName = emp.nombre_completo;
      }
    }
  });

  const activeCount = uniqueEmps.size;

  // Calcular ritmo de cajas por hora
  let ritmoHora = 0;
  if (AppState.todayScans.length > 1) {
    const timestamps = AppState.todayScans.map(s => new Date(s.fecha_hora).getTime());
    const minTime = Math.min(...timestamps);
    const maxTime = Math.max(...timestamps);
    const diffHours = (maxTime - minTime) / (1000 * 60 * 60);
    ritmoHora = diffHours > 0.05 ? Math.round(totalBoxes / diffHours) : totalBoxes * 10;
  } else if (totalBoxes === 1) {
    ritmoHora = 15;
  }

  // Actualizar elementos en DOM
  setElementText('kpiTotalCajas', totalBoxes.toLocaleString('es-AR'));
  setElementText('kpiTotalHistorico', `(Histórico: ${(AppState.totalHistoricalScans || 0).toLocaleString('es-AR')})`);
  setElementText('kpiEmpacadoresActivos', activeCount);
  setElementText('kpiRitmoHora', `${ritmoHora} <small>c/h</small>`);
  setElementText('kpiLiderNombre', leaderBoxes > 0 ? `${escapeHtml(leaderName)} <small style="font-size:0.78rem; color:var(--accent-primary); font-weight:700;">(${leaderBoxes})</small>` : '-');

  const navBadge = document.getElementById('navScannerBadge');
  if (navBadge) {
    navBadge.textContent = totalBoxes.toLocaleString('es-AR');
  }

  // Actualizar listas de la pantalla principal
  renderEmployeeAccumulatedList();
  renderLiveScansList();

  // Actualizar contadores en vivo de las 3 Zonas de Marcado
  if (typeof MultiZoneScannerManager !== 'undefined') {
    MultiZoneScannerManager.refreshZoneCounts();
  }

  // Actualizar también ranking en la pestaña de Producción
  renderProductionRankings(empCounts, totalBoxes);

  // Renderizar la Vista Ejecutiva (Dashboard optimizado para Gerencia y Celulares)
  renderExecutiveDashboard(totalBoxes, activeCount, ritmoHora, leaderName, leaderBoxes);

  // Mantener la Tarjeta Gigante (Hero) siempre actualizada con la cuenta exacta
  refreshHeroCardIfVisible();

  // Actualizar en tiempo real el Tablero / Dashboard si está activo
  if (AppState.activeTab === 'tab-dashboard' && typeof DashboardManager !== 'undefined') {
    DashboardManager.refreshLiveIfActive();
  }
}

// Renderizar el Tablero Ejecutivo Especial para Gerencia / Celulares
function renderExecutiveDashboard(totalBoxes, activeCount, ritmoHora, leaderName, leaderBoxes) {
  const execView = document.getElementById('executiveStationView');
  if (!execView) return;

  // 1. Total Cajas Gigante
  setElementText('execTotalCajas', totalBoxes.toLocaleString('es-AR'));

  // 2. Fecha Actual Legible
  const now = new Date();
  const dateOptions = { weekday: 'long', day: 'numeric', month: 'long' };
  const formattedDateLong = now.toLocaleDateString('es-AR', dateOptions);
  setElementText('execCurrentDate', formattedDateLong);

  // 3. Mini Métricas
  setElementText('execRitmoHora', `${ritmoHora} <small style="font-size:0.65rem; font-weight:normal;">c/h</small>`);
  setElementText('execEmpacadoresActivos', `${activeCount}`);
  setElementText('execLiderTurno', leaderBoxes > 0 ? `${escapeHtml(leaderName)} (${leaderBoxes})` : '-');

  // Hora de la última caja registrada hoy
  if (AppState.todayScans && AppState.todayScans.length > 0) {
    const lastTime = new Date(AppState.todayScans[0].fecha_hora || Date.now());
    setElementText('execUltimaCajaHora', lastTime.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }));
  } else {
    setElementText('execUltimaCajaHora', '--:--');
  }

  // 4. Barra de Calidad Minimalista
  let cal1Count = 0;
  let cal2Count = 0;
  AppState.todayScans.forEach(s => {
    if (s.codigo_calidad === '01' || String(s.nombre_calidad).includes('Primera') || String(s.nombre_calidad).includes('Premium')) {
      cal1Count++;
    } else {
      cal2Count++;
    }
  });

  const pct1 = totalBoxes > 0 ? Math.round((cal1Count / totalBoxes) * 100) : 100;
  const pct2 = totalBoxes > 0 ? (100 - pct1) : 0;

  const q1El = document.getElementById('execQuality1Label');
  const q2El = document.getElementById('execQuality2Label');
  const qFill = document.getElementById('execQualityFill');

  if (q1El) q1El.innerHTML = `<i class="fa-solid fa-medal exec-q-icon-1"></i> Primera: <strong>${cal1Count}</strong> (${pct1}%)`;
  if (q2El) q2El.innerHTML = `<i class="fa-solid fa-box-archive exec-q-icon-2"></i> Estándar: <strong>${cal2Count}</strong> (${pct2}%)`;
  if (qFill) qFill.style.width = `${pct1}%`;

  // 5. Lista de Acumulado por Empacador
  const container = document.getElementById('execEmployeeAccumList');
  const totalBadge = document.getElementById('execTotalEmployeesBadge');
  if (!container) return;

  const empStats = AppState.employees
    .map(emp => {
      const scans = getEmployeeScansToday(emp);
      return {
        ...emp,
        boxes: scans.length
      };
    })
    .filter(emp => !isJornalizadoEmployee(emp) || emp.boxes > 0);

  if (totalBadge) {
    totalBadge.innerText = `${activeCount} activos hoy • ${empStats.length} empacadores`;
  }

  // Ordenar: primero los que tienen más cajas acumuladas hoy
  empStats.sort((a, b) => b.boxes - a.boxes || a.nombre_completo.localeCompare(b.nombre_completo));

  if (empStats.length === 0) {
    container.innerHTML = `
      <div style="text-align:center; padding:2rem 1rem; color:var(--text-muted);">
        No hay empacadores dados de alta.
      </div>`;
    return;
  }

  const maxBoxes = empStats[0]?.boxes || 1;

  container.innerHTML = empStats.map((emp, index) => {
    const isLeader = emp.boxes > 0 && emp.boxes === empStats[0].boxes;
    const hasBoxes = emp.boxes > 0;
    const percentage = totalBoxes > 0 ? Math.round((emp.boxes / totalBoxes) * 100) : 0;
    const medalOrRank = index === 0 && hasBoxes ? '🥇' : index === 1 && hasBoxes ? '🥈' : index === 2 && hasBoxes ? '🥉' : `<span style="color:var(--text-muted); font-size:0.8rem;">#${index + 1}</span>`;

    const initials = (emp.nombre_completo || 'E')
      .split(' ')
      .map(n => n[0])
      .slice(0, 2)
      .join('')
      .toUpperCase();

    const boxWord = emp.boxes === 1 ? 'caja' : 'cajas';

    return `
      <div class="exec-emp-item ${hasBoxes ? 'has-boxes' : ''} ${isLeader ? 'leader-item' : ''}">
        <div class="exec-emp-left">
          <div class="exec-rank-badge">${medalOrRank}</div>
          <div class="exec-emp-avatar ${isLeader ? 'leader-avatar' : ''}">${initials}</div>
          <div class="exec-emp-details">
            <div class="exec-emp-name-line">
              <span>${escapeHtml(emp.nombre_completo)}</span>
              ${isLeader ? '<span title="Líder del Turno" style="font-size:0.8rem;">🏆</span>' : ''}
            </div>
            <div class="exec-emp-meta-line">
              <span style="font-family:var(--font-mono); font-weight:600; color:var(--accent-primary);"><i class="fa-solid fa-barcode"></i> ${escapeHtml(emp.codigo_empleado)}</span>
              ${emp.dni_rut ? `<span>• DNI: ${escapeHtml(emp.dni_rut)}</span>` : ''}
              ${hasBoxes ? `<span>• ${percentage}% del total</span>` : ''}
            </div>
            ${hasBoxes ? `
              <div class="exec-emp-bar">
                <div class="exec-emp-bar-fill" style="width: ${Math.round((emp.boxes / maxBoxes) * 100)}%;"></div>
              </div>
            ` : ''}
          </div>
        </div>
        <div class="exec-emp-count-box ${isLeader ? 'leader-count' : hasBoxes ? 'active' : ''}">
          <span class="exec-count-num">${emp.boxes}</span>
          <span class="exec-count-label">${boxWord}</span>
        </div>
      </div>
    `;
  }).join('');
}

// Renderizar Rankings de la Pestaña de Producción
function renderProductionRankings(empCounts = {}, totalBoxes = 0) {
  const container = document.getElementById('productionRankingsList');
  if (!container) return;

  const sorted = Object.entries(empCounts).sort((a, b) => b[1] - a[1]);

  if (sorted.length === 0) {
    container.innerHTML = `
      <div style="text-align:center; padding:2rem; color:var(--text-muted);">
        Aún no hay registros de empaque en el período seleccionado.
      </div>`;
    return;
  }

  const maxBoxes = sorted[0][1] || 1;

  container.innerHTML = sorted.map(([name, count], index) => {
    const percentage = maxBoxes > 0 ? Math.round((count / maxBoxes) * 100) : 0;
    const shareOfTotal = totalBoxes > 0 ? ((count / totalBoxes) * 100).toFixed(1) : 0;
    const medalIcon = index === 0 ? '🥇' : index === 1 ? '🥈' : index === 2 ? '🥉' : `#${index + 1}`;

    return `
      <div style="background:var(--bg-primary); padding:0.85rem 1.25rem; border-radius:var(--radius-md); border:1px solid var(--border-color);">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.4rem;">
          <div style="font-weight:700; font-size:0.95rem; display:flex; align-items:center; gap:0.5rem;">
            <span style="font-size:1.1rem; width:28px;">${medalIcon}</span>
            <span>${escapeHtml(name)}</span>
          </div>
          <div style="font-family:var(--font-mono); font-weight:700; font-size:1.05rem; color:var(--accent-primary);">
            ${count} <span style="font-size:0.8rem; color:var(--text-secondary); font-weight:normal;">cajas (${shareOfTotal}%)</span>
          </div>
        </div>
        <div style="width:100%; height:7px; background-color:var(--bg-secondary); border-radius:99px; overflow:hidden;">
          <div style="width:${percentage}%; height:100%; background:var(--accent-primary); border-radius:99px; transition:width 0.5s ease;"></div>
        </div>
      </div>
    `;
  }).join('');
}

// Monitor y Gráficos de Producción (Soporta período, turno y ordenamiento)
async function renderProductionCharts() {
  const container = document.getElementById('productionRankingsList');
  if (!container) return;

  const periodSelect = document.getElementById('prodFilterPeriod');
  const turnoSelect = document.getElementById('prodFilterTurno');
  const sortSelect = document.getElementById('prodSortBy');

  const period = periodSelect ? periodSelect.value : 'este_mes';
  const turno = turnoSelect ? turnoSelect.value : 'todos';
  const sortBy = sortSelect ? sortSelect.value : 'cajas_desc';

  let records = [];

  if (period === 'hoy') {
    records = [...AppState.todayScans];
  } else if (AppState.supabaseConnected && AppState.supabaseClient) {
    try {
      const now = new Date();
      let startStr = getLocalDateString(new Date(now.getFullYear(), now.getMonth(), 1));
      let endStr = getLocalDateString(now);

      if (period === 'esta_semana') {
        const currentDay = now.getDay();
        const diffToMonday = currentDay === 0 ? -6 : 1 - currentDay;
        const monday = new Date(now);
        monday.setDate(now.getDate() + diffToMonday);
        startStr = getLocalDateString(monday);
      } else if (period === 'todo') {
        startStr = '2024-01-01';
      }

      const { data, error } = await DB.fetchAllSupabaseRows(() =>
        AppState.supabaseClient
          .from('registros_cajas')
          .select('*')
          .gte('fecha_dia', startStr)
          .lte('fecha_dia', endStr)
          .order('fecha_hora', { ascending: true })
      );

      if (!error && data) {
        records = data;
      } else {
        records = AppState.todayScans;
      }
    } catch (e) {
      records = AppState.todayScans;
    }
  } else {
    records = AppState.todayScans;
  }

  // Filtrar por turno si aplica
  if (turno !== 'todos') {
    records = records.filter(r => r.turno === turno);
  }

  // Conteo por empleado
  const counts = {};
  records.forEach(r => {
    const name = r.empleado_nombre_snapshot || 'Desconocido';
    counts[name] = (counts[name] || 0) + 1;
  });

  // Si no hay cajas hoy pero sí hay histórico y se eligió 'hoy', mostrar tarjeta de acción rápida
  if (records.length === 0 && AppState.totalHistoricalScans > 0 && period === 'hoy') {
    container.innerHTML = `
      <div style="text-align:center; padding:2rem 1rem; color:var(--text-muted); background:var(--bg-primary); border-radius:var(--radius-md); border:1px solid var(--border-color);">
        <i class="fa-solid fa-calendar-xmark" style="font-size:2rem; margin-bottom:0.75rem; color:var(--accent-primary); display:block;"></i>
        <div style="font-weight:700; color:var(--text-primary); margin-bottom:0.35rem;">Sin registros en la jornada de hoy</div>
        <p style="font-size:0.85rem; margin-bottom:1rem;">Hay <strong>${AppState.totalHistoricalScans} cajas</strong> guardadas en la base de datos.</p>
        <button type="button" class="btn-primary" style="margin:0 auto; padding:0.4rem 1rem; font-size:0.85rem;" onclick="const p=document.getElementById('prodFilterPeriod'); if(p){p.value='este_mes';} renderProductionCharts();">
          <i class="fa-solid fa-calendar-days"></i> Ver Ranking de Este Mes (${AppState.totalHistoricalScans} cajas)
        </button>
      </div>`;
    return;
  }

  // Ordenar
  let entries = Object.entries(counts);
  if (sortBy === 'cajas_desc') {
    entries.sort((a, b) => b[1] - a[1]);
  } else if (sortBy === 'cajas_asc') {
    entries.sort((a, b) => a[1] - b[1]);
  } else if (sortBy === 'nombre') {
    entries.sort((a, b) => a[0].localeCompare(b[0]));
  }

  const sortedObj = Object.fromEntries(entries);
  renderProductionRankings(sortedObj, records.length);
}

// ==============================================================================
// 7. GESTIÓN DE EMPLEADOS Y ETIQUETAS DE CÓDIGO DE BARRAS
// ==============================================================================
function switchPersonalSubtab(target = 'empacadores') {
  const isJor = target === 'jornaleros';
  const btnPackers = document.getElementById('empSubtabPackers');
  const btnJor = document.getElementById('empSubtabJornaleros');
  const pnlPackers = document.getElementById('empacadoresPanel');
  const pnlJor = document.getElementById('jornalerosPanel');

  if (btnPackers) btnPackers.classList.toggle('active', !isJor);
  if (btnJor) btnJor.classList.toggle('active', isJor);
  if (pnlPackers) pnlPackers.style.display = isJor ? 'none' : '';
  if (pnlJor) pnlJor.style.display = isJor ? '' : 'none';

  if (isJor) {
    renderJornalerosTable();
  } else {
    renderEmployeesTable();
  }
}

function renderJornalerosTable() {
  const tbody = document.getElementById('jornalerosTableBody');
  if (!tbody) return;

  const searchTerm = (document.getElementById('jornaleroSearchInput')?.value || '').toLowerCase();
  const btnFilterActive = document.getElementById('btnFilterActiveJornaleros');
  const onlyActive = btnFilterActive?.dataset.activeOnly === 'true';

  const filtered = (AppState.jornaleros || []).filter(j => {
    if (onlyActive && j.activo === false) return false;
    if (!searchTerm) return true;
    return (
      (j.nombre_completo || '').toLowerCase().includes(searchTerm) ||
      (j.dni_rut || '').toLowerCase().includes(searchTerm) ||
      (j.telefono || '').toLowerCase().includes(searchTerm) ||
      (j.domicilio || '').toLowerCase().includes(searchTerm)
    );
  });

  if (filtered.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6" style="text-align:center; padding:2rem; color:var(--text-muted);">
          No se encontraron jornaleros con el criterio de búsqueda.
        </td>
      </tr>`;
    return;
  }

  tbody.innerHTML = filtered.map(j => {
    const statusBadge = j.activo !== false
      ? '<span class="badge-active"><i class="fa-solid fa-check"></i> Activo</span>'
      : '<span class="badge-inactive"><i class="fa-solid fa-ban"></i> Inactivo</span>';

    return `
      <tr>
        <td style="font-weight:700; color:var(--text-primary);">${escapeHtml(j.nombre_completo)}</td>
        <td>${escapeHtml(j.dni_rut || '-')}</td>
        <td>${escapeHtml(j.telefono || '-')}</td>
        <td style="color:var(--text-secondary); font-size:0.88rem;">${escapeHtml(j.domicilio || '-')}</td>
        <td>${statusBadge}</td>
        <td style="text-align:right;">
          <button class="btn-secondary" style="padding:0.3rem 0.6rem; font-size:0.8rem; display:inline-flex;" onclick="openEditJornaleroModal('${escapeHtml(j.id)}')">
            <i class="fa-solid fa-pen"></i> Editar
          </button>
        </td>
      </tr>
    `;
  }).join('');
}

function openEditJornaleroModal(jorId) {
  const jor = jorId ? (AppState.jornaleros || []).find(j => String(j.id) === String(jorId)) : null;
  const modal = document.getElementById('modalJornalero');
  const title = document.getElementById('modalJornaleroTitle');
  if (!modal) return;

  if (jor) {
    if (title) title.innerHTML = '<i class="fa-solid fa-user-pen"></i> Editar Jornalero';
    document.getElementById('jorFormId').value = jor.id || '';
    document.getElementById('jorFormName').value = jor.nombre_completo || '';
    document.getElementById('jorFormDni').value = jor.dni_rut || '';
    document.getElementById('jorFormPhone').value = jor.telefono || '';
    document.getElementById('jorFormAddress').value = jor.domicilio || '';
    document.getElementById('jorFormActive').checked = jor.activo !== false;
  } else {
    if (title) title.innerHTML = '<i class="fa-solid fa-people-carry-box"></i> Nuevo Jornalero';
    document.getElementById('jornaleroForm').reset();
    document.getElementById('jorFormId').value = '';
    document.getElementById('jorFormActive').checked = true;
  }
  modal.classList.add('open');
}

function getEmployeeNameParts(emp) {
  if (!emp || typeof emp !== 'object') return { nombre: '', apellido: '' };
  const rawFirst = String(emp.nombre || '').trim();
  const rawLast = String(emp.apellido || '').trim();
  if (rawFirst || rawLast) {
    return { nombre: rawFirst, apellido: rawLast };
  }
  const tokens = String(emp.nombre_completo || '').trim().split(/\s+/).filter(Boolean);
  if (tokens.length <= 1) return { nombre: tokens[0] || '', apellido: '' };
  return { nombre: tokens[0], apellido: tokens.slice(1).join(' ') };
}

function renderEmployeesTable() {
  const tbody = document.getElementById('employeesTableBody');
  if (!tbody) return;

  const searchTerm = (document.getElementById('employeeSearchInput')?.value || '').toLowerCase();
  const btnFilterActive = document.getElementById('btnFilterActiveEmployees');
  const onlyActive = btnFilterActive?.dataset.activeOnly === 'true';

  const filtered = AppState.employees.filter(emp => {
    if (isJornalizadoEmployee(emp)) return false;
    if (onlyActive && emp.activo === false) return false;
    const matchName = (emp.nombre_completo || '').toLowerCase().includes(searchTerm);
    const matchFirst = (emp.nombre || '').toLowerCase().includes(searchTerm);
    const matchLast = (emp.apellido || '').toLowerCase().includes(searchTerm);
    const matchCode = (emp.codigo_empleado || '').toLowerCase().includes(searchTerm);
    const matchDni = (emp.dni_rut || '').toLowerCase().includes(searchTerm);
    return matchName || matchFirst || matchLast || matchCode || matchDni;
  });

  if (filtered.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="10" style="text-align:center; padding:2rem; color:var(--text-muted);">
          No se encontraron empacadores con el criterio de búsqueda.
        </td>
      </tr>`;
    return;
  }

  tbody.innerHTML = filtered.map(emp => {
    const rate = emp.tarifa_personalizada ? `$${parseFloat(emp.tarifa_personalizada).toFixed(2)}` : `<span style="color:var(--text-muted)">General ($${APP_CONFIG.TARIFA_BASE.toFixed(2)})</span>`;
    const todayBoxes = AppState.todayScans.filter(s => s.empleado_id === emp.id || s.empleado_nombre_snapshot === emp.nombre_completo).length;
    const histTotal = getEmployeeHistoricalBoxes(emp);
    const statusBadge = emp.activo !== false 
      ? '<span class="badge-active"><i class="fa-solid fa-check"></i> Activo</span>'
      : '<span class="badge-inactive"><i class="fa-solid fa-ban"></i> Inactivo</span>';
    const parts = getEmployeeNameParts(emp);

    return `
      <tr>
        <td style="font-family:var(--font-mono); font-weight:700; color:var(--accent-primary);">${escapeHtml(emp.codigo_empleado)}</td>
        <td style="font-weight:700; color:var(--text-primary);">${escapeHtml(parts.nombre || '-')}</td>
        <td style="font-weight:600; color:var(--text-secondary);">${escapeHtml(parts.apellido || '-')}</td>
        <td>${escapeHtml(emp.dni_rut || '-')}</td>
        <td>${escapeHtml(emp.telefono || '-')}</td>
        <td>${rate}</td>
        <td>${statusBadge}</td>
        <td style="font-family:var(--font-mono); font-weight:700; color:var(--status-success);">${todayBoxes} cajas</td>
        <td style="font-family:var(--font-mono); font-weight:800; color:var(--accent-primary);">${histTotal} cajas</td>
        <td style="text-align:right;">
          <button class="btn-secondary" style="padding:0.3rem 0.6rem; font-size:0.8rem; display:inline-flex;" onclick="openEditEmployeeModal('${emp.id || emp.codigo_empleado}')">
            <i class="fa-solid fa-pen"></i> Editar
          </button>
        </td>
      </tr>
    `;
  }).join('');
}

// Generación de etiquetas removida (no requerida)
function renderBarcodeLabels() {}

function populateEmployeeSelects() {
  const select = document.getElementById('manualSelectEmployee');
  if (select) {
    select.innerHTML = '<option value="">-- Seleccionar Empacador --</option>' + 
      AppState.employees
        .filter(e => e.activo !== false && !isJornalizadoEmployee(e))
        .map(e => `<option value="${e.id || e.codigo_empleado}">${escapeHtml(e.codigo_empleado)} - ${escapeHtml(e.nombre_completo)}</option>`)
        .join('');
  }

  if (typeof DashboardManager !== 'undefined') {
    DashboardManager.populateEmployeeFilter();
  }
  if (typeof DescarteManager !== 'undefined') {
    DescarteManager.populateEmployees();
  }
}

// ==============================================================================
// 8. MÓDULO DE LIQUIDACIÓN DE NÓMINA Y PAGO A DESTAJO (RRHH)
// ==============================================================================
async function calculatePayroll(periodType = 'este_mes') {
  const dateFromInput = document.getElementById('payrollDateFrom');
  const dateToInput = document.getElementById('payrollDateTo');
  const tbody = document.getElementById('payrollTableBody');
  const bannerTotal = document.getElementById('payrollTotalAmount');
  const bannerBoxes = document.getElementById('payrollTotalBoxesCount');
  const bannerSubtitle = document.getElementById('payrollBannerSubtitle');

  let startDate, endDate;
  const now = new Date();

  if (periodType === 'hoy') {
    startDate = getLocalDateString(now);
    endDate = startDate;
  } else if (periodType === 'ayer') {
    const y = new Date();
    y.setDate(y.getDate() - 1);
    startDate = getLocalDateString(y);
    endDate = startDate;
  } else if (periodType === 'esta_semana') {
    const curr = new Date();
    const currentDay = curr.getDay();
    const diffToMonday = currentDay === 0 ? -6 : 1 - currentDay;
    const monday = new Date(curr);
    monday.setDate(curr.getDate() + diffToMonday);
    startDate = getLocalDateString(monday);
    endDate = getLocalDateString(now);
  } else if (periodType === 'este_mes') {
    startDate = getLocalDateString(new Date(now.getFullYear(), now.getMonth(), 1));
    endDate = getLocalDateString(now);
  } else if (periodType === 'ultimos_30') {
    const d30 = new Date(now);
    d30.setDate(now.getDate() - 29);
    startDate = getLocalDateString(d30);
    endDate = getLocalDateString(now);
  } else if (periodType === 'todo') {
    startDate = '2024-01-01';
    endDate = '2099-12-31';
  } else {
    startDate = dateFromInput?.value || getLocalDateString(now);
    endDate = dateToInput?.value || getLocalDateString(now);
  }

  if (dateFromInput) dateFromInput.value = startDate;
  if (dateToInput) dateToInput.value = endDate;

  if (bannerSubtitle) {
    bannerSubtitle.innerText = `Período desde ${startDate} hasta ${endDate}`;
  }

  if (tbody) {
    tbody.innerHTML = '<tr><td colspan="9" style="text-align:center; padding:1.5rem; color:var(--text-muted);"><i class="fa-solid fa-spinner fa-spin"></i> Calculando liquidación...</td></tr>';
  }

  // Obtener datos (desde Supabase con paginación completa o desde memoria local)
  let scanRecords = [];

  if (AppState.supabaseConnected && AppState.supabaseClient) {
    try {
      const { data, error } = await DB.fetchAllSupabaseRows(() =>
        AppState.supabaseClient
          .from('registros_cajas')
          .select('*')
          .gte('fecha_dia', startDate)
          .lte('fecha_dia', endDate)
          .order('fecha_hora', { ascending: true })
      );

      if (!error && data) {
        scanRecords = data;
      } else {
        console.warn('Error calculando liquidación en Supabase:', error);
        showToast('No se pudo consultar Supabase; mostrando registros locales disponibles.', 'warning');
        scanRecords = (AppState.todayScans || []).filter(s => !s.fecha_dia || (s.fecha_dia >= startDate && s.fecha_dia <= endDate));
      }
    } catch (e) {
      console.warn('Error calculando liquidación en Supabase, usando datos locales:', e);
      scanRecords = (AppState.todayScans || []).filter(s => !s.fecha_dia || (s.fecha_dia >= startDate && s.fecha_dia <= endDate));
    }
  } else {
    scanRecords = (AppState.todayScans || []).filter(s => !s.fecha_dia || (s.fecha_dia >= startDate && s.fecha_dia <= endDate));
  }

  // Agrupar por empleado
  const payrollByEmployee = {};

  AppState.employees.forEach(emp => {
    payrollByEmployee[emp.id || emp.codigo_empleado] = {
      employee: emp,
      boxes: 0,
      totalAmount: 0,
      firstScan: null,
      lastScan: null
    };
  });

  scanRecords.forEach(scan => {
    const targetCode = scan.codigo_empleado_extraido || extractEmpCodeFromRecord(scan);
    const matchedEmp = AppState.employees.find(e => 
      (scan.empleado_id && e.id === scan.empleado_id) ||
      (targetCode && e.codigo_empleado === targetCode) ||
      (scan.empleado_nombre_snapshot && e.nombre_completo.toLowerCase() === scan.empleado_nombre_snapshot.toLowerCase())
    );

    const empKey = matchedEmp ? (matchedEmp.id || matchedEmp.codigo_empleado) : null;
    const rateVal = (scan.tarifa_aplicada !== undefined && scan.tarifa_aplicada !== null) 
      ? parseFloat(scan.tarifa_aplicada) 
      : APP_CONFIG.TARIFA_BASE;

    if (empKey && payrollByEmployee[empKey]) {
      payrollByEmployee[empKey].boxes += 1;
      payrollByEmployee[empKey].totalAmount += rateVal;
      if (!payrollByEmployee[empKey].firstScan) payrollByEmployee[empKey].firstScan = scan.fecha_hora;
      payrollByEmployee[empKey].lastScan = scan.fecha_hora;
    } else {
      // Registro de empleado no mapeado
      const orphanKey = scan.empleado_nombre_snapshot || 'Desconocido';
      if (!payrollByEmployee[orphanKey]) {
        payrollByEmployee[orphanKey] = {
          employee: { codigo_empleado: scan.codigo_barra_leido, nombre_completo: orphanKey, dni_rut: '-' },
          boxes: 0,
          totalAmount: 0,
          firstScan: null,
          lastScan: null
        };
      }
      payrollByEmployee[orphanKey].boxes += 1;
      payrollByEmployee[orphanKey].totalAmount += rateVal;
      if (!payrollByEmployee[orphanKey].firstScan) payrollByEmployee[orphanKey].firstScan = scan.fecha_hora;
      payrollByEmployee[orphanKey].lastScan = scan.fecha_hora;
    }
  });

  let grandTotalBoxes = 0;
  let grandTotalAmount = 0;
  const rowsHtml = [];

  Object.values(payrollByEmployee)
    .filter(item => !isJornalizadoEmployee(item.employee) || item.boxes > 0)
    .sort((a, b) => b.boxes - a.boxes)
    .forEach(item => {
      grandTotalBoxes += item.boxes;
      grandTotalAmount += item.totalAmount;

      const avgRate = item.boxes > 0 ? (item.totalAmount / item.boxes).toFixed(2) : APP_CONFIG.TARIFA_BASE.toFixed(2);
      const firstStr = item.firstScan ? new Date(item.firstScan).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }) : '-';
      const lastStr = item.lastScan ? new Date(item.lastScan).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }) : '-';

      rowsHtml.push(`
        <tr>
          <td style="font-family:var(--font-mono); font-weight:700; color:var(--accent-primary);">${escapeHtml(item.employee.codigo_empleado)}</td>
          <td style="font-weight:700; color:var(--text-primary);">${escapeHtml(item.employee.nombre_completo)}</td>
          <td>${escapeHtml(item.employee.dni_rut || '-')}</td>
          <td style="text-align:center; font-family:var(--font-mono); font-weight:800; font-size:1.1rem; color:var(--status-success);">${item.boxes}</td>
          <td style="text-align:right; font-family:var(--font-mono);">$${avgRate}</td>
          <td style="text-align:right; font-family:var(--font-mono); font-weight:800; font-size:1.15rem; color:var(--accent-primary);">$${item.totalAmount.toLocaleString('es-AR', { minimumFractionDigits: 2 })}</td>
          <td style="text-align:center; font-family:var(--font-mono); font-size:0.85rem; color:var(--text-secondary);">${firstStr}</td>
          <td style="text-align:center; font-family:var(--font-mono); font-size:0.85rem; color:var(--text-secondary);">${lastStr}</td>
          <td style="text-align:right;">
            <button type="button" class="btn-primary btn-payroll-receipt" style="padding:0.3rem 0.6rem; font-size:0.78rem; display:inline-flex;" data-emp-name="${escapeHtml(item.employee.nombre_completo)}" data-emp-code="${escapeHtml(item.employee.codigo_empleado)}" data-emp-dni="${escapeHtml(item.employee.dni_rut || '')}" data-boxes="${item.boxes}" data-total="${item.totalAmount}" data-start="${escapeHtml(startDate)}" data-end="${escapeHtml(endDate)}">
              <i class="fa-solid fa-receipt"></i> Recibo
            </button>
          </td>
        </tr>
      `);
    });

  if (tbody) {
    tbody.innerHTML = rowsHtml.join('');
    if (!tbody.dataset.receiptDelegated) {
      tbody.dataset.receiptDelegated = '1';
      tbody.addEventListener('click', (ev) => {
        const btn = ev.target.closest('.btn-payroll-receipt');
        if (!btn) return;
        generateReceiptModal(
          btn.dataset.empName || '',
          btn.dataset.empCode || '',
          btn.dataset.empDni || '',
          parseInt(btn.dataset.boxes, 10) || 0,
          parseFloat(btn.dataset.total) || 0,
          btn.dataset.start || '',
          btn.dataset.end || ''
        );
      });
    }
  }
  if (bannerTotal) bannerTotal.innerText = `$ ${grandTotalAmount.toLocaleString('es-AR', { minimumFractionDigits: 2 })}`;
  if (bannerBoxes) bannerBoxes.innerText = `${grandTotalBoxes.toLocaleString('es-AR')} cajas embaladas`;

  // Guardar cálculo para exportación
  AppState.currentPayrollData = {
    startDate,
    endDate,
    grandTotalBoxes,
    grandTotalAmount,
    items: Object.values(payrollByEmployee)
  };
}

// Exportar liquidación a Excel (.xlsx) con fallback a CSV
function exportPayrollToCSV() {
  if (!AppState.currentPayrollData || !AppState.currentPayrollData.items) {
    showToast('Calcule primero la liquidación para exportar.', 'warning');
    return;
  }

  const { startDate, endDate, items } = AppState.currentPayrollData;
  const sortedItems = [...items].sort((a, b) => b.boxes - a.boxes);
  const dateRangeHeader = `Rango de fechas: ${startDate} al ${endDate}`;
  const columns = [
    'Nombre Empacador',
    'Cantidad Cajas',
    'Precio unitario caja',
    'Total',
    'Firma',
    'Aclaración Firma'
  ];

  const dataRows = sortedItems.map(item => {
    const unitPrice = item.boxes > 0
      ? Number((item.totalAmount / item.boxes).toFixed(2))
      : Number(APP_CONFIG.TARIFA_BASE.toFixed(2));
    const total = Number(item.totalAmount.toFixed(2));
    return [
      item.employee.nombre_completo || '',
      item.boxes,
      unitPrice,
      total,
      '',
      ''
    ];
  });

  if (typeof XLSX !== 'undefined') {
    try {
      const sheetData = [
        [dateRangeHeader],
        [],
        columns,
        ...dataRows
      ];

      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.aoa_to_sheet(sheetData);

      ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: columns.length - 1 } }];
      ws['!cols'] = [
        { wch: 28 },
        { wch: 16 },
        { wch: 22 },
        { wch: 16 },
        { wch: 24 },
        { wch: 26 }
      ];

      XLSX.utils.book_append_sheet(wb, ws, 'Liquidación RRHH');

      const fileName = `MAGARETTO_Liquidacion_${startDate}_al_${endDate}.xlsx`;
      try {
        XLSX.writeFile(wb, fileName);
      } catch (writeErr) {
        console.warn('XLSX.writeFile bloqueado por navegador, descargando vía Blob binario...', writeErr);
        const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
        const blob = new Blob([wbout], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
          document.body.removeChild(a);
          URL.revokeObjectURL(url);
        }, 1500);
      }

      showToast('Planilla Excel descargada con éxito.', 'success');
      return;
    } catch (err) {
      console.error('Error generando Excel de liquidación, usando respaldo CSV:', err);
    }
  }

  let csvContent = 'data:text/csv;charset=utf-8,\uFEFF'; // UTF-8 BOM para tildes en Excel
  csvContent += `"${dateRangeHeader}"\n\n`;
  csvContent += `${columns.join(';')}\n`;

  dataRows.forEach(row => {
    csvContent += `"${String(row[0]).replace(/"/g, '""')}";${row[1]};${row[2].toFixed(2)};${row[3].toFixed(2)};"";""\n`;
  });

  const encodedUri = encodeURI(csvContent);
  const link = document.createElement('a');
  link.setAttribute('href', encodedUri);
  link.setAttribute('download', `MAGARETTO_Liquidacion_${startDate}_al_${endDate}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  showToast('Planilla CSV descargada con éxito.', 'success');
}

// Generar e Imprimir Recibo Individual de Liquidación
function generateReceiptModal(empName, empCode, empDni, boxes, totalAmount, startDate, endDate) {
  const modal = document.getElementById('modalReceipt');
  const printArea = document.getElementById('receiptPrintArea');
  if (!modal || !printArea) return;

  const now = new Date();
  const dateStr = now.toLocaleDateString('es-AR', { year: 'numeric', month: 'long', day: 'numeric' });
  const avgRate = boxes > 0 ? (totalAmount / boxes).toFixed(2) : APP_CONFIG.TARIFA_BASE.toFixed(2);

  printArea.innerHTML = `
    <div style="text-align:center; border-bottom:2px solid #0B1C30; padding-bottom:1rem; margin-bottom:1.5rem;">
      <h2 style="font-size:1.6rem; font-weight:900; color:#0B1C30; margin-bottom:0.25rem;">MAGARETTO</h2>
      <div style="font-size:0.9rem; font-weight:700; color:#6412D5; text-transform:uppercase; letter-spacing:0.1em;">Control de Empaque y Picking de Cajas</div>
      <div style="font-size:0.8rem; color:#64748b;">Comprobante de Pago por Trabajo a Destajo / Cajas Embaladas</div>
    </div>

    <div style="display:grid; grid-template-columns:1fr 1fr; gap:1rem; margin-bottom:1.5rem; font-size:0.95rem;">
      <div>
        <strong style="color:#64748b; font-size:0.8rem; text-transform:uppercase; display:block;">Empacador:</strong>
        <span style="font-size:1.15rem; font-weight:800; color:#0B1C30;">${escapeHtml(empName)}</span>
      </div>
      <div>
        <strong style="color:#64748b; font-size:0.8rem; text-transform:uppercase; display:block;">Código / Identificación:</strong>
        <span style="font-family:monospace; font-weight:700; color:#0B1C30;">${escapeHtml(empCode)} ${empDni ? `| DNI: ${escapeHtml(empDni)}` : ''}</span>
      </div>
      <div>
        <strong style="color:#64748b; font-size:0.8rem; text-transform:uppercase; display:block;">Período Liquidado:</strong>
        <span>Del ${startDate} al ${endDate}</span>
      </div>
      <div>
        <strong style="color:#64748b; font-size:0.8rem; text-transform:uppercase; display:block;">Fecha de Emisión:</strong>
        <span>${dateStr}</span>
      </div>
    </div>

    <table style="width:100%; border-collapse:collapse; margin-bottom:1.5rem; font-size:0.95rem;">
      <thead>
        <tr style="background:#f1f5f9; border-bottom:2px solid #cbd5e1;">
          <th style="padding:0.75rem; text-align:left;">Concepto</th>
          <th style="padding:0.75rem; text-align:center;">Cantidad Cajas</th>
          <th style="padding:0.75rem; text-align:right;">Tarifa / Caja</th>
          <th style="padding:0.75rem; text-align:right;">Subtotal</th>
        </tr>
      </thead>
      <tbody>
        <tr style="border-bottom:1px solid #e2e8f0;">
          <td style="padding:0.75rem;">Embalaje y acondicionamiento de cabezas de ajo</td>
          <td style="padding:0.75rem; text-align:center; font-weight:800; font-size:1.1rem;">${boxes}</td>
          <td style="padding:0.75rem; text-align:right;">$${avgRate}</td>
          <td style="padding:0.75rem; text-align:right; font-weight:800; font-size:1.1rem;">$${totalAmount.toLocaleString('es-AR', { minimumFractionDigits: 2 })}</td>
        </tr>
      </tbody>
      <tfoot>
        <tr style="background:#f8fafc; font-size:1.2rem; font-weight:900;">
          <td colspan="3" style="padding:1rem; text-align:right; text-transform:uppercase;">Total Neto a Pagar:</td>
          <td style="padding:1rem; text-align:right; color:#059669;">$${totalAmount.toLocaleString('es-AR', { minimumFractionDigits: 2 })}</td>
        </tr>
      </tfoot>
    </table>

    <div style="display:grid; grid-template-columns:1fr 1fr; gap:3rem; margin-top:3.5rem; text-align:center; font-size:0.85rem;">
      <div style="border-top:1px solid #0B1C30; padding-top:0.5rem;">
        Firma Responsable Recursos Humanos<br><strong>MAGARETTO</strong>
      </div>
      <div style="border-top:1px solid #0B1C30; padding-top:0.5rem;">
        Firma y Aclaración del Empacador<br>Recibí Conforme
      </div>
    </div>
  `;

  modal.classList.add('open');
}

// ==============================================================================
// 9. IMPRESIÓN Y MODALES
// ==============================================================================
function printSingleBarcodeCard(svgId, name, code) {
  const card = document.getElementById(`card-${svgId}`);
  if (!card) return;

  const printWindow = window.open('', '_blank', 'width=400,height=300');
  printWindow.document.write(`
    <!DOCTYPE html>
    <html>
      <head>
        <title>Etiqueta ${code} - MAGARETTO</title>
        <style>
          body { margin: 0; padding: 10px; font-family: sans-serif; text-align: center; }
          .tag { font-size: 11px; font-weight: bold; color: #6412D5; text-transform: uppercase; margin-bottom: 4px; }
          .name { font-size: 16px; font-weight: 900; margin-bottom: 8px; color: #000; }
          svg { width: 100%; max-height: 80px; }
        </style>
      </head>
      <body>
        <div class="tag">MAGARETTO - CONTROL DE EMPAQUE</div>
        <div class="name">${name}</div>
        ${card.querySelector('svg').outerHTML}
        <script>window.onload = function() { window.print(); window.close(); };<\/script>
      </body>
    </html>
  `);
  printWindow.document.close();
}

const EMP_SEQ_HIGHWATER_KEY = 'magaretto_emp_seq_highwater_v1';

function normalizeEmployeeCode(rawCode) {
  const clean = String(rawCode || '').trim().toUpperCase();
  if (!clean) return '';
  return /^[0-9]+$/.test(clean) && clean.length < 4 ? clean.padStart(4, '0') : clean;
}

function getConsecutiveSeriesMax(employeesList = []) {
  const nums = Array.from(new Set(
    (employeesList || [])
      .map(e => String(e?.codigo_empleado || '').trim())
      .filter(c => /^[0-9]+$/.test(c))
      .map(c => parseInt(c, 10))
      .filter(n => n > 0)
  )).sort((a, b) => a - b);

  let seriesMax = 0;
  for (const n of nums) {
    // Seguir la serie consecutiva desde 0001 (tolerando bajas puntuales con brecha < 10)
    // e ignorar bloques aislados de códigos de ejemplo/prueba (ej. 0101..2010)
    if (n - seriesMax < 10) {
      seriesMax = n;
    } else {
      break;
    }
  }
  return { seriesMax, usedNums: new Set(nums) };
}

function getNextEmployeeSequentialCode() {
  const { seriesMax, usedNums } = getConsecutiveSeriesMax(AppState.employees);
  let savedHigh = 0;
  try {
    const raw = parseInt(localStorage.getItem(EMP_SEQ_HIGHWATER_KEY) || '0', 10);
    if (!isNaN(raw) && raw > 0 && raw - seriesMax < 10) savedHigh = raw;
  } catch (_) {}

  let candidate = Math.max(seriesMax, savedHigh) + 1;
  while (usedNums.has(candidate)) {
    candidate += 1;
  }
  return String(candidate).padStart(4, '0');
}

function recordEmployeeSequenceAssigned(rawCode) {
  const clean = String(rawCode || '').trim();
  if (!/^[0-9]+$/.test(clean)) return;
  const num = parseInt(clean, 10);
  if (!num || num <= 0) return;
  const { seriesMax } = getConsecutiveSeriesMax(AppState.employees);
  if (num <= seriesMax + 10) {
    let prev = 0;
    try {
      prev = parseInt(localStorage.getItem(EMP_SEQ_HIGHWATER_KEY) || '0', 10) || 0;
    } catch (_) {}
    if (num > prev) {
      try { localStorage.setItem(EMP_SEQ_HIGHWATER_KEY, String(num)); } catch (_) {}
    }
  }
}

function openEditEmployeeModal(empIdOrCode) {
  const emp = AppState.employees.find(e => e.id === empIdOrCode || e.codigo_empleado === empIdOrCode);
  const modal = document.getElementById('modalEmployee');
  const title = document.getElementById('modalEmployeeTitle');

  if (!modal) return;

  if (emp) {
    title.innerHTML = '<i class="fa-solid fa-user-pen"></i> Editar Empacador';
    const parts = getEmployeeNameParts(emp);
    document.getElementById('empFormId').value = emp.id || '';
    document.getElementById('empFormCode').value = emp.codigo_empleado || '';
    document.getElementById('empFormFirstName').value = parts.nombre || '';
    document.getElementById('empFormLastName').value = parts.apellido || '';
    document.getElementById('empFormDni').value = emp.dni_rut || '';
    document.getElementById('empFormPhone').value = emp.telefono || '';
    document.getElementById('empFormRate').value = emp.tarifa_personalizada || '';
    document.getElementById('empFormActive').checked = emp.activo !== false;
  } else {
    title.innerHTML = '<i class="fa-solid fa-user-plus"></i> Nuevo Empacador';
    document.getElementById('employeeForm').reset();
    document.getElementById('empFormId').value = '';
    // Sugerir el siguiente código consecutivo (+1 desde 0001), editable si se necesita ajustar
    document.getElementById('empFormCode').value = getNextEmployeeSequentialCode();
  }

  modal.classList.add('open');
}

// ==============================================================================
// 9B. CONTROLADOR DE AUTENTICACIÓN Y ROLES (RBAC)
// ==============================================================================
function switchTab(targetTabId) {
  const tabs = document.querySelectorAll('.nav-tab');
  const contents = document.querySelectorAll('.tab-content');

  tabs.forEach(b => {
    if (b.dataset.tab === targetTabId) {
      b.classList.add('active');
    } else {
      b.classList.remove('active');
    }
  });

  contents.forEach(c => {
    if (c.id === targetTabId) {
      c.classList.add('active');
      c.style.display = (c.id === 'tab-scanner') ? 'flex' : 'block';
    } else {
      c.classList.remove('active');
      c.style.display = 'none';
    }
  });

  AppState.activeTab = targetTabId;

  // Actualizar Título y Subtítulo en Topbar Superior (AGENTS.md)
  const TAB_META = {
    'tab-scanner': { title: 'Estación Escáner', subtitle: 'Sistema de Registro de Cajas y Liquidación de Destajo' },
    'tab-waste': { title: 'Control de Descarte', subtitle: 'Registro y auditoría de cajas de descarte manual' },
    'tab-box-history': { title: 'Historial de Cajas', subtitle: 'Listado paginado de cajas registradas con filtros y eliminación (solo administradores)' },
    'tab-observed': { title: 'Lecturas Observadas', subtitle: 'Lecturas rechazadas resguardadas en Supabase para revisar y reprocesar desde cualquier PC' },
    'tab-productores': { title: 'Productores', subtitle: 'Registro de productores, razón social y previsualización del historial de empaquetados' },
    'tab-stock-cargas': { title: 'Stock en Galpón y Cargas', subtitle: 'Control en vivo de cajas empaquetadas menos cajas cargadas en camiones' },
    'tab-dashboard': { title: 'Tablero / Dashboard', subtitle: 'Métricas generales, avances y gráficos de empaque' },
    'tab-employees': { title: 'Padrón de Personal', subtitle: 'Gestión de empacadores y tarifas personalizadas' },
    'tab-labels': { title: 'Etiquetas y Códigos de Barra', subtitle: 'Diseño de etiquetas térmicas por variantes e impresión SCH-TEC' },
    'tab-production': { title: 'Producción en Vivo', subtitle: 'Monitoreo en tiempo real por calidad, envase y turno' },
    'tab-payroll': { title: 'Liquidación RRHH', subtitle: 'Resumen de jornales y pagos de Recursos Humanos' },
    'tab-asistencia': { title: 'Asistencia Personal', subtitle: 'Control móvil de entradas/salidas y tablero de horas trabajadas' },
    'tab-finca-dashboard': { title: 'Finca · Dashboard Estadístico', subtitle: 'Análisis de cosecha, rendimiento por productor, calidad y logística' },
    'tab-finca-movimientos': { title: 'Finca · Cosecha y Envíos', subtitle: 'Registro de pesadas en finca, tipos de ajo, remitos y transporte' },
    'tab-finca-liquidaciones': { title: 'Finca · Liquidaciones', subtitle: 'Liquidación de kilos para productores y fletes de transporte' },
    'tab-finca-maestros': { title: 'Finca · Catálogo', subtitle: 'Padrón de productores, fleteros y orígenes de cosecha' },
    'tab-users': { title: 'Usuarios del Sistema', subtitle: 'Control de accesos y roles de seguridad' },
    'tab-settings': { title: 'Configuración Operativa', subtitle: 'Ajustes de jornada, envases y parámetros del sistema' }
  };

  const meta = TAB_META[targetTabId];
  if (meta) {
    const titleEl = document.getElementById('topbarPageTitle');
    const subEl = document.getElementById('topbarPageSubtitle');
    if (titleEl) titleEl.textContent = meta.title;
    if (subEl) subEl.textContent = meta.subtitle;
  }

  // Cerrar drawer móvil si está abierto
  const sidebar = document.getElementById('appSidebar');
  const backdrop = document.getElementById('sidebarBackdrop');
  if (sidebar && sidebar.classList.contains('mobile-open')) {
    sidebar.classList.remove('mobile-open');
    if (backdrop) backdrop.classList.remove('active');
    document.body.classList.remove('mobile-menu-open');
  }

  if (targetTabId === 'tab-scanner') {
    if (AppState.currentUser) {
      const barcodeInput = document.getElementById('barcodeInput');
      if (barcodeInput) barcodeInput.focus();
    }
  } else if (targetTabId === 'tab-waste') {
    if (typeof DescarteManager !== 'undefined') DescarteManager.renderView();
  } else if (targetTabId === 'tab-box-history') {
    if (typeof BoxHistoryManager !== 'undefined') BoxHistoryManager.onTabActivated();
  } else if (targetTabId === 'tab-observed') {
    if (typeof ObservedScansManager !== 'undefined') ObservedScansManager.onTabActivated();
  } else if (targetTabId === 'tab-productores') {
    if (typeof ProducerModule !== 'undefined') ProducerModule.renderAll();
  } else if (targetTabId === 'tab-stock-cargas') {
    if (typeof StockGalponManager !== 'undefined') StockGalponManager.renderAll();
  } else if (targetTabId === 'tab-dashboard') {
    DashboardManager.renderView();
  } else if (targetTabId === 'tab-payroll') {
    calculatePayroll();
  } else if (targetTabId === 'tab-asistencia') {
    if (typeof AsistenciaManager !== 'undefined') {
      AsistenciaManager.refreshClock();
      AsistenciaManager.renderEmployeeOptions();
      AsistenciaManager.renderTodayTable();
      AsistenciaManager.renderDashboard();
      if (AppState.supabaseClient && AppState.supabaseConnected) {
        AsistenciaManager.loadFromSupabase();
      }
    }
  } else if (targetTabId === 'tab-labels') {
    if (typeof LabelStudio !== 'undefined') {
      if (!LabelStudio.initialized) LabelStudio.init();
      else {
        LabelStudio.refreshVariantSelectors();
        LabelStudio.generateBatch();
      }
      if (AppState.supabaseClient && AppState.supabaseConnected) {
        LabelStudio.loadTemplatesFromSupabase();
        if (typeof LabelStudio.loadCorrelativosFromSupabase === 'function') {
          LabelStudio.loadCorrelativosFromSupabase();
        }
        if (LabelStudio.mainTab !== 'designer' && typeof LabelStudio.loadAuditData === 'function') {
          LabelStudio.loadAuditData({ silent: true });
        }
      }
    }
  } else if (targetTabId === 'tab-production') {
    renderProductionCharts();
  } else if (targetTabId === 'tab-finca-dashboard') {
    if (typeof FincaManager !== 'undefined') {
      FincaManager.renderDashboard();
      if (AppState.supabaseClient && AppState.supabaseConnected) {
        FincaManager.loadAllFromSupabase();
      }
    }
  } else if (targetTabId === 'tab-finca-movimientos') {
    if (typeof FincaManager !== 'undefined') {
      FincaManager.renderView();
      if (AppState.supabaseClient && AppState.supabaseConnected) {
        FincaManager.loadAllFromSupabase();
      }
    }
  } else if (targetTabId === 'tab-finca-liquidaciones') {
    if (typeof FincaManager !== 'undefined') FincaManager.renderLiquidaciones();
  } else if (targetTabId === 'tab-finca-maestros') {
    if (typeof FincaManager !== 'undefined') FincaManager.renderMaestros();
  } else if (targetTabId === 'tab-users') {
    renderUsersTable();
  } else if (targetTabId === 'tab-settings') {
    syncSettingsInputs();
  }
}

// Inicializador de la Barra Lateral Colapsable y Responsive (AGENTS.md)
function initSidebarController() {
  const sidebar = document.getElementById('appSidebar');
  const btnCollapse = document.getElementById('btnCollapseSidebar');
  const btnExpand = document.getElementById('btnExpandSidebar');
  const btnMobile = document.getElementById('btnMobileToggle');
  const backdrop = document.getElementById('sidebarBackdrop');

  const syncAriaExpanded = (compact) => {
    if (btnCollapse) btnCollapse.setAttribute('aria-expanded', String(!compact));
    if (btnExpand) btnExpand.setAttribute('aria-expanded', String(!compact));
  };

  // Recuperar preferencia de barra compacta guardada en localStorage
  const isCompact = localStorage.getItem('magaretto_sidebar_compact') === 'true';
  if (isCompact && sidebar && window.innerWidth > 768) {
    sidebar.classList.add('compact');
    syncAriaExpanded(true);
  } else {
    syncAriaExpanded(false);
  }

  // Contraer menú
  if (btnCollapse) {
    btnCollapse.addEventListener('click', () => {
      if (sidebar) {
        sidebar.classList.add('compact');
        localStorage.setItem('magaretto_sidebar_compact', 'true');
        syncAriaExpanded(true);
      }
    });
  }

  // Expandir menú
  if (btnExpand) {
    btnExpand.addEventListener('click', () => {
      if (sidebar) {
        sidebar.classList.remove('compact');
        localStorage.setItem('magaretto_sidebar_compact', 'false');
        syncAriaExpanded(false);
      }
    });
  }

  // Menú móvil (abrir drawer)
  if (btnMobile) {
    btnMobile.addEventListener('click', () => {
      if (sidebar) sidebar.classList.add('mobile-open');
      if (backdrop) backdrop.classList.add('active');
      document.body.classList.add('mobile-menu-open');
    });
  }

  // Cerrar drawer móvil al tocar el fondo oscuro
  if (backdrop) {
    backdrop.addEventListener('click', () => {
      if (sidebar) sidebar.classList.remove('mobile-open');
      backdrop.classList.remove('active');
      document.body.classList.remove('mobile-menu-open');
    });
  }

  // Tooltip flotante fixed para estado compacto (permite scroll vertical en .sidebar-nav sin recortar el tooltip)
  if (sidebar) {
    let tipEl = document.getElementById('compactSidebarTooltip');
    if (!tipEl) {
      tipEl = document.createElement('div');
      tipEl.id = 'compactSidebarTooltip';
      tipEl.className = 'compact-sidebar-tooltip';
      tipEl.setAttribute('role', 'tooltip');
      document.body.appendChild(tipEl);
    }

    const showTip = (target) => {
      if (!sidebar.classList.contains('compact')) {
        tipEl.classList.remove('visible');
        return;
      }
      const label = target.getAttribute('title') || target.getAttribute('aria-label') || '';
      if (!label) return;
      const rect = target.getBoundingClientRect();
      tipEl.textContent = label;
      tipEl.style.left = `${Math.round(rect.right + 10)}px`;
      tipEl.style.top = `${Math.round(rect.top + rect.height / 2)}px`;
      tipEl.classList.add('visible');
    };

    const hideTip = () => {
      tipEl.classList.remove('visible');
    };

    const navScroller = document.getElementById('mainNavTabs');
    if (navScroller) {
      navScroller.addEventListener('scroll', hideTip, { passive: true });
    }

    sidebar.querySelectorAll('.nav-tab, .sidebar-search-btn, .sidebar-expand-btn, .sidebar-logout-btn').forEach(el => {
      el.addEventListener('mouseenter', () => showTip(el));
      el.addEventListener('mouseleave', hideTip);
      el.addEventListener('focus', () => showTip(el));
      el.addEventListener('blur', hideTip);
    });
  }
}

// ==============================================================================
// CONTROLADOR DE TEMA CLARO / OSCURO (THEME MANAGER)
// ==============================================================================
const ThemeManager = {
  storageKey: 'magaretto_theme',

  init() {
    const btnToggle = document.getElementById('btnThemeToggle');
    const saved = localStorage.getItem(this.storageKey);
    // Preferencia guardada o por defecto dark (estilo Bento Telemetry)
    const initialTheme = (saved === 'light') ? 'light' : 'dark';
    
    this.applyTheme(initialTheme);

    if (btnToggle) {
      btnToggle.addEventListener('click', () => {
        const currentTheme = document.documentElement.getAttribute('data-theme') || 'dark';
        const newTheme = (currentTheme === 'dark') ? 'light' : 'dark';
        this.applyTheme(newTheme);
        showToast(newTheme === 'dark' ? 'Modo oscuro activado' : 'Modo claro activado', 'info');
      });
    }
  },

  applyTheme(theme) {
    const isDark = (theme === 'dark');
    document.documentElement.setAttribute('data-theme', theme);
    if (isDark) {
      document.documentElement.classList.add('dark-theme');
      document.body.classList.add('dark-theme');
    } else {
      document.documentElement.classList.remove('dark-theme');
      document.body.classList.remove('dark-theme');
    }

    try {
      localStorage.setItem(this.storageKey, theme);
    } catch (_) {}

    // Actualizar icono, texto y tooltip accesible del botón
    const icon = document.getElementById('themeToggleIcon');
    const text = document.getElementById('themeToggleText');
    const btn = document.getElementById('btnThemeToggle');

    if (icon) {
      icon.className = isDark ? 'fa-solid fa-sun' : 'fa-solid fa-moon';
    }
    if (text) {
      text.textContent = isDark ? 'Modo Claro' : 'Modo Oscuro';
    }
    if (btn) {
      const label = isDark ? 'Cambiar a Modo Claro' : 'Cambiar a Modo Oscuro';
      btn.title = label;
      btn.setAttribute('aria-label', label);
    }
  }
};

const AuthManager = {
  sessionKey: 'vete_auth_session_v1',

  async init() {
    const loginForm = document.getElementById('loginForm');
    const btnToggleEye = document.getElementById('btnTogglePassword');
    const btnLogout = document.getElementById('btnLogout');

    if (btnToggleEye) {
      btnToggleEye.addEventListener('click', () => {
        const pwdInput = document.getElementById('loginPassword');
        const icon = document.getElementById('eyeIcon');
        if (pwdInput.type === 'password') {
          pwdInput.type = 'text';
          icon.className = 'fa-solid fa-eye-slash';
        } else {
          pwdInput.type = 'password';
          icon.className = 'fa-solid fa-eye';
        }
      });
    }

    if (loginForm) {
      const clearErr = () => {
        const errBox = document.getElementById('loginErrorAlert');
        if (errBox) errBox.style.display = 'none';
      };
      document.getElementById('loginUsername')?.addEventListener('input', clearErr);
      document.getElementById('loginPassword')?.addEventListener('input', clearErr);

      loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (this._isLoggingIn) return;
        const userVal = (document.getElementById('loginUsername')?.value || '').trim();
        const pwdVal = document.getElementById('loginPassword')?.value || '';
        await this.login(userVal, pwdVal);
      });
    }

    if (btnLogout) {
      btnLogout.addEventListener('click', () => {
        if (confirm('¿Cerrar sesión de MAGARETTO?')) {
          this.logout();
        }
      });
    }

    // Verificar si hay sesión guardada en localStorage
    const saved = localStorage.getItem(this.sessionKey);
    if (saved) {
      try {
        const parsedUser = JSON.parse(saved);
        if (parsedUser && parsedUser.username && parsedUser.rol) {
          this.applyUserSession(parsedUser);
          return;
        }
      } catch (e) {
        console.warn('Error leyendo sesión guardada:', e);
      }
    }

    // Si no hay sesión, mostrar pantalla de login
    this.showLoginOverlay();
  },

  showLoginOverlay() {
    const overlay = document.getElementById('authLoginOverlay');
    if (overlay) {
      overlay.classList.remove('hidden');
      const userIn = document.getElementById('loginUsername');
      const passIn = document.getElementById('loginPassword');
      if (userIn) userIn.value = '';
      if (passIn) passIn.value = '';
      const errBox = document.getElementById('loginErrorAlert');
      if (errBox) errBox.style.display = 'none';
      setTimeout(() => userIn && userIn.focus(), 150);
    }
    const chip = document.getElementById('userSessionChip');
    if (chip) chip.style.display = 'none';
  },

  async login(username, password) {
    if (this._isLoggingIn) return;
    const submitBtn = document.getElementById('btnSubmitLogin');
    const errBox = document.getElementById('loginErrorAlert');
    if (errBox) errBox.style.display = 'none';

    if (!username || !password) {
      this.showLoginError('Por favor ingrese usuario y contraseña.');
      return;
    }

    this._isLoggingIn = true;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Verificando...';
    }

    try {
      const inputHash = await hashPassword(password);
      const ADMIN_HASHES = [
        '8fb05ad764196bb1ebd6305e1242cea66965e52f0584ad54db39d85596c7c219', // magaretto2026
        '6051fc84a7a0d74c225fb18a496b09952da5642e60723ecae543298edd7d82d6', // admin2026
        'e9d504cb733426a5d09933cd0160c830bb71b49228307bc3c165c34358c75828', // vete2026
        '9a83a7d854850a8b542ab432d5eff9cd6b3eb5797adcfa5512a67636a971d500', // agroconecta2026
        '077d1cf29426c4cda94f4134632c9d19533de0d870732519896f69ae9acdcb7f'  // agro2026
      ];
      let matchedUser = null;

      // 1. Validar siempre contra Supabase en la nube (sin depender de que testConnection() haya terminado)
      let supabaseRows = null;
      if (AppState.supabaseClient) {
        try {
          const { data, error } = await AppState.supabaseClient
            .from('usuarios_sistema')
            .select('*')
            .ilike('username', username.trim())
            .eq('activo', true);

          if (!error && Array.isArray(data)) {
            supabaseRows = data;
            AppState.supabaseConnected = true;
          }
        } catch (e) {
          console.warn('Error validando en Supabase SDK, intentando REST directo:', e);
        }
      }

      // Respaldo REST directo si el SDK aún no inicializó o falló
      if (supabaseRows === null && APP_CONFIG.SUPABASE_URL && APP_CONFIG.SUPABASE_KEY && navigator.onLine) {
        try {
          const restUrl = `${APP_CONFIG.SUPABASE_URL}/rest/v1/usuarios_sistema?username=ilike.${encodeURIComponent(username.trim())}&activo=eq.true&select=*`;
          const resp = await fetch(restUrl, {
            headers: {
              apikey: APP_CONFIG.SUPABASE_KEY,
              Authorization: `Bearer ${APP_CONFIG.SUPABASE_KEY}`
            }
          });
          if (resp.ok) {
            const data = await resp.json();
            if (Array.isArray(data)) supabaseRows = data;
          }
        } catch (e) {
          console.warn('Error validando por REST directo en Supabase:', e);
        }
      }

      if (supabaseRows && supabaseRows.length > 0) {
        const found = supabaseRows.find(u => {
          if (u.username.toLowerCase() === 'admin' && ADMIN_HASHES.includes(inputHash)) return true;
          return u.password_hash === inputHash;
        });
        if (found) matchedUser = found;
      }

      // 2. Si no se encontró en Supabase o estamos offline, probar contra la lista en memoria y fallback por defecto
      if (!matchedUser) {
        const memoryPool = Array.isArray(AppState.users) ? AppState.users : [];
        const targetLower = username.trim().toLowerCase();
        // Priorizar registros de AppState.users si existen para ese username; si no existe ahí, permitir DEFAULT_SYSTEM_USERS
        const memMatch = memoryPool.find(u => u.username && u.username.toLowerCase() === targetLower);
        const candidates = memMatch ? [memMatch] : DEFAULT_SYSTEM_USERS.filter(u => u.username.toLowerCase() === targetLower);

        matchedUser = candidates.find(u => {
          if (u.activo === false) return false;
          if (u.username.toLowerCase() === 'admin' && ADMIN_HASHES.includes(inputHash)) return true;
          return u.password_hash === inputHash;
        }) || null;
      }

      if (matchedUser) {
        this.applyUserSession(matchedUser);
        showToast(`Bienvenido/a, ${matchedUser.nombre_completo} (${matchedUser.rol})`, 'success');
      } else {
        this.showLoginError('Usuario o contraseña incorrectos, o usuario inactivo.');
      }
    } catch (err) {
      console.error('Error durante el inicio de sesión:', err);
      this.showLoginError('Error verificando credenciales.');
    } finally {
      this._isLoggingIn = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<i class="fa-solid fa-right-to-bracket"></i> Iniciar Sesión';
      }
    }
  },

  showLoginError(msg) {
    const errBox = document.getElementById('loginErrorAlert');
    if (errBox) {
      errBox.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> <span>${escapeHtml(msg)}</span>`;
      errBox.style.display = 'flex';
    }
  },

  applyUserSession(user) {
    AppState.currentUser = user;
    localStorage.setItem(this.sessionKey, JSON.stringify(user));

    // Ocultar pantalla de login
    const overlay = document.getElementById('authLoginOverlay');
    if (overlay) overlay.classList.add('hidden');

    // Actualizar datos del usuario en la barra superior
    const chip = document.getElementById('userSessionChip');
    const nameEl = document.getElementById('sessionUserName');
    const roleEl = document.getElementById('sessionUserRole');

    if (chip) chip.style.display = 'flex';
    if (nameEl) nameEl.innerText = user.nombre_completo || user.username;
    if (roleEl) {
      const roleSlug = (user.rol || 'usuario').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-');
      roleEl.innerText = user.rol;
      roleEl.className = `user-session-role role-${roleSlug}`;
    }

    // Aplicar permisos según el rol
    this.applyRolePermissions(user.rol);

    // Si es Administrador o Admin Escáneres, cargar usuarios del sistema
    if (isAdminLikeRole(user.rol)) {
      DB.loadUsers();
    }

    if (typeof MultiZoneScannerManager !== 'undefined') {
      MultiZoneScannerManager.loadFromSupabase();
      if (MultiZoneScannerManager.canManageScanners()) {
        MultiZoneScannerManager.autoConnectSerialPorts();
        const hasLocal = Object.keys(MultiZoneScannerManager.serialConnections || {}).length > 0 ||
          Object.keys(MultiZoneScannerManager.config.serialAssignments || {}).length > 0;
        if (hasLocal) MultiZoneScannerManager.scheduleCloudSync(450);
      } else {
        MultiZoneScannerManager.syncSettingsUI();
      }
    }

    if (typeof LabelStudio !== 'undefined' && AppState.supabaseClient && AppState.supabaseConnected) {
      LabelStudio.loadTemplatesFromSupabase();
      if (typeof LabelStudio.loadCorrelativosFromSupabase === 'function') {
        LabelStudio.loadCorrelativosFromSupabase();
      }
    }
    if (typeof ObservedScansManager !== 'undefined' && AppState.supabaseClient && AppState.supabaseConnected) {
      ObservedScansManager.loadFromSupabase({ silent: true });
    }
  },

  applyRolePermissions(role) {
    const tabs = document.querySelectorAll('.nav-tab[data-roles]');
    let currentTabAllowed = false;

    tabs.forEach(btn => {
      const allowed = (btn.dataset.roles || '').split(',').map(r => r.trim());
      if (allowed.includes(role)) {
        btn.style.display = '';
        if (btn.dataset.tab === AppState.activeTab) {
          currentTabAllowed = true;
        }
      } else {
        btn.style.display = 'none';
      }
    });

    const operatorView = document.getElementById('operatorScannerView');
    const execView = document.getElementById('executiveStationView');
    const kpiStrip = document.querySelector('.kpi-compact-strip');
    const tabScannerBtn = document.querySelector('.nav-tab[data-tab="tab-scanner"]');
    const audioControls = document.querySelector('.audio-controls');

    const currentCount = document.getElementById('navScannerBadge')?.textContent || '0';
    if (role === 'Ejecutivo') {
      if (operatorView) operatorView.style.display = 'none';
      if (execView) execView.style.display = 'flex';
      if (kpiStrip) kpiStrip.style.display = 'none';
      if (audioControls) audioControls.style.display = 'none';
      if (tabScannerBtn) {
        tabScannerBtn.title = 'Monitoreo Ejecutivo';
        tabScannerBtn.innerHTML = `<span class="nav-tab-main"><i class="fa-solid fa-chart-pie"></i><span class="nav-tab-label">Monitoreo Ejecutivo</span></span><span class="nav-tab-side"><span class="nav-tab-badge" id="navScannerBadge">${escapeHtml(currentCount)}</span><kbd class="ui-kbd">⌘1</kbd></span>`;
      }
    } else {
      if (operatorView) operatorView.style.display = '';
      if (execView) execView.style.display = 'none';
      if (kpiStrip) kpiStrip.style.display = '';
      if (audioControls) audioControls.style.display = '';
      if (tabScannerBtn) {
        tabScannerBtn.title = 'Estación Escáner';
        tabScannerBtn.innerHTML = `<span class="nav-tab-main"><i class="fa-solid fa-barcode"></i><span class="nav-tab-label">Estación Escáner</span></span><span class="nav-tab-side"><span class="nav-tab-badge" id="navScannerBadge">${escapeHtml(currentCount)}</span><kbd class="ui-kbd">⌘1</kbd></span>`;
      }
    }

    // Ocultar o mostrar acciones exclusivas por rol (ej: Devolución de Caja solo Administrativos)
    document.querySelectorAll('[data-roles-action]').forEach(el => {
      const allowed = (el.dataset.rolesAction || '').split(',').map(r => r.trim());
      el.style.display = allowed.includes(role) ? '' : 'none';
    });

    // Ocultar grupos de la barra lateral que no tengan ítems visibles
    document.querySelectorAll('.sidebar-group').forEach(group => {
      const hasVisible = Array.from(group.querySelectorAll('.nav-tab')).some(t => t.style.display !== 'none');
      group.style.display = hasVisible ? '' : 'none';
    });

    // Si el rol actual no tiene acceso a la pestaña que estaba activa, llevar a la adecuada según su perfil
    if (!currentTabAllowed) {
      if (role === 'Encargado Finca' || role === 'Finca' || role === 'Operador Finca') {
        switchTab('tab-finca-movimientos');
      } else {
        switchTab('tab-scanner');
      }
    }

    // Actualizar tableros inmediatamente con la vista apropiada
    updateAllDashboardStats();
    if (typeof MultiZoneScannerManager !== 'undefined') {
      MultiZoneScannerManager.syncSettingsUI();
    }
  },

  logout() {
    localStorage.removeItem(this.sessionKey);
    AppState.currentUser = null;
    AppState.users = [];
    this.showLoginOverlay();
    switchTab('tab-scanner');
    showToast('Sesión cerrada correctamente.', 'info');
  }
};

// ==============================================================================
// 9C. RENDERIZADO Y CONTROL DEL MÓDULO DE USUARIOS (SOLO ADMINISTRADOR)
// ==============================================================================
function renderUsersTable() {
  const tbody = document.getElementById('usersTableBody');
  if (!tbody) return;

  const usersList = AppState.users.length > 0 ? AppState.users : DEFAULT_SYSTEM_USERS;

  if (usersList.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6" style="text-align:center; padding:2rem; color:var(--text-muted);">
          <i class="fa-solid fa-users-slash" style="font-size:1.5rem; margin-bottom:0.5rem; display:block;"></i>
          No hay usuarios registrados.
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = usersList.map(u => {
    const roleClass = `role-${(u.rol || 'usuario').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-')}`;
    const isSelf = AppState.currentUser && AppState.currentUser.username.toLowerCase() === (u.username || '').toLowerCase();
    const createdDate = u.created_at ? new Date(u.created_at).toLocaleDateString('es-AR') : '-';

    return `
      <tr>
        <td>
          <strong style="font-family:var(--font-mono); color:var(--accent-primary); font-size:0.95rem;">${escapeHtml(u.username)}</strong>
          ${isSelf ? '<span class="badge" style="background:var(--accent-light); color:var(--accent-primary); border:1px solid rgba(100,18,213,0.2); font-size:0.65rem; margin-left:0.4rem; font-weight:800; padding:0.15rem 0.5rem; border-radius:12px;">TU SESIÓN</span>' : ''}
        </td>
        <td><strong style="color:var(--text-primary);">${escapeHtml(u.nombre_completo)}</strong></td>
        <td>
          <span class="role-badge ${roleClass}">${escapeHtml(u.rol)}</span>
        </td>
        <td>
          <span class="status-chip ${u.activo !== false ? 'active' : 'inactive'}">
            <span class="dot"></span> ${u.activo !== false ? 'Activo' : 'Inactivo'}
          </span>
        </td>
        <td style="color:var(--text-secondary); font-size:0.85rem;">${createdDate}</td>
        <td style="text-align:right;">
          <div style="display:inline-flex; align-items:center; justify-content:flex-end; gap:0.4rem;">
            <button class="btn-action-sm btn-edit-user" data-user-id="${u.id || u.username}" title="Editar Usuario">
              <i class="fa-solid fa-pen-to-square"></i>
            </button>
            ${!isSelf ? `
              <button class="btn-action-sm ${u.activo !== false ? 'btn-warn' : 'btn-ok'} btn-toggle-user-status" data-user-id="${u.id || u.username}" title="${u.activo !== false ? 'Desactivar acceso' : 'Activar acceso'}">
                <i class="fa-solid ${u.activo !== false ? 'fa-user-xmark' : 'fa-user-check'}"></i>
              </button>
              <button class="btn-action-sm btn-delete-user" data-user-id="${u.id || u.username}" title="Eliminar Usuario">
                <i class="fa-solid fa-trash-can"></i>
              </button>
            ` : ''}
          </div>
        </td>
      </tr>
    `;
  }).join('');

  // Event Listeners de la tabla
  tbody.querySelectorAll('.btn-edit-user').forEach(btn => {
    btn.addEventListener('click', () => openEditUserModal(btn.dataset.userId));
  });

  tbody.querySelectorAll('.btn-toggle-user-status').forEach(btn => {
    btn.addEventListener('click', () => toggleUserStatus(btn.dataset.userId));
  });

  tbody.querySelectorAll('.btn-delete-user').forEach(btn => {
    btn.addEventListener('click', () => confirmDeleteUser(btn.dataset.userId));
  });
}

function openEditUserModal(userIdOrUsername) {
  const modal = document.getElementById('modalUser');
  const title = document.getElementById('modalUserTitle');
  const pwdHint = document.getElementById('userFormPasswordHint');
  const pwdInput = document.getElementById('userFormPassword');

  if (!modal) return;

  const usersList = AppState.users.length > 0 ? AppState.users : DEFAULT_SYSTEM_USERS;
  const user = userIdOrUsername ? usersList.find(u => u.id === userIdOrUsername || u.username === userIdOrUsername) : null;

  if (user) {
    title.innerHTML = '<i class="fa-solid fa-user-pen"></i> Editar Usuario';
    document.getElementById('userFormId').value = user.id || user.username;
    document.getElementById('userFormFullName').value = user.nombre_completo || '';
    document.getElementById('userFormUsername').value = user.username || '';
    document.getElementById('userFormRole').value = user.rol || 'Usuario';
    document.getElementById('userFormActive').checked = user.activo !== false;
    if (pwdInput) pwdInput.value = '';
    if (pwdHint) pwdHint.innerText = 'Dejar en blanco para mantener la contraseña actual.';
  } else {
    title.innerHTML = '<i class="fa-solid fa-user-plus"></i> Nuevo Usuario';
    document.getElementById('userForm').reset();
    document.getElementById('userFormId').value = '';
    document.getElementById('userFormRole').value = 'Usuario';
    document.getElementById('userFormActive').checked = true;
    if (pwdHint) pwdHint.innerText = 'Ingrese una contraseña segura para este usuario.';
  }

  modal.classList.add('open');
}

async function toggleUserStatus(userIdOrUsername) {
  const usersList = AppState.users.length > 0 ? AppState.users : DEFAULT_SYSTEM_USERS;
  const user = usersList.find(u => u.id === userIdOrUsername || u.username === userIdOrUsername);
  if (!user) return;

  user.activo = !user.activo;
  await DB.saveUser(user);
  showToast(`Usuario ${user.username} ${user.activo ? 'activado' : 'desactivado'}.`, 'info');
}

async function confirmDeleteUser(userIdOrUsername) {
  const usersList = AppState.users.length > 0 ? AppState.users : DEFAULT_SYSTEM_USERS;
  const user = usersList.find(u => u.id === userIdOrUsername || u.username === userIdOrUsername);
  if (!user) return;

  if (confirm(`¿Está seguro de eliminar al usuario "${user.username}" (${user.nombre_completo})?`)) {
    await DB.deleteUser(user.id || user.username);
    showToast(`Usuario ${user.username} eliminado.`, 'warning');
  }
}

function syncSettingsInputs() {
  const elTarifa = document.getElementById('cfgTarifaBase');
  if (elTarifa && APP_CONFIG.TARIFA_BASE !== undefined) {
    elTarifa.value = APP_CONFIG.TARIFA_BASE;
  }

  const elTol = document.getElementById('cfgToleranciaDuplicado');
  const elTolPreview = document.getElementById('cfgToleranciaPreview');
  if (elTol && APP_CONFIG.TOLERANCIA_DUPLICADO_MS !== undefined) {
    elTol.value = APP_CONFIG.TOLERANCIA_DUPLICADO_MS;
    if (elTolPreview) {
      const ms = Number(APP_CONFIG.TOLERANCIA_DUPLICADO_MS);
      elTolPreview.textContent = ms === 0 ? '0 ms (Sin espera)' : (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
    }
  }

  const elLinea = document.getElementById('cfgLineaEmpaque');
  if (elLinea && APP_CONFIG.LINEA_EMPAQUE) {
    elLinea.value = APP_CONFIG.LINEA_EMPAQUE;
  }

  const elModoPrueba = document.getElementById('cfgModoPrueba');
  if (elModoPrueba) {
    elModoPrueba.checked = !!APP_CONFIG.MODO_PRUEBA;
  }

  if (typeof MultiZoneScannerManager !== 'undefined') {
    MultiZoneScannerManager.syncSettingsUI();
  }
  if (typeof PickingCatalogConfig !== 'undefined') {
    PickingCatalogConfig.renderSettingsUI();
  }
}


// ==============================================================================
// 12. GESTOR DE INSTALACIÓN PWA (PROMPT DE INSTALACIÓN EN PC & CELULARES)
// ==============================================================================
const PwaInstallManager = window.PwaInstallManager = {
  deferredPrompt: null,

  init() {
    const container = document.getElementById('pwaFloatingContainer');
    const btnInstall = document.getElementById('btnPwaInstall');
    const btnDismiss = document.getElementById('btnPwaDismiss');
    const modalIos = document.getElementById('modalIosInstall');
    const btnCloseIos = document.getElementById('btnCloseIosModal');
    const btnUnderstandIos = document.getElementById('btnUnderstandIos');

    if (!container || !btnInstall) return;

    // Verificar si ya está corriendo instalada como PWA (Modo Standalone)
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || 
                         window.navigator.standalone === true || 
                         document.referrer.includes('android-app://');

    if (isStandalone) {
      container.style.display = 'none';
      return;
    }

    // Verificar si el usuario la descartó en esta sesión
    if (sessionStorage.getItem('vete_pwa_dismissed') === 'true') {
      container.style.display = 'none';
    }

    // Detectar iOS / Safari
    const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;

    // Escuchar el evento estándar de instalación (Chrome Android / Windows PC / Edge)
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this.deferredPrompt = e;
      if (sessionStorage.getItem('vete_pwa_dismissed') !== 'true') {
        container.style.display = 'flex';
      }
    });

    // En iOS Safari, mostrar el botón si no está descartado
    if (isIos && !isStandalone) {
      if (sessionStorage.getItem('vete_pwa_dismissed') !== 'true') {
        container.style.display = 'flex';
      }
    }

    // Clic en el botón flotante de instalación
    btnInstall.addEventListener('click', async () => {
      if (this.deferredPrompt) {
        this.deferredPrompt.prompt();
        const { outcome } = await this.deferredPrompt.userChoice;
        if (outcome === 'accepted') {
          showToast('🎉 ¡Gracias por instalar MAGARETTO!', 'success');
          container.style.display = 'none';
        }
        this.deferredPrompt = null;
      } else if (isIos) {
        if (modalIos) modalIos.style.display = 'flex';
      } else {
        showToast('Para instalar: Haz clic en el ícono de instalación (⊕) en la barra de direcciones de tu navegador.', 'info');
      }
    });

    // Botón de descartar/minimizar
    if (btnDismiss) {
      btnDismiss.addEventListener('click', (e) => {
        e.stopPropagation();
        container.style.display = 'none';
        sessionStorage.setItem('vete_pwa_dismissed', 'true');
      });
    }

    // Cerrar modal iOS
    if (btnCloseIos) btnCloseIos.addEventListener('click', () => { if (modalIos) modalIos.style.display = 'none'; });
    if (btnUnderstandIos) btnUnderstandIos.addEventListener('click', () => { if (modalIos) modalIos.style.display = 'none'; });

    // Cuando la app se instala con éxito
    window.addEventListener('appinstalled', () => {
      container.style.display = 'none';
      showToast('✅ Aplicación instalada correctamente.', 'success');
      this.deferredPrompt = null;
    });
  }
};

// ==============================================================================
// ==============================================================================
// 12B. GESTOR DE DESCARTE (REGISTRO MANUAL Y AUDITORÍA DE CAJAS DESCARTADAS)
// ==============================================================================
const DescarteManager = window.DescarteManager = {
  initialized: false,
  wasteRecords: [],

  saveWasteToLocalStorage() {
    try {
      localStorage.setItem('vete_waste_records', JSON.stringify(this.wasteRecords || []));
    } catch (_) {}
  },

  loadWasteFromLocalStorage() {
    try {
      const cached = localStorage.getItem('vete_waste_records');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (_) {}
    return [];
  },

  isWasteScan(s) {
    if (!s) return false;
    const cal = String(s.codigo_calidad || '').trim().toUpperCase();
    return (
      cal === 'DESCARTE' ||
      cal === 'DS' ||
      String(s.nombre_calidad || '').toLowerCase().includes('descarte') ||
      String(s.nombre_tipo_caja || '').toLowerCase().includes('descarte') ||
      String(s.origen_dispositivo || '').toLowerCase().includes('descarte')
    );
  },

  applyRealtimeChange(eventType, newRec, oldRec) {
    const type = String(eventType || '').toUpperCase();
    if (!Array.isArray(this.wasteRecords)) {
      this.wasteRecords = this.loadWasteFromLocalStorage();
    }

    if (type === 'DELETE') {
      const targetId = oldRec && oldRec.id ? String(oldRec.id) : '';
      if (!targetId) return false;
      const before = this.wasteRecords.length;
      this.wasteRecords = this.wasteRecords.filter(w => w && String(w.id) !== targetId);
      if (this.wasteRecords.length !== before) {
        this.saveWasteToLocalStorage();
        return true;
      }
      return false;
    }

    if (!newRec || !newRec.id) return false;
    const isWaste = this.isWasteScan(newRec);
    const existingIdx = this.wasteRecords.findIndex(w =>
      (typeof DB !== 'undefined' && typeof DB._isMatchingScanRecord === 'function')
        ? DB._isMatchingScanRecord(w, newRec)
        : (w && String(w.id) === String(newRec.id))
    );

    if (isWaste) {
      if (existingIdx >= 0) {
        this.wasteRecords[existingIdx] = { ...this.wasteRecords[existingIdx], ...newRec };
      } else {
        this.wasteRecords.unshift(newRec);
      }
      this.wasteRecords.sort((a, b) => new Date(b.fecha_hora || 0) - new Date(a.fecha_hora || 0));
      if (this.wasteRecords.length > 200) {
        this.wasteRecords = this.wasteRecords.slice(0, 200);
      }
      this.saveWasteToLocalStorage();
      return true;
    }

    if (existingIdx >= 0) {
      this.wasteRecords.splice(existingIdx, 1);
      this.saveWasteToLocalStorage();
      return true;
    }
    return false;
  },

  async loadWasteRecords() {
    if (!this.wasteRecords || this.wasteRecords.length === 0) {
      this.wasteRecords = this.loadWasteFromLocalStorage();
      this.renderTable();
    }

    if (AppState.supabaseClient && AppState.supabaseConnected) {
      try {
        const { data, error } = await AppState.supabaseClient
          .from('registros_cajas')
          .select('*')
          .or('codigo_calidad.eq.DS,codigo_calidad.eq.DESCARTE,nombre_calidad.ilike.%descarte%,origen_dispositivo.ilike.%descarte%')
          .order('fecha_hora', { ascending: false })
          .limit(100);

        if (!error && Array.isArray(data)) {
          this._wasteLoadedFromCloud = true;
          const map = new Map();
          data.forEach(d => map.set(d.id, d));
          (this.wasteRecords || []).forEach(w => {
            if (w.id && !map.has(w.id)) map.set(w.id, w);
          });
          this.wasteRecords = Array.from(map.values()).sort((a, b) => new Date(b.fecha_hora) - new Date(a.fecha_hora));
          this.saveWasteToLocalStorage();
          this.renderTable();
          return this.wasteRecords;
        }
      } catch (e) {
        console.warn('Error cargando registros de descarte desde Supabase:', e);
      }
    }
    return this.wasteRecords;
  },

  getAllEmployees() {
    if (AppState.employees && AppState.employees.length > 0) {
      return AppState.employees;
    }
    const cached = localStorage.getItem('vete_cached_employees');
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) {
          AppState.employees = parsed;
          return parsed;
        }
      } catch (_) {}
    }
    return INITIAL_FALLBACK_EMPLOYEES;
  },

  getLocalDateString(d = new Date()) {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  },

  getLocalTimeString(d = new Date()) {
    const hh = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${min}`;
  },

  init() {
    if (this.initialized) return;
    this.initialized = true;

    this.setupDateAndTimeDefaults(true);
    this.populateEmployees();
    this.setupSearchFilter();
    this.setupForm();
    this.wasteRecords = this.loadWasteFromLocalStorage();
    this.renderTable();
  },

  setupDateAndTimeDefaults(force = false) {
    const dateInput = document.getElementById('wasteDate');
    const timeInput = document.getElementById('wasteTime');
    const todayStr = this.getLocalDateString();
    const nowTimeStr = this.getLocalTimeString();

    if (dateInput && (force || !dateInput.value)) {
      dateInput.value = todayStr;
    }
    if (timeInput && (force || !timeInput.value)) {
      timeInput.value = nowTimeStr;
    }
  },

  populateEmployees(filterText = '') {
    const select = document.getElementById('wasteEmployeeSelect');
    const matchEl = document.getElementById('wasteSearchMatchCount');
    const btnReset = document.getElementById('btnResetWasteSearch');
    if (!select) return;

    const term = (filterText || '').trim().toLowerCase();
    const allEmps = this.getAllEmployees();

    const emps = allEmps.filter(e => {
      if (e.activo === false) return false;
      if (!term) return true;
      const code = String(e.codigo_empleado || '').toLowerCase();
      const name = String(e.nombre_completo || '').toLowerCase();
      const dni = String(e.dni_rut || '').toLowerCase();
      return code.includes(term) || name.includes(term) || dni.includes(term);
    });

    if (btnReset) {
      btnReset.style.display = term ? 'block' : 'none';
    }

    if (emps.length === 0) {
      select.innerHTML = `<option value="" disabled selected>⚠️ No hay personal que coincida con "${escapeHtml(filterText)}"</option>`;
      if (matchEl) matchEl.innerHTML = `<span style="color:#ef4444;"><i class="fa-solid fa-circle-exclamation"></i> 0 personas encontradas</span>`;
      return;
    }

    const currentSelected = select.value;
    const defaultPlaceholder = term 
      ? `-- ${emps.length} personas coincidentes --`
      : `-- Seleccionar Personal (${emps.length} personas) --`;

    let optionsHtml = `<option value="" disabled ${!currentSelected ? 'selected' : ''}>${defaultPlaceholder}</option>`;
    optionsHtml += emps.map((e, idx) => {
      // Si el usuario buscó por texto, auto-seleccionar la primera coincidencia
      const isSelected = (term && idx === 0) || (currentSelected && (e.id === currentSelected || e.codigo_empleado === currentSelected));
      const dniText = e.dni_rut ? ` · DNI: ${escapeHtml(e.dni_rut)}` : '';
      return `
        <option value="${escapeHtml(e.id || e.codigo_empleado)}" ${isSelected ? 'selected' : ''}>
          [${escapeHtml(e.codigo_empleado)}] ${escapeHtml(e.nombre_completo)}${dniText}
        </option>
      `;
    }).join('');

    select.innerHTML = optionsHtml;

    if (matchEl) {
      if (term) {
        matchEl.innerHTML = `<i class="fa-solid fa-circle-check"></i> ${emps.length} ${emps.length === 1 ? 'coincidencia' : 'coincidencias'}: <strong>${escapeHtml(emps[0].nombre_completo)}</strong>`;
      } else {
        matchEl.innerText = `Total: ${emps.length} empacadores en nómina`;
      }
    }
  },

  setupSearchFilter() {
    const searchInput = document.getElementById('wasteEmployeeSearch');
    const btnReset = document.getElementById('btnResetWasteSearch');
    const select = document.getElementById('wasteEmployeeSelect');

    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        this.populateEmployees(e.target.value);
      });

      // Si presionan Enter en el buscador, pasar al campo de cantidad
      searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const qtyInput = document.getElementById('wasteQuantity');
          if (qtyInput) qtyInput.focus();
        }
      });
    }

    if (btnReset) {
      btnReset.addEventListener('click', () => {
        if (searchInput) searchInput.value = '';
        this.populateEmployees('');
        if (searchInput) searchInput.focus();
      });
    }

    if (select) {
      select.addEventListener('change', () => {
        const val = select.value;
        const allEmps = this.getAllEmployees();
        const found = allEmps.find(emp => emp.id === val || emp.codigo_empleado === val);
        if (found && searchInput && !searchInput.value) {
          // Mantener informado al usuario
          const matchEl = document.getElementById('wasteSearchMatchCount');
          if (matchEl) {
            matchEl.innerHTML = `<i class="fa-solid fa-user-check"></i> Seleccionado: <strong>${escapeHtml(found.nombre_completo)}</strong>`;
          }
        }
      });
    }
  },

  setupForm() {
    const form = document.getElementById('formWasteEntry');
    if (!form) return;

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (this._isSubmitting) return;

      const select = document.getElementById('wasteEmployeeSelect');
      const dateInput = document.getElementById('wasteDate');
      const timeInput = document.getElementById('wasteTime');
      const qtyInput = document.getElementById('wasteQuantity');
      const submitBtn = form.querySelector('button[type="submit"]');

      const empVal = select ? select.value : '';
      if (!empVal) {
        showToast('⚠️ Por favor selecciona un empacador del menú desplegable.', 'warning');
        if (select) select.focus();
        return;
      }

      const allEmps = this.getAllEmployees();
      const emp = allEmps.find(e => e.id === empVal || e.codigo_empleado === empVal);
      if (!emp) {
        showToast('⚠️ Empacador no encontrado.', 'error');
        return;
      }

      const dateStr = dateInput && dateInput.value ? dateInput.value : this.getLocalDateString();
      const timeStr = timeInput && timeInput.value ? timeInput.value : this.getLocalTimeString();
      const qty = parseInt(qtyInput ? qtyInput.value : '1', 10);

      if (isNaN(qty) || qty <= 0) {
        showToast('⚠️ La cantidad debe ser al menos 1 caja.', 'warning');
        return;
      }

      this._isSubmitting = true;
      const prevBtnHtml = submitBtn ? submitBtn.innerHTML : '';
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Registrando...';
      }

      try {
        // Determinar turno según hora
        const hour = parseInt(timeStr.split(':')[0], 10) || 12;
        let turno = 'Mañana';
        if (hour >= 14 && hour < 22) turno = 'Tarde';
        else if (hour >= 22 || hour < 6) turno = 'Noche';

        let timestamp;
        try {
          const fullTimeStr = timeStr.length === 5 ? `${timeStr}:00` : timeStr;
          const dtParsed = new Date(`${dateStr}T${fullTimeStr}`);
          timestamp = isNaN(dtParsed.getTime()) ? new Date().toISOString() : dtParsed.toISOString();
        } catch (_) {
          timestamp = new Date().toISOString();
        }

        const now = Date.now();
        const records = [];

        for (let i = 0; i < qty; i++) {
          const rec = {
            id: 'waste_' + now + '_' + i + '_' + Math.random().toString(36).substr(2, 6),
            empleado_id: emp.id,
            codigo_barra_leido: `${emp.codigo_empleado || '0000'}DESC`,
            codigo_empleado_extraido: emp.codigo_empleado || '0000',
            codigo_calidad: 'DS',
            nombre_calidad: 'Descarte',
            codigo_tipo_caja: 'DESCARTE',
            nombre_tipo_caja: 'Descarte',
            empleado_nombre_snapshot: emp.nombre_completo,
            tarifa_aplicada: 0.00,
            fecha_hora: timestamp,
            fecha_dia: dateStr,
            turno: turno,
            linea_empaque: 'Línea Descarte',
            origen_dispositivo: 'Registro Manual Descarte',
            numero_correlativo: ''
          };
          records.push(rec);
        }

        // Guardar cada registro de forma persistente en Supabase y memoria
        for (const rec of records) {
          const saveRes = await DB.recordScan(rec);
          const persisted = (saveRes && saveRes.record) || rec;
          this.applyRealtimeChange('INSERT', persisted, null);
          if (typeof DB !== 'undefined' && typeof DB._adjustEmployeeBoxTotals === 'function') {
            if (!Array.isArray(AppState.historicalScansMeta)) AppState.historicalScansMeta = [];
            if (!AppState.historicalScansMeta.some(r => DB._isMatchingScanRecord(r, persisted))) {
              AppState.historicalScansMeta.unshift(persisted);
              AppState.totalHistoricalScans = (AppState.totalHistoricalScans || 0) + 1;
              DB._adjustEmployeeBoxTotals(persisted, 1);
            }
          }
        }
        this.saveWasteToLocalStorage();

        showToast(`🗑️ Registradas ${qty} ${qty === 1 ? 'caja' : 'cajas'} de descarte para ${emp.nombre_completo}.`, 'success');

        if (qtyInput) qtyInput.value = '1';
        this.setupDateAndTimeDefaults(true); // Refresca con la hora exacta en que se da de alta
        this.renderTable();
        updateAllDashboardStats();

        // Recargar registros frescos de Supabase para obtener IDs oficiales y sincronizar el Tablero
        await this.loadWasteRecords();
        if (typeof DashboardManager !== 'undefined') {
          DashboardManager.loadDataAndRender(true);
        }
      } finally {
        this._isSubmitting = false;
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.innerHTML = prevBtnHtml;
        }
      }
    });
  },

  renderView() {
    this.setupDateAndTimeDefaults(true); // Siempre refresca con la fecha de hoy y hora exacta actual al entrar
    this.populateEmployees();
    if (!this._wasteLoadedFromCloud) {
      this.loadWasteRecords();
    } else {
      this.renderTable();
    }
  },

  renderTable() {
    const tbody = document.getElementById('wasteTableBody');
    const badge = document.getElementById('wasteCountBadge');
    if (!tbody) return;

    // Obtener registros de descarte unificando wasteRecords, todayScans y recentScans
    const allScans = [...(this.wasteRecords || []), ...AppState.todayScans, ...(AppState.recentScans || [])];
    const wasteScans = allScans.filter(s => 
      s.codigo_calidad === 'DESCARTE' || 
      s.codigo_calidad === 'DS' || 
      String(s.nombre_calidad || '').toLowerCase().includes('descarte') ||
      String(s.nombre_tipo_caja || '').toLowerCase().includes('descarte') ||
      String(s.origen_dispositivo || '').toLowerCase().includes('descarte')
    );

    // Desduplicar por ID
    const uniqueMap = new Map();
    wasteScans.forEach(s => {
      if (s.id) uniqueMap.set(s.id, s);
    });
    const uniqueWaste = Array.from(uniqueMap.values()).sort((a, b) => new Date(b.fecha_hora) - new Date(a.fecha_hora));

    if (badge) {
      badge.innerText = `${uniqueWaste.length} ${uniqueWaste.length === 1 ? 'caja de descarte' : 'cajas de descarte'}`;
    }

    if (uniqueWaste.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="7" style="text-align: center; padding: 2.5rem; color: var(--text-muted);">
            <i class="fa-solid fa-trash-can" style="font-size: 2rem; margin-bottom: 0.5rem; display: block; opacity: 0.4;"></i>
            No hay registros de descarte cargados en esta jornada.
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = uniqueWaste.slice(0, 50).map(item => {
      const d = new Date(item.fecha_hora);
      const timeStr = `${d.toLocaleDateString('es-AR')} ${d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
      return `
        <tr>
          <td style="font-family: var(--font-mono); font-size: 0.85rem;">${timeStr}</td>
          <td><strong style="color: var(--text-primary);">${escapeHtml(item.empleado_nombre_snapshot || '-')}</strong></td>
          <td style="font-family: var(--font-mono); color: var(--accent-primary); font-weight: 700;">${escapeHtml(item.codigo_empleado_extraido || '-')}</td>
          <td style="text-align: center; font-weight: 800; color: var(--text-primary);">1 cj</td>
          <td style="text-align: center;">
            <span class="ui-badge ui-badge-danger" style="font-weight:700;">
              <i class="fa-solid fa-trash-can"></i> DESCARTE
            </span>
          </td>
          <td style="font-size: 0.8rem; color: var(--text-secondary);">${escapeHtml(item.origen_dispositivo || 'Manual')}</td>
          <td style="text-align: center;">
            <button type="button" class="btn-action-sm btn-delete-user" onclick="DescarteManager.deleteWasteRecord('${item.id}')" title="Eliminar este registro">
              <i class="fa-solid fa-trash"></i>
            </button>
          </td>
        </tr>
      `;
    }).join('');
  },

  async deleteWasteRecord(recordId) {
    if (!confirm('¿Deseas eliminar este registro de caja de descarte?')) return;

    this.wasteRecords = (this.wasteRecords || []).filter(s => s.id !== recordId);
    this.saveWasteToLocalStorage();
    if (typeof DB !== 'undefined' && typeof DB._removeHistoricalRecords === 'function') {
      DB._removeHistoricalRecords(s => String(s.id) === String(recordId));
    } else {
      AppState.historicalScansMeta = (AppState.historicalScansMeta || []).filter(s => s.id !== recordId);
    }
    AppState.todayScans = AppState.todayScans.filter(s => s.id !== recordId);
    AppState.recentScans = (AppState.recentScans || []).filter(s => s.id !== recordId);
    if (AppState.supabaseClient && AppState.supabaseConnected) {
      try {
        await AppState.supabaseClient.from('registros_cajas').delete().eq('id', recordId);
      } catch (err) {
        console.warn('Error borrando descarte en Supabase:', err);
      }
    }
    showToast('Registro de descarte eliminado.', 'info');
    this.renderTable();
    updateAllDashboardStats();
    if (typeof DashboardManager !== 'undefined') {
      DashboardManager.refreshLiveIfActive();
    }
  }
};

// ==============================================================================
// 13. MOTOR ANALÍTICO DEL TABLERO / DASHBOARD INTEGRAL DE PICKING & ESTADÍSTICAS
// ==============================================================================
const DashboardManager = window.DashboardManager = {
  cachedScans: [],
  filteredScans: [],
  isLoading: false,
  _initialized: false,
  filters: {
    period: 'este_mes',
    dateFrom: '',
    dateTo: '',
    qualities: [], // IDs de calidades configuradas + 'descarte'
    allQualitiesSelected: true,
    calibres: [], // Códigos de calibre (03..10) + 'SIN_CALIBRE'
    allCalibresSelected: true,
    boxTypes: [],
    allBoxTypesSelected: true,
    shift: 'todos',
    zone: 'todas',
    employees: [], // Array de códigos de empacadores seleccionados
    allEmployeesSelected: true, // Flag booleano explícito
    query: ''
  },

  getLocalDateString(d = new Date()) {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  },

  getAllEmployees() {
    if (AppState.employees && AppState.employees.length > 0) {
      return AppState.employees;
    }
    const cached = localStorage.getItem('vete_cached_employees');
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) {
          AppState.employees = parsed;
          return parsed;
        }
      } catch (_) {}
    }
    return INITIAL_FALLBACK_EMPLOYEES;
  },

  init() {
    if (this._initialized) return;
    this._initialized = true;

    // 1. Selector de Período Rápido y Rango de Fechas
    const periodSelect = document.getElementById('dashFilterPeriod');
    const dateFromInput = document.getElementById('dashFilterDateFrom');
    const dateToInput = document.getElementById('dashFilterDateTo');
    const wrapFrom = document.getElementById('dashFilterFromWrap');
    const wrapTo = document.getElementById('dashFilterToWrap');

    const todayStr = this.getLocalDateString();
    if (dateFromInput) dateFromInput.value = todayStr;
    if (dateToInput) dateToInput.value = todayStr;

    this.computeDateRange('este_mes');
    if (periodSelect) periodSelect.value = 'este_mes';

    if (periodSelect) {
      periodSelect.addEventListener('change', (e) => {
        const val = e.target.value;
        this.filters.period = val;
        if (val === 'personalizado') {
          if (wrapFrom) wrapFrom.style.display = 'flex';
          if (wrapTo) wrapTo.style.display = 'flex';
        } else {
          this.computeDateRange(val);
        }
        this.loadDataAndRender();
      });
    }

    if (dateFromInput) {
      dateFromInput.addEventListener('change', (e) => {
        this.filters.dateFrom = e.target.value;
        if (this.filters.period === 'personalizado') {
          this.loadDataAndRender();
        }
      });
    }

    if (dateToInput) {
      dateToInput.addEventListener('change', (e) => {
        this.filters.dateTo = e.target.value;
        if (this.filters.period === 'personalizado') {
          this.loadDataAndRender();
        }
      });
    }

    // 2. Filtro de Turno
    const shiftSelect = document.getElementById('dashFilterShift');
    if (shiftSelect) {
      shiftSelect.addEventListener('change', (e) => {
        this.filters.shift = e.target.value;
        this.applyFiltersAndRender();
      });
    }

    // 2B. Filtro por Zona de Marcado
    const zoneSelect = document.getElementById('dashFilterZone');
    if (zoneSelect) {
      zoneSelect.addEventListener('change', (e) => {
        this.filters.zone = e.target.value;
        this.applyFiltersAndRender();
      });
    }

    // 3. Inicializar Multi-Selects (Calidad, Calibre, Tipo de Envase y Empacador con Buscador)
    this.syncCatalogFilters();
    this.setupMultiSelects();

    // 4. Búsqueda en Vivo (con debounce)
    const searchInput = document.getElementById('dashSearchInput');
    if (searchInput) {
      let debounceTimer = null;
      searchInput.addEventListener('input', (e) => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          this.filters.query = e.target.value.trim().toLowerCase();
          this.applyFiltersAndRender();
        }, 180);
      });
    }

    // 5. Botones de Acción de Cabecera
    const btnRefresh = document.getElementById('btnRefreshDashboard');
    if (btnRefresh) {
      btnRefresh.addEventListener('click', () => {
        showToast('Actualizando datos del tablero...', 'info');
        this.loadDataAndRender(true);
      });
    }

    const btnExportExcel = document.getElementById('btnExportDashboardExcel');
    if (btnExportExcel) {
      btnExportExcel.addEventListener('click', () => this.exportExcel());
    }

    const btnExportCSV = document.getElementById('btnExportDashboardCSV');
    if (btnExportCSV) {
      btnExportCSV.addEventListener('click', () => this.exportCSV());
    }

    const btnPrint = document.getElementById('btnPrintDashboard');
    if (btnPrint) {
      btnPrint.addEventListener('click', () => window.print());
    }

    const btnReset = document.getElementById('btnResetDashboardFilters');
    if (btnReset) {
      btnReset.addEventListener('click', () => this.resetFilters());
    }

    this.populateEmployeeFilter();
  },

  setupMultiSelects() {
    const closeAll = () => {
      document.querySelectorAll('.dash-multiselect-dropdown.open').forEach(d => d.classList.remove('open'));
      document.querySelectorAll('.dash-multiselect-btn.open').forEach(b => b.classList.remove('open'));
    };

    const setupToggle = (btnId, dropId) => {
      const btn = document.getElementById(btnId);
      const drop = document.getElementById(dropId);
      if (btn && drop) {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const wasOpen = drop.classList.contains('open');
          closeAll();
          if (!wasOpen) {
            drop.classList.add('open');
            btn.classList.add('open');
          }
        });
        drop.addEventListener('click', (e) => {
          e.stopPropagation();
        });
      }
    };

    setupToggle('btnDashFilterQuality', 'dropdownDashQuality');
    setupToggle('btnDashFilterCalibre', 'dropdownDashCalibre');
    setupToggle('btnDashFilterBoxType', 'dropdownDashBoxType');
    setupToggle('btnDashFilterEmployee', 'dropdownDashEmployee');

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.dash-multiselect-wrap')) {
        closeAll();
      }
    });

    // Multi-Select Calidad (dinámico)
    const qualList = document.getElementById('listDashQuality');
    if (qualList) {
      qualList.addEventListener('change', () => {
        const allInputs = Array.from(qualList.querySelectorAll('input[type="checkbox"]'));
        const checked = allInputs.filter(c => c.checked).map(c => c.value);
        this.filters.qualities = checked;
        this.filters.allQualitiesSelected = (allInputs.length > 0 && checked.length === allInputs.length);
        this.updateQualityLabel();
        this.applyFiltersAndRender();
      });
    }
    const btnQAll = document.getElementById('btnQualitySelectAll');
    if (btnQAll && qualList) {
      btnQAll.addEventListener('click', () => {
        const allInputs = Array.from(qualList.querySelectorAll('input[type="checkbox"]'));
        allInputs.forEach(c => { c.checked = true; });
        this.filters.qualities = allInputs.map(c => c.value);
        this.filters.allQualitiesSelected = true;
        this.updateQualityLabel();
        this.applyFiltersAndRender();
      });
    }
    const btnQClear = document.getElementById('btnQualityClear');
    if (btnQClear && qualList) {
      btnQClear.addEventListener('click', () => {
        qualList.querySelectorAll('input[type="checkbox"]').forEach(c => { c.checked = false; });
        this.filters.qualities = [];
        this.filters.allQualitiesSelected = false;
        this.updateQualityLabel();
        this.applyFiltersAndRender();
      });
    }

    // Multi-Select Calibre (dinámico 3 al 10)
    const calList = document.getElementById('listDashCalibre');
    if (calList) {
      calList.addEventListener('change', () => {
        const allInputs = Array.from(calList.querySelectorAll('input[type="checkbox"]'));
        const checked = allInputs.filter(c => c.checked).map(c => c.value);
        this.filters.calibres = checked;
        this.filters.allCalibresSelected = (allInputs.length > 0 && checked.length === allInputs.length);
        this.updateCalibreLabel();
        this.applyFiltersAndRender();
      });
    }
    const btnCalAll = document.getElementById('btnCalibreSelectAll');
    if (btnCalAll && calList) {
      btnCalAll.addEventListener('click', () => {
        const allInputs = Array.from(calList.querySelectorAll('input[type="checkbox"]'));
        allInputs.forEach(c => { c.checked = true; });
        this.filters.calibres = allInputs.map(c => c.value);
        this.filters.allCalibresSelected = true;
        this.updateCalibreLabel();
        this.applyFiltersAndRender();
      });
    }
    const btnCalClear = document.getElementById('btnCalibreClear');
    if (btnCalClear && calList) {
      btnCalClear.addEventListener('click', () => {
        calList.querySelectorAll('input[type="checkbox"]').forEach(c => { c.checked = false; });
        this.filters.calibres = [];
        this.filters.allCalibresSelected = false;
        this.updateCalibreLabel();
        this.applyFiltersAndRender();
      });
    }

    // Multi-Select Tipo de Envase
    const boxList = document.getElementById('listDashBoxType');
    if (boxList) {
      boxList.addEventListener('change', () => {
        const allInputs = Array.from(boxList.querySelectorAll('input[type="checkbox"]'));
        const checked = allInputs.filter(c => c.checked).map(c => c.value);
        this.filters.boxTypes = checked;
        this.filters.allBoxTypesSelected = (allInputs.length > 0 && checked.length === allInputs.length);
        this.updateBoxTypeLabel();
        this.applyFiltersAndRender();
      });
    }
    const btnBAll = document.getElementById('btnBoxTypeSelectAll');
    if (btnBAll && boxList) {
      btnBAll.addEventListener('click', () => {
        const allInputs = Array.from(boxList.querySelectorAll('input[type="checkbox"]'));
        allInputs.forEach(c => { c.checked = true; });
        this.filters.boxTypes = allInputs.map(c => c.value);
        this.filters.allBoxTypesSelected = true;
        this.updateBoxTypeLabel();
        this.applyFiltersAndRender();
      });
    }
    const btnBClear = document.getElementById('btnBoxTypeClear');
    if (btnBClear && boxList) {
      btnBClear.addEventListener('click', () => {
        boxList.querySelectorAll('input[type="checkbox"]').forEach(c => { c.checked = false; });
        this.filters.boxTypes = [];
        this.filters.allBoxTypesSelected = false;
        this.updateBoxTypeLabel();
        this.applyFiltersAndRender();
      });
    }

    // Buscador de Empacadores en Menú Desplegable
    const empSearch = document.getElementById('dashPackerSearchInput');
    const empList = document.getElementById('listDashEmployee');
    if (empSearch && empList) {
      empSearch.addEventListener('input', (e) => {
        const term = e.target.value.toLowerCase().trim();
        const items = empList.querySelectorAll('.dash-multiselect-item');
        items.forEach(item => {
          const code = (item.getAttribute('data-code') || '').toLowerCase();
          const name = (item.getAttribute('data-name') || '').toLowerCase();
          if (!term || code.includes(term) || name.includes(term)) {
            item.style.display = 'flex';
          } else {
            item.style.display = 'none';
          }
        });
      });
    }

    if (empList) {
      empList.addEventListener('change', () => {
        const checked = Array.from(empList.querySelectorAll('input[type="checkbox"]:checked')).map(c => c.value);
        const allEmps = this.getAllEmployees();
        this.filters.employees = checked;
        this.filters.allEmployeesSelected = (checked.length === allEmps.length);
        this.updateEmployeeLabel();
        this.applyFiltersAndRender();
      });
    }

    const btnEAll = document.getElementById('btnEmployeeSelectAll');
    if (btnEAll && empList) {
      btnEAll.addEventListener('click', () => {
        empList.querySelectorAll('.dash-multiselect-item').forEach(item => {
          if (item.style.display !== 'none') {
            const cb = item.querySelector('input[type="checkbox"]');
            if (cb) cb.checked = true;
          }
        });
        const checked = Array.from(empList.querySelectorAll('input[type="checkbox"]:checked')).map(c => c.value);
        const allEmps = this.getAllEmployees();
        this.filters.employees = checked;
        this.filters.allEmployeesSelected = true;
        this.updateEmployeeLabel();
        this.applyFiltersAndRender();
      });
    }

    const btnEClear = document.getElementById('btnEmployeeClear');
    if (btnEClear && empList) {
      btnEClear.addEventListener('click', () => {
        empList.querySelectorAll('.dash-multiselect-item').forEach(item => {
          if (item.style.display !== 'none') {
            const cb = item.querySelector('input[type="checkbox"]');
            if (cb) cb.checked = false;
          }
        });
        this.filters.employees = [];
        this.filters.allEmployeesSelected = false;
        this.updateEmployeeLabel();
        this.applyFiltersAndRender();
      });
    }
  },

  syncCatalogFilters() {
    const activeQuals = PickingCatalogConfig.getActiveQualities();
    const qualList = document.getElementById('listDashQuality');
    const allQualItems = [...activeQuals, { id: 'descarte', code: 'DESC', name: 'Descarte', shortName: 'Descarte', badgeClass: 'danger' }];
    if (this.filters.allQualitiesSelected || !this.filters.qualities.length) {
      this.filters.qualities = allQualItems.map(q => q.id);
    }
    if (qualList) {
      const selected = new Set(this.filters.qualities);
      qualList.innerHTML = allQualItems.map(q => `
        <label class="dash-multiselect-item">
          <input type="checkbox" value="${escapeHtml(q.id)}" ${this.filters.allQualitiesSelected || selected.has(q.id) ? 'checked' : ''}>
          <span class="dash-multiselect-item-badge ui-badge-${escapeHtml(q.badgeClass || 'info')}">${escapeHtml(q.code)}</span>
          <span>${escapeHtml(q.name)}</span>
        </label>
      `).join('');
    }
    this.updateQualityLabel();

    const activeCalibres = PickingCatalogConfig.getActiveCalibres();
    const calList = document.getElementById('listDashCalibre');
    const allCalItems = [...activeCalibres, { code: 'SIN_CALIBRE', label: 'Sin Calibre / Legacy', numeric: '-' }];
    if (this.filters.allCalibresSelected || !this.filters.calibres.length) {
      this.filters.calibres = allCalItems.map(c => c.code);
    }
    if (calList) {
      const selectedCal = new Set(this.filters.calibres);
      calList.innerHTML = allCalItems.map(c => `
        <label class="dash-multiselect-item">
          <input type="checkbox" value="${escapeHtml(c.code)}" ${this.filters.allCalibresSelected || selectedCal.has(c.code) ? 'checked' : ''}>
          <span class="dash-multiselect-item-badge">${escapeHtml(c.numeric || c.code)}</span>
          <span>${escapeHtml(c.label)}</span>
        </label>
      `).join('');
    }
    this.updateCalibreLabel();

    const boxSet = new Set(['Caja 10 kgs.', 'Caja 14 kgs.', 'Caja Araña', 'Industria / Granel', 'Descarte']);
    activeQuals.forEach(q => { if (q.defaultBox) boxSet.add(q.defaultBox); });
    const allBoxList = Array.from(boxSet);
    const boxListEl = document.getElementById('listDashBoxType');
    if (this.filters.allBoxTypesSelected || !this.filters.boxTypes.length) {
      this.filters.boxTypes = [...allBoxList];
    }
    if (boxListEl) {
      const selectedBox = new Set(this.filters.boxTypes);
      boxListEl.innerHTML = allBoxList.map(b => `
        <label class="dash-multiselect-item">
          <input type="checkbox" value="${escapeHtml(b)}" ${this.filters.allBoxTypesSelected || selectedBox.has(b) ? 'checked' : ''}>
          <span>${escapeHtml(b)}</span>
        </label>
      `).join('');
    }
    this.updateBoxTypeLabel();

    // Sincronizar encabezados dinámicos de tabla Ranking por Empacador
    const empHeadRow = document.getElementById('dashEmployeesTableHeadRow');
    if (empHeadRow) {
      const qCols = activeQuals.map(q => `<th class="text-center">${escapeHtml(q.shortName || q.name)} (${escapeHtml(q.code)})</th>`).join('');
      empHeadRow.innerHTML = `
        <th class="text-center" style="width: 5%;">#</th>
        <th>Empacador</th>
        <th>Identificación</th>
        <th class="text-center">Total Cajas</th>
        ${qCols}
        <th class="text-center">Descarte</th>
        <th>Calibres y Envases</th>
        <th class="text-center" style="width: 10%;">% Planta</th>
        <th class="text-right">Subtotal Est.</th>
      `;
    }
  },

  updateQualityLabel() {
    const lbl = document.getElementById('labelDashFilterQuality');
    if (!lbl) return;
    const q = this.filters.qualities || [];
    const activeQuals = PickingCatalogConfig.getActiveQualities();
    const totalCount = activeQuals.length + 1;
    if (q.length === 0) {
      lbl.innerText = 'Ninguna seleccionada (0)';
    } else if (this.filters.allQualitiesSelected || q.length >= totalCount) {
      lbl.innerText = 'Todas las Calidades';
    } else {
      const names = q.map(val => {
        if (val === 'descarte') return 'Descarte';
        const found = activeQuals.find(x => x.id === val);
        return found ? `${found.shortName || found.name} (${found.code})` : val;
      });
      lbl.innerText = names.join(', ');
    }
  },

  updateCalibreLabel() {
    const lbl = document.getElementById('labelDashFilterCalibre');
    if (!lbl) return;
    const cals = this.filters.calibres || [];
    const totalCount = PickingCatalogConfig.getActiveCalibres().length + 1;
    if (cals.length === 0) {
      lbl.innerText = 'Ninguno seleccionado (0)';
    } else if (this.filters.allCalibresSelected || cals.length >= totalCount) {
      lbl.innerText = 'Todos (3 al 10)';
    } else if (cals.length <= 3) {
      lbl.innerText = cals.map(c => c === 'SIN_CALIBRE' ? 'Sin cal.' : `Cal. ${c.replace(/^0+/, '') || c}`).join(', ');
    } else {
      lbl.innerText = `${cals.length} calibres selecc.`;
    }
  },

  updateBoxTypeLabel() {
    const lbl = document.getElementById('labelDashFilterBoxType');
    if (!lbl) return;
    const b = this.filters.boxTypes || [];
    const totalOpts = document.querySelectorAll('#listDashBoxType input[type="checkbox"]').length || 5;
    if (b.length === 0) {
      lbl.innerText = 'Ningún envase (0)';
    } else if (this.filters.allBoxTypesSelected || b.length >= totalOpts) {
      lbl.innerText = 'Todos los Envases';
    } else {
      lbl.innerText = b.join(', ');
    }
  },

  updateEmployeeLabel() {
    const lbl = document.getElementById('labelDashFilterEmployee');
    if (!lbl) return;
    const emps = this.filters.employees || [];
    const allEmps = this.getAllEmployees();
    if (this.filters.allEmployeesSelected || (allEmps.length > 0 && emps.length === allEmps.length)) {
      lbl.innerText = 'Todos los Empacadores';
    } else if (emps.length === 0) {
      lbl.innerText = 'Ningún empacador (0)';
    } else if (emps.length === 1) {
      const emp = allEmps.find(e => e.codigo_empleado === emps[0]);
      lbl.innerText = emp ? `${emp.nombre_completo} (${emp.codigo_empleado})` : `Empacador ${emps[0]}`;
    } else {
      lbl.innerText = `${emps.length} empacadores selecc.`;
    }
  },

  populateEmployeeFilter() {
    const empList = document.getElementById('listDashEmployee');
    if (!empList) return;

    const allEmps = this.getAllEmployees();
    if (this.filters.allEmployeesSelected && this.filters.employees.length === 0) {
      this.filters.employees = allEmps.map(e => e.codigo_empleado);
    }
    const selected = new Set(this.filters.employees);

    let html = '';
    allEmps.forEach(emp => {
      const isChecked = this.filters.allEmployeesSelected || selected.has(emp.codigo_empleado);
      html += `
        <label class="dash-multiselect-item" data-code="${escapeHtml(emp.codigo_empleado)}" data-name="${escapeHtml((emp.nombre_completo || '').toLowerCase())}">
          <input type="checkbox" value="${escapeHtml(emp.codigo_empleado)}" ${isChecked ? 'checked' : ''}>
          <span class="dash-multiselect-item-badge">${escapeHtml(emp.codigo_empleado)}</span>
          <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(emp.nombre_completo)}</span>
        </label>
      `;
    });

    if (allEmps.length === 0) {
      html = '<div style="padding:0.75rem; text-align:center; color:var(--text-muted); font-size:0.8rem;">No hay empacadores registrados</div>';
    }

    empList.innerHTML = html;
    this.updateEmployeeLabel();
  },

  computeDateRange(period) {
    const today = new Date();
    const todayStr = this.getLocalDateString(today);

    let startStr = todayStr;
    let endStr = todayStr;

    if (period === 'ayer') {
      const yesterday = new Date(today);
      yesterday.setDate(today.getDate() - 1);
      startStr = this.getLocalDateString(yesterday);
      endStr = startStr;
    } else if (period === 'esta_semana') {
      const currentDay = today.getDay(); // 0 domingo
      const diffToMonday = currentDay === 0 ? -6 : 1 - currentDay;
      const monday = new Date(today);
      monday.setDate(today.getDate() + diffToMonday);
      startStr = this.getLocalDateString(monday);
      endStr = todayStr;
    } else if (period === 'este_mes') {
      const mm = String(today.getMonth() + 1).padStart(2, '0');
      startStr = `${today.getFullYear()}-${mm}-01`;
      endStr = todayStr;
    } else if (period === 'ultimos_30') {
      const d30 = new Date(today);
      d30.setDate(today.getDate() - 29);
      startStr = this.getLocalDateString(d30);
      endStr = todayStr;
    } else if (period === 'todo') {
      startStr = '2024-01-01';
      endStr = todayStr;
    }

    this.filters.dateFrom = startStr;
    this.filters.dateTo = endStr;

    const fromIn = document.getElementById('dashFilterDateFrom');
    const toIn = document.getElementById('dashFilterDateTo');
    if (fromIn) fromIn.value = startStr;
    if (toIn) toIn.value = endStr;
  },

  resetFilters() {
    this.filters.period = 'este_mes';
    this.filters.allQualitiesSelected = true;
    this.filters.allCalibresSelected = true;
    this.filters.allBoxTypesSelected = true;
    this.filters.shift = 'todos';
    this.filters.zone = 'todas';
    this.filters.allEmployeesSelected = true;
    this.filters.employees = this.getAllEmployees().map(e => e.codigo_empleado);
    this.filters.query = '';

    const pSel = document.getElementById('dashFilterPeriod');
    if (pSel) pSel.value = 'este_mes';
    const sSel = document.getElementById('dashFilterShift');
    if (sSel) sSel.value = 'todos';
    const zSel = document.getElementById('dashFilterZone');
    if (zSel) zSel.value = 'todas';
    const sIn = document.getElementById('dashSearchInput');
    if (sIn) sIn.value = '';

    this.filters.qualities = [];
    this.filters.calibres = [];
    this.filters.boxTypes = [];
    this.syncCatalogFilters();

    const empList = document.getElementById('listDashEmployee');
    if (empList) {
      empList.querySelectorAll('input[type="checkbox"]').forEach(c => { c.checked = true; });
      empList.querySelectorAll('.dash-multiselect-item').forEach(i => { i.style.display = 'flex'; });
    }
    const empSearch = document.getElementById('dashPackerSearchInput');
    if (empSearch) empSearch.value = '';
    this.updateEmployeeLabel();

    const wrapFrom = document.getElementById('dashFilterFromWrap');
    const wrapTo = document.getElementById('dashFilterToWrap');
    if (wrapFrom) wrapFrom.style.display = 'none';
    if (wrapTo) wrapTo.style.display = 'none';

    this.computeDateRange('este_mes');
    this.loadDataAndRender();
    showToast('Filtros restablecidos.', 'info');
  },

  switchToMonth() {
    this.filters.period = 'este_mes';
    const pSel = document.getElementById('dashFilterPeriod');
    if (pSel) pSel.value = 'este_mes';
    const wrapFrom = document.getElementById('dashFilterFromWrap');
    const wrapTo = document.getElementById('dashFilterToWrap');
    if (wrapFrom) wrapFrom.style.display = 'none';
    if (wrapTo) wrapTo.style.display = 'none';
    this.computeDateRange('este_mes');
    this.loadDataAndRender();
  },

  switchToAll() {
    this.filters.period = 'todo';
    const pSel = document.getElementById('dashFilterPeriod');
    if (pSel) pSel.value = 'todo';
    const wrapFrom = document.getElementById('dashFilterFromWrap');
    const wrapTo = document.getElementById('dashFilterToWrap');
    if (wrapFrom) wrapFrom.style.display = 'none';
    if (wrapTo) wrapTo.style.display = 'none';
    this.computeDateRange('todo');
    this.loadDataAndRender();
  },

  async renderView() {
    this.init();
    this.populateEmployeeFilter();
    await this.loadDataAndRender(true);
  },

  async loadDataAndRender(forceRemote = false) {
    if (this.isLoading) {
      this._pendingReload = true;
      this._pendingForceRemote = Boolean(this._pendingForceRemote || forceRemote);
      return;
    }
    this.isLoading = true;
    this._pendingReload = false;
    this._pendingForceRemote = false;

    const badge = document.getElementById('dashFilteredCountBadge');
    if (badge) badge.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Cargando...';

    try {
      if (this.filters.period === 'hoy' && !forceRemote && AppState.todayScans.length > 0) {
        this.cachedScans = [...AppState.todayScans];
      } else if (AppState.supabaseConnected && AppState.supabaseClient) {
        const dateFrom = this.filters.dateFrom;
        const dateTo = this.filters.dateTo;
        const { data, error } = await DB.fetchAllSupabaseRows(() =>
          AppState.supabaseClient
            .from('registros_cajas')
            .select('*')
            .gte('fecha_dia', dateFrom)
            .lte('fecha_dia', dateTo)
            .order('fecha_hora', { ascending: false })
        );
        if (!error && data) {
          this.cachedScans = data;
          if (this.filters.period === 'hoy') {
            AppState.todayScans = data;
          }
        } else {
          console.warn('Error trayendo datos de Supabase para el tablero:', error);
          if (this.filters.period === 'hoy') {
            this.cachedScans = [...AppState.todayScans];
          }
        }
      } else {
        this.cachedScans = [...AppState.todayScans];
      }

      this.applyFiltersAndRender();
    } catch (err) {
      console.error('Error cargando estadísticas para el dashboard:', err);
    } finally {
      this.isLoading = false;
      if (this._pendingReload) {
        const nextForce = this._pendingForceRemote;
        this._pendingReload = false;
        this._pendingForceRemote = false;
        this.loadDataAndRender(nextForce);
      }
    }
  },

  refreshLiveIfActive() {
    if (this.filters.period === 'hoy') {
      this.cachedScans = [...AppState.todayScans];
      this.applyFiltersAndRender();
    } else {
      this.loadDataAndRender(true);
    }
  },

  applyFiltersAndRender() {
    let list = [...this.cachedScans];

    // 1. Filtro por Calidades (Multi-selección dinámica)
    if (!this.filters.allQualitiesSelected) {
      if (!this.filters.qualities || this.filters.qualities.length === 0) {
        list = [];
      } else {
        const qualSet = new Set(this.filters.qualities);
        list = list.filter(s => {
          const det = PickingCatalogConfig.extractRecordDetails(s);
          return qualSet.has(det.qualityId);
        });
      }
    }

    // 1B. Filtro por Calibre (3 al 10)
    if (!this.filters.allCalibresSelected) {
      if (!this.filters.calibres || this.filters.calibres.length === 0) {
        list = [];
      } else {
        const calSet = new Set(this.filters.calibres.map(c => c.toUpperCase()));
        list = list.filter(s => {
          const det = PickingCatalogConfig.extractRecordDetails(s);
          const code = (det.calibreCode || '').toUpperCase();
          if (!code || code === '00') return calSet.has('SIN_CALIBRE');
          return calSet.has(code) || calSet.has(code.padStart(2, '0'));
        });
      }
    }

    // 2. Filtro por Tipo de Envase (Multi-selección)
    if (!this.filters.allBoxTypesSelected) {
      if (!this.filters.boxTypes || this.filters.boxTypes.length === 0) {
        list = [];
      } else {
        const boxSet = new Set(this.filters.boxTypes.map(b => b.toLowerCase()));
        list = list.filter(s => {
          const boxName = String(s.nombre_tipo_caja || '').toLowerCase();
          return Array.from(boxSet).some(bt => boxName.includes(bt) || (bt.includes('14') && (boxName.includes('14') || boxName.includes('13'))) || (bt.includes('descarte') && String(s.codigo_calidad || '').includes('DS')));
        });
      }
    }

    // 3. Filtro por Turno
    if (this.filters.shift !== 'todos') {
      list = list.filter(s => {
        const shift = this.resolveShift(s);
        return shift === this.filters.shift;
      });
    }

    // 3B. Filtro por Zona de Marcado
    if (this.filters.zone && this.filters.zone !== 'todas') {
      const targetZone = this.filters.zone.toLowerCase();
      list = list.filter(s => {
        const linea = String(s.linea_empaque || '').toLowerCase();
        const origen = String(s.origen_dispositivo || '').toLowerCase();
        return linea.includes(targetZone) || origen.includes(targetZone);
      });
    }

    // 4. Filtro por Empacador (Multi-selección)
    if (!this.filters.allEmployeesSelected) {
      if (!this.filters.employees || this.filters.employees.length === 0) {
        list = [];
      } else {
        const selectedCodes = new Set(this.filters.employees.map(c => String(c).toUpperCase()));
        list = list.filter(s => {
          const empCode = String(s.codigo_empleado_extraido || extractEmpCodeFromRecord(s)).toUpperCase();
          return selectedCodes.has(empCode);
        });
      }
    }

    // 5. Filtro por Búsqueda de Texto en Vivo (incluye Correlativo, Calibre, Empacador, Calidad y Barra)
    if (this.filters.query) {
      const q = this.filters.query.replace(/^#/, '');
      list = list.filter(s => {
        const det = PickingCatalogConfig.extractRecordDetails(s);
        const barcode = String(s.codigo_barra_leido || '').toLowerCase();
        const empName = String(s.empleado_nombre_snapshot || '').toLowerCase();
        const empCode = String(det.empCode || '').toLowerCase();
        const corr = String(det.correlativo || '').toLowerCase();
        const calibreTxt = `${det.calibreCode} ${det.calibreLabel}`.toLowerCase();
        const qualTxt = `${det.qualityCode} ${det.qualityName}`.toLowerCase();
        const envase = String(s.nombre_tipo_caja || '').toLowerCase();
        return barcode.includes(q) || empName.includes(q) || empCode.includes(q) || corr.includes(q) || calibreTxt.includes(q) || qualTxt.includes(q) || envase.includes(q);
      });
    }

    this.filteredScans = list;

    // Actualizar Contador en Badge
    const badge = document.getElementById('dashFilteredCountBadge');
    if (badge) {
      const word = list.length === 1 ? 'caja encontrada' : 'cajas encontradas';
      badge.innerHTML = `<i class="fa-solid fa-filter"></i> ${list.length.toLocaleString('es-AR')} ${word}`;
    }

    // Notificación inteligente si hoy está en 0 pero hay histórico guardado en Supabase
    const noticeEl = document.getElementById('dashPeriodNotice');
    if (noticeEl) {
      if (this.cachedScans.length === 0 && AppState.totalHistoricalScans > 0 && this.filters.period === 'hoy') {
        noticeEl.innerHTML = `
          <div class="ui-notice-banner">
            <div class="ui-notice-banner-text">
              <i class="fa-solid fa-circle-info"></i>
              <span>Hoy es una nueva jornada y aún no hay cajas escaneadas. Hay <strong>${AppState.totalHistoricalScans} cajas</strong> guardadas en la base de datos de este mes.</span>
            </div>
            <button type="button" class="btn-primary btn-sm" onclick="DashboardManager.switchToMonth()">
              <i class="fa-solid fa-calendar-days"></i> Ver Mes Actual (${AppState.totalHistoricalScans} cajas)
            </button>
          </div>
        `;
        noticeEl.style.display = 'block';
      } else {
        noticeEl.innerHTML = '';
        noticeEl.style.display = 'none';
      }
    }

    // Renderizar subcomponentes
    this.renderKPIs(list);
    this.renderQualityEnvaseMatrix(list);
    this.renderCalibreBreakdown(list);
    this.renderShiftDistribution(list);
    this.renderHourlyChart(list);
    this.renderEmployeeTable(list);
    this.renderAuditTable(list);
  },

  resolveShift(scan) {
    if (scan.turno) {
      const t = String(scan.turno).toLowerCase();
      if (t.includes('mañ') || t.includes('man')) return 'manana';
      if (t.includes('tar')) return 'tarde';
      if (t.includes('noc')) return 'noche';
    }
    const d = new Date(scan.fecha_hora || Date.now());
    const h = d.getHours();
    if (h >= 6 && h < 14) return 'manana';
    if (h >= 14 && h < 22) return 'tarde';
    return 'noche';
  },

  renderKPIs(scans) {
    const total = scans.length;

    let totalCost = 0;
    let totalKg = 0;
    let manualWasteCount = 0;
    let descarteCount = 0;
    const empCounts = new Map();
    const activeQuals = PickingCatalogConfig.getActiveQualities();
    const qualCounts = {};
    activeQuals.forEach(q => { qualCounts[q.id] = 0; });

    const empRateMap = new Map();
    if (Array.isArray(AppState.employees)) {
      AppState.employees.forEach(e => {
        if (e && e.codigo_empleado) {
          empRateMap.set(String(e.codigo_empleado), parseFloat(e.tarifa_personalizada) || APP_CONFIG.TARIFA_BASE);
        }
      });
    }

    scans.forEach(s => {
      const det = PickingCatalogConfig.extractRecordDetails(s);
      const boxName = String(s.nombre_tipo_caja || det.boxName || '').toLowerCase();
      const originStr = String(s.origen_dispositivo || '').toLowerCase();
      const empCode = det.empCode;
      const empName = s.empleado_nombre_snapshot || 'Empacador ' + empCode;

      if (det.qualityId === 'descarte') {
        descarteCount++;
        if (originStr.includes('manual') || String(s.codigo_calidad || '').toUpperCase() === 'DS') {
          manualWasteCount++;
        }
      } else {
        qualCounts[det.qualityId] = (qualCounts[det.qualityId] || 0) + 1;
        const rate = parseFloat(s.tarifa_aplicada) || empRateMap.get(String(empCode)) || APP_CONFIG.TARIFA_BASE;
        totalCost += rate;

        let kg = 10;
        if (boxName.includes('14')) kg = 14;
        else if (boxName.includes('13')) kg = 13;
        else if (boxName.includes('20')) kg = 20;
        else if (boxName.includes('8')) kg = 8;
        totalKg += kg;
      }

      const key = `${empCode}__${empName}`;
      empCounts.set(key, (empCounts.get(key) || 0) + 1);
    });

    const cat1Count = qualCounts['cat1'] || qualCounts[activeQuals[0]?.id] || 0;
    const cat2Count = qualCounts['cat2'] || qualCounts[activeQuals[1]?.id] || 0;
    const aranaCount = qualCounts['arana'] || qualCounts[activeQuals[2]?.id] || 0;
    const industriaCount = qualCounts['industria'] || qualCounts[activeQuals[3]?.id] || 0;

    const primeraPct = total > 0 ? Math.round((cat1Count / total) * 100) : 0;
    const aranaPct = total > 0 ? Math.round((aranaCount / total) * 100) : 0;
    const descartePct = total > 0 ? Math.round((descarteCount / total) * 100) : 0;
    const validPct = total > 0 ? Math.round(((total - descarteCount) / total) * 100) : 0;
    const activeEmps = empCounts.size;
    const avgBoxes = activeEmps > 0 ? Math.round(total / activeEmps) : 0;

    let boxesPerHour = 0;
    const timestamps = scans.map(s => new Date(s.fecha_hora).getTime()).filter(t => !isNaN(t));
    if (total > 1 && timestamps.length > 1) {
      const minT = Math.min(...timestamps);
      const maxT = Math.max(...timestamps);
      const hours = (maxT - minT) / (1000 * 60 * 60);
      boxesPerHour = hours > 0.08 ? Math.round(total / hours) : Math.round(total * 8);
    } else if (total > 0) {
      boxesPerHour = total === 1 ? 12 : total;
    }

    let topName = '-';
    let topBoxes = 0;
    empCounts.forEach((count, key) => {
      if (count > topBoxes) {
        topBoxes = count;
        topName = key.split('__')[1] || key;
      }
    });

    const qualityScore = total > 0
      ? ((cat1Count * 1.0 + cat2Count * 0.75 + aranaCount * 0.4 + industriaCount * 0.25) / total).toFixed(2)
      : '0.00';

    setElementText('dashKpiTotalBoxes', total.toLocaleString('es-AR'));
    setElementText('dashKpiDescarteBoxes', descarteCount.toLocaleString('es-AR'));
    setElementText('dashKpiAranaBoxes', aranaCount.toLocaleString('es-AR'));
    setElementText('dashKpiAranaPct', `${aranaPct}%`);
    setElementText('dashKpiDescartePct', `${descartePct}%`);
    setElementText('dashKpiPrimeraPct', total > 0 ? `<i class="fa-solid fa-arrow-up"></i> ${primeraPct}%` : '0%');
    setElementText('dashKpiActiveEmployees', activeEmps);
    setElementText('dashKpiAvgBoxesPerEmp', `Promedio: ${avgBoxes} cj/empacador`);
    setElementText('dashKpiBoxesPerHour', boxesPerHour.toLocaleString('es-AR'));
    setElementText('dashKpiTopPackerName', topBoxes > 0 ? escapeHtml(topName) : '-');
    setElementText('dashKpiTopPackerCount', topBoxes > 0 ? `${topBoxes.toLocaleString('es-AR')} cajas registradas` : '0 cajas registradas');
    setElementText('dashBentoDeltaBoxes', `<i class="fa-solid fa-arrow-up"></i> ${validPct}% válidas`);
    setElementText('dashBentoTotalCost', `$ ${Math.round(totalCost).toLocaleString('es-AR')}`);
    setElementText('dashBentoTarifaTag', `$${Math.round(APP_CONFIG.TARIFA_BASE)} base`);
    setElementText('dashBentoWasteManual', (manualWasteCount || descarteCount).toLocaleString('es-AR'));
    setElementText('dashBentoQualityIndex', qualityScore);
    setElementText('dashBentoTopEmpTotal', total.toLocaleString('es-AR'));
    setElementText('dashBentoTotalKg', totalKg.toLocaleString('es-AR'));

    // Renderizar lista dinámica de Calidades en Card 6 (Categoría 1, Cat 2, Arañadita, Industria)
    const qualKvEl = document.getElementById('dashBentoQualityKvList');
    if (qualKvEl) {
      qualKvEl.innerHTML = activeQuals.map((q, idx) => {
        const cnt = qualCounts[q.id] || 0;
        const pct = total > 0 ? Math.round((cnt / total) * 100) : 0;
        return `
          <div class="bento-kv-row${idx === 0 ? ' is-primary' : ''}">
            <span class="bento-kv-label">${escapeHtml(q.name)} (${escapeHtml(q.code)})</span>
            <span class="bento-kv-val">${cnt.toLocaleString('es-AR')} <small style="opacity:0.65;">(${pct}%)</small></span>
          </div>
        `;
      }).join('');
    }

    // Strip de 28 ticks operativos (Card 2)
    const ticksEl = document.getElementById('dashUptimeTicks');
    if (ticksEl) {
      const slotCount = 28;
      const slotTotals = new Array(slotCount).fill(0);
      const slotWaste = new Array(slotCount).fill(0);
      if (timestamps.length > 0) {
        const minT = Math.min(...timestamps);
        const maxT = Math.max(...timestamps);
        const span = Math.max(maxT - minT, 1);
        scans.forEach(s => {
          const ts = new Date(s.fecha_hora).getTime();
          if (isNaN(ts)) return;
          const idx = Math.min(slotCount - 1, Math.floor(((ts - minT) / span) * slotCount));
          slotTotals[idx]++;
          const c = String(s.codigo_calidad || '').trim();
          const n = String(s.nombre_calidad || '').toLowerCase();
          if (c === 'DESCARTE' || c === 'DS' || n.includes('descarte')) slotWaste[idx]++;
        });
      }
      const maxSlot = Math.max(...slotTotals, 1);
      ticksEl.innerHTML = slotTotals.map((cnt, idx) => {
        let cls = 'bento-tick';
        if (cnt > 0) {
          const isAnomaly = (slotWaste[idx] > 0 && slotWaste[idx] >= cnt * 0.25) || (cnt >= maxSlot * 0.9 && total > 5);
          cls += isAnomaly ? ' amber' : ' active';
        }
        return `<span class="${cls}" title="Tramo ${idx + 1}: ${cnt} cajas"></span>`;
      }).join('');
    }

    // Sparkline de 12 barras redondeadas (Card 3)
    const sparkEl = document.getElementById('dashCostSparkline');
    if (sparkEl) {
      const bars = new Array(12).fill(0);
      if (timestamps.length > 0) {
        const minT = Math.min(...timestamps);
        const maxT = Math.max(...timestamps);
        const span = Math.max(maxT - minT, 1);
        scans.forEach(s => {
          const ts = new Date(s.fecha_hora).getTime();
          if (isNaN(ts)) return;
          const idx = Math.min(11, Math.floor(((ts - minT) / span) * 12));
          bars[idx]++;
        });
      }
      const maxBar = Math.max(...bars, 1);
      sparkEl.innerHTML = bars.map((val, idx) => {
        const h = total > 0 ? Math.max(26, Math.round((val / maxBar) * 100)) : (30 + ((idx * 11) % 36));
        const curCls = idx === 11 ? ' current' : '';
        return `<div class="bento-pill-bar${curCls}" style="height: ${h}%;" title="${val} cajas en segmento ${idx + 1}"></div>`;
      }).join('');
    }

    // Trazas Recientes en Vivo (Card 5)
    const tracesEl = document.getElementById('dashBentoRecentTraces');
    if (tracesEl) {
      const recent = scans.slice(0, 3);
      if (recent.length === 0) {
        tracesEl.innerHTML = `<div class="bento-empty-mini">Sin actividad registrada en este período.</div>`;
      } else {
        const maxEmp = Math.max(topBoxes, 1);
        tracesEl.innerHTML = recent.map((s, idx) => {
          const rawCode = String(s.codigo_barra_leido || '000000');
          const shortCode = rawCode.length > 8 ? `pk_${rawCode.slice(-6)}` : `pk_${rawCode}`;
          const empCode = s.codigo_empleado_extraido || extractEmpCodeFromRecord(s);
          const empName = s.empleado_nombre_snapshot || `Emp. ${empCode}`;
          const empTotal = empCounts.get(`${empCode}__${empName}`) || 1;
          const barPct = Math.max(16, Math.min(100, Math.round((empTotal / maxEmp) * 100)));
          const calCode = String(s.codigo_calidad || '').trim();
          const calName = String(s.nombre_calidad || '').toLowerCase();
          const isWaste = calCode === 'DESCARTE' || calCode === 'DS' || calName.includes('descarte');
          const dotCls = isWaste ? 'red' : 'green';
          const dt = new Date(s.fecha_hora || Date.now());
          const timeStr = isNaN(dt.getTime()) ? '--:--' : dt.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

          return `
            <div class="bento-trace-row${idx === 0 ? ' is-first' : ''}">
              <span class="bento-dot ${dotCls}"></span>
              <span class="bento-trace-code">${escapeHtml(shortCode)}</span>
              <span class="bento-trace-name">${escapeHtml(empName)}</span>
              <div class="bento-slim-track">
                <div class="bento-slim-fill${idx === 0 ? ' lead' : ''}" style="width: ${barPct}%;"></div>
              </div>
              <span class="bento-trace-time">${timeStr}</span>
            </div>
          `;
        }).join('');
      }
    }

    // Top Empacadores en Barras Horizontales (Card 7)
    const packerBarsEl = document.getElementById('dashBentoPackerBars');
    if (packerBarsEl) {
      const sortedTop = Array.from(empCounts.entries())
        .map(([k, count]) => ({ name: k.split('__')[1] || k, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 4);

      if (sortedTop.length === 0) {
        packerBarsEl.innerHTML = `<div class="bento-empty-mini">Sin empacadores con picking en este rango.</div>`;
      } else {
        const leaderCount = Math.max(sortedTop[0].count, 1);
        packerBarsEl.innerHTML = sortedTop.map((emp, idx) => {
          const pctW = Math.max(8, Math.round((emp.count / leaderCount) * 100));
          return `
            <div class="bento-packer-row${idx === 0 ? ' is-first' : ''}">
              <span class="bento-packer-name">${escapeHtml(emp.name)}</span>
              <div class="bento-slim-track">
                <div class="bento-slim-fill${idx === 0 ? ' lead' : ''}" style="width: ${pctW}%;"></div>
              </div>
              <span class="bento-packer-count">${emp.count.toLocaleString('es-AR')}</span>
            </div>
          `;
        }).join('');
      }
    }
  },

  renderQualityEnvaseMatrix(scans) {
    const container = document.getElementById('dashMatrixContainer');
    const segBar = document.getElementById('dashBentoSegmentedBar');
    if (!container) return;

    const total = scans.length;
    const comboMap = new Map();
    const paletteDots = ['blue', 'cobalt', 'muted', 'dim'];
    const paletteHex = ['#60A5FA', '#3B82F6', '#8B5CF6', '#F59E0B'];

    scans.forEach(s => {
      const det = PickingCatalogConfig.extractRecordDetails(s);
      const label = det.qualityId === 'descarte'
        ? 'Descarte'
        : `${det.qualityShort} · ${det.boxName}`;
      comboMap.set(label, (comboMap.get(label) || 0) + 1);
    });

    let ranked = Array.from(comboMap.entries())
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 4);

    if (ranked.length === 0) {
      ranked = PickingCatalogConfig.getActiveQualities().slice(0, 4).map(q => ({
        label: `${q.shortName} · ${q.defaultBox}`,
        count: 0
      }));
    }

    container.innerHTML = ranked.map((c, idx) => {
      const pct = total > 0 ? Math.round((c.count / total) * 100) : 0;
      return `
        <div class="bento-bd-item${idx === 0 ? ' is-first' : ''}" title="${c.count} cajas (${pct}%)">
          <span class="bento-bd-left">
            <span class="bento-dot ${paletteDots[idx % paletteDots.length]}"></span>
            <span>${escapeHtml(c.label)}</span>
          </span>
          <span class="bento-bd-pct">${pct}%</span>
        </div>
      `;
    }).join('');

    if (segBar) {
      if (total <= 0) {
        segBar.innerHTML = `<div class="bento-seg-piece" style="width: 100%; background: #27272A;"></div>`;
      } else {
        segBar.innerHTML = ranked.map((c, idx) => {
          const pct = Math.max(c.count > 0 ? 3 : 0, (c.count / total) * 100);
          return pct > 0
            ? `<div class="bento-seg-piece" style="width: ${pct.toFixed(1)}%; background: ${paletteHex[idx % paletteHex.length]};" title="${escapeHtml(c.label)}: ${c.count} cajas"></div>`
            : '';
        }).join('');
      }
    }
  },

  renderCalibreBreakdown(scans) {
    const container = document.getElementById('dashCalibreBreakdown');
    const badge = document.getElementById('dashCalibreTotalBadge');
    if (!container) return;

    const activeCalibres = PickingCatalogConfig.getActiveCalibres();
    const calCounts = new Map();
    activeCalibres.forEach(c => calCounts.set(c.code, 0));
    let sinCalibre = 0;

    scans.forEach(s => {
      const det = PickingCatalogConfig.extractRecordDetails(s);
      if (det.calibreCode && det.calibreCode !== '00') {
        const norm = activeCalibres.find(c => c.code === det.calibreCode || c.numeric === det.calibreCode.replace(/^0+/, ''))?.code || det.calibreCode;
        calCounts.set(norm, (calCounts.get(norm) || 0) + 1);
      } else {
        sinCalibre++;
      }
    });

    const totalWithCal = scans.length - sinCalibre;
    if (badge) {
      badge.textContent = `${totalWithCal.toLocaleString('es-AR')} con calibre · ${sinCalibre.toLocaleString('es-AR')} sin calibre`;
    }

    const maxCnt = Math.max(...Array.from(calCounts.values()), 1);
    const total = Math.max(scans.length, 1);

    container.innerHTML = Array.from(calCounts.entries()).map(([code, cnt]) => {
      const meta = activeCalibres.find(c => c.code === code) || { label: `Calibre ${code}`, numeric: code };
      const pct = scans.length > 0 && total > 0 ? Math.round((cnt / total) * 100) : 0;
      const barPct = cnt > 0 ? Math.max(10, Math.round((cnt / maxCnt) * 100)) : 0;
      return `
        <div class="calibre-stat-pill" style="background:var(--bg-elevated, rgba(255,255,255,0.03)); border:1px solid var(--border-color, rgba(255,255,255,0.08)); border-radius:10px; padding:10px 12px; display:flex; flex-direction:column; gap:6px;">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <span style="font-weight:700; font-size:0.85rem; color:var(--text-primary);">${escapeHtml(meta.label)}</span>
            <span class="ui-badge ui-badge-info" style="font-family:var(--font-mono); font-size:0.72rem;">${escapeHtml(code)}</span>
          </div>
          <div style="display:flex; align-items:baseline; justify-content:space-between;">
            <strong style="font-size:1.25rem; font-family:var(--font-mono); color:var(--text-primary);">${cnt.toLocaleString('es-AR')}</strong>
            <span style="font-size:0.75rem; color:var(--text-muted);">${pct}%</span>
          </div>
          <div style="height:4px; border-radius:4px; background:rgba(148,163,184,0.18); overflow:hidden;">
            <div style="height:100%; width:${barPct}%; background:var(--accent-primary, #3B82F6); border-radius:4px;"></div>
          </div>
        </div>
      `;
    }).join('');
  },

  renderShiftDistribution(scans) {
    const container = document.getElementById('dashShiftContainer');
    if (!container) return;

    const total = scans.length;
    let manana = 0;
    let tarde = 0;
    let noche = 0;

    scans.forEach(s => {
      const shift = this.resolveShift(s);
      if (shift === 'manana') manana++;
      else if (shift === 'tarde') tarde++;
      else noche++;
    });

    const pctM = total > 0 ? Math.round((manana / total) * 100) : 0;
    const pctT = total > 0 ? Math.round((tarde / total) * 100) : 0;
    const pctN = total > 0 ? Math.round((noche / total) * 100) : 0;

    container.innerHTML = `
      <span class="bento-shift-chip">Mañana <strong>${manana.toLocaleString('es-AR')}</strong> (${pctM}%)</span>
      <span class="bento-shift-chip">Tarde <strong>${tarde.toLocaleString('es-AR')}</strong> (${pctT}%)</span>
      <span class="bento-shift-chip">Noche <strong>${noche.toLocaleString('es-AR')}</strong> (${pctN}%)</span>
    `;
  },

  renderHourlyChart(scans) {
    const chart = document.getElementById('dashHourlyChart');
    if (!chart) return;

    const dayNames = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
    const timestamps = scans.map(s => new Date(s.fecha_hora).getTime()).filter(t => !isNaN(t));
    const anchorDate = timestamps.length > 0 ? new Date(Math.max(...timestamps)) : new Date();
    const todayDate = new Date();
    const anchorDayStart = new Date(anchorDate.getFullYear(), anchorDate.getMonth(), anchorDate.getDate());
    const todayDayStart = new Date(todayDate.getFullYear(), todayDate.getMonth(), todayDate.getDate());

    const rows = [];
    const keyToRowIdx = new Map();
    for (let offset = 4; offset >= 0; offset--) {
      const d = new Date(anchorDayStart);
      d.setDate(anchorDayStart.getDate() - offset);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const dayNum = String(d.getDate()).padStart(2, '0');
      const key = `${y}-${m}-${dayNum}`;
      const isActualToday = d.getTime() === todayDayStart.getTime();
      const label = (offset === 0 && isActualToday) ? 'Hoy' : (offset === 0 ? `${dayNum}/${m}` : dayNames[d.getDay()]);
      keyToRowIdx.set(key, rows.length);
      rows.push({
        label,
        isLast: offset === 0,
        isActualToday,
        hours: new Array(24).fill(0)
      });
    }

    scans.forEach(s => {
      const d = new Date(s.fecha_hora);
      if (isNaN(d.getTime())) return;
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const rIdx = keyToRowIdx.get(key);
      if (rIdx !== undefined) {
        const h = d.getHours();
        if (h >= 0 && h < 24) rows[rIdx].hours[h]++;
      }
    });

    let maxCell = 1;
    rows.forEach(r => {
      r.hours.forEach(c => { if (c > maxCell) maxCell = c; });
    });
    const currentHour = todayDate.getHours();

    const rowsHtml = rows.map(row => {
      const cellsHtml = row.hours.map((cnt, h) => {
        let lvl = 'lvl-0';
        if (cnt > 0) {
          const ratio = cnt / maxCell;
          if (ratio > 0.78) lvl = 'lvl-4';
          else if (ratio > 0.50) lvl = 'lvl-3';
          else if (ratio > 0.22) lvl = 'lvl-2';
          else lvl = 'lvl-1';
        } else if (row.isActualToday && h > currentHour) {
          lvl = 'lvl-future';
        }
        return `<div class="bento-hm-cell ${lvl}" title="${row.label} ${String(h).padStart(2, '0')}:00 · ${cnt} cajas"></div>`;
      }).join('');

      return `
        <div class="bento-hm-row${row.isLast ? ' is-today' : ''}">
          <span class="bento-hm-day">${row.label}</span>
          ${cellsHtml}
        </div>
      `;
    }).join('');

    const axisHtml = `
      <div class="bento-hm-axis">
        <span></span>
        <span class="bento-hm-tick-lbl" style="grid-column: 2 / span 4;">0:00</span>
        <span class="bento-hm-tick-lbl" style="grid-column: 8 / span 4;">6:00</span>
        <span class="bento-hm-tick-lbl" style="grid-column: 14 / span 4;">12:00</span>
        <span class="bento-hm-tick-lbl" style="grid-column: 20 / span 4;">18:00</span>
      </div>
    `;

    chart.innerHTML = `<div class="bento-hm-grid">${rowsHtml}${axisHtml}</div>`;
  },

  renderEmployeeTable(scans) {
    const tbody = document.getElementById('dashEmployeesTableBody');
    const badge = document.getElementById('dashEmployeeTableCountBadge');
    const tableSub = document.getElementById('dashTableEmpSubtitle');
    if (!tbody) return;

    const activeQuals = PickingCatalogConfig.getActiveQualities();
    const totalPlantBoxes = scans.length;
    const empMap = new Map();

    scans.forEach(s => {
      const det = PickingCatalogConfig.extractRecordDetails(s);
      const empCode = det.empCode || '0000';
      let empObj = empMap.get(empCode);
      if (!empObj) {
        const meta = AppState.employees.find(e => e.codigo_empleado === empCode) || {};
        const qualCounts = {};
        activeQuals.forEach(q => { qualCounts[q.id] = 0; });
        empObj = {
          code: empCode,
          name: s.empleado_nombre_snapshot || meta.nombre_completo || `Empacador ${empCode}`,
          dni: meta.dni_rut || '-',
          rate: meta.tarifa_personalizada || APP_CONFIG.TARIFA_BASE,
          total: 0,
          qualCounts,
          descarte: 0,
          calibres: {},
          envases: {}
        };
        empMap.set(empCode, empObj);
      }

      empObj.total++;
      if (det.qualityId === 'descarte') {
        empObj.descarte++;
      } else {
        empObj.qualCounts[det.qualityId] = (empObj.qualCounts[det.qualityId] || 0) + 1;
      }

      if (det.calibreCode && det.calibreCode !== '00') {
        const cLbl = `Cal.${det.calibreCode.replace(/^0+/, '') || det.calibreCode}`;
        empObj.calibres[cLbl] = (empObj.calibres[cLbl] || 0) + 1;
      }

      const envName = s.nombre_tipo_caja || det.boxName || 'Caja Estándar';
      empObj.envases[envName] = (empObj.envases[envName] || 0) + 1;
    });

    const sortedEmps = Array.from(empMap.values()).sort((a, b) => b.total - a.total);

    if (badge) {
      const word = sortedEmps.length === 1 ? 'empacador' : 'empacadores';
      badge.innerText = `${sortedEmps.length} ${word}`;
    }
    if (tableSub) {
      const word = sortedEmps.length === 1 ? 'empacador activo' : 'empacadores activos';
      tableSub.innerText = `${sortedEmps.length} ${word}`;
    }

    const totalCols = 8 + activeQuals.length;
    if (sortedEmps.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="${totalCols}" style="text-align:center; padding:3rem 1rem; color:var(--text-muted);">
            <i class="fa-solid fa-boxes-packing" style="font-size:2rem; margin-bottom:0.75rem; display:block; opacity:0.5;"></i>
            No se encontraron registros de picking ni descarte para los filtros seleccionados.
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = sortedEmps.map((emp, index) => {
      const rank = index + 1;
      let rankHtml = `<span class="dash-rank-badge standard">#${rank}</span>`;
      if (rank === 1) rankHtml = `<span class="dash-rank-badge top-1">🥇</span>`;
      else if (rank === 2) rankHtml = `<span class="dash-rank-badge top-2">🥈</span>`;
      else if (rank === 3) rankHtml = `<span class="dash-rank-badge top-3">🥉</span>`;

      const plantShare = totalPlantBoxes > 0 ? ((emp.total / totalPlantBoxes) * 100).toFixed(1) : 0;
      const cajasPagas = emp.total - emp.descarte;
      const subtotalEst = (cajasPagas * emp.rate).toLocaleString('es-AR', { minimumFractionDigits: 2 });

      const qCells = activeQuals.map(q => `
        <td style="text-align:center;">
          <span class="ui-badge ui-badge-${escapeHtml(q.badgeClass || 'info')}" style="font-weight:700; font-family:var(--font-mono);">${emp.qualCounts[q.id] || 0}</span>
        </td>
      `).join('');

      const calibrePills = Object.entries(emp.calibres)
        .map(([lbl, cnt]) => `<span class="dash-envase-pill" style="background:rgba(59,130,246,0.12); color:var(--accent-primary);">${escapeHtml(lbl)}: <strong>${cnt}</strong></span>`)
        .join(' ');
      const envasePills = Object.entries(emp.envases)
        .map(([name, count]) => `<span class="dash-envase-pill">${escapeHtml(name)}: <strong>${count}</strong></span>`)
        .join(' ');

      return `
        <tr>
          <td style="text-align:center;">${rankHtml}</td>
          <td>
            <strong style="color:var(--text-primary); font-size:0.95rem;">${escapeHtml(emp.name)}</strong>
            <div style="font-size:0.75rem; color:var(--accent-primary); font-family:var(--font-mono); font-weight:700;">
              CÓD: ${escapeHtml(emp.code)}
            </div>
          </td>
          <td style="font-size:0.85rem; color:var(--text-secondary); font-family:var(--font-mono);">${escapeHtml(emp.dni)}</td>
          <td style="text-align:center;">
            <strong style="font-size:1.15rem; font-family:var(--font-mono); color:var(--text-primary);">${emp.total.toLocaleString('es-AR')}</strong>
            <div class="dash-plant-share-bar">
              <div class="dash-plant-share-fill" style="width: ${plantShare}%;"></div>
            </div>
          </td>
          ${qCells}
          <td style="text-align:center;">
            <span class="ui-badge ui-badge-danger" style="font-weight:700; font-family:var(--font-mono);">${emp.descarte}</span>
          </td>
          <td><div style="display:flex; flex-wrap:wrap; gap:4px;">${calibrePills}${envasePills}</div></td>
          <td style="text-align:center; font-weight:800; font-family:var(--font-mono); color:var(--accent-primary);">
            ${plantShare}%
          </td>
          <td style="text-align:right; font-weight:900; font-family:var(--font-mono); color:var(--status-success); font-size:0.95rem;">
            $${subtotalEst}
          </td>
        </tr>
      `;
    }).join('');
  },

  renderAuditTable(scans) {
    const tbody = document.getElementById('dashAuditTableBody');
    const badge = document.getElementById('dashAuditCountBadge');
    if (!tbody) return;

    const sample = scans.slice(0, 50);

    if (badge) {
      badge.innerText = `MOSTRANDO ${sample.length} DE ${scans.length} ESCANEOS / REGISTROS`;
    }

    if (sample.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="8" style="text-align:center; padding:2.5rem 1rem; color:var(--text-muted);">
            No hay registros para mostrar.
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = sample.map(s => {
      const det = PickingCatalogConfig.extractRecordDetails(s);
      const barcode = s.codigo_barra_leido || '000000';
      const correlativo = det.correlativo ? `#${det.correlativo}` : '-';
      const calibreStr = det.calibreLabel || (det.calibreCode ? `Calibre ${det.calibreCode}` : '-');
      const date = new Date(s.fecha_hora || Date.now());
      const timeStr = date.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const dateStr = date.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' });

      const tagClass = det.qualityId === 'descarte' ? 'descarte' : (det.qualityId === 'cat2' ? 'segunda' : (det.qualityId === 'arana' ? 'arana' : 'primera'));
      const qualBadge = `<span class="dash-matrix-tag ${tagClass}">${escapeHtml(det.qualityName)} (${escapeHtml(det.qualityCode)})</span>`;

      return `
        <tr>
          <td>
            <span style="font-family:var(--font-mono); font-weight:800; color:var(--accent-primary); letter-spacing:0.04em;">
              ${escapeHtml(barcode)}
            </span>
          </td>
          <td>
            <span class="badge" style="background:var(--accent-light); color:var(--accent-primary); font-weight:700; font-family:var(--font-mono);">
              ${escapeHtml(correlativo)}
            </span>
          </td>
          <td style="font-size:0.85rem; color:var(--text-secondary); font-family:var(--font-mono);">
            ${timeStr} • ${dateStr}
          </td>
          <td>
            <strong style="color:var(--text-primary);">${escapeHtml(s.empleado_nombre_snapshot || 'Empacador')}</strong>
            <span style="font-size:0.75rem; color:var(--text-muted); font-family:var(--font-mono);"> (${escapeHtml(det.empCode)})</span>
          </td>
          <td>
            ${qualBadge}
          </td>
          <td>
            <span class="ui-badge ui-badge-info" style="font-family:var(--font-mono); font-weight:700;">${escapeHtml(calibreStr)}</span>
          </td>
          <td>
            <span style="font-size:0.85rem; font-weight:700; color:var(--text-primary);">${escapeHtml(s.nombre_tipo_caja || det.boxName || 'Caja')}</span>
          </td>
          <td style="font-size:0.8rem; color:var(--text-muted);">
            ${escapeHtml(s.linea_empaque || 'Línea 1')} • ${escapeHtml(s.origen_dispositivo || 'Pistola')}
          </td>
        </tr>
      `;
    }).join('');
  },

  exportExcel() {
    let scansToExport = this.filteredScans;
    if (!scansToExport || scansToExport.length === 0) {
      if (this.cachedScans && this.cachedScans.length > 0) {
        scansToExport = this.cachedScans;
      } else if (AppState.todayScans && AppState.todayScans.length > 0) {
        scansToExport = AppState.todayScans;
      } else if (AppState.recentScans && AppState.recentScans.length > 0) {
        scansToExport = AppState.recentScans;
      }
    }

    if (typeof XLSX === 'undefined') {
      showToast('Cargando motor de Excel...', 'info');
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
      script.onload = () => this.exportExcel();
      script.onerror = () => {
        showToast('Descargando reporte en formato CSV alternativo...', 'warning');
        this.exportCSV();
      };
      document.head.appendChild(script);
      return;
    }

    try {
      const activeQuals = PickingCatalogConfig.getActiveQualities();
      // 1. Preparar datos formateados para la hoja principal
      const dataRows = (scansToExport && scansToExport.length > 0) ? scansToExport.map((s, idx) => {
        const det = PickingCatalogConfig.extractRecordDetails(s);
        const barcode = s.codigo_barra_leido || '';
        const empCode = det.empCode;
        const empName = s.empleado_nombre_snapshot || 'Empacador ' + empCode;
        const date = new Date(s.fecha_hora || Date.now());
        const timeStr = date.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        const dateStr = s.fecha_dia || getLocalDateString(date);
        const tarifa = parseFloat(s.tarifa_aplicada) || APP_CONFIG.TARIFA_BASE;

        return {
          'N°': idx + 1,
          'Fecha': dateStr,
          'Hora': timeStr,
          'Código Barra': barcode,
          'Correlativo': det.correlativo || '-',
          'Cód. Empacador': empCode,
          'Empacador': empName,
          'Cód. Calidad': det.qualityCode || '-',
          'Calidad': det.qualityName || '-',
          'Calibre': det.calibreLabel || det.calibreCode || '-',
          'Tipo de Envase': s.nombre_tipo_caja || det.boxName || 'Caja Estándar',
          'Turno': s.turno || this.resolveShift(s),
          'Línea Empaque': s.linea_empaque || 'Línea 1',
          'Dispositivo': s.origen_dispositivo || 'Pistola USB',
          'Tarifa ($)': tarifa
        };
      }) : [{
        'N°': 1,
        'Fecha': this.filters.dateFrom || this.getLocalDateString(),
        'Hora': '--:--:--',
        'Código Barra': '(Sin movimientos registrados en este período)',
        'Correlativo': '-',
        'Cód. Empacador': '-',
        'Empacador': '-',
        'Cód. Calidad': '-',
        'Calidad': '-',
        'Calibre': '-',
        'Tipo de Envase': '-',
        'Turno': '-',
        'Línea Empaque': '-',
        'Dispositivo': '-',
        'Tarifa ($)': 0
      }];

      // 2. Crear Libro de Trabajo
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.json_to_sheet(dataRows);

      ws['!cols'] = [
        { wch: 6 }, { wch: 12 }, { wch: 10 }, { wch: 16 }, { wch: 12 },
        { wch: 14 }, { wch: 28 }, { wch: 12 }, { wch: 16 }, { wch: 12 },
        { wch: 20 }, { wch: 12 }, { wch: 14 }, { wch: 16 }, { wch: 12 }
      ];

      XLSX.utils.book_append_sheet(wb, ws, 'Picking Detallado');

      // 3. Hoja 2: Resumen por Empacador (dinámico según calidades configuradas)
      const empMap = new Map();
      if (scansToExport && scansToExport.length > 0) {
        scansToExport.forEach(s => {
          const det = PickingCatalogConfig.extractRecordDetails(s);
          const empCode = det.empCode;
          let empObj = empMap.get(empCode);
          if (!empObj) {
            empObj = {
              'Cód. Empacador': empCode,
              'Nombre Empacador': s.empleado_nombre_snapshot || `Empacador ${empCode}`,
              'Total Cajas': 0
            };
            activeQuals.forEach(q => { empObj[q.name] = 0; });
            empObj['Descarte'] = 0;
            empObj['Subtotal Estimado ($)'] = 0;
            empMap.set(empCode, empObj);
          }
          empObj['Total Cajas']++;
          if (det.qualityId === 'descarte') {
            empObj['Descarte']++;
          } else {
            const qMeta = activeQuals.find(q => q.id === det.qualityId);
            const colKey = qMeta ? qMeta.name : (det.qualityName || 'Categoría 1');
            empObj[colKey] = (empObj[colKey] || 0) + 1;
            empObj['Subtotal Estimado ($)'] += (parseFloat(s.tarifa_aplicada) || APP_CONFIG.TARIFA_BASE);
          }
        });
      }

      const emptySummary = { 'Cód. Empacador': '-', 'Nombre Empacador': '(Sin movimientos)', 'Total Cajas': 0 };
      activeQuals.forEach(q => { emptySummary[q.name] = 0; });
      emptySummary['Descarte'] = 0;
      emptySummary['Subtotal Estimado ($)'] = 0;

      const summaryRows = (empMap.size > 0)
        ? Array.from(empMap.values()).sort((a, b) => b['Total Cajas'] - a['Total Cajas'])
        : [emptySummary];

      const wsSummary = XLSX.utils.json_to_sheet(summaryRows);
      XLSX.utils.book_append_sheet(wb, wsSummary, 'Resumen Empacadores');

      // 4. Hoja 3: Resumen por Calidad y Calibre
      const qcMap = new Map();
      if (scansToExport && scansToExport.length > 0) {
        scansToExport.forEach(s => {
          const det = PickingCatalogConfig.extractRecordDetails(s);
          const key = `${det.qualityName}__${det.calibreLabel || 'Sin Calibre'}`;
          let row = qcMap.get(key);
          if (!row) {
            row = {
              'Calidad': det.qualityName,
              'Cód. Calidad': det.qualityCode,
              'Calibre': det.calibreLabel || 'Sin Calibre',
              'Cajas': 0
            };
            qcMap.set(key, row);
          }
          row['Cajas']++;
        });
      }
      const qcRows = qcMap.size > 0
        ? Array.from(qcMap.values()).sort((a, b) => b['Cajas'] - a['Cajas'])
        : [{ 'Calidad': '-', 'Cód. Calidad': '-', 'Calibre': '-', 'Cajas': 0 }];
      const wsCalibre = XLSX.utils.json_to_sheet(qcRows);
      XLSX.utils.book_append_sheet(wb, wsCalibre, 'Resumen Calidad y Calibre');

      // 4. Descargar archivo Excel .xlsx
      const fileName = `MAGARETTO_Picking_Dashboard_${this.filters.dateFrom}_al_${this.filters.dateTo}.xlsx`;
      try {
        XLSX.writeFile(wb, fileName);
      } catch (writeErr) {
        console.warn('XLSX.writeFile bloqueado por navegador, descargando vía Blob binario...', writeErr);
        const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
        const blob = new Blob([wbout], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
          document.body.removeChild(a);
          URL.revokeObjectURL(url);
        }, 1500);
      }
      showToast(`Archivo Excel exportado exitosamente (${dataRows.length} registros).`, 'success');
    } catch (err) {
      console.error('Error generando archivo Excel:', err);
      showToast('Error generando archivo Excel. Se exportará como CSV.', 'error');
      this.exportCSV();
    }
  },

  exportCSV() {
    let scansToExport = this.filteredScans;
    if (!scansToExport || scansToExport.length === 0) {
      if (this.cachedScans && this.cachedScans.length > 0) {
        scansToExport = this.cachedScans;
      } else if (AppState.todayScans && AppState.todayScans.length > 0) {
        scansToExport = AppState.todayScans;
      }
    }

    if (!scansToExport || scansToExport.length === 0) {
      showToast('No hay datos disponibles para exportar con los filtros actuales.', 'warning');
      return;
    }

    const headers = [
      'Codigo_Barra',
      'Correlativo',
      'Fecha_Dia',
      'Hora',
      'Codigo_Empacador',
      'Nombre_Empacador',
      'Codigo_Calidad',
      'Nombre_Calidad',
      'Calibre',
      'Tipo_Envase',
      'Turno',
      'Linea_Empaque',
      'Origen_Dispositivo',
      'Tarifa_Aplicada'
    ];

    const rows = scansToExport.map(s => {
      const det = PickingCatalogConfig.extractRecordDetails(s);
      const barcode = s.codigo_barra_leido || '';
      const date = new Date(s.fecha_hora || Date.now());
      const timeStr = date.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

      return [
        `"${barcode}"`,
        `"${det.correlativo || ''}"`,
        `"${s.fecha_dia || getLocalDateString(date)}"`,
        `"${timeStr}"`,
        `"${det.empCode}"`,
        `"${(s.empleado_nombre_snapshot || '').replace(/"/g, '""')}"`,
        `"${det.qualityCode}"`,
        `"${(det.qualityName || '').replace(/"/g, '""')}"`,
        `"${(det.calibreLabel || det.calibreCode || '').replace(/"/g, '""')}"`,
        `"${(s.nombre_tipo_caja || det.boxName || '').replace(/"/g, '""')}"`,
        `"${s.turno || this.resolveShift(s)}"`,
        `"${s.linea_empaque || 'Línea 1'}"`,
        `"${s.origen_dispositivo || 'Pistola USB'}"`,
        s.tarifa_aplicada || APP_CONFIG.TARIFA_BASE
      ].join(';');
    });

    const csvContent = '\uFEFF' + headers.join(';') + '\n' + rows.join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `MAGARETTO_Picking_Dashboard_${this.filters.dateFrom}_al_${this.filters.dateTo}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast(`Archivo CSV exportado (${scansToExport.length} registros).`, 'success');
  }
};

// ==============================================================================
// 11. UTILIDADES GENERALES
// ==============================================================================
function setElementText(elementId, htmlContent) {
  const el = document.getElementById(elementId);
  if (el) el.innerHTML = htmlContent;
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function showToast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast-msg ${type}`;
  toast.innerHTML = `
    <i class="fa-solid ${type === 'success' ? 'fa-circle-check' : type === 'error' ? 'fa-circle-xmark' : 'fa-circle-info'}"></i>
    <span>${escapeHtml(message)}</span>
  `;

  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(10px)';
    toast.style.transition = 'all 0.3s';
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}

// ==============================================================================
// 14. PALETA DE BÚSQUEDA RÁPIDA (⌘K / Ctrl+K) Y ATAJOS DE TECLADO
// ==============================================================================
const SearchPaletteManager = window.SearchPaletteManager = {
  isOpen: false,
  activeIndex: 0,
  filteredEntries: [],
  previousFocus: null,

  fold(text) {
    return String(text || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  },

  isAuthLocked() {
    const overlay = document.getElementById('authLoginOverlay');
    return Boolean(overlay && !overlay.classList.contains('hidden'));
  },

  init() {
    const btnSidebar = document.getElementById('btnSidebarSearch');
    const btnTopbar = document.getElementById('btnTopbarSearch');
    const btnClose = document.getElementById('btnCloseSearchPalette');
    const scrim = document.getElementById('searchPaletteScrim');
    const escBadge = document.querySelector('.search-palette-esc');
    const input = document.getElementById('searchPaletteInput');

    if (btnSidebar) btnSidebar.addEventListener('click', () => this.open());
    if (btnTopbar) btnTopbar.addEventListener('click', () => this.open());
    if (btnClose) btnClose.addEventListener('click', () => this.close());
    if (scrim) scrim.addEventListener('click', () => this.close());
    if (escBadge) escBadge.addEventListener('click', () => this.close());

    if (input) {
      input.addEventListener('input', () => {
        this.activeIndex = 0;
        this.render();
      });

      input.addEventListener('keydown', (e) => {
        if (e.isComposing) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          if (!this.filteredEntries.length) return;
          const delta = e.key === 'ArrowDown' ? 1 : -1;
          this.activeIndex = (this.activeIndex + delta + this.filteredEntries.length) % this.filteredEntries.length;
          this.renderSelectionOnly();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          const chosen = this.filteredEntries[this.activeIndex];
          if (chosen) this.execute(chosen);
        }
      });
    }

    const TAB_SHORTCUTS = {
      '1': 'tab-scanner',
      '2': 'tab-waste',
      '3': 'tab-dashboard',
      '4': 'tab-production',
      '5': 'tab-employees',
      '6': 'tab-payroll',
      '7': 'tab-users',
      '8': 'tab-finca-movimientos',
      '9': 'tab-finca-liquidaciones',
      '0': 'tab-finca-maestros',
      ',': 'tab-settings'
    };

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen) {
        e.preventDefault();
        this.close();
        return;
      }

      if (this.isAuthLocked()) return;
      if (e.defaultPrevented || e.repeat || e.isComposing || e.altKey || !(e.metaKey || e.ctrlKey)) return;

      const key = e.key.toLowerCase();
      if (key === 'k') {
        e.preventDefault();
        if (this.isOpen) this.close();
        else this.open();
        return;
      }

      const targetTab = TAB_SHORTCUTS[key];
      if (targetTab) {
        const tabBtn = document.querySelector(`.nav-tab[data-tab="${targetTab}"]`);
        if (tabBtn && tabBtn.style.display !== 'none') {
          e.preventDefault();
          if (this.isOpen) this.close();
          switchTab(targetTab);
        }
      }
    });
  },

  open() {
    if (this.isAuthLocked()) return;
    const modal = document.getElementById('searchPaletteModal');
    const input = document.getElementById('searchPaletteInput');
    if (!modal || !input) return;

    this.previousFocus = document.activeElement;
    this.isOpen = true;
    this.activeIndex = 0;
    input.value = '';
    modal.style.display = 'block';
    this.render();
    setTimeout(() => input.focus({ preventScroll: true }), 10);
  },

  close() {
    const modal = document.getElementById('searchPaletteModal');
    const input = document.getElementById('searchPaletteInput');
    if (!modal) return;

    this.isOpen = false;
    modal.style.display = 'none';
    if (input) input.value = '';

    if (this.previousFocus && this.previousFocus.isConnected && typeof this.previousFocus.focus === 'function') {
      this.previousFocus.focus({ preventScroll: true });
    } else if (AppState.activeTab === 'tab-scanner' && !MobileCameraScanner.isMobile()) {
      document.getElementById('barcodeInput')?.focus({ preventScroll: true });
    }
    this.previousFocus = null;
  },

  buildEntries() {
    const entries = [];
    const role = AppState.currentUser?.rol || 'Usuario';

    // 1. Secciones visibles para el rol actual
    document.querySelectorAll('.nav-tab[data-tab]').forEach(btn => {
      if (btn.style.display === 'none') return;
      const tabId = btn.dataset.tab;
      const label = btn.querySelector('.nav-tab-label')?.textContent?.trim() || btn.title || tabId;
      const iconClass = btn.querySelector('i')?.className || 'fa-solid fa-layer-group';
      const kbd = btn.querySelector('.ui-kbd')?.textContent?.trim();
      entries.push({
        title: label,
        meta: kbd ? `Sección · ${kbd}` : 'Sección',
        icon: iconClass,
        action: () => switchTab(tabId)
      });
    });

    // 2. Acciones rápidas
    const scannerBtn = document.querySelector('.nav-tab[data-tab="tab-scanner"]');
    if (scannerBtn && scannerBtn.style.display !== 'none' && role !== 'Ejecutivo') {
      entries.push({
        title: 'Colocar caja manualmente',
        meta: 'Acción rápida',
        icon: 'fa-solid fa-hand',
        action: () => {
          switchTab('tab-scanner');
          populateEmployeeSelects();
          document.getElementById('modalManualScan')?.classList.add('open');
        }
      });
    }

    entries.push({
      title: 'Abrir Vista TV en Vivo',
      meta: 'Nueva pestaña',
      icon: 'fa-solid fa-tv',
      action: () => window.open('tv.html', '_blank', 'noopener,noreferrer')
    });

    entries.push({
      title: 'Cambiar tema Claro / Oscuro',
      meta: 'Apariencia',
      icon: 'fa-solid fa-circle-half-stroke',
      action: () => document.getElementById('btnThemeToggle')?.click()
    });

    entries.push({
      title: 'Probar sonido Beep',
      meta: 'Audio',
      icon: 'fa-solid fa-volume-high',
      action: () => {
        AudioPlayer.playSuccessBeep();
        showToast('🔊 Sonido de lectura correcto (1200Hz)', 'success');
      }
    });

    const dashBtn = document.querySelector('.nav-tab[data-tab="tab-dashboard"]');
    if (dashBtn && dashBtn.style.display !== 'none') {
      entries.push({
        title: 'Exportar Excel del Tablero',
        meta: 'Reporte',
        icon: 'fa-solid fa-file-excel',
        action: () => DashboardManager.exportExcel()
      });
    }

    const empBtn = document.querySelector('.nav-tab[data-tab="tab-employees"]');
    const canViewEmployees = Boolean(empBtn && empBtn.style.display !== 'none');
    if (canViewEmployees) {
      entries.push({
        title: 'Nuevo Empacador',
        meta: 'Personal',
        icon: 'fa-solid fa-user-plus',
        action: () => {
          switchTab('tab-employees');
          openEditEmployeeModal(null);
        }
      });
    }

    const prodBtn = document.querySelector('.nav-tab[data-tab="tab-productores"]');
    if (prodBtn && prodBtn.style.display !== 'none' && role !== 'Ejecutivo') {
      entries.push({
        title: 'Nuevo Productor',
        meta: 'Productores',
        icon: 'fa-solid fa-tractor',
        action: () => {
          switchTab('tab-productores');
          if (typeof FincaManager !== 'undefined') FincaManager.openProductorModal(null);
        }
      });
    }
    const stockBtn = document.querySelector('.nav-tab[data-tab="tab-stock-cargas"]');
    if (stockBtn && stockBtn.style.display !== 'none') {
      entries.push({
        title: 'Ver Stock en Galpón',
        meta: 'Stock y Cargas',
        icon: 'fa-solid fa-warehouse',
        action: () => {
          switchTab('tab-stock-cargas');
        }
      });
      if (role !== 'Ejecutivo') {
        entries.push({
          title: 'Nueva Carga de Camión',
          meta: 'Stock y Cargas',
          icon: 'fa-solid fa-truck-loading',
          action: () => {
            switchTab('tab-stock-cargas');
            if (typeof StockGalponManager !== 'undefined') StockGalponManager.openCargaModal(null);
          }
        });
      }
    }

    // 3. Empacadores activos
    (AppState.employees || []).forEach(emp => {
      if (emp.activo === false) return;
      entries.push({
        title: `${emp.nombre_completo} (${emp.codigo_empleado})`,
        meta: 'Empacador',
        icon: 'fa-solid fa-user',
        isEmployee: true,
        action: () => {
          if (canViewEmployees) {
            switchTab('tab-employees');
            const empSearch = document.getElementById('employeeSearchInput');
            if (empSearch) {
              empSearch.value = emp.codigo_empleado || emp.nombre_completo || '';
              renderEmployeesTable();
            }
          } else {
            switchTab('tab-dashboard');
            const dashSearch = document.getElementById('dashSearchInput');
            if (dashSearch) {
              dashSearch.value = emp.codigo_empleado || '';
              DashboardManager.filters.query = (emp.codigo_empleado || '').toLowerCase();
              DashboardManager.applyFiltersAndRender();
            }
          }
        }
      });
    });

    return entries;
  },

  render() {
    const list = document.getElementById('searchPaletteResults');
    const input = document.getElementById('searchPaletteInput');
    if (!list || !input) return;

    const q = this.fold(input.value.trim());
    const all = this.buildEntries();

    if (!q) {
      this.filteredEntries = all.filter(e => !e.isEmployee).slice(0, 12);
    } else {
      this.filteredEntries = all
        .filter(e => this.fold(e.title).includes(q) || this.fold(e.meta).includes(q))
        .slice(0, 20);
    }

    if (this.activeIndex >= this.filteredEntries.length) {
      this.activeIndex = Math.max(0, this.filteredEntries.length - 1);
    }

    if (this.filteredEntries.length === 0) {
      list.innerHTML = `<div class="search-palette-empty">No se encontraron resultados para "${escapeHtml(input.value.trim())}".</div>`;
      return;
    }

    list.innerHTML = this.filteredEntries.map((entry, idx) => `
      <div
        class="search-palette-option"
        role="option"
        aria-selected="${idx === this.activeIndex ? 'true' : 'false'}"
        data-palette-idx="${idx}"
      >
        <i class="${escapeHtml(entry.icon)} search-palette-option-icon" aria-hidden="true"></i>
        <span class="search-palette-option-title">${escapeHtml(entry.title)}</span>
        <span class="search-palette-option-meta">${escapeHtml(entry.meta)}</span>
      </div>
    `).join('');

    list.querySelectorAll('.search-palette-option').forEach(el => {
      const idx = Number(el.dataset.paletteIdx);
      el.addEventListener('mousedown', (e) => e.preventDefault());
      el.addEventListener('mousemove', () => {
        if (this.activeIndex !== idx) {
          this.activeIndex = idx;
          this.renderSelectionOnly();
        }
      });
      el.addEventListener('click', () => {
        const chosen = this.filteredEntries[idx];
        if (chosen) this.execute(chosen);
      });
    });
  },

  renderSelectionOnly() {
    const list = document.getElementById('searchPaletteResults');
    if (!list) return;
    list.querySelectorAll('.search-palette-option').forEach((el, idx) => {
      el.setAttribute('aria-selected', idx === this.activeIndex ? 'true' : 'false');
      if (idx === this.activeIndex) {
        el.scrollIntoView({ block: 'nearest' });
      }
    });
  },

  execute(entry) {
    this.close();
    if (entry && typeof entry.action === 'function') {
      entry.action();
    }
  }
};


// ==============================================================================
// 12. MÓDULO FINCA - COSECHA DE AJO, PESADAS, LOGÍSTICA Y LIQUIDACIONES
// ==============================================================================

const FincaManager = window.FincaManager = {
  // Datos iniciales de contingencia
  DEFAULT_PRODUCTORES: [
    { id: 'prod-1', nombre: 'Agropecuaria El Sol', cuit_dni: '20-30405060-7', telefono: '+54 9 261 555-0101', ubicacion: 'Lavalle, Mendoza', tarifa_referencia_kilo: 450.00, activo: true },
    { id: 'prod-2', nombre: 'Finca Don Carlos', cuit_dni: '20-31415161-8', telefono: '+54 9 261 555-0102', ubicacion: 'San Carlos, Mendoza', tarifa_referencia_kilo: 480.00, activo: true },
    { id: 'prod-3', nombre: 'Cooperativa Valle de Uco', cuit_dni: '30-71829304-9', telefono: '+54 9 262 255-0103', ubicacion: 'Tupungato, Mendoza', tarifa_referencia_kilo: 460.00, activo: true }
  ],

  DEFAULT_FLETEROS: [
    { id: 'flet-1', nombre: 'Transporte García', cuit: '30-65432109-8', telefono: '+54 9 261 555-0201', patente_habitual: 'AF 123 CD', tipo_camion_habitual: 'Batea', tarifa_referencia: 35.00, activo: true },
    { id: 'flet-2', nombre: 'Logística Los Andes', cuit: '30-76543210-9', telefono: '+54 9 261 555-0202', patente_habitual: 'AE 987 ZY', tipo_camion_habitual: 'Equipo', tarifa_referencia: 32.00, activo: true },
    { id: 'flet-3', nombre: 'Fletes Mendoza Norte', cuit: '30-87654321-0', telefono: '+54 9 261 555-0203', patente_habitual: 'AD 456 GH', tipo_camion_habitual: 'Chasis', tarifa_referencia: 38.00, activo: true }
  ],

  DEFAULT_ORIGENES: [
    { id: 'orig-1', nombre: 'EL CORDÓN', descripcion: 'Finca El Cordón - Lote A', activo: true },
    { id: 'orig-2', nombre: 'FINCA CENTRAL', descripcion: 'Finca Central - Lotes 1 a 4', activo: true },
    { id: 'orig-3', nombre: 'FINCA SAN JOSÉ', descripcion: 'Finca San José - Sector Norte', activo: true }
  ],

  DEFAULT_DESTINOS: [
    { id: 'dest-1', nombre: 'GALPÓN CENTRAL', descripcion: 'Planta de Empaque Principal', activo: true },
    { id: 'dest-2', nombre: 'CÁMARA FRIGORÍFICA', descripcion: 'Cámara de Conservación', activo: true },
    { id: 'dest-3', nombre: 'SECADERO', descripcion: 'Sector de Secado', activo: true }
  ],

  DEFAULT_MOVIMIENTOS: [
    {
      id: 'mov-demo-1',
      fecha_movimiento: getLocalDateString(),
      mes_del_anio: new Date().getMonth() + 1,
      scan_pesada_url: '',
      scan_codigo: 'REM-2026-001',
      tipo_operacion: 'Productor a Finca',
      origen: 'EL CORDÓN',
      numero_remito: '0001-0004521',
      productor_id: 'prod-1',
      productor_nombre: 'Agropecuaria El Sol',
      variedad: 'Morado',
      tipo_ajo: 'Tratado',
      estado_ajo: 'Rama/Verde',
      tipo_problema: ['Ajo Asoleado'],
      tipo_mercaderia: 'Bins',
      foto_pesada_finca_url: '',
      kilos_netos_finca: 14200.00,
      porcentaje_descuento_finca: 4.00,
      kilos_liquidados: 13632.00,
      observaciones: 'Lote cosechado en primeras horas de la mañana con buena sanidad.',
      fletero_id: 'flet-1',
      fletero_nombre: 'Transporte García',
      patente_camion: 'AF 123 CD',
      tipo_camion: 'Batea',
      foto_dtve_1_url: '',
      foto_dtve_2_url: '',
      precio_por_kilo: 450.00,
      precio_total: 6134400.00,
      tarifa_flete: 35.00,
      total_flete: 477120.00,
      temporada: '2026',
      created_at: new Date(Date.now() - 3600000 * 3).toISOString()
    },
    {
      id: 'mov-demo-2',
      fecha_movimiento: getLocalDateString(),
      mes_del_anio: new Date().getMonth() + 1,
      scan_pesada_url: '',
      scan_codigo: 'REM-2026-002',
      tipo_operacion: 'Finca a Galpón',
      origen: 'EL CORDÓN',
      numero_remito: '0001-0004522',
      productor_id: 'prod-2',
      productor_nombre: 'Finca Don Carlos',
      variedad: 'Colorado',
      tipo_ajo: 'Común',
      estado_ajo: 'Rama/Semiseco',
      tipo_problema: ['Golpe'],
      tipo_mercaderia: 'Granel',
      foto_pesada_finca_url: '',
      kilos_netos_finca: 9850.00,
      porcentaje_descuento_finca: 3.50,
      kilos_liquidados: 9505.25,
      observaciones: 'Envío directo a secado en planta.',
      fletero_id: 'flet-2',
      fletero_nombre: 'Logística Los Andes',
      patente_camion: 'AE 987 ZY',
      tipo_camion: 'Equipo',
      foto_dtve_1_url: '',
      foto_dtve_2_url: '',
      precio_por_kilo: 480.00,
      precio_total: 4562520.00,
      tarifa_flete: 32.00,
      total_flete: 304168.00,
      temporada: '2026',
      created_at: new Date(Date.now() - 3600000 * 1).toISOString()
    }
  ],

  // Inicialización del Módulo Finca con Soporte 100% Offline
  init() {
    this.loadFromLocalStorage();
    this.loadPendingQueue();
    this.bindEvents();
    this.bindPhotoPickers();
    this.bindSignaturePads();
    this.bindSteppers();
    this.bindSegmentedControls();
    this.bindCalculations();
    this.populateSelects();
    this.renderKPIs();
    this.renderMovimientosTable();
    this.setupNetworkListeners();
    this.updateSyncUI();
    this.startAutoSyncWorker();

    // Sincronizar inmediatamente desde Supabase si el cliente ya está listo
    if (AppState.supabaseClient) {
      this.loadAllFromSupabase();
    }
  },

  // Carga y almacenamiento seguro de la cola offline de pendientes
  loadPendingQueue() {
    try {
      const q = localStorage.getItem('magaretto_finca_pending_queue');
      AppState.finca.pendingQueue = q ? JSON.parse(q) : [];
    } catch (e) {
      console.warn('Error leyendo cola pendiente de Finca:', e);
      AppState.finca.pendingQueue = [];
    }
  },

  savePendingQueue() {
    try {
      localStorage.setItem('magaretto_finca_pending_queue', JSON.stringify(AppState.finca.pendingQueue || []));
    } catch (e) {
      console.warn('Error guardando cola pendiente en localStorage:', e);
    }
  },

  // Escuchadores de red en vivo (online / offline)
  setupNetworkListeners() {
    window.addEventListener('online', () => {
      console.log('📶 Finca: Señal de internet restablecida. Sincronizando pendientes...');
      this.updateSyncUI();
      this.syncPendingQueue();
    });

    window.addEventListener('offline', () => {
      console.log('📴 Finca: Señal de internet perdida. Modo Offline activo.');
      this._needsResyncOnSubscribe = true;
      this.updateSyncUI();
    });
  },

  // Trabajador en segundo plano para reintentar sincronización periódica
  startAutoSyncWorker() {
    if (this._syncTimer) clearInterval(this._syncTimer);
    this._syncTimer = setInterval(() => {
      if (navigator.onLine && AppState.finca.pendingQueue && AppState.finca.pendingQueue.length > 0) {
        this.syncPendingQueue();
      }
    }, 15000);
  },

  // Actualizar indicador visual de sincronización en la barra de filtros
  updateSyncUI() {
    const chip = document.getElementById('fincaSyncChip');
    const text = document.getElementById('fincaSyncText');
    const btnSync = document.getElementById('btnSyncFincaNow');
    if (!chip || !text) return;

    const pendingCount = (AppState.finca.pendingQueue || []).length;
    const isOnline = navigator.onLine;

    if (!isOnline) {
      chip.className = 'status-chip warning';
      text.innerHTML = pendingCount > 0 
        ? `📴 Offline (${pendingCount} pend.)` 
        : `📴 Modo Offline`;
      if (btnSync) btnSync.style.display = 'none';
    } else if (pendingCount > 0) {
      chip.className = 'status-chip warning';
      text.innerHTML = `⚠️ ${pendingCount} pendiente(s)`;
      if (btnSync) btnSync.style.display = 'inline-flex';
    } else {
      chip.className = 'status-chip active';
      text.innerHTML = `<span class="dot"></span> En línea (Sincronizado)`;
      if (btnSync) btnSync.style.display = 'none';
    }
  },

  // Sincronizar cola de pendientes hacia Supabase en la nube
  async syncPendingQueue() {
    if (this._isSyncing) return;
    const queue = AppState.finca.pendingQueue || [];
    if (queue.length === 0) {
      this.updateSyncUI();
      return;
    }
    if (!navigator.onLine || !AppState.supabaseClient) {
      this.updateSyncUI();
      return;
    }

    this._isSyncing = true;
    const btnSync = document.getElementById('btnSyncFincaNow');
    if (btnSync) btnSync.classList.add('rotating');

    const isUUID = (str) => typeof str === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str);
    const remainingQueue = [];
    let syncedSuccess = 0;

    for (const item of queue) {
      try {
        const payload = { ...item };
        delete payload.kilos_liquidados; // Columna calculada en PostgreSQL
        delete payload.synced;
        if (!isUUID(payload.id)) delete payload.id;
        if (!isUUID(payload.productor_id)) payload.productor_id = null;
        if (!isUUID(payload.fletero_id)) payload.fletero_id = null;

        let res = await AppState.supabaseClient
          .from('finca_movimientos')
          .upsert([payload])
          .select();

        if (res.error && (res.error.code === 'PGRST204' || (res.error.message && (res.error.message.includes('cajas') || res.error.message.includes('schema cache'))))) {
          delete payload.cantidad_cajas;
          delete payload.peso_cajas;
          delete payload.encargado_corte;
          delete payload.deposito_caballete;
          delete payload.destino;
          delete payload.caracteristicas;
          delete payload.patente_acoplado;
          delete payload.nro_remito_balanza;
          delete payload.firma_encargado_corte_url;
          delete payload.firma_personal_corte_url;
          res = await AppState.supabaseClient
            .from('finca_movimientos')
            .upsert([payload])
            .select();
        }

        const data = res.data;
        const error = res.error;

        if (error) {
          console.warn('Error sincronizando movimiento en Supabase:', error);
          remainingQueue.push(item);
        } else {
          syncedSuccess++;
          const assignedId = data && data[0] && data[0].id ? data[0].id : item.id;
          const localItem = AppState.finca.movimientos.find(m => m.id === item.id || (m.numero_remito === item.numero_remito && m.fecha_movimiento === item.fecha_movimiento));
          if (localItem) {
            localItem.id = assignedId;
            localItem.synced = true;
          }
        }
      } catch (err) {
        console.warn('Fallo en sincronización pendiente:', err);
        remainingQueue.push(item);
      }
    }

    AppState.finca.pendingQueue = remainingQueue;
    this.savePendingQueue();
    this.saveToLocalStorage();
    this.updateSyncUI();
    this.renderKPIs();
    this.renderMovimientosTable();

    this._isSyncing = false;
    if (btnSync) btnSync.classList.remove('rotating');

    if (syncedSuccess > 0) {
      showToast(`🟢 ${syncedSuccess} movimiento(s) de finca sincronizados correctamente con Supabase.`, 'success');
    }
  },

  // Carga desde localStorage para disponibilidad instantánea offline
  loadFromLocalStorage() {
    try {
      const savedMovs = localStorage.getItem('magaretto_finca_movimientos');
      AppState.finca.movimientos = savedMovs ? JSON.parse(savedMovs) : this.DEFAULT_MOVIMIENTOS;

      const savedProds = localStorage.getItem('magaretto_finca_productores');
      AppState.finca.productores = savedProds ? JSON.parse(savedProds) : this.DEFAULT_PRODUCTORES;

      const savedFlets = localStorage.getItem('magaretto_finca_fleteros');
      AppState.finca.fleteros = savedFlets ? JSON.parse(savedFlets) : this.DEFAULT_FLETEROS;

      const savedOrigs = localStorage.getItem('magaretto_finca_origenes');
      AppState.finca.origenes = savedOrigs ? JSON.parse(savedOrigs) : this.DEFAULT_ORIGENES;

      const savedDests = localStorage.getItem('magaretto_finca_destinos');
      AppState.finca.destinos = savedDests ? JSON.parse(savedDests) : this.DEFAULT_DESTINOS;
    } catch (e) {
      console.warn('Error cargando Finca desde localStorage:', e);
      AppState.finca.movimientos = this.DEFAULT_MOVIMIENTOS;
      AppState.finca.productores = this.DEFAULT_PRODUCTORES;
      AppState.finca.fleteros = this.DEFAULT_FLETEROS;
      AppState.finca.origenes = this.DEFAULT_ORIGENES;
      AppState.finca.destinos = this.DEFAULT_DESTINOS;
    }
  },

  saveToLocalStorage() {
    try {
      localStorage.setItem('magaretto_finca_movimientos', JSON.stringify(AppState.finca.movimientos));
      localStorage.setItem('magaretto_finca_productores', JSON.stringify(AppState.finca.productores));
      localStorage.setItem('magaretto_finca_fleteros', JSON.stringify(AppState.finca.fleteros));
      localStorage.setItem('magaretto_finca_origenes', JSON.stringify(AppState.finca.origenes));
      localStorage.setItem('magaretto_finca_destinos', JSON.stringify(AppState.finca.destinos));
    } catch (e) {
      console.warn('Error guardando Finca en localStorage:', e);
    }
  },

  // Carga y sincronización completa desde Supabase
  async loadAllFromSupabase() {
    if (!AppState.supabaseClient || !AppState.supabaseConnected) return;

    try {
      // 1. Productores
      const { data: prods, error: errProd } = await AppState.supabaseClient
        .from('finca_productores')
        .select('*')
        .order('nombre', { ascending: true });
      if (!errProd && prods && prods.length > 0) {
        AppState.finca.productores = prods;
      }

      // 2. Fleteros
      const { data: flets, error: errFlet } = await AppState.supabaseClient
        .from('finca_fleteros')
        .select('*')
        .order('nombre', { ascending: true });
      if (!errFlet && flets && flets.length > 0) {
        AppState.finca.fleteros = flets;
      }

      // 3. Orígenes
      const { data: origs, error: errOrig } = await AppState.supabaseClient
        .from('finca_origenes')
        .select('*')
        .order('nombre', { ascending: true });
      if (!errOrig && origs && origs.length > 0) {
        AppState.finca.origenes = origs;
      }

      // 3B. Destinos
      try {
        const { data: dests, error: errDest } = await AppState.supabaseClient
          .from('finca_destinos')
          .select('*')
          .order('nombre', { ascending: true });
        if (!errDest && dests && dests.length > 0) {
          AppState.finca.destinos = dests;
        }
      } catch (eDest) {}

      // 4. Movimientos (paginado para superar el límite de 1000 filas de Supabase)
      const { data: movs, error: errMov } = await DB.fetchAllSupabaseRows(() =>
        AppState.supabaseClient
          .from('finca_movimientos')
          .select('*')
          .order('fecha_movimiento', { ascending: false })
      );
      if (!errMov && movs) {
        AppState.finca.movimientos = movs;
      }

      this.saveToLocalStorage();
      this.populateSelects();
      this.renderKPIs();
      this.renderMovimientosTable();
      if (AppState.activeTab === 'tab-finca-dashboard' || document.getElementById('tab-finca-dashboard')?.classList.contains('active')) {
        this.renderDashboard();
      }
      this._needsResyncOnSubscribe = false;
      this.setupRealtime();
    } catch (err) {
      console.warn('Tablas de Finca pendientes en Supabase, utilizando datos locales:', err);
    }
  },

  applyRealtimeMovimientoChange(payload) {
    if (!payload || !AppState.finca) return;
    const eventType = String(payload.eventType || (payload.new ? 'INSERT' : (payload.old ? 'DELETE' : ''))).toUpperCase();
    if (!Array.isArray(AppState.finca.movimientos)) AppState.finca.movimientos = [];

    if (eventType === 'DELETE') {
      const oldId = payload.old && payload.old.id ? String(payload.old.id) : '';
      if (!oldId) return;
      AppState.finca.movimientos = AppState.finca.movimientos.filter(m => m && String(m.id) !== oldId);
    } else {
      const rec = payload.new;
      if (!rec || !rec.id) return;
      const recId = String(rec.id);
      const nextRec = { ...rec, synced: true };
      const idx = AppState.finca.movimientos.findIndex(m => m && String(m.id) === recId);
      if (idx >= 0) {
        AppState.finca.movimientos[idx] = { ...AppState.finca.movimientos[idx], ...nextRec };
      } else {
        AppState.finca.movimientos.unshift(nextRec);
      }
      AppState.finca.movimientos.sort((a, b) => {
        const da = String(a?.fecha_movimiento || '');
        const db = String(b?.fecha_movimiento || '');
        if (db !== da) return db.localeCompare(da);
        return new Date(b?.created_at || 0).getTime() - new Date(a?.created_at || 0).getTime();
      });
    }

    this.saveToLocalStorage();
    this.renderKPIs();
    this.renderMovimientosTable();
    if (AppState.activeTab === 'tab-finca-dashboard' || document.getElementById('tab-finca-dashboard')?.classList.contains('active')) {
      this.renderDashboard();
    }
  },

  // Configuración de Realtime para Finca (suscripción única con autoreconexión)
  setupRealtime(forceReset = false) {
    if (!AppState.supabaseClient || !AppState.supabaseConnected) return;
    if (forceReset && this._realtimeChannel && typeof AppState.supabaseClient.removeChannel === 'function') {
      try { AppState.supabaseClient.removeChannel(this._realtimeChannel); } catch (_) {}
      this._realtimeChannel = null;
      this._realtimeSubscribed = false;
      this._needsResyncOnSubscribe = true;
    }
    const chState = this._realtimeChannel && this._realtimeChannel.state;
    if (this._realtimeSubscribed && this._realtimeChannel && (chState === 'joined' || chState === 'joining')) return;
    this._realtimeSubscribed = true;
    try {
      this._realtimeChannel = AppState.supabaseClient
        .channel('finca-realtime-channel')
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'finca_movimientos' },
          (payload) => {
            this.applyRealtimeMovimientoChange(payload);
          }
        )
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') {
            if (this._needsResyncOnSubscribe) {
              this._needsResyncOnSubscribe = false;
              this.loadAllFromSupabase();
            }
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
            this._needsResyncOnSubscribe = true;
            this._realtimeSubscribed = false;
            if (this._realtimeChannel && AppState.supabaseClient && typeof AppState.supabaseClient.removeChannel === 'function') {
              try { AppState.supabaseClient.removeChannel(this._realtimeChannel); } catch (_) {}
            }
            this._realtimeChannel = null;
            if (this._realtimeRetryTimer) clearTimeout(this._realtimeRetryTimer);
            this._realtimeRetryTimer = setTimeout(() => this.setupRealtime(), 5000);
          }
        });
    } catch (e) {
      this._realtimeSubscribed = false;
    }
  },

  // Renders de Pestañas
  renderView() {
    this.populateSelects();
    this.renderKPIs();
    this.renderMovimientosTable();
  },

  renderLiquidaciones() {
    this.populateLiquidacionesSelects();
    this.calcularLiquidacionProductor();
    this.calcularLiquidacionFletero();
  },

  renderMaestros() {
    this.renderProductoresTable();
    this.renderFleterosTable();
    this.renderOrigenesTable();
  },

  // Eventos de Botones e Interfaz
  bindEvents() {
    // Abrir modal de nuevo movimiento
    const btnNuevo = document.getElementById('btnNuevoMovimientoFinca');
    if (btnNuevo) btnNuevo.addEventListener('click', () => this.openMovimientoModal(null));

    // Cerrar modal movimiento
    const btnCloseMov = document.getElementById('btnCloseFincaMovModal');
    const btnCancelMov = document.getElementById('btnCancelFincaMovModal');
    if (btnCloseMov) btnCloseMov.addEventListener('click', () => this.closeMovimientoModal());
    if (btnCancelMov) btnCancelMov.addEventListener('click', () => this.closeMovimientoModal());

    // Guardar movimiento
    const formMov = document.getElementById('fincaMovimientoForm');
    if (formMov) {
      formMov.addEventListener('submit', (e) => {
        e.preventDefault();
        this.saveMovimiento();
      });
    }

    // Exportar Excel Movimientos
    const btnExpMov = document.getElementById('btnExportFincaExcel');
    if (btnExpMov) btnExpMov.addEventListener('click', () => this.exportMovimientosExcel());

    // Filtros de tabla movimientos
    ['fincaFilterTemporada', 'fincaFilterProductor', 'fincaFilterVariedad', 'fincaFilterOperacion'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('change', () => this.applyFiltersAndRender());
    });
    const searchInput = document.getElementById('fincaSearchInput');
    if (searchInput) {
      searchInput.addEventListener('input', () => this.applyFiltersAndRender());
    }

    // Filtros interactivos del Dashboard de Finca
    ['dashFincaFilterTemporada', 'dashFincaFechaDesde', 'dashFincaFechaHasta', 'dashFincaFilterProductor', 'dashFincaFilterVariedad', 'dashFincaFilterOperacion'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('change', () => this.renderDashboard());
    });

    // Subtabs Liquidaciones
    const btnSubProd = document.getElementById('btnSubtabLiqProductores');
    const btnSubFlet = document.getElementById('btnSubtabLiqFleteros');
    const viewLiqProd = document.getElementById('liqProductoresView');
    const viewLiqFlet = document.getElementById('liqFleterosView');

    if (btnSubProd && btnSubFlet) {
      btnSubProd.addEventListener('click', () => {
        btnSubProd.classList.add('active');
        btnSubFlet.classList.remove('active');
        if (viewLiqProd) viewLiqProd.style.display = 'block';
        if (viewLiqFlet) viewLiqFlet.style.display = 'none';
      });
      btnSubFlet.addEventListener('click', () => {
        btnSubFlet.classList.add('active');
        btnSubProd.classList.remove('active');
        if (viewLiqProd) viewLiqProd.style.display = 'none';
        if (viewLiqFlet) viewLiqFlet.style.display = 'block';
      });
    }

    // Calcular Liquidaciones
    const btnCalcProd = document.getElementById('btnCalcularLiqProd');
    if (btnCalcProd) btnCalcProd.addEventListener('click', () => this.calcularLiquidacionProductor());
    const btnCalcFlet = document.getElementById('btnCalcularLiqFlet');
    if (btnCalcFlet) btnCalcFlet.addEventListener('click', () => this.calcularLiquidacionFletero());

    // Exportar / Imprimir Liquidación Productor
    const btnExpLiqProd = document.getElementById('btnExportLiqProdExcel');
    if (btnExpLiqProd) btnExpLiqProd.addEventListener('click', () => this.exportLiquidacionProductorExcel());
    const btnPrintLiqProd = document.getElementById('btnPrintLiqProdVoucher');
    if (btnPrintLiqProd) btnPrintLiqProd.addEventListener('click', () => this.imprimirLiquidacionProductor());

    // Exportar / Imprimir Liquidación Fletero
    const btnExpLiqFlet = document.getElementById('btnExportLiqFletExcel');
    if (btnExpLiqFlet) btnExpLiqFlet.addEventListener('click', () => this.exportLiquidacionFleteroExcel());
    const btnPrintLiqFlet = document.getElementById('btnPrintLiqFletVoucher');
    if (btnPrintLiqFlet) btnPrintLiqFlet.addEventListener('click', () => this.imprimirLiquidacionFletero());

    // Subtabs Maestros
    ['btnSubtabProductores', 'btnSubtabFleteros', 'btnSubtabOrigenes'].forEach(btnId => {
      const btn = document.getElementById(btnId);
      if (btn) {
        btn.addEventListener('click', () => {
          document.querySelectorAll('#tab-finca-maestros .finca-subtab-btn').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          const target = btn.dataset.target;
          ['maestroProductoresView', 'maestroFleterosView', 'maestroOrigenesView'].forEach(vId => {
            const v = document.getElementById(vId);
            if (v) v.style.display = (vId === target) ? 'block' : 'none';
          });
        });
      }
    });

    // Modales de Maestros (Altas)
    const btnNewProd = document.getElementById('btnNuevoProductorModal');
    if (btnNewProd) btnNewProd.addEventListener('click', () => this.openProductorModal(null));
    const btnQuickProd = document.getElementById('btnQuickAddProductor');
    if (btnQuickProd) btnQuickProd.addEventListener('click', () => this.openProductorModal(null));

    const btnNewFlet = document.getElementById('btnNuevoFleteroModal');
    if (btnNewFlet) btnNewFlet.addEventListener('click', () => this.openFleteroModal(null));
    const btnQuickFlet = document.getElementById('btnQuickAddFletero');
    if (btnQuickFlet) btnQuickFlet.addEventListener('click', () => this.openFleteroModal(null));

    const btnNewOrig = document.getElementById('btnNuevoOrigenModal');
    if (btnNewOrig) btnNewOrig.addEventListener('click', () => this.openOrigenModal(null));
    const btnQuickOrig = document.getElementById('btnQuickAddOrigen');
    if (btnQuickOrig) btnQuickOrig.addEventListener('click', () => this.openOrigenModal(null));
    const btnQuickDest = document.getElementById('btnQuickAddDestino');
    if (btnQuickDest) btnQuickDest.addEventListener('click', () => this.openDestinoModal(null));

    // Cierres de Modales Maestros
    ['btnCloseProductorModal', 'btnCancelProductorModal'].forEach(id => {
      const b = document.getElementById(id);
      if (b) b.addEventListener('click', () => document.getElementById('modalFincaProductor')?.classList.remove('open'));
    });
    ['btnCloseFleteroModal', 'btnCancelFleteroModal'].forEach(id => {
      const b = document.getElementById(id);
      if (b) b.addEventListener('click', () => document.getElementById('modalFincaFletero')?.classList.remove('open'));
    });
    ['btnCloseOrigenModal', 'btnCancelOrigenModal'].forEach(id => {
      const b = document.getElementById(id);
      if (b) b.addEventListener('click', () => document.getElementById('modalFincaOrigen')?.classList.remove('open'));
    });

    // Guardados de Maestros
    const formProd = document.getElementById('formProductor');
    if (formProd) formProd.addEventListener('submit', () => this.saveProductor());
    const formFlet = document.getElementById('formFletero');
    if (formFlet) formFlet.addEventListener('submit', () => this.saveFletero());
    const formOrig = document.getElementById('formOrigen');
    if (formOrig) formOrig.addEventListener('submit', () => this.saveOrigen());
    const formDest = document.getElementById('formDestino');
    if (formDest) formDest.addEventListener('submit', () => this.saveDestino());

    // Cierre modal detalle
    ['btnCloseFincaDetalleModal', 'btnCloseFincaDetalleBtn'].forEach(id => {
      const b = document.getElementById(id);
      if (b) b.addEventListener('click', () => document.getElementById('modalFincaDetalle')?.classList.remove('open'));
    });

    // Cierre e impresión modal recibo
    const btnCloseRecibo = document.getElementById('btnCloseFincaReciboModal');
    const btnCancelRecibo = document.getElementById('btnCancelFincaReciboModal');
    const btnPrintRecibo = document.getElementById('btnPrintFincaReciboBtn');
    if (btnCloseRecibo) btnCloseRecibo.addEventListener('click', () => document.getElementById('modalFincaRecibo')?.classList.remove('open'));
    if (btnCancelRecibo) btnCancelRecibo.addEventListener('click', () => document.getElementById('modalFincaRecibo')?.classList.remove('open'));
    if (btnPrintRecibo) btnPrintRecibo.addEventListener('click', () => window.print());
  },
  // Navegación de Subpestañas en Liquidaciones
  switchLiquidacionesSubtab(tab) {
    const btnSubProd = document.getElementById('btnSubtabLiqProductores');
    const btnSubFlet = document.getElementById('btnSubtabLiqFleteros');
    const viewLiqProd = document.getElementById('liqProductoresView');
    const viewLiqFlet = document.getElementById('liqFleterosView');

    if (tab === 'productores') {
      if (btnSubProd) btnSubProd.classList.add('active');
      if (btnSubFlet) btnSubFlet.classList.remove('active');
      if (viewLiqProd) viewLiqProd.style.display = 'block';
      if (viewLiqFlet) viewLiqFlet.style.display = 'none';
      this.calcularLiquidacionProductor();
    } else {
      if (btnSubFlet) btnSubFlet.classList.add('active');
      if (btnSubProd) btnSubProd.classList.remove('active');
      if (viewLiqProd) viewLiqProd.style.display = 'none';
      if (viewLiqFlet) viewLiqFlet.style.display = 'block';
      this.calcularLiquidacionFletero();
    }
  },

  // Navegación de Subpestañas en Catálogos / Maestros
  switchMaestroSubtab(tab) {
    const tabs = ['productores', 'fleteros', 'origenes'];
    tabs.forEach(t => {
      const btn = document.getElementById('btnSubtab' + t.charAt(0).toUpperCase() + t.slice(1));
      const view = document.getElementById('maestro' + t.charAt(0).toUpperCase() + t.slice(1) + 'View');
      if (btn) btn.classList.toggle('active', t === tab);
      if (view) view.style.display = (t === tab) ? 'block' : 'none';
    });
    if (tab === 'productores') this.renderProductoresTable();
    else if (tab === 'fleteros') this.renderFleterosTable();
    else if (tab === 'origenes') this.renderOrigenesTable();
  },

  // Cierres explícitos de modales
  closeDetalleModal() {
    const modal = document.getElementById('modalFincaDetalle');
    if (modal) {
      modal.style.display = 'none';
      modal.classList.remove('open');
    }
  },

  closeProductorModal() {
    const modal = document.getElementById('modalFincaProductor');
    if (modal) {
      modal.style.display = 'none';
      modal.classList.remove('open');
    }
  },

  closeFleteroModal() {
    const modal = document.getElementById('modalFincaFletero');
    if (modal) {
      modal.style.display = 'none';
      modal.classList.remove('open');
    }
  },

  closeOrigenModal() {
    const modal = document.getElementById('modalFincaOrigen');
    if (modal) {
      modal.style.display = 'none';
      modal.classList.remove('open');
    }
  },

  closeDestinoModal() {
    const modal = document.getElementById('modalFincaDestino');
    if (modal) {
      modal.style.display = 'none';
      modal.classList.remove('open');
    }
  },

  closeReciboModal() {
    const modal = document.getElementById('modalFincaRecibo');
    if (modal) {
      modal.style.display = 'none';
      modal.classList.remove('open');
    }
  },


  // Firmas Digitales con el dedo o puntero (Canvas Touch/Mouse)
  bindSignaturePads() {
    const keys = ['FirmaEncargadoCorte', 'FirmaPersonalCorte'];

    keys.forEach(key => {
      const canvas = document.getElementById('canvas' + key);
      const valEl = document.getElementById('val' + key);
      const clearBtn = document.getElementById('btnClear' + key);
      if (!canvas) return;

      const ctx = canvas.getContext('2d');
      let drawing = false;
      let hasDrawn = false;

      const getCoords = (e) => {
        const rect = canvas.getBoundingClientRect();
        const scaleX = canvas.width / (rect.width || 1);
        const scaleY = canvas.height / (rect.height || 1);
        return {
          x: (e.clientX - rect.left) * scaleX,
          y: (e.clientY - rect.top) * scaleY
        };
      };

      const startDraw = (e) => {
        e.preventDefault();
        if (canvas.setPointerCapture && e.pointerId !== undefined) {
          try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
        }
        drawing = true;
        hasDrawn = true;
        const { x, y } = getCoords(e);
        ctx.strokeStyle = '#0B1C30';
        ctx.lineWidth = 2.5;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + 0.01, y + 0.01);
        ctx.stroke();
        canvas.parentElement?.classList.add('has-signature');
      };

      const moveDraw = (e) => {
        if (!drawing) return;
        e.preventDefault();
        const { x, y } = getCoords(e);
        ctx.lineTo(x, y);
        ctx.stroke();
      };

      const endDraw = () => {
        if (!drawing) return;
        drawing = false;
        if (hasDrawn && valEl) {
          valEl.value = canvas.toDataURL('image/png');
        }
      };

      canvas.addEventListener('pointerdown', startDraw);
      canvas.addEventListener('pointermove', moveDraw);
      canvas.addEventListener('pointerup', endDraw);
      canvas.addEventListener('pointercancel', endDraw);
      canvas.addEventListener('pointerleave', endDraw);

      if (clearBtn) {
        clearBtn.addEventListener('click', () => {
          hasDrawn = false;
          this.clearSignaturePad(key);
        });
      }
    });
  },

  clearSignaturePad(key) {
    const canvas = document.getElementById('canvas' + key);
    const valEl = document.getElementById('val' + key);
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      canvas.parentElement?.classList.remove('has-signature');
    }
    if (valEl) valEl.value = '';
  },

  setSignaturePadValue(key, dataUrl) {
    this.clearSignaturePad(key);
    if (!dataUrl) return;
    const canvas = document.getElementById('canvas' + key);
    const valEl = document.getElementById('val' + key);
    if (valEl) valEl.value = dataUrl;
    if (canvas) {
      canvas.parentElement?.classList.add('has-signature');
      const img = new Image();
      img.onload = () => {
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      };
      img.src = dataUrl;
    }
  },

  // Manejo de Carga y Compresión de Fotos
  bindPhotoPickers() {
    const pickers = [
      { pickerId: 'pickerScanPesada', fileId: 'fileScanPesada', valId: 'valScanPesada', prevId: 'prevScanPesada', phId: 'phScanPesada', imgId: 'imgScanPesada', btnChangeId: 'btnChangeScanPesada', btnRemoveId: 'btnRemoveScanPesada' },
      { pickerId: 'pickerFotoPesadaFinca', fileId: 'fileFotoPesadaFinca', valId: 'valFotoPesadaFinca', prevId: 'prevFotoPesadaFinca', phId: 'phFotoPesadaFinca', imgId: 'imgFotoPesadaFinca', btnChangeId: 'btnChangeFotoPesadaFinca', btnRemoveId: 'btnRemoveFotoPesadaFinca' },
      { pickerId: 'pickerFotoDtve1', fileId: 'fileFotoDtve1', valId: 'valFotoDtve1', prevId: 'prevFotoDtve1', phId: 'phFotoDtve1', imgId: 'imgFotoDtve1', btnChangeId: 'btnChangeFotoDtve1', btnRemoveId: 'btnRemoveFotoDtve1' },
      { pickerId: 'pickerFotoDtve2', fileId: 'fileFotoDtve2', valId: 'valFotoDtve2', prevId: 'prevFotoDtve2', phId: 'phFotoDtve2', imgId: 'imgFotoDtve2', btnChangeId: 'btnChangeFotoDtve2', btnRemoveId: 'btnRemoveFotoDtve2' }
    ];

    pickers.forEach(p => {
      const pickerEl = document.getElementById(p.pickerId);
      const fileEl = document.getElementById(p.fileId);
      const valEl = document.getElementById(p.valId);
      const prevEl = document.getElementById(p.prevId);
      const phEl = document.getElementById(p.phId);
      const imgEl = document.getElementById(p.imgId);
      const btnChange = document.getElementById(p.btnChangeId);
      const btnRemove = document.getElementById(p.btnRemoveId);

      if (pickerEl && fileEl) {
        pickerEl.addEventListener('click', (e) => {
          if (e.target.closest('.finca-photo-actions')) return;
          fileEl.click();
        });

        if (btnChange) {
          btnChange.addEventListener('click', (e) => {
            e.stopPropagation();
            fileEl.click();
          });
        }

        if (btnRemove) {
          btnRemove.addEventListener('click', (e) => {
            e.stopPropagation();
            if (valEl) valEl.value = '';
            if (fileEl) fileEl.value = '';
            if (prevEl) prevEl.style.display = 'none';
            if (phEl) phEl.style.display = 'flex';
            if (pickerEl) pickerEl.classList.remove('has-image');
          });
        }

        fileEl.addEventListener('change', () => {
          const file = fileEl.files[0];
          if (!file) return;

          const reader = new FileReader();
          reader.onload = (re) => {
            // Comprimir imagen mediante Canvas para evitar payloads pesados
            const img = new Image();
            img.onload = () => {
              const maxDim = 1200;
              let w = img.width;
              let h = img.height;
              if (w > maxDim || h > maxDim) {
                if (w > h) {
                  h = Math.round((h * maxDim) / w);
                  w = maxDim;
                } else {
                  w = Math.round((w * maxDim) / h);
                  h = maxDim;
                }
              }
              const canvas = document.createElement('canvas');
              canvas.width = w;
              canvas.height = h;
              const ctx = canvas.getContext('2d');
              ctx.drawImage(img, 0, 0, w, h);
              const compressedBase64 = canvas.toDataURL('image/jpeg', 0.82);

              if (valEl) valEl.value = compressedBase64;
              if (imgEl) imgEl.src = compressedBase64;
              if (prevEl) prevEl.style.display = 'block';
              if (phEl) phEl.style.display = 'none';
              if (pickerEl) pickerEl.classList.add('has-image');
            };
            img.src = re.target.result;
          };
          reader.readAsDataURL(file);
        });
      }
    });
  },

  // Steppers [- 0 +]
  bindSteppers() {
    const inputKilos = document.getElementById('fincaKilosNetos');
    const btnKilosMinus = document.getElementById('btnStepKilosMinus');
    const btnKilosPlus = document.getElementById('btnStepKilosPlus');

    if (inputKilos && btnKilosMinus && btnKilosPlus) {
      btnKilosMinus.addEventListener('click', () => {
        let val = parseFloat(inputKilos.value) || 0;
        val = Math.max(0, val - 50);
        inputKilos.value = val;
        this.updateLiveCalculations();
      });
      btnKilosPlus.addEventListener('click', () => {
        let val = parseFloat(inputKilos.value) || 0;
        val += 50;
        inputKilos.value = val;
        this.updateLiveCalculations();
      });
      inputKilos.addEventListener('input', () => this.updateLiveCalculations());
    }

    const inputDesc = document.getElementById('fincaPorcDescuento');
    const btnDescMinus = document.getElementById('btnStepDescMinus');
    const btnDescPlus = document.getElementById('btnStepDescPlus');

    if (inputDesc && btnDescMinus && btnDescPlus) {
      btnDescMinus.addEventListener('click', () => {
        let val = parseFloat(inputDesc.value) || 0;
        val = Math.max(0, val - 1);
        inputDesc.value = val;
        this.updateLiveCalculations();
      });
      btnDescPlus.addEventListener('click', () => {
        let val = parseFloat(inputDesc.value) || 0;
        val = Math.min(100, val + 1);
        inputDesc.value = val;
        this.updateLiveCalculations();
      });
      inputDesc.addEventListener('input', () => this.updateLiveCalculations());
    }
  },

  // Botones Segmentados y Chips de Problemas
  bindSegmentedControls() {
    const configs = [
      { containerId: 'groupTipoOperacion', inputId: 'fincaTipoOperacion' },
      { containerId: 'groupVariedad', inputId: 'fincaVariedad' },
      { containerId: 'groupTipoAjo', inputId: 'fincaTipoAjo' },
      { containerId: 'groupCaracteristicasAjo', inputId: 'fincaCaracteristicasAjo' },
      { containerId: 'groupEstadoAjo', inputId: 'fincaEstadoAjo' },
      { containerId: 'groupTipoMercaderia', inputId: 'fincaTipoMercaderia' },
      { containerId: 'groupTipoCamion', inputId: 'fincaTipoCamion' }
    ];

    configs.forEach(cfg => {
      const container = document.getElementById(cfg.containerId);
      const input = document.getElementById(cfg.inputId);
      if (container && input) {
        container.querySelectorAll('.segmented-btn').forEach(btn => {
          btn.addEventListener('click', () => {
            container.querySelectorAll('.segmented-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            input.value = btn.dataset.val;

            if (cfg.containerId === 'groupTipoMercaderia') {
              const rowCajas = document.getElementById('rowDetalleCajas');
              if (rowCajas) {
                rowCajas.style.display = (btn.dataset.val === 'Cajas') ? 'grid' : 'none';
              }
            }
          });
        });
      }
    });

    // Chips de problemas (Selección múltiple)
    const chipsContainer = document.getElementById('groupTipoProblema');
    if (chipsContainer) {
      chipsContainer.querySelectorAll('.finca-chip').forEach(chip => {
        chip.addEventListener('click', () => {
          chip.classList.toggle('selected');
        });
      });
    }

    // Fecha auto-actualiza MesDelAño
    const fechaInput = document.getElementById('fincaFecha');
    const mesInput = document.getElementById('fincaMesDelAnio');
    if (fechaInput && mesInput) {
      fechaInput.addEventListener('change', () => {
        if (fechaInput.value) {
          const parts = fechaInput.value.split('-');
          if (parts.length >= 2) mesInput.value = parseInt(parts[1], 10);
        }
      });
    }

    // Al seleccionar fletero, auto-cargar patente y camión si existen
    const selFletero = document.getElementById('fincaFletero');
    const inputPatente = document.getElementById('fincaPatente');
    const inputTarifaFlet = document.getElementById('fincaTarifaFlete');
    if (selFletero) {
      selFletero.addEventListener('change', () => {
        const found = AppState.finca.fleteros.find(f => f.id === selFletero.value || f.nombre === selFletero.value);
        if (found) {
          if (inputPatente && found.patente_habitual) inputPatente.value = found.patente_habitual;
          if (found.tipo_camion_habitual) {
            const groupCam = document.getElementById('groupTipoCamion');
            const hiddenCam = document.getElementById('fincaTipoCamion');
            if (groupCam && hiddenCam) {
              groupCam.querySelectorAll('.segmented-btn').forEach(b => {
                b.classList.toggle('active', b.dataset.val === found.tipo_camion_habitual);
              });
              hiddenCam.value = found.tipo_camion_habitual;
            }
          }
          if (inputTarifaFlet && found.tarifa_referencia) {
            inputTarifaFlet.value = found.tarifa_referencia;
            this.updateLiveCalculations();
          }
        }
      });
    }

    // Al seleccionar productor, auto-cargar tarifa de referencia
    const selProd = document.getElementById('fincaProductor');
    const inputPrecioKilo = document.getElementById('fincaPrecioPorKilo');
    if (selProd) {
      selProd.addEventListener('change', () => {
        const found = AppState.finca.productores.find(p => p.id === selProd.value || p.nombre === selProd.value);
        if (found && inputPrecioKilo && found.tarifa_referencia_kilo) {
          inputPrecioKilo.value = found.tarifa_referencia_kilo;
          this.updateLiveCalculations();
        }
      });
    }
  },

  // Sincronización de Cálculos en Vivo
  bindCalculations() {
    const inputKilos = document.getElementById('fincaKilosNetos');
    const inputDesc = document.getElementById('fincaPorcDescuento');
    const inputPrecioKilo = document.getElementById('fincaPrecioPorKilo');
    const inputPrecioTotal = document.getElementById('fincaPrecioTotal');
    const inputTarifaFlete = document.getElementById('fincaTarifaFlete');
    const inputTotalFlete = document.getElementById('fincaTotalFlete');
    const inputCantCajas = document.getElementById('fincaCantidadCajas');
    const inputPesoCajas = document.getElementById('fincaPesoCajas');

    const recalcCajasKilos = () => {
      const cant = parseFloat(inputCantCajas?.value) || 0;
      const peso = parseFloat(inputPesoCajas?.value) || 0;
      if (cant > 0 && peso > 0) {
        if (inputKilos) {
          inputKilos.value = Math.round(cant * peso * 100) / 100;
          this.updateLiveCalculations();
        }
      }
    };
    if (inputCantCajas) inputCantCajas.addEventListener('input', recalcCajasKilos);
    if (inputPesoCajas) inputPesoCajas.addEventListener('input', recalcCajasKilos);

    if (inputPrecioKilo) {
      inputPrecioKilo.addEventListener('input', () => this.updateLiveCalculations(true));
    }
    if (inputTarifaFlete) {
      inputTarifaFlete.addEventListener('input', () => this.updateLiveCalculations(false));
    }
  },

  updateLiveCalculations(updatePriceTotal = true) {
    const kilosNetos = parseFloat(document.getElementById('fincaKilosNetos')?.value) || 0;
    const porcDesc = parseFloat(document.getElementById('fincaPorcDescuento')?.value) || 0;
    const precioKilo = parseFloat(document.getElementById('fincaPrecioPorKilo')?.value) || 0;
    const tarifaFlete = parseFloat(document.getElementById('fincaTarifaFlete')?.value) || 0;

    const kilosLiquidados = Math.max(0, Math.round(kilosNetos * (1 - (porcDesc / 100)) * 100) / 100);

    const lblKilosLiq = document.getElementById('lblKilosLiquidadosCalc');
    if (lblKilosLiq) {
      lblKilosLiq.textContent = `${kilosLiquidados.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} kg`;
    }

    if (updatePriceTotal) {
      const inputPrecioTotal = document.getElementById('fincaPrecioTotal');
      if (inputPrecioTotal) {
        inputPrecioTotal.value = Math.round(kilosLiquidados * precioKilo * 100) / 100;
      }
    }

    const inputTotalFlete = document.getElementById('fincaTotalFlete');
    if (inputTotalFlete) {
      // Tarifa flete si es por kg o viaje fijo
      const totalFlete = tarifaFlete > 100 ? tarifaFlete : Math.round(kilosNetos * tarifaFlete * 100) / 100;
      inputTotalFlete.value = totalFlete;
    }
  },

  // Poblar Selects de Productores, Fleteros y Orígenes
  populateSelects() {
    // 1. Productores
    const selProd = document.getElementById('fincaProductor');
    const selFilterProd = document.getElementById('fincaFilterProductor');
    const selLiqProd = document.getElementById('liqProdSelect');

    const prods = AppState.finca.productores.filter(p => p.activo !== false);

    if (selProd) {
      selProd.innerHTML = '<option value="" disabled selected>-- Selecciona un Productor --</option>' +
        prods.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.nombre)}</option>`).join('');
    }

    if (selFilterProd) {
      const currentVal = selFilterProd.value;
      selFilterProd.innerHTML = '<option value="todos">Todos los Productores</option>' +
        prods.map(p => `<option value="${escapeHtml(p.nombre)}">${escapeHtml(p.nombre)}</option>`).join('');
      if (currentVal) selFilterProd.value = currentVal;
    }

    if (selLiqProd) {
      const currentVal = selLiqProd.value;
      selLiqProd.innerHTML = '<option value="" disabled selected>-- Elige un Productor --</option>' +
        prods.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.nombre)}</option>`).join('');
      if (currentVal) selLiqProd.value = currentVal;
    }

    const selDashProd = document.getElementById('dashFincaFilterProductor');
    if (selDashProd) {
      const currentVal = selDashProd.value;
      selDashProd.innerHTML = '<option value="">Todos los Productores</option>' +
        prods.map(p => `<option value="${escapeHtml(p.nombre)}">${escapeHtml(p.nombre)}</option>`).join('');
      if (currentVal && currentVal !== 'todos') selDashProd.value = currentVal;
    }

    // 2. Fleteros
    const selFlet = document.getElementById('fincaFletero');
    const selLiqFlet = document.getElementById('liqFletSelect');
    const flets = AppState.finca.fleteros.filter(f => f.activo !== false);

    if (selFlet) {
      selFlet.innerHTML = '<option value="" disabled selected>-- Selecciona un Fletero --</option>' +
        flets.map(f => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.nombre)}</option>`).join('');
    }

    if (selLiqFlet) {
      const currentVal = selLiqFlet.value;
      selLiqFlet.innerHTML = '<option value="" disabled selected>-- Elige un Fletero --</option>' +
        flets.map(f => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.nombre)}</option>`).join('');
      if (currentVal) selLiqFlet.value = currentVal;
    }

    // 3. Orígenes
    const selOrig = document.getElementById('fincaOrigen');
    const origs = (AppState.finca.origenes || []).filter(o => o.activo !== false);
    if (selOrig) {
      const currentOrig = selOrig.value;
      selOrig.innerHTML = '<option value="" disabled selected>-- Selecciona un Origen --</option>' +
        origs.map(o => `<option value="${escapeHtml(o.nombre)}">${escapeHtml(o.nombre)}</option>`).join('');
      if (currentOrig && origs.some(o => o.nombre === currentOrig)) {
        selOrig.value = currentOrig;
      }
    }

    // 4. Destinos
    const selDest = document.getElementById('fincaDestino');
    const dests = (AppState.finca.destinos || []).filter(d => d.activo !== false);
    if (selDest) {
      const currentDest = selDest.value;
      selDest.innerHTML = '<option value="" selected>-- Selecciona un Destino --</option>' +
        dests.map(d => `<option value="${escapeHtml(d.nombre)}">${escapeHtml(d.nombre)}</option>`).join('');
      if (currentDest && dests.some(d => d.nombre === currentDest)) {
        selDest.value = currentDest;
      }
    }
  },

  populateLiquidacionesSelects() {
    this.populateSelects();
  },

  // Render de KPIs superiores
  renderKPIs() {
    const movs = AppState.finca.movimientos || [];
    const temporada = document.getElementById('fincaFilterTemporada')?.value || '2026';
    const filtered = (temporada === 'todas') ? movs : movs.filter(m => (m.temporada || '2026') === temporada);

    const totalNeto = filtered.reduce((acc, m) => acc + (parseFloat(m.kilos_netos_finca) || 0), 0);
    const totalLiq = filtered.reduce((acc, m) => acc + (parseFloat(m.kilos_liquidados) || 0), 0);
    const descAvg = totalNeto > 0 ? ((1 - (totalLiq / totalNeto)) * 100).toFixed(1) : '0';

    const todayStr = getLocalDateString();
    const todayMovs = filtered.filter(m => m.fecha_movimiento === todayStr);

    // Variedad Predominante
    const varCounts = {};
    filtered.forEach(m => {
      const v = m.variedad || 'Sin especificar';
      varCounts[v] = (varCounts[v] || 0) + (parseFloat(m.kilos_netos_finca) || 0);
    });
    let topVar = '-';
    let maxKg = 0;
    Object.keys(varCounts).forEach(v => {
      if (varCounts[v] > maxKg) {
        maxKg = varCounts[v];
        topVar = v;
      }
    });

    const elKilosTotal = document.getElementById('kpiFincaKilosTotal');
    const elKilosLiq = document.getElementById('kpiFincaKilosLiq');
    const elDescAvg = document.getElementById('kpiFincaDescAvg');
    const elTotalViajes = document.getElementById('kpiFincaTotalViajes');
    const elTotalHoy = document.getElementById('kpiFincaTotalHoy');
    const elVarTop = document.getElementById('kpiFincaVariedadTop');
    const elVarSub = document.getElementById('kpiFincaVariedadSub');

    if (elKilosTotal) elKilosTotal.textContent = `${Math.round(totalNeto).toLocaleString('es-AR')} kg`;
    if (elKilosLiq) elKilosLiq.textContent = `${Math.round(totalLiq).toLocaleString('es-AR')} kg`;
    if (elDescAvg) elDescAvg.textContent = `Desc. Promedio: ${descAvg}%`;
    if (elTotalViajes) elTotalViajes.textContent = filtered.length;
    if (elTotalHoy) elTotalHoy.textContent = `${todayMovs.length} envíos hoy`;
    if (elVarTop) elVarTop.textContent = topVar;
    if (elVarSub) elVarSub.textContent = maxKg > 0 ? `${Math.round(maxKg).toLocaleString('es-AR')} kg cosechados` : 'Distribución de cosecha';

    // Badge en sidebar
    const badge = document.getElementById('navFincaBadge');
    if (badge) badge.textContent = todayMovs.length;
  },

  // Filtros y Render de Tabla de Movimientos
  applyFiltersAndRender() {
    this.renderKPIs();
    this.renderMovimientosTable();
  },

  renderMovimientosTable() {
    const tbody = document.getElementById('fincaMovimientosTableBody');
    if (!tbody) return;

    const temporada = document.getElementById('fincaFilterTemporada')?.value || '2026';
    const productor = document.getElementById('fincaFilterProductor')?.value || 'todos';
    const variedad = document.getElementById('fincaFilterVariedad')?.value || 'todas';
    const operacion = document.getElementById('fincaFilterOperacion')?.value || 'todas';
    const query = (document.getElementById('fincaSearchInput')?.value || '').toLowerCase().trim();

    let items = (AppState.finca.movimientos || []).slice();

    if (temporada !== 'todas') items = items.filter(m => (m.temporada || '2026') === temporada);
    if (productor !== 'todos') items = items.filter(m => (m.productor_nombre || '').toLowerCase() === productor.toLowerCase());
    if (variedad !== 'todas') items = items.filter(m => (m.variedad || '').toLowerCase() === variedad.toLowerCase());
    if (operacion !== 'todas') items = items.filter(m => (m.tipo_operacion || '').toLowerCase() === operacion.toLowerCase());
    if (query) {
      items = items.filter(m => 
        (m.numero_remito || '').toLowerCase().includes(query) ||
        (m.productor_nombre || '').toLowerCase().includes(query) ||
        (m.fletero_nombre || '').toLowerCase().includes(query) ||
        (m.patente_camion || '').toLowerCase().includes(query) ||
        (m.scan_codigo || '').toLowerCase().includes(query)
      );
    }

    if (items.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="14" style="text-align:center; padding:3rem; color:var(--text-muted);">
            <i class="fa-solid fa-wheat-awn-circle-exclamation" style="font-size:2rem; margin-bottom:0.6rem; display:block; color:var(--text-muted);"></i>
            No se encontraron movimientos registrados con los filtros seleccionados.
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = items.map(m => {
      const netos = parseFloat(m.kilos_netos_finca) || 0;
      const desc = parseFloat(m.porcentaje_descuento_finca) || 0;
      const liq = parseFloat(m.kilos_liquidados) || Math.round(netos * (1 - desc/100) * 100) / 100;

      // Badges
      let varBadge = 'ui-badge';
      if (m.variedad === 'Morado') varBadge = 'ui-badge ui-badge-violet';
      else if (m.variedad === 'Colorado') varBadge = 'ui-badge ui-badge-danger';
      else varBadge = 'ui-badge ui-badge-info';

      // Fotos adjuntas
      const hasPesada = Boolean(m.scan_pesada_url || m.foto_pesada_finca_url);
      const hasDtve = Boolean(m.foto_dtve_1_url || m.foto_dtve_2_url);
      const photoBadges = `
        <span style="display:inline-flex; gap:0.3rem;">
          <i class="fa-solid fa-weight-scale ${hasPesada ? 'text-success' : 'text-muted'}" title="${hasPesada ? 'Pesada adjunta' : 'Sin pesada'}" style="color:${hasPesada ? 'var(--status-success)' : 'var(--border-color)'};"></i>
          <i class="fa-solid fa-file-invoice ${hasDtve ? 'text-info' : 'text-muted'}" title="${hasDtve ? 'DTVE adjunto' : 'Sin DTVE'}" style="color:${hasDtve ? 'var(--status-info)' : 'var(--border-color)'};"></i>
        </span>
      `;

      return `
        <tr>
          <td><strong style="color:var(--text-primary); font-family:var(--font-mono); font-size:0.85rem;">${escapeHtml(m.fecha_movimiento || '')}</strong></td>
          <td><span class="ui-kbd" style="font-size:0.8rem;">${escapeHtml(m.numero_remito || m.scan_codigo || '-')}</span></td>
          <td><span class="status-chip active" style="font-size:0.75rem;">${escapeHtml(m.tipo_operacion || '')}</span></td>
          <td><i class="fa-solid fa-location-dot" style="font-size:0.75rem; color:var(--text-muted); margin-right:0.25rem;"></i>${escapeHtml(m.origen || 'EL CORDÓN')}</td>
          <td><strong style="color:var(--text-primary);">${escapeHtml(m.productor_nombre || '-')}</strong></td>
          <td>
            <span class="${varBadge}">${escapeHtml(m.variedad || 'Morado')}</span>
            <span style="font-size:0.75rem; color:var(--text-muted); margin-left:0.25rem;">${escapeHtml(m.tipo_ajo || '')}</span>
          </td>
          <td><span class="status-chip" style="font-size:0.75rem;">${escapeHtml(m.estado_ajo || '')}</span></td>
          <td>
            <span style="font-size:0.82rem; font-weight:600;">${escapeHtml(m.tipo_mercaderia || 'Cajas')}</span>
            ${m.tipo_mercaderia === 'Cajas' && m.cantidad_cajas ? `<div style="font-size:0.75rem; color:var(--text-muted);">${m.cantidad_cajas} cjs${m.peso_cajas ? ` x ${m.peso_cajas}kg` : ''}</div>` : ''}
          </td>
          <td class="text-right" style="font-family:var(--font-mono); font-weight:700;">${netos.toLocaleString('es-AR')} kg</td>
          <td class="text-center" style="font-family:var(--font-mono); color:var(--status-danger); font-weight:700;">${desc > 0 ? `-${desc}%` : '0%'}</td>
          <td class="text-right" style="font-family:var(--font-mono); font-weight:800; color:var(--status-success);">${liq.toLocaleString('es-AR')} kg</td>
          <td>
            <div>${escapeHtml(m.fletero_nombre || '-')}</div>
            <div style="font-family:var(--font-mono); font-size:0.75rem; color:var(--text-muted);">${escapeHtml(m.patente_camion || '')} · ${escapeHtml(m.tipo_camion || '')}</div>
          </td>
          <td class="text-center">${photoBadges}</td>
          <td class="text-right">
            <div style="display:inline-flex; gap:0.35rem;">
              <button type="button" class="btn-action-sm" onclick="FincaManager.showDetalleModal('${m.id}')" title="Ver Detalle y Fotos">
                <i class="fa-solid fa-eye"></i>
              </button>
              <button type="button" class="btn-action-sm btn-edit-user" onclick="FincaManager.openMovimientoModal('${m.id}')" title="Editar Movimiento">
                <i class="fa-solid fa-pen-to-square"></i>
              </button>
              <button type="button" class="btn-action-sm btn-delete-user" onclick="FincaManager.deleteMovimiento('${m.id}')" title="Eliminar Movimiento">
                <i class="fa-solid fa-trash-can"></i>
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  },

  // Abrir modal de alta / edición de movimiento
  openMovimientoModal(movId = null) {
    this.populateSelects();
    const modal = document.getElementById('modalFincaMovimiento');
    const title = document.getElementById('modalFincaMovimientoTitle');
    const hiddenId = document.getElementById('fincaMovId');

    const form = document.getElementById('fincaMovimientoForm');
    if (form) form.reset();

    // Resetear fotos
    ['ScanPesada', 'FotoPesadaFinca', 'FotoDtve1', 'FotoDtve2'].forEach(name => {
      const valEl = document.getElementById('val' + name);
      const prevEl = document.getElementById('prev' + name);
      const phEl = document.getElementById('ph' + name);
      const imgEl = document.getElementById('img' + name);
      const picker = document.getElementById('picker' + name);
      if (valEl) valEl.value = '';
      if (prevEl) prevEl.style.display = 'none';
      if (phEl) phEl.style.display = 'flex';
      if (imgEl) imgEl.src = '';
      if (picker) picker.classList.remove('has-image');
    });

    // Resetear chips
    document.querySelectorAll('#groupTipoProblema .finca-chip').forEach(c => c.classList.remove('selected'));

    // Resetear firmas digitales
    this.clearSignaturePad('FirmaEncargadoCorte');
    this.clearSignaturePad('FirmaPersonalCorte');

    const todayStr = getLocalDateString();
    const currentMonth = new Date().getMonth() + 1;

    if (movId) {
      const mov = AppState.finca.movimientos.find(m => m.id === movId);
      if (!mov) return;

      if (title) title.innerHTML = '<span class="card-icon-badge"><i class="fa-solid fa-pen-to-square"></i></span><span>Editar Movimiento en Finca</span>';
      if (hiddenId) hiddenId.value = mov.id;

      document.getElementById('fincaFecha').value = mov.fecha_movimiento || todayStr;
      document.getElementById('fincaMesDelAnio').value = mov.mes_del_anio || currentMonth;
      document.getElementById('fincaScan1').value = mov.scan_codigo || '';
      document.getElementById('fincaOrigen').value = mov.origen || 'EL CORDÓN';
      const destEl = document.getElementById('fincaDestino');
      if (destEl) destEl.value = mov.destino || '';
      const encEl = document.getElementById('fincaEncargadoCorte');
      if (encEl) encEl.value = mov.encargado_corte || '';
      const depEl = document.getElementById('fincaDepositoCaballete');
      if (depEl) depEl.value = mov.deposito_caballete || '';
      document.getElementById('fincaNrNro').value = mov.numero_remito || '';
      document.getElementById('fincaProductor').value = mov.productor_id || '';
      document.getElementById('fincaKilosNetos').value = mov.kilos_netos_finca || 0;
      const cantCajasEl = document.getElementById('fincaCantidadCajas');
      const pesoCajasEl = document.getElementById('fincaPesoCajas');
      if (cantCajasEl) cantCajasEl.value = mov.cantidad_cajas != null ? mov.cantidad_cajas : '';
      if (pesoCajasEl) pesoCajasEl.value = mov.peso_cajas != null ? mov.peso_cajas : '';
      document.getElementById('fincaPorcDescuento').value = mov.porcentaje_descuento_finca || 0;
      document.getElementById('fincaObservaciones').value = mov.observaciones || '';
      document.getElementById('fincaFletero').value = mov.fletero_id || '';
      document.getElementById('fincaPatente').value = mov.patente_camion || '';
      const patAcopEl = document.getElementById('fincaPatenteAcoplado');
      if (patAcopEl) patAcopEl.value = mov.patente_acoplado || '';
      const remBalEl = document.getElementById('fincaNroRemitoBalanza');
      if (remBalEl) remBalEl.value = mov.nro_remito_balanza || '';
      document.getElementById('fincaPrecioPorKilo').value = mov.precio_por_kilo || 0;
      document.getElementById('fincaPrecioTotal').value = mov.precio_total || 0;
      document.getElementById('fincaTarifaFlete').value = mov.tarifa_flete || 0;
      document.getElementById('fincaTotalFlete').value = mov.total_flete || 0;
      document.getElementById('fincaTemporada').value = mov.temporada || '2026';

      // Segmented
      this.setSegmentedValue('groupTipoOperacion', 'fincaTipoOperacion', mov.tipo_operacion || 'Productor a Finca');
      this.setSegmentedValue('groupVariedad', 'fincaVariedad', mov.variedad || 'Morado');
      this.setSegmentedValue('groupTipoAjo', 'fincaTipoAjo', mov.tipo_ajo || 'Tratado');
      this.setSegmentedValue('groupCaracteristicasAjo', 'fincaCaracteristicasAjo', mov.caracteristicas || 'Bueno');
      this.setSegmentedValue('groupEstadoAjo', 'fincaEstadoAjo', mov.estado_ajo || 'Rama/Verde');
      this.setSegmentedValue('groupTipoMercaderia', 'fincaTipoMercaderia', mov.tipo_mercaderia || 'Cajas');
      this.setSegmentedValue('groupTipoCamion', 'fincaTipoCamion', mov.tipo_camion || 'Batea');

      // Chips
      const probs = Array.isArray(mov.tipo_problema) ? mov.tipo_problema : [];
      document.querySelectorAll('#groupTipoProblema .finca-chip').forEach(c => {
        if (probs.includes(c.dataset.val)) c.classList.add('selected');
      });

      // Fotos
      this.setPhotoValue('ScanPesada', mov.scan_pesada_url);
      this.setPhotoValue('FotoPesadaFinca', mov.foto_pesada_finca_url);
      this.setPhotoValue('FotoDtve1', mov.foto_dtve_1_url);
      this.setPhotoValue('FotoDtve2', mov.foto_dtve_2_url);

      // Firmas Digitales
      this.setSignaturePadValue('FirmaEncargadoCorte', mov.firma_encargado_corte_url);
      this.setSignaturePadValue('FirmaPersonalCorte', mov.firma_personal_corte_url);

    } else {
      if (title) title.innerHTML = '<span class="card-icon-badge"><i class="fa-solid fa-wheat-awn"></i></span><span>Alta de Movimiento en Finca (Cosecha de Ajo)</span>';
      if (hiddenId) hiddenId.value = '';

      document.getElementById('fincaFecha').value = todayStr;
      document.getElementById('fincaMesDelAnio').value = currentMonth;
      const encEl = document.getElementById('fincaEncargadoCorte');
      if (encEl) encEl.value = '';
      const depEl = document.getElementById('fincaDepositoCaballete');
      if (depEl) depEl.value = '';
      const origEl = document.getElementById('fincaOrigen');
      if (origEl && origEl.options.length > 1) {
        origEl.selectedIndex = 1;
      }
      const destEl = document.getElementById('fincaDestino');
      if (destEl) destEl.value = '';
      const patAcopEl = document.getElementById('fincaPatenteAcoplado');
      if (patAcopEl) patAcopEl.value = '';
      const remBalEl = document.getElementById('fincaNroRemitoBalanza');
      if (remBalEl) remBalEl.value = '';
      document.getElementById('fincaKilosNetos').value = 0;
      const cantCajasEl = document.getElementById('fincaCantidadCajas');
      const pesoCajasEl = document.getElementById('fincaPesoCajas');
      if (cantCajasEl) cantCajasEl.value = '';
      if (pesoCajasEl) pesoCajasEl.value = '';
      document.getElementById('fincaPorcDescuento').value = 0;
      document.getElementById('fincaPrecioPorKilo').value = 0;
      document.getElementById('fincaPrecioTotal').value = 0;
      document.getElementById('fincaTarifaFlete').value = 0;
      document.getElementById('fincaTotalFlete').value = 0;
      document.getElementById('fincaTemporada').value = '2026';

      this.setSegmentedValue('groupTipoOperacion', 'fincaTipoOperacion', 'Productor a Finca');
      this.setSegmentedValue('groupVariedad', 'fincaVariedad', 'Morado');
      this.setSegmentedValue('groupTipoAjo', 'fincaTipoAjo', 'Tratado');
      this.setSegmentedValue('groupCaracteristicasAjo', 'fincaCaracteristicasAjo', 'Bueno');
      this.setSegmentedValue('groupEstadoAjo', 'fincaEstadoAjo', 'Rama/Verde');
      this.setSegmentedValue('groupTipoMercaderia', 'fincaTipoMercaderia', 'Cajas');
      this.setSegmentedValue('groupTipoCamion', 'fincaTipoCamion', 'Batea');
    }

    this.updateLiveCalculations();
    if (modal) { modal.style.display = 'flex'; modal.classList.add('open'); }
  },

  setSegmentedValue(groupId, inputId, val) {
    const group = document.getElementById(groupId);
    const input = document.getElementById(inputId);
    if (group && input) {
      input.value = val;
      group.querySelectorAll('.segmented-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.val === val);
      });
      if (groupId === 'groupTipoMercaderia') {
        const rowCajas = document.getElementById('rowDetalleCajas');
        if (rowCajas) {
          rowCajas.style.display = (val === 'Cajas') ? 'grid' : 'none';
        }
      }
    }
  },

  setPhotoValue(name, url) {
    if (!url) return;
    const valEl = document.getElementById('val' + name);
    const prevEl = document.getElementById('prev' + name);
    const phEl = document.getElementById('ph' + name);
    const imgEl = document.getElementById('img' + name);
    const picker = document.getElementById('picker' + name);

    if (valEl) valEl.value = url;
    if (imgEl) imgEl.src = url;
    if (prevEl) prevEl.style.display = 'block';
    if (phEl) phEl.style.display = 'none';
    if (picker) picker.classList.add('has-image');
  },

  closeMovimientoModal() {
    const modal = document.getElementById('modalFincaMovimiento');
    if (modal) { modal.style.display = 'none'; modal.classList.remove('open'); }
  },

  // Guardar movimiento (Alta o Edición) - 100% Offline-First
  async saveMovimiento() {
    if (this._isSavingMov) return;

    const movId = document.getElementById('fincaMovId')?.value;
    const fecha = document.getElementById('fincaFecha')?.value;
    const nroRemito = document.getElementById('fincaNrNro')?.value?.trim();
    const productorId = document.getElementById('fincaProductor')?.value;

    if (!fecha) {
      showToast('Selecciona la fecha del movimiento.', 'error');
      return;
    }
    if (!nroRemito) {
      showToast('Ingresa el N° de Remito / Ticket.', 'error');
      return;
    }
    if (!productorId) {
      showToast('Selecciona el productor de ajo.', 'error');
      return;
    }

    const kilosNetos = parseFloat(document.getElementById('fincaKilosNetos')?.value) || 0;
    const porcDesc = parseFloat(document.getElementById('fincaPorcDescuento')?.value) || 0;
    const precioKilo = parseFloat(document.getElementById('fincaPrecioPorKilo')?.value) || 0;
    const tarifaFlete = parseFloat(document.getElementById('fincaTarifaFlete')?.value) || 0;

    if (kilosNetos < 0 || precioKilo < 0 || tarifaFlete < 0) {
      showToast('Los kilos, precios y tarifas no pueden ser valores negativos.', 'error');
      return;
    }
    if (porcDesc < 0 || porcDesc > 100) {
      showToast('El porcentaje de descuento debe estar entre 0% y 100%.', 'error');
      return;
    }

    const saveBtn = document.querySelector('#fincaMovimientoForm button[type="submit"]');
    const prevSaveHtml = saveBtn ? saveBtn.innerHTML : '';
    this._isSavingMov = true;
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Guardando...';
    }

    try {
      const prodObj = AppState.finca.productores.find(p => p.id === productorId || p.nombre === productorId);
      const productorNombre = prodObj ? prodObj.nombre : productorId;

      const fleteroId = document.getElementById('fincaFletero')?.value;
      const fletObj = AppState.finca.fleteros.find(f => f.id === fleteroId || f.nombre === fleteroId);
      const fleteroNombre = fletObj ? fletObj.nombre : '';

      const kilosLiq = Math.max(0, Math.round(kilosNetos * (1 - (porcDesc / 100)) * 100) / 100);

      let precioTotal = parseFloat(document.getElementById('fincaPrecioTotal')?.value) || 0;
      if (precioTotal <= 0 && precioKilo > 0) {
        precioTotal = Math.round(kilosLiq * precioKilo * 100) / 100;
      }

      let totalFlete = parseFloat(document.getElementById('fincaTotalFlete')?.value) || 0;
      if (totalFlete <= 0 && tarifaFlete > 0) {
        totalFlete = tarifaFlete > 100 ? tarifaFlete : Math.round(kilosNetos * tarifaFlete * 100) / 100;
      }

      // Problemas seleccionados
      const problemas = [];
      document.querySelectorAll('#groupTipoProblema .finca-chip.selected').forEach(c => {
        problemas.push(c.dataset.val);
      });

      const isUUID = (str) => typeof str === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str);

      const cantCajasVal = parseFloat(document.getElementById('fincaCantidadCajas')?.value);
      const pesoCajasVal = parseFloat(document.getElementById('fincaPesoCajas')?.value);
      const cantCajas = !isNaN(cantCajasVal) && cantCajasVal >= 0 ? cantCajasVal : null;
      const pesoCajas = !isNaN(pesoCajasVal) && pesoCajasVal >= 0 ? pesoCajasVal : null;
      const parsedMes = parseInt(document.getElementById('fincaMesDelAnio')?.value, 10) || parseInt(String(fecha).split('-')[1], 10) || (new Date().getMonth() + 1);

      const record = {
        id: movId || ('mov_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5)),
        fecha_movimiento: fecha,
        mes_del_anio: parsedMes,
        scan_pesada_url: document.getElementById('valScanPesada')?.value || '',
        scan_codigo: document.getElementById('fincaScan1')?.value?.trim() || '',
        tipo_operacion: document.getElementById('fincaTipoOperacion')?.value || 'Productor a Finca',
        origen: document.getElementById('fincaOrigen')?.value || 'EL CORDÓN',
        destino: document.getElementById('fincaDestino')?.value || '',
        encargado_corte: document.getElementById('fincaEncargadoCorte')?.value?.trim() || '',
        deposito_caballete: document.getElementById('fincaDepositoCaballete')?.value?.trim() || '',
        numero_remito: nroRemito,
        productor_id: prodObj?.id || null,
        productor_nombre: productorNombre,
        variedad: document.getElementById('fincaVariedad')?.value || 'Morado',
        tipo_ajo: document.getElementById('fincaTipoAjo')?.value || 'Tratado',
        caracteristicas: document.getElementById('fincaCaracteristicasAjo')?.value || 'Bueno',
        estado_ajo: document.getElementById('fincaEstadoAjo')?.value || 'Rama/Verde',
        tipo_problema: problemas,
        tipo_mercaderia: document.getElementById('fincaTipoMercaderia')?.value || 'Cajas',
        cantidad_cajas: cantCajas,
        peso_cajas: pesoCajas,
        foto_pesada_finca_url: document.getElementById('valFotoPesadaFinca')?.value || '',
        kilos_netos_finca: kilosNetos,
        porcentaje_descuento_finca: porcDesc,
        kilos_liquidados: kilosLiq,
        observaciones: document.getElementById('fincaObservaciones')?.value?.trim() || '',
        fletero_id: fletObj?.id || null,
        fletero_nombre: fleteroNombre,
        nro_remito_balanza: document.getElementById('fincaNroRemitoBalanza')?.value?.trim() || '',
        patente_camion: document.getElementById('fincaPatente')?.value?.trim() || '',
        patente_acoplado: document.getElementById('fincaPatenteAcoplado')?.value?.trim() || '',
        tipo_camion: document.getElementById('fincaTipoCamion')?.value || 'Batea',
        foto_dtve_1_url: document.getElementById('valFotoDtve1')?.value || '',
        foto_dtve_2_url: document.getElementById('valFotoDtve2')?.value || '',
        firma_encargado_corte_url: document.getElementById('valFirmaEncargadoCorte')?.value || '',
        firma_personal_corte_url: document.getElementById('valFirmaPersonalCorte')?.value || '',
        precio_por_kilo: precioKilo,
        precio_total: precioTotal,
        tarifa_flete: tarifaFlete,
        total_flete: totalFlete,
        temporada: document.getElementById('fincaTemporada')?.value || '2026',
        creado_por: AppState.currentUser?.username || 'operador',
        synced: false,
        updated_at: new Date().toISOString()
      };

      // 1. Guardar de inmediato localmente en memoria y localStorage (100% offline-ready)
      if (movId) {
        const idx = AppState.finca.movimientos.findIndex(m => m.id === movId);
        if (idx !== -1) AppState.finca.movimientos[idx] = record;
        else AppState.finca.movimientos.unshift(record);
      } else {
        record.created_at = new Date().toISOString();
        AppState.finca.movimientos.unshift(record);
      }

      this.saveToLocalStorage();
      this.closeMovimientoModal();
      this.renderKPIs();
      this.renderMovimientosTable();
      if (AppState.activeTab === 'tab-finca-dashboard' || document.getElementById('tab-finca-dashboard')?.classList.contains('active')) {
        this.renderDashboard();
      }
      if (typeof AudioPlayer !== 'undefined') AudioPlayer.playSuccessBeep();

      // 2. Intentar persistencia inmediata si hay conexión a internet y Supabase
      let uploadedToSupabase = false;
      if (navigator.onLine && AppState.supabaseClient && AppState.supabaseConnected) {
        try {
          const payload = { ...record };
          delete payload.kilos_liquidados; // columna generada en PostgreSQL
          delete payload.synced;
          if (!isUUID(payload.id)) delete payload.id;
          if (!isUUID(payload.productor_id)) payload.productor_id = null;
          if (!isUUID(payload.fletero_id)) payload.fletero_id = null;

          const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout de red Supabase')), 4000));
          const upsertPromise = AppState.supabaseClient.from('finca_movimientos').upsert([payload]).select();

          let { data, error } = await Promise.race([upsertPromise, timeoutPromise]);
          if (error && (error.code === 'PGRST204' || (error.message && (error.message.includes('cajas') || error.message.includes('schema cache'))))) {
            delete payload.cantidad_cajas;
            delete payload.peso_cajas;
            delete payload.encargado_corte;
            delete payload.deposito_caballete;
            delete payload.destino;
            delete payload.caracteristicas;
            delete payload.patente_acoplado;
            delete payload.nro_remito_balanza;
            delete payload.firma_encargado_corte_url;
            delete payload.firma_personal_corte_url;
            const retryPromise = AppState.supabaseClient.from('finca_movimientos').upsert([payload]).select();
            const retryResult = await Promise.race([retryPromise, timeoutPromise]);
            data = retryResult.data;
            error = retryResult.error;
          }

          if (!error && data && data[0] && data[0].id) {
            record.id = data[0].id;
            record.synced = true;
            uploadedToSupabase = true;
            this.saveToLocalStorage();
          }
        } catch (err) {
          console.warn('Conexión débil o fallo temporal al enviar a Supabase:', err);
        }
      }

      if (uploadedToSupabase) {
        showToast(`✅ Movimiento ${nroRemito} guardado y sincronizado (${kilosNetos.toLocaleString('es-AR')} kg).`, 'success');
      } else {
        if (!AppState.finca.pendingQueue) AppState.finca.pendingQueue = [];
        const existsInQueue = AppState.finca.pendingQueue.some(x => x.id === record.id);
        if (!existsInQueue) AppState.finca.pendingQueue.push(record);
        this.savePendingQueue();
        showToast(`✅ Guardado en el dispositivo (Modo Offline). Se sincronizará automáticamente cuando vuelva la señal.`, 'info');
      }

      this.updateSyncUI();
    } finally {
      this._isSavingMov = false;
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.innerHTML = prevSaveHtml;
      }
    }
  },

  // Eliminar movimiento
  async deleteMovimiento(movId) {
    const mov = AppState.finca.movimientos.find(m => m.id === movId);
    if (!mov) return;

    if (!confirm(`¿Está seguro de eliminar el movimiento de remito "${mov.numero_remito}" (${mov.kilos_netos_finca} kg)?`)) {
      return;
    }

    AppState.finca.movimientos = AppState.finca.movimientos.filter(m => m.id !== movId);
    this.saveToLocalStorage();
    this.renderKPIs();
    this.renderMovimientosTable();
    if (AppState.activeTab === 'tab-finca-dashboard' || document.getElementById('tab-finca-dashboard')?.classList.contains('active')) {
      this.renderDashboard();
    }

    if (AppState.supabaseClient && AppState.supabaseConnected && !String(movId).startsWith('mov_')) {
      try {
        await AppState.supabaseClient.from('finca_movimientos').delete().eq('id', movId);
      } catch (e) {
        console.warn('Error eliminando en Supabase:', e);
      }
    }

    showToast('Movimiento eliminado correctamente.', 'info');
  },

  // Mostrar Detalle Completo y Visor de Fotos
  showDetalleModal(movId) {
    const mov = AppState.finca.movimientos.find(m => m.id === movId);
    if (!mov) return;

    const modal = document.getElementById('modalFincaDetalle');
    const content = document.getElementById('detailFincaContent');
    const title = document.getElementById('detailFincaTitle');

    if (title) title.textContent = `Remito ${mov.numero_remito || mov.scan_codigo || 'Sin N°'} · ${mov.productor_nombre}`;

    const netos = parseFloat(mov.kilos_netos_finca) || 0;
    const desc = parseFloat(mov.porcentaje_descuento_finca) || 0;
    const liq = parseFloat(mov.kilos_liquidados) || Math.round(netos * (1 - desc/100) * 100) / 100;
    const total$ = parseFloat(mov.precio_total) || 0;
    const flete$ = parseFloat(mov.total_flete) || 0;
    const problemas = Array.isArray(mov.tipo_problema) && mov.tipo_problema.length > 0 ? mov.tipo_problema.join(', ') : 'Ninguno reportado';

    const photos = [];
    if (mov.scan_pesada_url) photos.push({ title: 'Ticket Báscula / Pesada', url: mov.scan_pesada_url });
    if (mov.foto_pesada_finca_url) photos.push({ title: 'Foto Pesada en Finca', url: mov.foto_pesada_finca_url });
    if (mov.foto_dtve_1_url) photos.push({ title: 'Foto 1 DTVE (Frente)', url: mov.foto_dtve_1_url });
    if (mov.foto_dtve_2_url) photos.push({ title: 'Foto 2 DTVE (Dorso)', url: mov.foto_dtve_2_url });
    if (mov.firma_encargado_corte_url) photos.push({ title: 'Firma Encargado Corte', url: mov.firma_encargado_corte_url });
    if (mov.firma_personal_corte_url) photos.push({ title: 'Firma Encargado Personal de Corte', url: mov.firma_personal_corte_url });

    content.innerHTML = `
      <div class="finca-detail-grid">
        <div class="finca-detail-box">
          <div class="label">Fecha y Mes</div>
          <div class="val">${escapeHtml(mov.fecha_movimiento || '-')} (Mes ${mov.mes_del_anio || '-'})</div>
        </div>
        <div class="finca-detail-box">
          <div class="label">Operación, Origen y Destino</div>
          <div class="val">${escapeHtml(mov.tipo_operacion || '-')} · ${escapeHtml(mov.origen || '-')}${mov.destino ? ` → ${escapeHtml(mov.destino)}` : ''}</div>
        </div>
        ${(mov.encargado_corte || mov.deposito_caballete) ? `
        <div class="finca-detail-box">
          <div class="label">Encargado del Corte y Depósito Caballete</div>
          <div class="val">${escapeHtml(mov.encargado_corte || '-')} · ${escapeHtml(mov.deposito_caballete || '-')}</div>
        </div>
        ` : ''}
        <div class="finca-detail-box">
          <div class="label">Productor</div>
          <div class="val" style="color:var(--accent-primary);">${escapeHtml(mov.productor_nombre || '-')}</div>
        </div>
        <div class="finca-detail-box">
          <div class="label">Clasificación Ajo</div>
          <div class="val">${escapeHtml(mov.variedad)} · ${escapeHtml(mov.tipo_ajo)}${mov.caracteristicas ? ` · ${escapeHtml(mov.caracteristicas)}` : ''} · ${escapeHtml(mov.estado_ajo)}</div>
        </div>
        <div class="finca-detail-box">
          <div class="label">Mercadería & Problemas</div>
          <div class="val">${escapeHtml(mov.tipo_mercaderia || 'Cajas')}${mov.tipo_mercaderia === 'Cajas' && mov.cantidad_cajas ? ` (${mov.cantidad_cajas} cjs${mov.peso_cajas ? ` x ${mov.peso_cajas} kg` : ''})` : ''} · <span style="color:var(--status-danger); font-size:0.85rem;">${escapeHtml(problemas)}</span></div>
        </div>
        <div class="finca-detail-box">
          <div class="label">Kilos y Liquidación</div>
          <div class="val mono" style="color:var(--status-success);">Neto: ${netos.toLocaleString('es-AR')} kg (-${desc}%) → Liq: ${liq.toLocaleString('es-AR')} kg</div>
        </div>
        <div class="finca-detail-box">
          <div class="label">Importe Productor</div>
          <div class="val mono" style="font-size:1.15rem; color:var(--text-primary);">$ ${total$.toLocaleString('es-AR', { minimumFractionDigits: 2 })}</div>
        </div>
        <div class="finca-detail-box">
          <div class="label">Transporte, Patentes y Balanza</div>
          <div class="val">${escapeHtml(mov.fletero_nombre || '-')} (Camión: ${escapeHtml(mov.patente_camion || '-')}${mov.patente_acoplado ? ` · Acoplado: ${escapeHtml(mov.patente_acoplado)}` : ''} · ${escapeHtml(mov.tipo_camion || '-')})${mov.nro_remito_balanza ? ` · Balanza: ${escapeHtml(mov.nro_remito_balanza)}` : ''} · Flete: $ ${flete$.toLocaleString('es-AR')}</div>
        </div>
      </div>

      ${mov.observaciones ? `
        <div class="finca-detail-box" style="margin-bottom:1.5rem;">
          <div class="label">Observaciones</div>
          <div class="val" style="font-weight:400; font-size:0.9rem;">${escapeHtml(mov.observaciones)}</div>
        </div>
      ` : ''}

      <div style="font-weight:700; margin-top:1.5rem; margin-bottom:0.5rem; color:var(--text-primary);">
        <i class="fa-solid fa-camera"></i> Documentación Fotográfica (${photos.length} fotos adjuntas)
      </div>

      ${photos.length === 0 ? `
        <div style="background:var(--bg-secondary); border-radius:var(--radius-md); padding:1.5rem; text-align:center; color:var(--text-muted); font-size:0.88rem;">
          No se adjuntaron fotos para este movimiento.
        </div>
      ` : `
        <div class="finca-gallery-grid">
          ${photos.filter(p => /^(https?:\/\/|data:image\/)/i.test(String(p.url || '').trim())).map(p => `
            <div class="finca-gallery-item">
              <a href="${escapeHtml(p.url)}" target="_blank" rel="noopener noreferrer" title="Clic para ampliar en nueva pestaña">
                <img src="${escapeHtml(p.url)}" alt="${escapeHtml(p.title)}">
              </a>
              <div class="title">${escapeHtml(p.title)}</div>
            </div>
          `).join('')}
        </div>
      `}
    `;

    if (modal) { modal.style.display = 'flex'; modal.classList.add('open'); }
  },

  // ============================================================================
  // CÁLCULOS Y LIQUIDACIONES (PRODUCTORES & FLETEROS)
  // ============================================================================
  calcularLiquidacionProductor() {
    const prodId = document.getElementById('liqProdSelect')?.value;
    const temporada = document.getElementById('liqProdTemporada')?.value || '2026';
    const dateFrom = document.getElementById('liqProdDateFrom')?.value;
    const dateTo = document.getElementById('liqProdDateTo')?.value;
    const tbody = document.getElementById('liqProdTableBody');

    if (!prodId) {
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="10" style="text-align:center; padding:2.5rem; color:var(--text-muted);">Selecciona un productor arriba para calcular la liquidación.</td></tr>`;
      }
      return;
    }

    const prodObj = AppState.finca.productores.find(p => p.id === prodId || p.nombre === prodId);
    const prodNombre = prodObj ? prodObj.nombre : prodId;

    let items = AppState.finca.movimientos.filter(m => 
      (m.productor_id === prodId || m.productor_nombre === prodNombre) &&
      (m.temporada || '2026') === temporada
    );

    if (dateFrom) items = items.filter(m => m.fecha_movimiento >= dateFrom);
    if (dateTo) items = items.filter(m => m.fecha_movimiento <= dateTo);

    const totalNeto = items.reduce((acc, m) => acc + (parseFloat(m.kilos_netos_finca) || 0), 0);
    const totalLiq = items.reduce((acc, m) => acc + (parseFloat(m.kilos_liquidados) || 0), 0);
    const total$ = items.reduce((acc, m) => acc + (parseFloat(m.precio_total) || 0), 0);

    const bannerTitle = document.getElementById('liqProdBannerTitle');
    const bannerSub = document.getElementById('liqProdBannerSubtitle');
    const bannerTotal = document.getElementById('liqProdBannerTotal');
    const bannerKilos = document.getElementById('liqProdBannerKilos');

    if (bannerTitle) bannerTitle.textContent = `Liquidación Productor: ${prodNombre}`;
    if (bannerSub) bannerSub.textContent = `Temporada ${temporada} · ${items.length} partidas registradas`;
    if (bannerTotal) bannerTotal.textContent = `$ ${total$.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    if (bannerKilos) bannerKilos.textContent = `${Math.round(totalLiq).toLocaleString('es-AR')} kg liquidados (${Math.round(totalNeto).toLocaleString('es-AR')} kg brutos)`;

    if (tbody) {
      if (items.length === 0) {
        tbody.innerHTML = `<tr><td colspan="10" style="text-align:center; padding:2rem; color:var(--text-muted);">No hay partidas registradas para este productor en el período seleccionado.</td></tr>`;
        return;
      }

      tbody.innerHTML = items.map(m => {
        const netos = parseFloat(m.kilos_netos_finca) || 0;
        const desc = parseFloat(m.porcentaje_descuento_finca) || 0;
        const liq = parseFloat(m.kilos_liquidados) || Math.round(netos * (1 - desc/100) * 100) / 100;
        const pk = parseFloat(m.precio_por_kilo) || 0;
        const sub = parseFloat(m.precio_total) || Math.round(liq * pk * 100) / 100;

        return `
          <tr>
            <td><strong style="font-family:var(--font-mono);">${escapeHtml(m.fecha_movimiento || '')}</strong></td>
            <td><span class="ui-kbd">${escapeHtml(m.numero_remito || m.scan_codigo || '-')}</span></td>
            <td>${escapeHtml(m.tipo_operacion || '-')}</td>
            <td><span class="ui-badge ui-badge-violet">${escapeHtml(m.variedad || '-')}</span></td>
            <td>${escapeHtml(m.tipo_ajo || '')} · ${escapeHtml(m.estado_ajo || '')}</td>
            <td class="text-right" style="font-family:var(--font-mono);">${netos.toLocaleString('es-AR')} kg</td>
            <td class="text-center" style="font-family:var(--font-mono); color:var(--status-danger); font-weight:700;">-${desc}%</td>
            <td class="text-right" style="font-family:var(--font-mono); font-weight:800; color:var(--status-success);">${liq.toLocaleString('es-AR')} kg</td>
            <td class="text-right" style="font-family:var(--font-mono);">$ ${pk.toFixed(2)}</td>
            <td class="text-right" style="font-family:var(--font-mono); font-weight:800; color:var(--text-primary);">$ ${sub.toLocaleString('es-AR', { minimumFractionDigits: 2 })}</td>
          </tr>
        `;
      }).join('');
    }
  },

  calcularLiquidacionFletero() {
    const fletId = document.getElementById('liqFletSelect')?.value;
    const temporada = document.getElementById('liqFletTemporada')?.value || '2026';
    const dateFrom = document.getElementById('liqFletDateFrom')?.value;
    const dateTo = document.getElementById('liqFletDateTo')?.value;
    const tbody = document.getElementById('liqFletTableBody');

    if (!fletId) {
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="9" style="text-align:center; padding:2.5rem; color:var(--text-muted);">Selecciona un fletero arriba para calcular los fletes.</td></tr>`;
      }
      return;
    }

    const fletObj = AppState.finca.fleteros.find(f => f.id === fletId || f.nombre === fletId);
    const fletNombre = fletObj ? fletObj.nombre : fletId;

    let items = AppState.finca.movimientos.filter(m => 
      (m.fletero_id === fletId || m.fletero_nombre === fletNombre) &&
      (m.temporada || '2026') === temporada
    );

    if (dateFrom) items = items.filter(m => m.fecha_movimiento >= dateFrom);
    if (dateTo) items = items.filter(m => m.fecha_movimiento <= dateTo);

    const totalKilos = items.reduce((acc, m) => acc + (parseFloat(m.kilos_netos_finca) || 0), 0);
    const totalFlete$ = items.reduce((acc, m) => acc + (parseFloat(m.total_flete) || 0), 0);

    const bannerTitle = document.getElementById('liqFletBannerTitle');
    const bannerSub = document.getElementById('liqFletBannerSubtitle');
    const bannerTotal = document.getElementById('liqFletBannerTotal');
    const bannerViajes = document.getElementById('liqFletBannerViajes');

    if (bannerTitle) bannerTitle.textContent = `Liquidación Fletero: ${fletNombre}`;
    if (bannerSub) bannerSub.textContent = `Temporada ${temporada} · Patente habitual: ${fletObj?.patente_habitual || '-'}`;
    if (bannerTotal) bannerTotal.textContent = `$ ${totalFlete$.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    if (bannerViajes) bannerViajes.textContent = `${items.length} viajes realizados · ${Math.round(totalKilos).toLocaleString('es-AR')} kg transportados`;

    if (tbody) {
      if (items.length === 0) {
        tbody.innerHTML = `<tr><td colspan="9" style="text-align:center; padding:2rem; color:var(--text-muted);">No hay viajes registrados para este fletero en el período seleccionado.</td></tr>`;
        return;
      }

      tbody.innerHTML = items.map(m => {
        const kilos = parseFloat(m.kilos_netos_finca) || 0;
        const tarifa = parseFloat(m.tarifa_flete) || 0;
        const sub = parseFloat(m.total_flete) || 0;

        return `
          <tr>
            <td><strong style="font-family:var(--font-mono);">${escapeHtml(m.fecha_movimiento || '')}</strong></td>
            <td><span class="ui-kbd">${escapeHtml(m.numero_remito || m.scan_codigo || '-')}</span></td>
            <td>${escapeHtml(m.tipo_operacion || '-')}</td>
            <td>${escapeHtml(m.origen || 'EL CORDÓN')}</td>
            <td><span class="ui-kbd">${escapeHtml(m.patente_camion || '-')}</span></td>
            <td>${escapeHtml(m.tipo_camion || 'Batea')}</td>
            <td class="text-right" style="font-family:var(--font-mono); font-weight:700;">${kilos.toLocaleString('es-AR')} kg</td>
            <td class="text-right" style="font-family:var(--font-mono);">$ ${tarifa.toFixed(2)}</td>
            <td class="text-right" style="font-family:var(--font-mono); font-weight:800; color:var(--status-success);">$ ${sub.toLocaleString('es-AR', { minimumFractionDigits: 2 })}</td>
          </tr>
        `;
      }).join('');
    }
  },

  // Exportar Excel de Liquidación Productor
  exportLiquidacionProductorExcel() {
    const prodId = document.getElementById('liqProdSelect')?.value;
    if (!prodId) {
      showToast('Selecciona un productor primero.', 'warning');
      return;
    }
    const prodObj = AppState.finca.productores.find(p => p.id === prodId || p.nombre === prodId);
    const prodNombre = prodObj ? prodObj.nombre : prodId;
    const temporada = document.getElementById('liqProdTemporada')?.value || '2026';

    const items = AppState.finca.movimientos.filter(m => 
      (m.productor_id === prodId || m.productor_nombre === prodNombre) &&
      (m.temporada || '2026') === temporada
    );

    if (items.length === 0) {
      showToast('No hay datos para exportar.', 'info');
      return;
    }

    const data = [
      ['MAGARETTO - LIQUIDACIÓN DE COSECHA DE AJO'],
      ['PRODUCTOR:', prodNombre],
      ['CUIT / DNI:', prodObj?.cuit_dni || ''],
      ['TEMPORADA:', temporada],
      ['FECHA EMISIÓN:', new Date().toLocaleDateString('es-AR')],
      [],
      ['Fecha', 'N° Remito', 'Operación', 'Variedad', 'Tipo Ajo', 'Estado', 'Mercadería', 'Kilos Netos', '% Descuento', 'Kilos Liquidados', 'Precio $/kg', 'Total a Pagar ($)']
    ];

    let totalNeto = 0;
    let totalLiq = 0;
    let total$ = 0;

    items.forEach(m => {
      const net = parseFloat(m.kilos_netos_finca) || 0;
      const desc = parseFloat(m.porcentaje_descuento_finca) || 0;
      const liq = parseFloat(m.kilos_liquidados) || (net * (1 - desc/100));
      const pk = parseFloat(m.precio_por_kilo) || 0;
      const tot = parseFloat(m.precio_total) || (liq * pk);

      totalNeto += net;
      totalLiq += liq;
      total$ += tot;

      data.push([
        m.fecha_movimiento,
        m.numero_remito,
        m.tipo_operacion,
        m.variedad,
        m.tipo_ajo,
        m.estado_ajo,
        m.tipo_mercaderia,
        net,
        desc,
        liq,
        pk,
        tot
      ]);
    });

    data.push([]);
    data.push(['TOTALES', '', '', '', '', '', '', totalNeto, '', totalLiq, '', total$]);

    if (typeof XLSX !== 'undefined') {
      const ws = XLSX.utils.aoa_to_sheet(data);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Liquidacion');
      XLSX.writeFile(wb, `Liquidacion_Productor_${prodNombre.replace(/\s+/g, '_')}_${temporada}.xlsx`);
      showToast('Excel de liquidación generado con éxito.', 'success');
    }
  },

  // Exportar Excel de Liquidación Fletero
  exportLiquidacionFleteroExcel() {
    const fletId = document.getElementById('liqFletSelect')?.value;
    if (!fletId) {
      showToast('Selecciona un fletero primero.', 'warning');
      return;
    }
    const fletObj = AppState.finca.fleteros.find(f => f.id === fletId || f.nombre === fletId);
    const fletNombre = fletObj ? fletObj.nombre : fletId;
    const temporada = document.getElementById('liqFletTemporada')?.value || '2026';

    const items = AppState.finca.movimientos.filter(m => 
      (m.fletero_id === fletId || m.fletero_nombre === fletNombre) &&
      (m.temporada || '2026') === temporada
    );

    if (items.length === 0) {
      showToast('No hay datos para exportar.', 'info');
      return;
    }

    const data = [
      ['MAGARETTO - LIQUIDACIÓN DE TRANSPORTE Y FLETES'],
      ['FLETERO / TRANSPORTE:', fletNombre],
      ['CUIT:', fletObj?.cuit || ''],
      ['PATENTE HABITUAL:', fletObj?.patente_habitual || ''],
      ['TEMPORADA:', temporada],
      ['FECHA EMISIÓN:', new Date().toLocaleDateString('es-AR')],
      [],
      ['Fecha', 'N° Remito', 'Operación', 'Origen', 'Patente', 'Tipo Camión', 'Kilos Transportados', 'Tarifa Flete ($)', 'Total Flete ($)']
    ];

    let totalKg = 0;
    let total$ = 0;

    items.forEach(m => {
      const kg = parseFloat(m.kilos_netos_finca) || 0;
      const tarifa = parseFloat(m.tarifa_flete) || 0;
      const tot = parseFloat(m.total_flete) || 0;

      totalKg += kg;
      total$ += tot;

      data.push([
        m.fecha_movimiento,
        m.numero_remito,
        m.tipo_operacion,
        m.origen,
        m.patente_camion,
        m.tipo_camion,
        kg,
        tarifa,
        tot
      ]);
    });

    data.push([]);
    data.push(['TOTALES', '', '', '', '', '', totalKg, '', total$]);

    if (typeof XLSX !== 'undefined') {
      const ws = XLSX.utils.aoa_to_sheet(data);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Liquidacion_Fletes');
      XLSX.writeFile(wb, `Liquidacion_Flete_${fletNombre.replace(/\s+/g, '_')}_${temporada}.xlsx`);
      showToast('Excel de fletes generado con éxito.', 'success');
    }
  },

  // ============================================================================
  // DASHBOARD ESTADÍSTICO DE FINCA (KPIs, 8 Gráficos, Filtros, Excel y PDF)
  // ============================================================================
  charts: {},

  destroyDashboardCharts() {
    if (!this.charts) this.charts = {};
    Object.keys(this.charts).forEach(key => {
      try {
        if (this.charts[key] && typeof this.charts[key].destroy === 'function') {
          this.charts[key].destroy();
        }
      } catch (e) {
        console.warn('Error destruyendo gráfico Finca', key, e);
      }
    });
    this.charts = {};

    // Doble verificación directa en los canvas del DOM para evitar errores de Chart.js
    const canvasIds = [
      'chartFincaProductores', 'chartFincaEvolucion', 'chartFincaVariedades',
      'chartFincaMercaderia', 'chartFincaEstados', 'chartFincaProblemas',
      'chartFincaTiposAjo', 'chartFincaFleteros'
    ];
    if (typeof Chart !== 'undefined' && typeof Chart.getChart === 'function') {
      canvasIds.forEach(id => {
        try {
          const chart = Chart.getChart(id);
          if (chart) chart.destroy();
        } catch (e) {}
      });
    }
  },

  getChartThemeColors() {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark' || document.body.classList.contains('dark-theme');
    return {
      textColor: isDark ? '#CBD5E1' : '#334155',
      gridColor: isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.06)',
      tooltipBg: isDark ? 'rgba(15, 23, 42, 0.95)' : 'rgba(255, 255, 255, 0.95)',
      tooltipText: isDark ? '#F8FAFC' : '#0F172A',
      accentPrimary: '#6366F1',
      accentSuccess: '#10B981',
      accentWarning: '#F59E0B',
      accentDanger: '#EF4444',
      accentInfo: '#06B6D4',
      accentPurple: '#8B5CF6',
      accentOrange: '#F97316'
    };
  },

  resetDashboardFilters() {
    const selTemp = document.getElementById('dashFincaFilterTemporada');
    if (selTemp) selTemp.value = '2026';
    const inpDesde = document.getElementById('dashFincaFechaDesde');
    if (inpDesde) inpDesde.value = '';
    const inpHasta = document.getElementById('dashFincaFechaHasta');
    if (inpHasta) inpHasta.value = '';
    const selProd = document.getElementById('dashFincaFilterProductor');
    if (selProd) selProd.value = '';
    const selVar = document.getElementById('dashFincaFilterVariedad');
    if (selVar) selVar.value = '';
    const selOp = document.getElementById('dashFincaFilterOperacion');
    if (selOp) selOp.value = '';

    this.renderDashboard();
    showToast('Filtros del Dashboard restablecidos.', 'info');
  },

  getFilteredDashboardMovements() {
    const movs = AppState.finca.movimientos || [];
    const temporada = (document.getElementById('dashFincaFilterTemporada')?.value || '2026').trim();
    const desde = (document.getElementById('dashFincaFechaDesde')?.value || '').trim();
    const hasta = (document.getElementById('dashFincaFechaHasta')?.value || '').trim();
    const productor = (document.getElementById('dashFincaFilterProductor')?.value || '').trim();
    const variedad = (document.getElementById('dashFincaFilterVariedad')?.value || '').trim();
    const operacion = (document.getElementById('dashFincaFilterOperacion')?.value || '').trim();

    let list = movs.slice();

    // 1. Temporada (robusto ante números y strings, admite 'todas')
    if (temporada && temporada.toLowerCase() !== 'todas') {
      list = list.filter(m => {
        const t = String(m.temporada || '').trim();
        return !t || t === temporada || (temporada === '2026' && (!t || t === '2026'));
      });
    }

    // 2. Fechas (compara solo parte YYYY-MM-DD sin verse afectado por timestamps ISO)
    if (desde) {
      list = list.filter(m => {
        const d = (m.fecha_movimiento || '').split('T')[0];
        return d ? d >= desde : true;
      });
    }
    if (hasta) {
      list = list.filter(m => {
        const d = (m.fecha_movimiento || '').split('T')[0];
        return d ? d <= hasta : true;
      });
    }

    // 3. Productor (ignora 'todos', compara por id o nombre insensitive)
    if (productor && productor.toLowerCase() !== 'todos' && productor !== '') {
      const pLow = productor.toLowerCase();
      list = list.filter(m => 
        (m.productor_id && String(m.productor_id).toLowerCase() === pLow) ||
        (m.productor_nombre && m.productor_nombre.trim().toLowerCase() === pLow)
      );
    }

    // 4. Variedad (ignora 'todas')
    if (variedad && variedad.toLowerCase() !== 'todas' && variedad !== '') {
      const vLow = variedad.toLowerCase();
      list = list.filter(m => (m.variedad || '').trim().toLowerCase() === vLow);
    }

    // 5. Operación (ignora 'todas')
    if (operacion && operacion.toLowerCase() !== 'todas' && operacion !== '') {
      const oLow = operacion.toLowerCase();
      list = list.filter(m => (m.tipo_operacion || '').trim().toLowerCase() === oLow);
    }

    return list;
  },

  renderDashboard() {
    this.populateSelects();
    const list = this.getFilteredDashboardMovements();

    // 1. Cálculos de KPIs robustos con soporte para cualquier variante de campo
    const totalKilosNetos = list.reduce((acc, m) => acc + (parseFloat(m.kilos_netos_finca ?? m.kilos_netos ?? m.kilos) || 0), 0);
    const totalKilosLiq = list.reduce((acc, m) => {
      const net = parseFloat(m.kilos_netos_finca ?? m.kilos_netos ?? m.kilos) || 0;
      const desc = parseFloat(m.porcentaje_descuento_finca) || 0;
      const parsedLiq = parseFloat(m.kilos_liquidados ?? m.kilos_liq);
      return acc + (!isNaN(parsedLiq) && parsedLiq > 0 ? parsedLiq : Math.round(net * (1 - desc / 100) * 100) / 100);
    }, 0);
    const totalDescuentoKg = Math.max(0, totalKilosNetos - totalKilosLiq);
    const descPromedio = totalKilosNetos > 0 ? (totalDescuentoKg / totalKilosNetos) * 100 : 0;
    const totalViajes = list.length;
    const promKgViaje = totalViajes > 0 ? Math.round(totalKilosNetos / totalViajes) : 0;

    const itemsCajas = list.filter(m => (m.tipo_mercaderia || '').toLowerCase().includes('caja'));
    const totalCajas = itemsCajas.reduce((acc, m) => acc + (parseFloat(m.cantidad_cajas) || 0), 0);
    const kilosEnCajas = itemsCajas.reduce((acc, m) => acc + (parseFloat(m.kilos_netos_finca ?? m.kilos_netos ?? m.kilos) || 0), 0);
    const promPesoCaja = totalCajas > 0 ? (kilosEnCajas / totalCajas) : 0;

    const totalFlete = list.reduce((acc, m) => acc + (parseFloat(m.total_flete) || 0), 0);
    const promFleteKg = totalKilosNetos > 0 ? (totalFlete / totalKilosNetos) : 0;

    // Desglose por Productor
    const prodMap = {};
    list.forEach(m => {
      const name = m.productor_nombre || 'Sin Productor';
      if (!prodMap[name]) {
        prodMap[name] = { nombre: name, viajes: 0, neto: 0, liq: 0, total_monto: 0, descSum: 0, variedades: {} };
      }
      const net = parseFloat(m.kilos_netos_finca ?? m.kilos_netos ?? m.kilos) || 0;
      const desc = parseFloat(m.porcentaje_descuento_finca) || 0;
      const parsedLiq = parseFloat(m.kilos_liquidados ?? m.kilos_liq);
      const liq = (!isNaN(parsedLiq) && parsedLiq > 0) ? parsedLiq : Math.round(net * (1 - desc / 100) * 100) / 100;
      const tot = parseFloat(m.precio_total ?? m.precioTotal) || 0;

      prodMap[name].viajes += 1;
      prodMap[name].neto += net;
      prodMap[name].liq += liq;
      prodMap[name].total_monto += tot;
      prodMap[name].descSum += desc;

      const v = m.variedad || 'Morado';
      prodMap[name].variedades[v] = (prodMap[name].variedades[v] || 0) + net;
    });

    const prodList = Object.values(prodMap).sort((a, b) => b.neto - a.neto);
    const topProd = prodList.length > 0 ? prodList[0] : null;
    const topProdPct = (topProd && totalKilosNetos > 0) ? Math.round((topProd.neto / totalKilosNetos) * 100) : 0;

    // Desglose por Variedad
    const varMap = { 'Morado': 0, 'Colorado': 0, 'Blanco': 0 };
    list.forEach(m => {
      const v = m.variedad || 'Morado';
      varMap[v] = (varMap[v] || 0) + (parseFloat(m.kilos_netos_finca ?? m.kilos_netos ?? m.kilos) || 0);
    });
    let topVar = '-';
    let topVarKg = -1;
    Object.entries(varMap).forEach(([v, kg]) => {
      if (kg > topVarKg && kg > 0) { topVarKg = kg; topVar = v; }
    });

    // 2. Actualizar tarjetas KPI en DOM
    const elNetos = document.getElementById('dashKpiKilosNetos');
    if (elNetos) elNetos.textContent = `${totalKilosNetos.toLocaleString('es-AR')} kg`;

    const elLiq = document.getElementById('dashKpiKilosLiquidados');
    if (elLiq) elLiq.textContent = `${Math.round(totalKilosLiq).toLocaleString('es-AR')} kg`;

    const elDesc = document.getElementById('dashKpiDescPromedio');
    if (elDesc) elDesc.textContent = `${descPromedio.toFixed(1)}%`;

    const elDescKg = document.getElementById('dashKpiDescTotalKg');
    if (elDescKg) elDescKg.textContent = `${Math.round(totalDescuentoKg).toLocaleString('es-AR')} kg deducidos`;

    const elViajes = document.getElementById('dashKpiTotalViajes');
    if (elViajes) elViajes.textContent = totalViajes.toLocaleString('es-AR');

    const elPromViaje = document.getElementById('dashKpiPromKgViaje');
    if (elPromViaje) elPromViaje.textContent = `${promKgViaje.toLocaleString('es-AR')} kg prom. / viaje`;

    const elCajas = document.getElementById('dashKpiTotalCajas');
    if (elCajas) elCajas.textContent = `${totalCajas.toLocaleString('es-AR')} cjs`;

    const elPromCaja = document.getElementById('dashKpiPromPesoCaja');
    if (elPromCaja) elPromCaja.textContent = `${promPesoCaja.toFixed(1)} kg prom. / caja`;

    const elTopProd = document.getElementById('dashKpiTopProductor');
    if (elTopProd) elTopProd.textContent = topProd ? topProd.nombre : '-';

    const elTopProdSub = document.getElementById('dashKpiTopProductorSub');
    if (elTopProdSub) elTopProdSub.textContent = topProd ? `${topProdPct}% de la cosecha (${Math.round(topProd.neto).toLocaleString('es-AR')} kg)` : '0% del volumen';

    const elFlete = document.getElementById('dashKpiTotalFlete');
    if (elFlete) elFlete.textContent = `$ ${Math.round(totalFlete).toLocaleString('es-AR')}`;

    const elFleteKg = document.getElementById('dashKpiFletePromKg');
    if (elFleteKg) elFleteKg.textContent = `$ ${promFleteKg.toFixed(2)} / kg trans.`;

    const elTopVar = document.getElementById('dashKpiTopVariedad');
    if (elTopVar) elTopVar.textContent = topVar;

    const elTopVarSub = document.getElementById('dashKpiTopVariedadSub');
    if (elTopVarSub) elTopVarSub.textContent = topVarKg > 0 ? `${Math.round(topVarKg).toLocaleString('es-AR')} kg (${Math.round((topVarKg / totalKilosNetos) * 100)}%)` : 'Sin registros';

    // 3. Renderizar Tabla Resumen Ejecutivo
    const tbody = document.getElementById('tbodyFincaDashResumen');
    if (tbody) {
      if (prodList.length === 0) {
        tbody.innerHTML = '<tr><td colspan="9" style="text-align:center; padding:2rem; color:var(--text-muted);">No se encontraron datos de cosecha para los filtros seleccionados.</td></tr>';
      } else {
        const totalPesos = list.reduce((acc, x) => acc + (parseFloat(x.precio_total) || 0), 0);
        tbody.innerHTML = prodList.map((p, idx) => {
          let bestVar = '-';
          let bestVarKg = 0;
          Object.entries(p.variedades).forEach(([v, kg]) => {
            if (kg > bestVarKg) { bestVarKg = kg; bestVar = v; }
          });
          const pct = totalKilosNetos > 0 ? ((p.neto / totalKilosNetos) * 100).toFixed(1) : '0.0';
          const avgDesc = p.viajes > 0 ? (p.descSum / p.viajes).toFixed(1) : '0.0';

          return `
            <tr>
              <td><span class="ui-kbd" style="font-size:0.75rem;">#${idx + 1}</span></td>
              <td><strong style="color:var(--text-primary);">${escapeHtml(p.nombre)}</strong></td>
              <td><span class="ui-badge ui-badge-info">${escapeHtml(bestVar)}</span></td>
              <td class="text-center" style="font-family:var(--font-mono); font-weight:700;">${p.viajes}</td>
              <td class="text-right" style="font-family:var(--font-mono); font-weight:700;">${Math.round(p.neto).toLocaleString('es-AR')} kg</td>
              <td class="text-center" style="font-family:var(--font-mono); color:var(--status-danger); font-weight:700;">-${avgDesc}%</td>
              <td class="text-right" style="font-family:var(--font-mono); font-weight:800; color:var(--status-success);">${Math.round(p.liq).toLocaleString('es-AR')} kg</td>
              <td class="text-right" style="font-family:var(--font-mono); font-weight:700;">${pct}%</td>
              <td class="text-right" style="font-family:var(--font-mono); font-weight:800; color:var(--text-primary);">$ ${p.total_monto.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
            </tr>
          `;
        }).join('') + `
          <tr style="background:var(--bg-secondary); font-weight:800; border-top:2px solid var(--border-color);">
            <td colspan="3" style="color:var(--text-primary);">TOTAL CONSOLIDADO</td>
            <td class="text-center" style="font-family:var(--font-mono);">${totalViajes}</td>
            <td class="text-right" style="font-family:var(--font-mono);">${Math.round(totalKilosNetos).toLocaleString('es-AR')} kg</td>
            <td class="text-center" style="font-family:var(--font-mono); color:var(--status-danger);">-${descPromedio.toFixed(1)}%</td>
            <td class="text-right" style="font-family:var(--font-mono); color:var(--status-success);">${Math.round(totalKilosLiq).toLocaleString('es-AR')} kg</td>
            <td class="text-right" style="font-family:var(--font-mono);">100%</td>
            <td class="text-right" style="font-family:var(--font-mono); color:var(--accent-primary);">$ ${totalPesos.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
          </tr>
        `;
      }
    }

    // 4. Renderizar Gráficos con Chart.js
    this.renderDashboardCharts(list, prodList, varMap, totalKilosNetos);
  },

  renderDashboardCharts(list, prodList, varMap, totalKilosNetos) {
    if (typeof Chart === 'undefined') {
      console.warn('Chart.js aún no está disponible.');
      return;
    }

    // Asegurar que el DOM haya terminado el reflow del tab
    requestAnimationFrame(() => {
      this.destroyDashboardCharts();
      const theme = this.getChartThemeColors();

      const baseOptions = {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            labels: { color: theme.textColor, font: { family: 'Inter', size: 12, weight: 600 } }
          },
          tooltip: {
            backgroundColor: theme.tooltipBg,
            titleColor: theme.tooltipText,
            bodyColor: theme.tooltipText,
            borderColor: theme.gridColor,
            borderWidth: 1,
            padding: 8,
            cornerRadius: 6
          }
        }
      };

      // 1. Gráfico Kilos por Productor
      const ctxProd = document.getElementById('chartFincaProductores')?.getContext('2d');
      if (ctxProd) {
        const topProds = prodList.slice(0, 7);
        this.charts.productores = new Chart(ctxProd, {
          type: 'bar',
          data: {
            labels: topProds.map(p => p.nombre.length > 15 ? p.nombre.slice(0, 13) + '..' : p.nombre),
            datasets: [
              {
                label: 'Kilos Netos',
                data: topProds.map(p => Math.round(p.neto)),
                backgroundColor: 'rgba(99, 102, 241, 0.85)',
                borderRadius: 6
              },
              {
                label: 'Kilos Liquidados',
                data: topProds.map(p => Math.round(p.liq)),
                backgroundColor: 'rgba(16, 185, 129, 0.85)',
                borderRadius: 6
              }
            ]
          },
          options: {
            ...baseOptions,
            scales: {
              x: { ticks: { color: theme.textColor, font: { size: 11 } }, grid: { display: false } },
              y: { ticks: { color: theme.textColor, font: { size: 11 } }, grid: { color: theme.gridColor } }
            }
          }
        });
      }

      // 2. Gráfico Evolución Temporal (Kilos por día)
      const ctxEvol = document.getElementById('chartFincaEvolucion')?.getContext('2d');
      if (ctxEvol) {
        const dateMap = {};
        list.forEach(m => {
          const d = (m.fecha_movimiento || '').split('T')[0] || 'Sin fecha';
          dateMap[d] = (dateMap[d] || 0) + (parseFloat(m.kilos_netos_finca ?? m.kilos_netos ?? m.kilos) || 0);
        });
        const sortedDates = Object.keys(dateMap).sort();
        const isSinglePoint = sortedDates.length === 1;

        this.charts.evolucion = new Chart(ctxEvol, {
          type: 'line',
          data: {
            labels: sortedDates.map(d => {
              const parts = d.split('-');
              return parts.length === 3 ? `${parts[2]}/${parts[1]}` : d;
            }),
            datasets: [{
              label: 'Kilos Cosechados',
              data: sortedDates.map(d => Math.round(dateMap[d])),
              borderColor: theme.accentPrimary,
              backgroundColor: 'rgba(99, 102, 241, 0.15)',
              borderWidth: 2.5,
              fill: true,
              tension: 0.35,
              pointRadius: isSinglePoint ? 7 : 4,
              pointHoverRadius: isSinglePoint ? 9 : 6,
              pointBackgroundColor: theme.accentPrimary
            }]
          },
          options: {
            ...baseOptions,
            scales: {
              x: { ticks: { color: theme.textColor, font: { size: 11 } }, grid: { display: false } },
              y: { ticks: { color: theme.textColor, font: { size: 11 } }, grid: { color: theme.gridColor } }
            }
          }
        });
      }

      // 3. Gráfico Variedades de Ajo (Doughnut)
      const ctxVar = document.getElementById('chartFincaVariedades')?.getContext('2d');
      if (ctxVar) {
        this.charts.variedades = new Chart(ctxVar, {
          type: 'doughnut',
          data: {
            labels: ['Morado', 'Colorado', 'Blanco'],
            datasets: [{
              data: [
                Math.round(varMap['Morado'] || 0),
                Math.round(varMap['Colorado'] || 0),
                Math.round(varMap['Blanco'] || 0)
              ],
              backgroundColor: ['#8B5CF6', '#EF4444', '#38BDF8'],
              borderWidth: 2,
              borderColor: 'transparent'
            }]
          },
          options: {
            ...baseOptions,
            cutout: '62%'
          }
        });
      }

      // 4. Gráfico Modalidad de Carga (Cajas, Granel, Bins)
      const ctxMerc = document.getElementById('chartFincaMercaderia')?.getContext('2d');
      if (ctxMerc) {
        const mercMap = { 'Cajas': 0, 'Granel': 0, 'Bins': 0 };
        list.forEach(m => {
          const t = m.tipo_mercaderia || 'Cajas';
          mercMap[t] = (mercMap[t] || 0) + (parseFloat(m.kilos_netos_finca ?? m.kilos_netos ?? m.kilos) || 0);
        });
        this.charts.mercaderia = new Chart(ctxMerc, {
          type: 'doughnut',
          data: {
            labels: ['Cajas', 'Granel', 'Bins'],
            datasets: [{
              data: [
                Math.round(mercMap['Cajas'] || 0),
                Math.round(mercMap['Granel'] || 0),
                Math.round(mercMap['Bins'] || 0)
              ],
              backgroundColor: ['#10B981', '#F59E0B', '#6366F1'],
              borderWidth: 2,
              borderColor: 'transparent'
            }]
          },
          options: {
            ...baseOptions,
            cutout: '62%'
          }
        });
      }

      // 5. Gráfico Estado del Ajo
      const ctxEst = document.getElementById('chartFincaEstados')?.getContext('2d');
      if (ctxEst) {
        const estMap = { 'Rama/Verde': 0, 'Rama/Semiseco': 0, 'Rama/Seco': 0, 'Cortado': 0 };
        list.forEach(m => {
          const e = m.estado_ajo || 'Rama/Verde';
          estMap[e] = (estMap[e] || 0) + (parseFloat(m.kilos_netos_finca ?? m.kilos_netos ?? m.kilos) || 0);
        });
        this.charts.estados = new Chart(ctxEst, {
          type: 'bar',
          data: {
            labels: ['Rama/Verde', 'Rama/Semiseco', 'Rama/Seco', 'Cortado'],
            datasets: [{
              label: 'Kilos por Estado',
              data: Object.values(estMap).map(k => Math.round(k)),
              backgroundColor: ['#10B981', '#34D399', '#FBBF24', '#F97316'],
              borderRadius: 6
            }]
          },
          options: {
            ...baseOptions,
            scales: {
              x: { ticks: { color: theme.textColor, font: { size: 10 } }, grid: { display: false } },
              y: { ticks: { color: theme.textColor, font: { size: 11 } }, grid: { color: theme.gridColor } }
            }
          }
        });
      }

      // 6. Gráfico Problemas de Calidad (Defectos)
      const ctxProb = document.getElementById('chartFincaProblemas')?.getContext('2d');
      if (ctxProb) {
        const probMap = {};
        list.forEach(m => {
          const arr = Array.isArray(m.tipo_problema) ? m.tipo_problema : (m.tipo_problema ? [m.tipo_problema] : []);
          arr.forEach(p => {
            if (p) probMap[p] = (probMap[p] || 0) + 1;
          });
        });
        const sortedProbs = Object.entries(probMap).sort((a, b) => b[1] - a[1]);
        this.charts.problemas = new Chart(ctxProb, {
          type: 'bar',
          data: {
            labels: sortedProbs.length > 0 ? sortedProbs.map(x => x[0]) : ['Sin defectos reportados'],
            datasets: [{
              label: 'Lotes con defecto',
              data: sortedProbs.length > 0 ? sortedProbs.map(x => x[1]) : [0],
              backgroundColor: 'rgba(239, 68, 68, 0.85)',
              borderRadius: 6
            }]
          },
          options: {
            ...baseOptions,
            scales: {
              x: { ticks: { color: theme.textColor, font: { size: 10 } }, grid: { display: false } },
              y: { ticks: { color: theme.textColor, font: { size: 11 }, precision: 0 }, grid: { color: theme.gridColor } }
            }
          }
        });
      }

      // 7. Gráfico Tipo de Ajo (Tratado / Común / Inducido)
      const ctxTipo = document.getElementById('chartFincaTiposAjo')?.getContext('2d');
      if (ctxTipo) {
        const tipoMap = { 'Tratado': 0, 'Común': 0, 'Inducido': 0 };
        list.forEach(m => {
          const t = m.tipo_ajo || 'Tratado';
          tipoMap[t] = (tipoMap[t] || 0) + (parseFloat(m.kilos_netos_finca ?? m.kilos_netos ?? m.kilos) || 0);
        });
        this.charts.tiposAjo = new Chart(ctxTipo, {
          type: 'pie',
          data: {
            labels: ['Tratado', 'Común', 'Inducido'],
            datasets: [{
              data: [
                Math.round(tipoMap['Tratado'] || 0),
                Math.round(tipoMap['Común'] || 0),
                Math.round(tipoMap['Inducido'] || 0)
              ],
              backgroundColor: ['#6366F1', '#06B6D4', '#EC4899'],
              borderWidth: 2,
              borderColor: 'transparent'
            }]
          },
          options: baseOptions
        });
      }

      // 8. Gráfico Fleteros y Logística
      const ctxFlet = document.getElementById('chartFincaFleteros')?.getContext('2d');
      if (ctxFlet) {
        const fletMap = {};
        list.forEach(m => {
          const f = m.fletero_nombre || 'Sin Fletero';
          if (!fletMap[f]) fletMap[f] = { nombre: f, kilos: 0, viajes: 0 };
          fletMap[f].kilos += (parseFloat(m.kilos_netos_finca ?? m.kilos_netos ?? m.kilos) || 0);
          fletMap[f].viajes += 1;
        });
        const topFlets = Object.values(fletMap).sort((a, b) => b.kilos - a.kilos).slice(0, 6);
        this.charts.fleteros = new Chart(ctxFlet, {
          type: 'bar',
          data: {
            labels: topFlets.map(x => x.nombre.length > 14 ? x.nombre.slice(0, 12) + '..' : x.nombre),
            datasets: [{
              label: 'Kilos Transportados',
              data: topFlets.map(x => Math.round(x.kilos)),
              backgroundColor: 'rgba(16, 185, 129, 0.85)',
              borderRadius: 6
            }]
          },
          options: {
            ...baseOptions,
            scales: {
              x: { ticks: { color: theme.textColor, font: { size: 10 } }, grid: { display: false } },
              y: { ticks: { color: theme.textColor, font: { size: 11 } }, grid: { color: theme.gridColor } }
            }
          }
        });
      }
    }); // fin requestAnimationFrame
  },

  // Exportar Excel Completo del Dashboard (con múltiples hojas)
  exportDashboardExcel() {
    if (typeof XLSX === 'undefined') {
      showToast('Librería XLSX cargando... reintenta en un momento.', 'warning');
      return;
    }

    const list = this.getFilteredDashboardMovements();
    if (list.length === 0) {
      showToast('No hay datos filtrados para exportar.', 'info');
      return;
    }

    const temporada = document.getElementById('dashFincaFilterTemporada')?.value || '2026';
    const totalKilosNetos = list.reduce((a, b) => a + (parseFloat(b.kilos_netos_finca) || 0), 0);
    const totalKilosLiq = list.reduce((a, b) => a + (parseFloat(b.kilos_liquidados) || 0), 0);
    const totalDescuentoKg = Math.max(0, totalKilosNetos - totalKilosLiq);
    const descPromedio = totalKilosNetos > 0 ? (totalDescuentoKg / totalKilosNetos) * 100 : 0;
    const totalViajes = list.length;
    const itemsCajas = list.filter(m => (m.tipo_mercaderia || '').toLowerCase().includes('caja'));
    const totalCajas = itemsCajas.reduce((a, b) => a + (parseFloat(b.cantidad_cajas) || 0), 0);
    const totalFlete = list.reduce((a, b) => a + (parseFloat(b.total_flete) || 0), 0);
    const totalPesos = list.reduce((a, b) => a + (parseFloat(b.precio_total) || 0), 0);

    const wb = XLSX.utils.book_new();

    // 1. Hoja KPIs Generales
    const kpiRows = [
      ['MAGARETTO - REPORTE EJECUTIVO Y ESTADÍSTICO DE FINCA'],
      ['TEMPORADA:', temporada],
      ['FECHA DE REPORTE:', new Date().toLocaleString('es-AR')],
      ['TOTAL VIAJES / REMITOS:', totalViajes],
      [],
      ['INDICADOR CLAVE (KPI)', 'VALOR', 'DETALLE ADICIONAL'],
      ['Kilos Netos Cosechados', totalKilosNetos, 'Kilos brutos registrados en báscula'],
      ['Kilos Liquidados', totalKilosLiq, 'Kilos netos tras aplicar descuento'],
      ['Descuento Promedio (%)', descPromedio.toFixed(2) + '%', totalDescuentoKg + ' kg deducidos'],
      ['Total Viajes / Envíos', totalViajes, 'Viajes registrados de transporte'],
      ['Total Cajas Cosechadas', totalCajas, 'Unidades de cajas cosechadas'],
      ['Total Flete Invertido ($)', totalFlete, 'Costo logístico de transporte'],
      ['Total Liquidación Productor ($)', totalPesos, 'Monto acumulado a liquidar']
    ];
    const wsKpis = XLSX.utils.aoa_to_sheet(kpiRows);
    XLSX.utils.book_append_sheet(wb, wsKpis, 'Resumen_KPIs');

    // 2. Hoja por Productor
    const prodMap = {};
    list.forEach(m => {
      const name = m.productor_nombre || 'Sin Productor';
      if (!prodMap[name]) prodMap[name] = { nombre: name, viajes: 0, neto: 0, liq: 0, total$: 0, descSum: 0 };
      const net = parseFloat(m.kilos_netos_finca) || 0;
      const desc = parseFloat(m.porcentaje_descuento_finca) || 0;
      const liq = parseFloat(m.kilos_liquidados) || Math.round(net * (1 - desc / 100) * 100) / 100;
      const tot = parseFloat(m.precio_total) || 0;
      prodMap[name].viajes += 1;
      prodMap[name].neto += net;
      prodMap[name].liq += liq;
      prodMap[name].total$ += tot;
      prodMap[name].descSum += desc;
    });

    const prodRows = [
      ['MAGARETTO - DESGLOSE DE COSECHA POR PRODUCTOR'],
      ['Temporada:', temporada],
      [],
      ['#', 'Productor', 'Viajes', 'Kilos Netos', '% Descuento Prom.', 'Kilos Liquidados', '% Participación', 'Total $ Estimado']
    ];
    Object.values(prodMap).sort((a, b) => b.neto - a.neto).forEach((p, idx) => {
      const pct = totalKilosNetos > 0 ? ((p.neto / totalKilosNetos) * 100).toFixed(1) + '%' : '0%';
      const avgDesc = p.viajes > 0 ? (p.descSum / p.viajes).toFixed(1) + '%' : '0%';
      prodRows.push([
        idx + 1,
        p.nombre,
        p.viajes,
        p.neto,
        avgDesc,
        p.liq,
        pct,
        p.total$
      ]);
    });
    const wsProds = XLSX.utils.aoa_to_sheet(prodRows);
    XLSX.utils.book_append_sheet(wb, wsProds, 'Por_Productor');

    // 3. Hoja Detalle de Movimientos
    const movRows = [
      ['Fecha', 'N° Remito', 'Operación', 'Productor', 'Variedad', 'Tipo Ajo', 'Estado', 'Mercadería', 'Cant. Cajas', 'Kilos Netos', '% Descuento', 'Kilos Liquidados', 'Fletero', 'Patente', 'Total Flete $', 'Total $']
    ];
    list.forEach(m => {
      movRows.push([
        m.fecha_movimiento || '',
        m.numero_remito || '',
        m.tipo_operacion || '',
        m.productor_nombre || '',
        m.variedad || '',
        m.tipo_ajo || '',
        m.estado_ajo || '',
        m.tipo_mercaderia || '',
        m.cantidad_cajas || '',
        parseFloat(m.kilos_netos_finca) || 0,
        parseFloat(m.porcentaje_descuento_finca) || 0,
        parseFloat(m.kilos_liquidados) || 0,
        m.fletero_nombre || '',
        m.patente_camion || '',
        parseFloat(m.total_flete) || 0,
        parseFloat(m.precio_total) || 0
      ]);
    });
    const wsMovs = XLSX.utils.aoa_to_sheet(movRows);
    XLSX.utils.book_append_sheet(wb, wsMovs, 'Detalle_Movimientos');

    const fileName = `Magaretto_Dashboard_Finca_${temporada}_${getLocalDateString()}.xlsx`;
    XLSX.writeFile(wb, fileName);
    showToast('Reporte Excel generado y descargado con éxito.', 'success');
  },

  // Exportar PDF Formateado del Dashboard
  exportDashboardPDF() {
    const list = this.getFilteredDashboardMovements();
    if (list.length === 0) {
      showToast('No hay datos filtrados para imprimir.', 'info');
      return;
    }

    const temporada = document.getElementById('dashFincaFilterTemporada')?.value || '2026';
    const totalKilosNetos = list.reduce((a, b) => a + (parseFloat(b.kilos_netos_finca) || 0), 0);
    const totalKilosLiq = list.reduce((a, b) => a + (parseFloat(b.kilos_liquidados) || 0), 0);
    const totalDescuentoKg = Math.max(0, totalKilosNetos - totalKilosLiq);
    const descPromedio = totalKilosNetos > 0 ? (totalDescuentoKg / totalKilosNetos) * 100 : 0;
    const totalViajes = list.length;
    const totalPesos = list.reduce((a, b) => a + (parseFloat(b.precio_total) || 0), 0);

    const modal = document.getElementById('modalFincaRecibo');
    const printArea = document.getElementById('fincaReciboPrintArea');
    const modalTitle = document.getElementById('fincaReciboModalTitle');

    if (modalTitle) modalTitle.textContent = `Informe Ejecutivo de Finca · Temporada ${temporada}`;

    // Desglose Productores
    const prodMap = {};
    list.forEach(m => {
      const name = m.productor_nombre || 'Sin Productor';
      if (!prodMap[name]) prodMap[name] = { nombre: name, viajes: 0, neto: 0, liq: 0, total$: 0, descSum: 0 };
      const net = parseFloat(m.kilos_netos_finca) || 0;
      const desc = parseFloat(m.porcentaje_descuento_finca) || 0;
      const liq = parseFloat(m.kilos_liquidados) || Math.round(net * (1 - desc / 100) * 100) / 100;
      const tot = parseFloat(m.precio_total) || 0;
      prodMap[name].viajes += 1;
      prodMap[name].neto += net;
      prodMap[name].liq += liq;
      prodMap[name].total$ += tot;
      prodMap[name].descSum += desc;
    });
    const prodList = Object.values(prodMap).sort((a, b) => b.neto - a.neto);

    printArea.innerHTML = `
      <div class="finca-receipt-container" style="max-width:850px; margin:0 auto; font-family:'Inter',sans-serif;">
        <div class="finca-receipt-header" style="border-bottom:2px solid #0B1C30; padding-bottom:1rem; margin-bottom:1.5rem; display:flex; justify-content:space-between; align-items:center;">
          <div>
            <div style="font-size:1.6rem; font-weight:800; color:#0B1C30; letter-spacing:-0.5px;">MAGARETTO</div>
            <div style="font-size:1.1rem; font-weight:700; color:#4F46E5;">INFORME EJECUTIVO Y ESTADÍSTICO DE FINCA</div>
            <div style="font-size:0.85rem; color:#64748B;">Control General de Cosecha, Rendimiento y Logística de Ajo</div>
          </div>
          <div style="text-align:right;">
            <div style="display:inline-block; padding:0.4rem 0.8rem; background:#EFF4FF; border-radius:8px; font-weight:700; color:#1E3A8A; font-size:0.95rem;">Temporada ${escapeHtml(temporada)}</div>
            <div style="font-size:0.8rem; color:#64748B; margin-top:0.35rem;">Fecha Emisión: ${new Date().toLocaleDateString('es-AR')}</div>
          </div>
        </div>

        <div style="display:grid; grid-template-columns:repeat(4, 1fr); gap:0.75rem; margin-bottom:1.5rem;">
          <div style="background:#F8F9FF; border:1px solid #D5E0F8; border-radius:8px; padding:0.75rem;">
            <div style="font-size:0.75rem; color:#64748B; font-weight:600;">Kilos Netos</div>
            <div style="font-size:1.25rem; font-weight:800; color:#0B1C30;">${Math.round(totalKilosNetos).toLocaleString('es-AR')} kg</div>
          </div>
          <div style="background:#F8F9FF; border:1px solid #D5E0F8; border-radius:8px; padding:0.75rem;">
            <div style="font-size:0.75rem; color:#64748B; font-weight:600;">Kilos Liquidados</div>
            <div style="font-size:1.25rem; font-weight:800; color:#10B981;">${Math.round(totalKilosLiq).toLocaleString('es-AR')} kg</div>
          </div>
          <div style="background:#F8F9FF; border:1px solid #D5E0F8; border-radius:8px; padding:0.75rem;">
            <div style="font-size:0.75rem; color:#64748B; font-weight:600;">Descuento Promedio</div>
            <div style="font-size:1.25rem; font-weight:800; color:#EF4444;">${descPromedio.toFixed(1)}%</div>
          </div>
          <div style="background:#F8F9FF; border:1px solid #D5E0F8; border-radius:8px; padding:0.75rem;">
            <div style="font-size:0.75rem; color:#64748B; font-weight:600;">Total Viajes</div>
            <div style="font-size:1.25rem; font-weight:800; color:#6366F1;">${totalViajes}</div>
          </div>
        </div>

        <h4 style="font-size:0.95rem; font-weight:700; color:#0B1C30; margin-bottom:0.6rem; text-transform:uppercase;">1. Desglose Consolidado por Productor</h4>
        <table style="width:100%; border-collapse:collapse; margin-bottom:1.5rem; font-size:0.85rem;">
          <thead>
            <tr style="background:#EFF4FF; border-bottom:2px solid #D5E0F8;">
              <th style="padding:0.5rem; text-align:left;">#</th>
              <th style="padding:0.5rem; text-align:left;">Productor</th>
              <th style="padding:0.5rem; text-align:center;">Viajes</th>
              <th style="padding:0.5rem; text-align:right;">Kilos Netos</th>
              <th style="padding:0.5rem; text-align:center;">% Desc.</th>
              <th style="padding:0.5rem; text-align:right;">Kilos Liq.</th>
              <th style="padding:0.5rem; text-align:right;">% Cosecha</th>
              <th style="padding:0.5rem; text-align:right;">Total $</th>
            </tr>
          </thead>
          <tbody>
            ${prodList.map((p, i) => `
              <tr style="border-bottom:1px solid #E2E8F0;">
                <td style="padding:0.45rem;">${i + 1}</td>
                <td style="padding:0.45rem; font-weight:600;">${escapeHtml(p.nombre)}</td>
                <td style="padding:0.45rem; text-align:center;">${p.viajes}</td>
                <td style="padding:0.45rem; text-align:right; font-weight:600;">${Math.round(p.neto).toLocaleString('es-AR')} kg</td>
                <td style="padding:0.45rem; text-align:center; color:#EF4444;">-${(p.descSum / (p.viajes || 1)).toFixed(1)}%</td>
                <td style="padding:0.45rem; text-align:right; font-weight:700; color:#10B981;">${Math.round(p.liq).toLocaleString('es-AR')} kg</td>
                <td style="padding:0.45rem; text-align:right;">${totalKilosNetos > 0 ? ((p.neto / totalKilosNetos) * 100).toFixed(1) : 0}%</td>
                <td style="padding:0.45rem; text-align:right; font-weight:700;">$ ${p.total$.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
              </tr>
            `).join('')}
            <tr style="background:#F1F5F9; font-weight:800; border-top:2px solid #0B1C30;">
              <td colspan="2" style="padding:0.5rem;">TOTALES GENERALES</td>
              <td style="padding:0.5rem; text-align:center;">${totalViajes}</td>
              <td style="padding:0.5rem; text-align:right;">${Math.round(totalKilosNetos).toLocaleString('es-AR')} kg</td>
              <td style="padding:0.5rem; text-align:center; color:#EF4444;">-${descPromedio.toFixed(1)}%</td>
              <td style="padding:0.5rem; text-align:right; color:#10B981;">${Math.round(totalKilosLiq).toLocaleString('es-AR')} kg</td>
              <td style="padding:0.5rem; text-align:right;">100%</td>
              <td style="padding:0.5rem; text-align:right; color:#4F46E5;">$ ${totalPesos.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
            </tr>
          </tbody>
        </table>

        <div style="display:flex; justify-content:space-between; margin-top:3rem; padding-top:1.5rem; border-top:1px dashed #CBD5E1;">
          <div style="text-align:center; width:220px;">
            <div style="border-top:1px solid #64748B; margin-bottom:0.35rem;"></div>
            <div style="font-size:0.8rem; font-weight:700;">Firma Encargado de Finca</div>
            <div style="font-size:0.75rem; color:#64748B;">Operaciones y Control de Calidad</div>
          </div>
          <div style="text-align:center; width:220px;">
            <div style="border-top:1px solid #64748B; margin-bottom:0.35rem;"></div>
            <div style="font-size:0.8rem; font-weight:700;">Firma Administración</div>
            <div style="font-size:0.75rem; color:#64748B;">Magaretto - Planta Empaque</div>
          </div>
        </div>
      </div>
    `;

    if (modal) {
      modal._openedAt = Date.now();
  modal.style.display = 'flex';
      modal.classList.add('open');
    }
  },

  // Exportar Excel general de Movimientos (Soporta .xlsx nativo o .csv compatible con Excel)
  exportMovimientosExcel() {
    const items = AppState.finca.movimientos || [];
    if (items.length === 0) {
      showToast('No hay movimientos registrados para exportar.', 'info');
      return;
    }

    const data = [
      ['MAGARETTO - REPORTE GENERAL DE COSECHA EN FINCA'],
      ['FECHA DE REPORTE:', new Date().toLocaleString('es-AR')],
      [],
      ['Fecha', 'Mes', 'N° Remito', 'Operación', 'Encargado Corte', 'Depósito Caballete', 'Origen', 'Destino', 'Productor', 'Variedad', 'Tipo Ajo', 'Características', 'Estado', 'Problemas', 'Mercadería', 'Cant. Cajas', 'Peso Caja (kg)', 'Kilos Netos', '% Descuento', 'Kilos Liquidados', 'Precio $/kg', 'Total $', 'Fletero', 'Nro. Remito Balanza', 'Patente Camión', 'Patente Acoplado', 'Tipo Camión', 'Total Flete', 'Temporada', 'Observaciones']
    ];

    items.forEach(m => {
      data.push([
        m.fecha_movimiento || '',
        m.mes_del_anio || '',
        m.numero_remito || '',
        m.tipo_operacion || '',
        m.encargado_corte || '',
        m.deposito_caballete || '',
        m.origen || '',
        m.destino || '',
        m.productor_nombre || '',
        m.variedad || '',
        m.tipo_ajo || '',
        m.caracteristicas || '',
        m.estado_ajo || '',
        Array.isArray(m.tipo_problema) ? m.tipo_problema.join(', ') : (m.tipo_problema || ''),
        m.tipo_mercaderia || '',
        m.cantidad_cajas || '',
        m.peso_cajas || '',
        m.kilos_netos_finca || 0,
        m.porcentaje_descuento_finca || 0,
        m.kilos_liquidados || 0,
        m.precio_por_kilo || 0,
        m.precio_total || 0,
        m.fletero_nombre || '',
        m.nro_remito_balanza || '',
        m.patente_camion || '',
        m.patente_acoplado || '',
        m.tipo_camion || '',
        m.total_flete || 0,
        m.temporada || '2026',
        m.observaciones || ''
      ]);
    });

    const filename = `Magaretto_Movimientos_Finca_${getLocalDateString()}`;

    if (typeof XLSX !== 'undefined') {
      const ws = XLSX.utils.aoa_to_sheet(data);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Movimientos_Finca');
      XLSX.writeFile(wb, `${filename}.xlsx`);
      showToast('Reporte Excel (.xlsx) descargado exitosamente.', 'success');
    } else {
      // Fallback robusto a CSV con BOM UTF-8 para apertura directa en Excel
      const csvRows = data.map(row => 
        row.map(val => {
          const str = String(val === null || val === undefined ? '' : val).replace(/"/g, '""');
          return `"${str}"`;
        }).join(';')
      );
      const csvContent = '\uFEFF' + csvRows.join('\r\n');
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `${filename}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      showToast('Reporte Excel (.csv) descargado exitosamente.', 'success');
    }
  },

  // Imprimir Recibo Oficial de Liquidación Productor
  imprimirLiquidacionProductor() {
    const prodId = document.getElementById('liqProdSelect')?.value;
    if (!prodId) {
      showToast('Selecciona un productor primero.', 'warning');
      return;
    }
    const prodObj = AppState.finca.productores.find(p => p.id === prodId || p.nombre === prodId);
    const prodNombre = prodObj ? prodObj.nombre : prodId;
    const temporada = document.getElementById('liqProdTemporada')?.value || '2026';

    const items = AppState.finca.movimientos.filter(m => 
      (m.productor_id === prodId || m.productor_nombre === prodNombre) &&
      (m.temporada || '2026') === temporada
    );

    if (items.length === 0) {
      showToast('No hay partidas registradas.', 'info');
      return;
    }

    const modal = document.getElementById('modalFincaRecibo');
    const printArea = document.getElementById('fincaReciboPrintArea');
    const modalTitle = document.getElementById('fincaReciboModalTitle');

    if (modalTitle) modalTitle.textContent = `Liquidación Oficial: ${prodNombre}`;

    const totalNeto = items.reduce((acc, m) => acc + (parseFloat(m.kilos_netos_finca) || 0), 0);
    const totalLiq = items.reduce((acc, m) => acc + (parseFloat(m.kilos_liquidados) || 0), 0);
    const total$ = items.reduce((acc, m) => acc + (parseFloat(m.precio_total) || 0), 0);

    printArea.innerHTML = `
      <div class="finca-receipt-container">
        <div class="finca-receipt-header">
          <div>
            <div class="finca-receipt-title">MAGARETTO</div>
            <div style="font-size:0.95rem; font-weight:700; color:#374151;">LIQUIDACIÓN DE COSECHA DE AJO EN FINCA</div>
            <div style="font-size:0.8rem; color:#6B7280;">Control de Producción y Pagos a Productores</div>
          </div>
          <div style="text-align:right;">
            <div style="font-size:0.85rem; font-weight:700; color:#111827;">TEMPORADA ${escapeHtml(temporada)}</div>
            <div style="font-size:0.8rem; color:#6B7280;">Fecha de Emisión: ${new Date().toLocaleDateString('es-AR')}</div>
          </div>
        </div>

        <div class="finca-receipt-meta-grid">
          <div>
            <div style="font-size:0.75rem; text-transform:uppercase; color:#6B7280; font-weight:700;">PRODUCTOR / PROVEEDOR</div>
            <div style="font-size:1.1rem; font-weight:800; color:#111827;">${escapeHtml(prodNombre)}</div>
            <div style="font-size:0.85rem; color:#4B5563;">CUIT / DNI: ${escapeHtml(prodObj?.cuit_dni || 'Sin registrar')}</div>
          </div>
          <div>
            <div style="font-size:0.75rem; text-transform:uppercase; color:#6B7280; font-weight:700;">UBICACIÓN / FINCA</div>
            <div style="font-size:0.95rem; font-weight:700; color:#111827;">${escapeHtml(prodObj?.ubicacion || 'Mendoza')}</div>
            <div style="font-size:0.85rem; color:#4B5563;">Tel: ${escapeHtml(prodObj?.telefono || '-')}</div>
          </div>
        </div>

        <table class="finca-receipt-table">
          <thead>
            <tr>
              <th>Fecha</th>
              <th>N° Remito</th>
              <th>Operación</th>
              <th>Variedad / Tipo</th>
              <th style="text-align:right;">Kilos Netos</th>
              <th style="text-align:center;">% Desc.</th>
              <th style="text-align:right;">Kilos Liq.</th>
              <th style="text-align:right;">$/kg</th>
              <th style="text-align:right;">Subtotal ($)</th>
            </tr>
          </thead>
          <tbody>
            ${items.map(m => {
              const net = parseFloat(m.kilos_netos_finca) || 0;
              const desc = parseFloat(m.porcentaje_descuento_finca) || 0;
              const liq = parseFloat(m.kilos_liquidados) || (net * (1 - desc/100));
              const pk = parseFloat(m.precio_por_kilo) || 0;
              const tot = parseFloat(m.precio_total) || (liq * pk);
              return `
                <tr>
                  <td>${escapeHtml(m.fecha_movimiento)}</td>
                  <td>${escapeHtml(m.numero_remito)}</td>
                  <td>${escapeHtml(m.tipo_operacion)}</td>
                  <td>${escapeHtml(m.variedad)} · ${escapeHtml(m.tipo_ajo)}</td>
                  <td style="text-align:right; font-family:var(--font-mono);">${net.toLocaleString('es-AR')} kg</td>
                  <td style="text-align:center; font-family:var(--font-mono); color:#DC2626;">-${desc}%</td>
                  <td style="text-align:right; font-family:var(--font-mono); font-weight:700;">${liq.toLocaleString('es-AR')} kg</td>
                  <td style="text-align:right; font-family:var(--font-mono);">$ ${pk.toFixed(2)}</td>
                  <td style="text-align:right; font-family:var(--font-mono); font-weight:800;">$ ${tot.toLocaleString('es-AR', { minimumFractionDigits: 2 })}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>

        <div class="finca-receipt-total-box">
          <div>
            <div style="font-size:0.85rem; color:#4B5563; font-weight:600;">RESUMEN DE KILOS COSECHADOS:</div>
            <div style="font-size:1rem; font-weight:700; color:#111827;">${Math.round(totalNeto).toLocaleString('es-AR')} kg brutos · ${Math.round(totalLiq).toLocaleString('es-AR')} kg liquidados</div>
          </div>
          <div style="text-align:right;">
            <div style="font-size:0.8rem; text-transform:uppercase; color:#6B7280; font-weight:700;">TOTAL A LIQUIDAR AL PRODUCTOR</div>
            <div style="font-size:1.6rem; font-weight:900; color:#059669; font-family:var(--font-mono);">$ ${total$.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
          </div>
        </div>

        <div class="finca-receipt-signatures">
          <div class="finca-receipt-sig-line">
            Firma y Aclaración Productor
          </div>
          <div class="finca-receipt-sig-line">
            Firma y Sello Administración Magaretto
          </div>
        </div>
      </div>
    `;

    if (modal) { modal.style.display = 'flex'; modal.classList.add('open'); }
  },

  // Imprimir Recibo Oficial de Liquidación Fletero
  imprimirLiquidacionFletero() {
    const fletId = document.getElementById('liqFletSelect')?.value;
    if (!fletId) {
      showToast('Selecciona un fletero primero.', 'warning');
      return;
    }
    const fletObj = AppState.finca.fleteros.find(f => f.id === fletId || f.nombre === fletId);
    const fletNombre = fletObj ? fletObj.nombre : fletId;
    const temporada = document.getElementById('liqFletTemporada')?.value || '2026';

    const items = AppState.finca.movimientos.filter(m => 
      (m.fletero_id === fletId || m.fletero_nombre === fletNombre) &&
      (m.temporada || '2026') === temporada
    );

    if (items.length === 0) {
      showToast('No hay viajes registrados.', 'info');
      return;
    }

    const modal = document.getElementById('modalFincaRecibo');
    const printArea = document.getElementById('fincaReciboPrintArea');
    const modalTitle = document.getElementById('fincaReciboModalTitle');

    if (modalTitle) modalTitle.textContent = `Liquidación de Fletes: ${fletNombre}`;

    const totalKg = items.reduce((acc, m) => acc + (parseFloat(m.kilos_netos_finca) || 0), 0);
    const totalFlete$ = items.reduce((acc, m) => acc + (parseFloat(m.total_flete) || 0), 0);

    printArea.innerHTML = `
      <div class="finca-receipt-container">
        <div class="finca-receipt-header">
          <div>
            <div class="finca-receipt-title">MAGARETTO</div>
            <div style="font-size:0.95rem; font-weight:700; color:#374151;">LIQUIDACIÓN DE TRANSPORTE Y FLETES</div>
            <div style="font-size:0.8rem; color:#6B7280;">Logística de Ajo desde Fincas a Planta</div>
          </div>
          <div style="text-align:right;">
            <div style="font-size:0.85rem; font-weight:700; color:#111827;">TEMPORADA ${escapeHtml(temporada)}</div>
            <div style="font-size:0.8rem; color:#6B7280;">Fecha de Emisión: ${new Date().toLocaleDateString('es-AR')}</div>
          </div>
        </div>

        <div class="finca-receipt-meta-grid">
          <div>
            <div style="font-size:0.75rem; text-transform:uppercase; color:#6B7280; font-weight:700;">FLETERO / EMPRESA DE TRANSPORTE</div>
            <div style="font-size:1.1rem; font-weight:800; color:#111827;">${escapeHtml(fletNombre)}</div>
            <div style="font-size:0.85rem; color:#4B5563;">CUIT: ${escapeHtml(fletObj?.cuit || 'Sin registrar')}</div>
          </div>
          <div>
            <div style="font-size:0.75rem; text-transform:uppercase; color:#6B7280; font-weight:700;">UNIDAD HABITUAL</div>
            <div style="font-size:0.95rem; font-weight:700; color:#111827;">Patente: ${escapeHtml(fletObj?.patente_habitual || '-')}</div>
            <div style="font-size:0.85rem; color:#4B5563;">Tipo Camión: ${escapeHtml(fletObj?.tipo_camion_habitual || 'Batea')}</div>
          </div>
        </div>

        <table class="finca-receipt-table">
          <thead>
            <tr>
              <th>Fecha</th>
              <th>N° Remito</th>
              <th>Operación</th>
              <th>Origen</th>
              <th>Patente</th>
              <th>Tipo</th>
              <th style="text-align:right;">Kilos Transportados</th>
              <th style="text-align:right;">Tarifa Flete</th>
              <th style="text-align:right;">Total Flete ($)</th>
            </tr>
          </thead>
          <tbody>
            ${items.map(m => {
              const kg = parseFloat(m.kilos_netos_finca) || 0;
              const tf = parseFloat(m.tarifa_flete) || 0;
              const sub = parseFloat(m.total_flete) || 0;
              return `
                <tr>
                  <td>${escapeHtml(m.fecha_movimiento)}</td>
                  <td>${escapeHtml(m.numero_remito)}</td>
                  <td>${escapeHtml(m.tipo_operacion)}</td>
                  <td>${escapeHtml(m.origen)}</td>
                  <td>${escapeHtml(m.patente_camion || '-')}</td>
                  <td>${escapeHtml(m.tipo_camion || 'Batea')}</td>
                  <td style="text-align:right; font-family:var(--font-mono); font-weight:700;">${kg.toLocaleString('es-AR')} kg</td>
                  <td style="text-align:right; font-family:var(--font-mono);">$ ${tf.toFixed(2)}</td>
                  <td style="text-align:right; font-family:var(--font-mono); font-weight:800;">$ ${sub.toLocaleString('es-AR', { minimumFractionDigits: 2 })}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>

        <div class="finca-receipt-total-box">
          <div>
            <div style="font-size:0.85rem; color:#4B5563; font-weight:600;">RESUMEN DE LOGÍSTICA:</div>
            <div style="font-size:1rem; font-weight:700; color:#111827;">${items.length} viajes realizados · ${Math.round(totalKg).toLocaleString('es-AR')} kg transportados</div>
          </div>
          <div style="text-align:right;">
            <div style="font-size:0.8rem; text-transform:uppercase; color:#6B7280; font-weight:700;">TOTAL A PAGAR AL TRANSPORTISTA</div>
            <div style="font-size:1.6rem; font-weight:900; color:#2563EB; font-family:var(--font-mono);">$ ${totalFlete$.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
          </div>
        </div>

        <div class="finca-receipt-signatures">
          <div class="finca-receipt-sig-line">
            Firma y Aclaración Fletero
          </div>
          <div class="finca-receipt-sig-line">
            Firma y Sello Administración Magaretto
          </div>
        </div>
      </div>
    `;

    if (modal) { modal.style.display = 'flex'; modal.classList.add('open'); }
  },

  // ============================================================================
  // GESTIÓN DE CATÁLOGOS / MAESTROS (PRODUCTORES, FLETEROS, ORÍGENES)
  // ============================================================================
  async loadProductoresFromSupabase() {
    if (!AppState.supabaseClient || !AppState.supabaseConnected) return;
    try {
      const { data: prods, error: errProd } = await AppState.supabaseClient
        .from('finca_productores')
        .select('*')
        .order('nombre', { ascending: true });
      if (!errProd && Array.isArray(prods)) {
        AppState.finca.productores = prods;
        this.saveToLocalStorage();
        this.populateSelects();
        this.renderProductoresTable();
        if (typeof ProducerModule !== 'undefined') ProducerModule.renderAll();
      }
    } catch (e) {
      console.warn('Error cargando productores:', e);
    }
  },

  renderProductoresTable() {
    const tbody = document.getElementById('tableProductoresBody');
    const badge = document.getElementById('badgeTotalProductores');
    if (!tbody) return;

    const items = AppState.finca.productores || [];
    const activeCount = items.filter(p => p.activo !== false).length;
    if (badge) badge.textContent = `${activeCount} Activos`;

    if (items.length === 0) {
      tbody.innerHTML = `<tr><td colspan="9" style="text-align:center; padding:2rem; color:var(--text-muted);">No hay productores registrados.</td></tr>`;
      return;
    }

    tbody.innerHTML = items.map(p => {
      const parts = typeof ProducerModule !== 'undefined' ? ProducerModule.getProducerNameParts(p) : { nombre: p.nombre || '', apellido: p.apellido || '' };
      return `
      <tr>
        <td style="color:var(--text-secondary);">${escapeHtml(p.razon_social || '-')}</td>
        <td><strong style="color:var(--text-primary);">${escapeHtml(parts.nombre || '-')}</strong></td>
        <td style="color:var(--text-primary); font-weight:600;">${escapeHtml(parts.apellido || '-')}</td>
        <td><span class="ui-kbd">${escapeHtml(p.cuit_dni || '-')}</span></td>
        <td>${escapeHtml(p.telefono || '-')}</td>
        <td>${escapeHtml(p.ubicacion || '-')}</td>
        <td class="text-right" style="font-family:var(--font-mono); font-weight:700;">$ ${(parseFloat(p.tarifa_referencia_kilo) || 0).toFixed(2)}</td>
        <td>
          <span class="status-chip ${p.activo !== false ? 'active' : 'inactive'}">
            <span class="dot"></span> ${p.activo !== false ? 'Activo' : 'Inactivo'}
          </span>
        </td>
        <td class="text-right">
          <div style="display:inline-flex; gap:0.35rem;">
            <button class="btn-action-sm" style="background:rgba(59,130,246,0.14); color:var(--accent-primary);" onclick="ProducerModule.openPreviewModal('${p.id}')" title="Previsualizar historial de empaquetados">
              <i class="fa-solid fa-eye"></i>
            </button>
            <button class="btn-action-sm btn-edit-user" onclick="FincaManager.openProductorModal('${p.id}')" title="Editar">
              <i class="fa-solid fa-pen-to-square"></i>
            </button>
            <button class="btn-action-sm btn-delete-user" onclick="FincaManager.deleteProductor('${p.id}')" title="Eliminar">
              <i class="fa-solid fa-trash-can"></i>
            </button>
          </div>
        </td>
      </tr>
    `;
    }).join('');
  },

  openProductorModal(prodId = null) {
    const modal = document.getElementById('modalFincaProductor');
    const title = document.getElementById('modalProductorTitle');
    const hiddenId = document.getElementById('prodFormId');
    const form = document.getElementById('formProductor');
    if (form) form.reset();

    if (prodId) {
      const p = AppState.finca.productores.find(x => x.id === prodId);
      if (!p) return;
      const parts = typeof ProducerModule !== 'undefined' ? ProducerModule.getProducerNameParts(p) : { nombre: p.nombre || '', apellido: p.apellido || '' };
      if (title) title.innerHTML = '<span class="card-icon-badge"><i class="fa-solid fa-pen-to-square"></i></span><span>Editar Productor</span>';
      if (hiddenId) hiddenId.value = p.id;
      const rsEl = document.getElementById('prodFormRazonSocial');
      if (rsEl) rsEl.value = p.razon_social || '';
      document.getElementById('prodFormNombre').value = parts.nombre || '';
      const apeEl = document.getElementById('prodFormApellido');
      if (apeEl) apeEl.value = parts.apellido || '';
      document.getElementById('prodFormCuit').value = p.cuit_dni || '';
      document.getElementById('prodFormTel').value = p.telefono || '';
      document.getElementById('prodFormUbicacion').value = p.ubicacion || '';
      document.getElementById('prodFormTarifa').value = p.tarifa_referencia_kilo || 0;
    } else {
      if (title) title.innerHTML = '<span class="card-icon-badge"><i class="fa-solid fa-user-plus"></i></span><span>Nuevo Productor</span>';
      if (hiddenId) hiddenId.value = '';
    }

    if (modal) { modal.style.display = 'flex'; modal.classList.add('open'); }
  },

  async saveProductor() {
    const prodId = document.getElementById('prodFormId')?.value;
    const razonSocial = document.getElementById('prodFormRazonSocial')?.value?.trim() || '';
    const firstName = document.getElementById('prodFormNombre')?.value?.trim() || '';
    const lastName = document.getElementById('prodFormApellido')?.value?.trim() || '';
    const nombre = [firstName, lastName].filter(Boolean).join(' ');
    if (!firstName) {
      showToast('Ingresa el nombre del productor.', 'error');
      return;
    }

    const tempId = prodId || ('prod_' + Date.now());
    const record = {
      id: tempId,
      razon_social: razonSocial,
      nombre_pila: firstName,
      apellido: lastName,
      nombre: nombre,
      cuit_dni: document.getElementById('prodFormCuit')?.value?.trim() || '',
      telefono: document.getElementById('prodFormTel')?.value?.trim() || '',
      ubicacion: document.getElementById('prodFormUbicacion')?.value?.trim() || '',
      tarifa_referencia_kilo: parseFloat(document.getElementById('prodFormTarifa')?.value) || 0,
      activo: true,
      created_at: new Date().toISOString()
    };

    if (AppState.supabaseClient && AppState.supabaseConnected) {
      try {
        const isExistingUuid = prodId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(prodId);
        const cloudPayload = {
          razon_social: razonSocial || null,
          nombre_pila: firstName,
          apellido: lastName || null,
          nombre,
          cuit_dni: record.cuit_dni,
          telefono: record.telefono,
          ubicacion: record.ubicacion,
          tarifa_referencia_kilo: record.tarifa_referencia_kilo,
          activo: true
        };
        if (isExistingUuid) {
          const { data, error } = await AppState.supabaseClient
            .from('finca_productores')
            .update(cloudPayload)
            .eq('id', prodId)
            .select()
            .single();
          if (error) throw error;
          if (data && data.id) Object.assign(record, data);
        } else {
          const { data, error } = await AppState.supabaseClient
            .from('finca_productores')
            .insert([cloudPayload])
            .select()
            .single();
          if (error) throw error;
          if (data && data.id) Object.assign(record, data);
        }
      } catch (e) {
        console.warn('Error guardando productor en Supabase:', e);
        showToast(`⚠️ Error guardando en la nube: ${e.message || 'sin conexión'}`, 'warning');
      }
    }

    if (prodId) {
      const idx = AppState.finca.productores.findIndex(p => p.id === prodId || p.id === record.id);
      if (idx !== -1) AppState.finca.productores[idx] = { ...AppState.finca.productores[idx], ...record };
      else AppState.finca.productores.push(record);
    } else {
      AppState.finca.productores.push(record);
    }

    this.saveToLocalStorage();
    this.populateSelects();
    this.renderProductoresTable();
    if (typeof ProducerModule !== 'undefined') {
      ProducerModule.onProducerSaved(record);
    }
    document.getElementById('modalFincaProductor')?.classList.remove('open');

    showToast(`Productor "${nombre}" guardado.`, 'success');
  },

  async deleteProductor(prodId) {
    const p = AppState.finca.productores.find(x => x.id === prodId);
    if (!p) return;
    if (!confirm(`¿Eliminar al productor "${p.nombre}"?`)) return;

    AppState.finca.productores = AppState.finca.productores.filter(x => x.id !== prodId);
    this.saveToLocalStorage();
    this.populateSelects();
    this.renderProductoresTable();

    if (AppState.supabaseClient && AppState.supabaseConnected && !String(prodId).startsWith('prod_')) {
      try {
        await AppState.supabaseClient.from('finca_productores').delete().eq('id', prodId);
      } catch (e) {}
    }
    if (typeof ProducerModule !== 'undefined') {
      if (ProducerModule.activeProducer && String(ProducerModule.activeProducer.id) === String(prodId)) {
        ProducerModule.setActiveProducerById('', { syncCloud: true, silentToast: true });
      }
      ProducerModule.renderAll();
    }
    showToast('Productor eliminado.', 'info');
  },

  // Fleteros
  renderFleterosTable() {
    const tbody = document.getElementById('tableFleterosBody');
    const badge = document.getElementById('badgeTotalFleteros');
    if (!tbody) return;

    const items = AppState.finca.fleteros || [];
    const activeCount = items.filter(f => f.activo !== false).length;
    if (badge) badge.textContent = `${activeCount} Activos`;

    if (items.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; padding:2rem; color:var(--text-muted);">No hay fleteros registrados.</td></tr>`;
      return;
    }

    tbody.innerHTML = items.map(f => `
      <tr>
        <td><strong style="color:var(--text-primary);">${escapeHtml(f.nombre)}</strong></td>
        <td><span class="ui-kbd">${escapeHtml(f.cuit || '-')}</span></td>
        <td>${escapeHtml(f.telefono || '-')}</td>
        <td><span class="ui-kbd" style="font-weight:700;">${escapeHtml(f.patente_habitual || '-')}</span></td>
        <td><span class="ui-badge ui-badge-info">${escapeHtml(f.tipo_camion_habitual || 'Batea')}</span></td>
        <td class="text-right" style="font-family:var(--font-mono); font-weight:700;">$ ${(parseFloat(f.tarifa_referencia) || 0).toFixed(2)}</td>
        <td>
          <span class="status-chip ${f.activo !== false ? 'active' : 'inactive'}">
            <span class="dot"></span> ${f.activo !== false ? 'Activo' : 'Inactivo'}
          </span>
        </td>
        <td class="text-right">
          <div style="display:inline-flex; gap:0.35rem;">
            <button class="btn-action-sm btn-edit-user" onclick="FincaManager.openFleteroModal('${f.id}')" title="Editar">
              <i class="fa-solid fa-pen-to-square"></i>
            </button>
            <button class="btn-action-sm btn-delete-user" onclick="FincaManager.deleteFletero('${f.id}')" title="Eliminar">
              <i class="fa-solid fa-trash-can"></i>
            </button>
          </div>
        </td>
      </tr>
    `).join('');
  },

  openFleteroModal(fletId = null) {
    const modal = document.getElementById('modalFincaFletero');
    const title = document.getElementById('modalFleteroTitle');
    const hiddenId = document.getElementById('fletFormId');
    const form = document.getElementById('formFletero');
    if (form) form.reset();

    if (fletId) {
      const f = AppState.finca.fleteros.find(x => x.id === fletId);
      if (!f) return;
      if (title) title.innerHTML = '<span class="card-icon-badge"><i class="fa-solid fa-pen-to-square"></i></span><span>Editar Fletero</span>';
      if (hiddenId) hiddenId.value = f.id;
      document.getElementById('fletFormNombre').value = f.nombre || '';
      document.getElementById('fletFormCuit').value = f.cuit || '';
      document.getElementById('fletFormTel').value = f.telefono || '';
      document.getElementById('fletFormPatente').value = f.patente_habitual || '';
      document.getElementById('fletFormTipoCamion').value = f.tipo_camion_habitual || 'Batea';
      document.getElementById('fletFormTarifa').value = f.tarifa_referencia || 0;
    } else {
      if (title) title.innerHTML = '<span class="card-icon-badge"><i class="fa-solid fa-truck-front"></i></span><span>Nuevo Fletero</span>';
      if (hiddenId) hiddenId.value = '';
    }

    if (modal) { modal.style.display = 'flex'; modal.classList.add('open'); }
  },

  async saveFletero() {
    const fletId = document.getElementById('fletFormId')?.value;
    const nombre = document.getElementById('fletFormNombre')?.value?.trim();
    if (!nombre) {
      showToast('Ingresa el nombre del fletero.', 'error');
      return;
    }

    const record = {
      id: fletId || ('flet_' + Date.now()),
      nombre: nombre,
      cuit: document.getElementById('fletFormCuit')?.value?.trim() || '',
      telefono: document.getElementById('fletFormTel')?.value?.trim() || '',
      patente_habitual: document.getElementById('fletFormPatente')?.value?.trim() || '',
      tipo_camion_habitual: document.getElementById('fletFormTipoCamion')?.value || 'Batea',
      tarifa_referencia: parseFloat(document.getElementById('fletFormTarifa')?.value) || 0,
      activo: true,
      created_at: new Date().toISOString()
    };

    if (fletId) {
      const idx = AppState.finca.fleteros.findIndex(f => f.id === fletId);
      if (idx !== -1) AppState.finca.fleteros[idx] = { ...AppState.finca.fleteros[idx], ...record };
    } else {
      AppState.finca.fleteros.push(record);
    }

    this.saveToLocalStorage();
    this.populateSelects();
    this.renderFleterosTable();
    document.getElementById('modalFincaFletero')?.classList.remove('open');

    if (AppState.supabaseClient && AppState.supabaseConnected) {
      try {
        const payload = { ...record };
        if (String(payload.id).startsWith('flet_')) delete payload.id;
        await AppState.supabaseClient.from('finca_fleteros').upsert([payload]);
      } catch (e) {}
    }

    showToast(`Fletero "${nombre}" guardado.`, 'success');
  },

  async deleteFletero(fletId) {
    const f = AppState.finca.fleteros.find(x => x.id === fletId);
    if (!f) return;
    if (!confirm(`¿Eliminar al fletero "${f.nombre}"?`)) return;

    AppState.finca.fleteros = AppState.finca.fleteros.filter(x => x.id !== fletId);
    this.saveToLocalStorage();
    this.populateSelects();
    this.renderFleterosTable();

    if (AppState.supabaseClient && AppState.supabaseConnected && !String(fletId).startsWith('flet_')) {
      try {
        await AppState.supabaseClient.from('finca_fleteros').delete().eq('id', fletId);
      } catch (e) {}
    }
    showToast('Fletero eliminado.', 'info');
  },

  // Orígenes / Fincas
  renderOrigenesTable() {
    const tbody = document.getElementById('tableOrigenesBody');
    if (!tbody) return;

    const items = AppState.finca.origenes || [];
    if (items.length === 0) {
      tbody.innerHTML = `<tr><td colspan="4" style="text-align:center; padding:2rem; color:var(--text-muted);">No hay orígenes registrados.</td></tr>`;
      return;
    }

    tbody.innerHTML = items.map(o => `
      <tr>
        <td><strong style="color:var(--text-primary);"><i class="fa-solid fa-location-dot" style="color:var(--status-danger); margin-right:0.4rem;"></i>${escapeHtml(o.nombre)}</strong></td>
        <td>${escapeHtml(o.descripcion || '-')}</td>
        <td>
          <span class="status-chip ${o.activo !== false ? 'active' : 'inactive'}">
            <span class="dot"></span> ${o.activo !== false ? 'Activo' : 'Inactivo'}
          </span>
        </td>
        <td class="text-right">
          <div style="display:inline-flex; gap:0.35rem;">
            <button class="btn-action-sm btn-edit-user" onclick="FincaManager.openOrigenModal('${o.id}')" title="Editar">
              <i class="fa-solid fa-pen-to-square"></i>
            </button>
            <button class="btn-action-sm btn-delete-user" onclick="FincaManager.deleteOrigen('${o.id}')" title="Eliminar">
              <i class="fa-solid fa-trash-can"></i>
            </button>
          </div>
        </td>
      </tr>
    `).join('');
  },

  openOrigenModal(origId = null) {
    const modal = document.getElementById('modalFincaOrigen');
    const title = document.getElementById('modalOrigenTitle');
    const hiddenId = document.getElementById('origenFormId');
    const form = document.getElementById('formOrigen');
    if (form) form.reset();

    if (origId) {
      const o = AppState.finca.origenes.find(x => x.id === origId);
      if (!o) return;
      if (title) title.innerHTML = '<span class="card-icon-badge"><i class="fa-solid fa-pen-to-square"></i></span><span>Editar Origen</span>';
      if (hiddenId) hiddenId.value = o.id;
      document.getElementById('origenFormNombre').value = o.nombre || '';
      document.getElementById('origenFormDesc').value = o.descripcion || '';
    } else {
      if (title) title.innerHTML = '<span class="card-icon-badge"><i class="fa-solid fa-location-dot"></i></span><span>Nuevo Origen / Finca</span>';
      if (hiddenId) hiddenId.value = '';
    }

    if (modal) { modal.style.display = 'flex'; modal.classList.add('open'); }
  },

  async saveOrigen() {
    const origId = document.getElementById('origenFormId')?.value;
    const nombre = document.getElementById('origenFormNombre')?.value?.trim().toUpperCase();
    if (!nombre) {
      showToast('Ingresa el nombre del origen o finca.', 'error');
      return;
    }

    const record = {
      id: origId || ('orig_' + Date.now()),
      nombre: nombre,
      descripcion: document.getElementById('origenFormDesc')?.value?.trim() || '',
      activo: true,
      created_at: new Date().toISOString()
    };

    if (origId) {
      const idx = AppState.finca.origenes.findIndex(o => o.id === origId);
      if (idx !== -1) AppState.finca.origenes[idx] = { ...AppState.finca.origenes[idx], ...record };
    } else {
      AppState.finca.origenes.push(record);
    }

    this.saveToLocalStorage();
    this.populateSelects();
    this.renderOrigenesTable();
    const selOrig = document.getElementById('fincaOrigen');
    if (selOrig) selOrig.value = nombre;
    this.closeOrigenModal();

    if (AppState.supabaseClient && AppState.supabaseConnected) {
      try {
        const payload = { ...record };
        if (String(payload.id).startsWith('orig_')) delete payload.id;
        await AppState.supabaseClient.from('finca_origenes').upsert([payload]);
      } catch (e) {}
    }

    showToast(`Origen "${nombre}" guardado.`, 'success');
  },

  openDestinoModal(destId = null) {
    const modal = document.getElementById('modalFincaDestino');
    const title = document.getElementById('modalDestinoTitle');
    const hiddenId = document.getElementById('destinoFormId');
    const form = document.getElementById('formDestino');
    if (form) form.reset();

    if (destId) {
      const d = (AppState.finca.destinos || []).find(x => x.id === destId);
      if (!d) return;
      if (title) title.innerHTML = '<span class="card-icon-badge"><i class="fa-solid fa-pen-to-square"></i></span><span>Editar Destino</span>';
      if (hiddenId) hiddenId.value = d.id;
      document.getElementById('destinoFormNombre').value = d.nombre || '';
      document.getElementById('destinoFormDesc').value = d.descripcion || '';
    } else {
      if (title) title.innerHTML = '<span class="card-icon-badge"><i class="fa-solid fa-map-pin"></i></span><span>Nuevo Destino</span>';
      if (hiddenId) hiddenId.value = '';
    }

    if (modal) { modal.style.display = 'flex'; modal.classList.add('open'); }
  },

  async saveDestino() {
    const destId = document.getElementById('destinoFormId')?.value;
    const nombre = document.getElementById('destinoFormNombre')?.value?.trim().toUpperCase();
    if (!nombre) {
      showToast('Ingresa el nombre del destino.', 'error');
      return;
    }

    const record = {
      id: destId || ('dest_' + Date.now()),
      nombre: nombre,
      descripcion: document.getElementById('destinoFormDesc')?.value?.trim() || '',
      activo: true,
      created_at: new Date().toISOString()
    };

    if (!Array.isArray(AppState.finca.destinos)) AppState.finca.destinos = [];
    if (destId) {
      const idx = AppState.finca.destinos.findIndex(d => d.id === destId);
      if (idx !== -1) AppState.finca.destinos[idx] = { ...AppState.finca.destinos[idx], ...record };
    } else {
      AppState.finca.destinos.push(record);
    }

    this.saveToLocalStorage();
    this.populateSelects();
    const selDest = document.getElementById('fincaDestino');
    if (selDest) selDest.value = nombre;
    this.closeDestinoModal();

    if (AppState.supabaseClient && AppState.supabaseConnected) {
      try {
        const payload = { ...record };
        if (String(payload.id).startsWith('dest_')) delete payload.id;
        await AppState.supabaseClient.from('finca_destinos').upsert([payload]);
      } catch (e) {}
    }

    showToast(`Destino "${nombre}" guardado.`, 'success');
  },

  async deleteOrigen(origId) {
    const o = AppState.finca.origenes.find(x => x.id === origId);
    if (!o) return;
    if (!confirm(`¿Eliminar el origen "${o.nombre}"?`)) return;

    AppState.finca.origenes = AppState.finca.origenes.filter(x => x.id !== origId);
    this.saveToLocalStorage();
    this.populateSelects();
    this.renderOrigenesTable();

    if (AppState.supabaseClient && AppState.supabaseConnected && !String(origId).startsWith('orig_')) {
      try {
        await AppState.supabaseClient.from('finca_origenes').delete().eq('id', origId);
      } catch (e) {}
    }
    showToast('Origen eliminado.', 'info');
  }
};



// ==============================================================================
// MÓDULO ASISTENCIA PERSONAL (REGISTRO MÓVIL + TABLERO DE HORAS TRABAJADAS)
// ==============================================================================
const AsistenciaManager = {
  _clockTimer: null,
  _realtimeSub: null,
  _awaitingNewEmployee: false,

  init() {
    this.loadFromLocalStorage();
    this.bindEvents();
    this.startClock();
    this.setDashPeriod('este_mes');
    this.renderEmployeeOptions();
    this.renderTodayTable();
    this.renderDashboard();
    this.updateBadge();

    if (AppState.supabaseClient && AppState.supabaseConnected) {
      this.loadFromSupabase();
    }
  },

  getLocalDateStr(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  },

  getLocalTimeStr(date = new Date()) {
    const h = String(date.getHours()).padStart(2, '0');
    const m = String(date.getMinutes()).padStart(2, '0');
    const s = String(date.getSeconds()).padStart(2, '0');
    return `${h}:${m}:${s}`;
  },

  startClock() {
    this.refreshClock();
    if (this._clockTimer) clearInterval(this._clockTimer);
    this._clockTimer = setInterval(() => this.refreshClock(), 1000);
  },

  refreshClock() {
    const now = new Date();
    const fechaEl = document.getElementById('asistenciaFecha');
    const horaEl = document.getElementById('asistenciaHora');
    if (fechaEl) fechaEl.value = this.getLocalDateStr(now);
    if (horaEl) horaEl.value = this.getLocalTimeStr(now);
  },

  loadFromLocalStorage() {
    try {
      const saved = localStorage.getItem('magaretto_asistencia_registros');
      AppState.asistencia.registros = saved ? JSON.parse(saved) : [];
      const pending = localStorage.getItem('magaretto_asistencia_pending');
      AppState.asistencia.pendingQueue = pending ? JSON.parse(pending) : [];
    } catch (e) {
      console.warn('Error cargando asistencia local:', e);
      AppState.asistencia.registros = [];
      AppState.asistencia.pendingQueue = [];
    }
  },

  saveToLocalStorage() {
    try {
      localStorage.setItem('magaretto_asistencia_registros', JSON.stringify(AppState.asistencia.registros));
      localStorage.setItem('magaretto_asistencia_pending', JSON.stringify(AppState.asistencia.pendingQueue));
    } catch (e) {
      console.warn('Error guardando asistencia local:', e);
    }
  },

  async loadFromSupabase() {
    if (!AppState.supabaseClient || !AppState.supabaseConnected) return;
    try {
      const { data, error } = await AppState.supabaseClient
        .from('asistencia_personal')
        .select('*')
        .order('timestamp_iso', { ascending: false })
        .limit(2000);

      if (!error && Array.isArray(data)) {
        const pendingIds = new Set((AppState.asistencia.pendingQueue || []).map(p => p.id));
        const pendingOnly = (AppState.asistencia.registros || []).filter(r => pendingIds.has(r.id));
        const merged = [...pendingOnly];
        data.forEach(row => {
          if (!merged.some(m => m.id === row.id)) merged.push(row);
        });
        merged.sort((a, b) => new Date(b.timestamp_iso || 0) - new Date(a.timestamp_iso || 0));
        AppState.asistencia.registros = merged;
        this._hasLoadedFromCloud = true;
        this._needsResyncOnSubscribe = false;
        this.saveToLocalStorage();
        this.renderTodayTable();
        this.renderDashboard();
        this.updateBadge();
      }
      this.setupRealtime();
    } catch (e) {
      console.warn('Tabla asistencia_personal aún no disponible en Supabase, usando almacenamiento local.', e);
    }
  },

  applyRealtimeChange(payload) {
    if (!payload || !AppState.asistencia) return;
    const eventType = String(payload.eventType || (payload.new ? 'INSERT' : (payload.old ? 'DELETE' : ''))).toUpperCase();
    if (!Array.isArray(AppState.asistencia.registros)) AppState.asistencia.registros = [];

    if (eventType === 'DELETE') {
      const oldId = payload.old && payload.old.id ? String(payload.old.id) : '';
      if (!oldId) {
        this.loadFromSupabase();
        return;
      }
      AppState.asistencia.registros = AppState.asistencia.registros.filter(r => r && String(r.id) !== oldId);
    } else {
      const rec = payload.new;
      if (!rec || !rec.id) {
        this.loadFromSupabase();
        return;
      }
      const recId = String(rec.id);
      const idx = AppState.asistencia.registros.findIndex(r => r && String(r.id) === recId);
      if (idx >= 0) {
        AppState.asistencia.registros[idx] = { ...AppState.asistencia.registros[idx], ...rec };
      } else {
        AppState.asistencia.registros.unshift(rec);
      }
      AppState.asistencia.registros.sort((a, b) => new Date(b?.timestamp_iso || 0) - new Date(a?.timestamp_iso || 0));
    }

    this.saveToLocalStorage();
    this.renderTodayTable();
    this.renderDashboard();
    this.updateBadge();
  },

  setupRealtime(forceReset = false) {
    if (!AppState.supabaseClient || !AppState.supabaseConnected) return;
    if (forceReset && this._realtimeSub && typeof AppState.supabaseClient.removeChannel === 'function') {
      try { AppState.supabaseClient.removeChannel(this._realtimeSub); } catch (_) {}
      this._realtimeSub = null;
      this._needsResyncOnSubscribe = true;
    }
    const chState = this._realtimeSub && this._realtimeSub.state;
    if (this._realtimeSub && (chState === 'joined' || chState === 'joining')) return;
    try {
      this._realtimeSub = AppState.supabaseClient
        .channel('asistencia-personal-changes')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'asistencia_personal' }, (payload) => {
          this.applyRealtimeChange(payload);
        })
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') {
            if (!this._hasLoadedFromCloud || this._needsResyncOnSubscribe) {
              this._needsResyncOnSubscribe = false;
              this.loadFromSupabase();
            }
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
            this._needsResyncOnSubscribe = true;
            if (this._realtimeSub && AppState.supabaseClient && typeof AppState.supabaseClient.removeChannel === 'function') {
              try { AppState.supabaseClient.removeChannel(this._realtimeSub); } catch (_) {}
            }
            this._realtimeSub = null;
            if (this._realtimeRetryTimer) clearTimeout(this._realtimeRetryTimer);
            this._realtimeRetryTimer = setTimeout(() => this.setupRealtime(), 5000);
          }
        });
    } catch (_) {
      this._realtimeSub = null;
    }
  },

  bindEvents() {
    // Sub-pestañas Registro / Tablero
    document.querySelectorAll('#tab-asistencia .finca-subtab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#tab-asistencia .finca-subtab-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const target = btn.dataset.target;
        ['asistenciaRegistroView', 'asistenciaTableroView'].forEach(vId => {
          const el = document.getElementById(vId);
          if (el) el.style.display = (vId === target) ? 'block' : 'none';
        });
        if (target === 'asistenciaTableroView') {
          this.renderDashboard();
        }
      });
    });

    // Selección ENTRADA / SALIDA
    document.querySelectorAll('#groupAsistenciaTipo .asistencia-tipo-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.val;
        document.querySelectorAll('#groupAsistenciaTipo .asistencia-tipo-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const hiddenTipo = document.getElementById('asistenciaTipo');
        if (hiddenTipo) hiddenTipo.value = val;

        const lblHora = document.getElementById('lblAsistenciaHora');
        if (lblHora) {
          const isEntrada = val === 'ENTRADA';
          lblHora.innerHTML = `<i class="fa-solid fa-clock" style="color:var(--${isEntrada ? 'status-success' : 'status-warning'});"></i> Hora de ${isEntrada ? 'Entrada' : 'Salida'} (Automática)`;
        }
        const lblBtn = document.getElementById('lblBtnRegistrarAsistencia');
        if (lblBtn) lblBtn.textContent = `Registrar ${val}`;
      });
    });

    // Menú desplegable con buscador de Empleados
    const trigger = document.getElementById('btnAsistenciaEmpTrigger');
    const dropdown = document.getElementById('asistenciaEmpDropdown');
    const searchInput = document.getElementById('asistenciaEmpSearch');
    const combo = document.getElementById('asistenciaEmpCombo');

    if (trigger && dropdown) {
      trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = dropdown.style.display === 'block';
        dropdown.style.display = isOpen ? 'none' : 'block';
        trigger.setAttribute('aria-expanded', String(!isOpen));
        if (!isOpen) {
          this.renderEmployeeOptions(searchInput ? searchInput.value : '');
          if (searchInput) setTimeout(() => searchInput.focus(), 30);
        }
      });
    }

    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        this.renderEmployeeOptions(e.target.value);
      });
      searchInput.addEventListener('click', (e) => e.stopPropagation());
    }

    document.addEventListener('click', (e) => {
      if (combo && dropdown && !combo.contains(e.target)) {
        dropdown.style.display = 'none';
        if (trigger) trigger.setAttribute('aria-expanded', 'false');
      }
    });

    // Botón + Nuevo Empleado
    const btnNewEmp = document.getElementById('btnAsistenciaNuevoEmpleado');
    if (btnNewEmp) {
      btnNewEmp.addEventListener('click', () => {
        this._awaitingNewEmployee = true;
        if (typeof openEditEmployeeModal === 'function') {
          openEditEmployeeModal(null);
        }
      });
    }

    // Submit Registro de Asistencia
    const form = document.getElementById('asistenciaForm');
    if (form) {
      form.addEventListener('submit', () => this.registrarMarcacion());
    }

    // Filtros del Tablero
    const periodSel = document.getElementById('asistenciaDashPeriod');
    if (periodSel) {
      periodSel.addEventListener('change', (e) => {
        if (e.target.value !== 'personalizado') {
          this.setDashPeriod(e.target.value);
        }
        this.renderDashboard();
      });
    }

    ['asistenciaDashFrom', 'asistenciaDashTo'].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('change', () => {
          if (periodSel) periodSel.value = 'personalizado';
          this.renderDashboard();
        });
      }
    });

    const dashSearch = document.getElementById('asistenciaDashSearch');
    if (dashSearch) {
      dashSearch.addEventListener('input', () => this.renderDashboard());
    }

    const btnApply = document.getElementById('btnApplyAsistenciaFilter');
    if (btnApply) {
      btnApply.addEventListener('click', () => this.renderDashboard());
    }

    const btnExport = document.getElementById('btnExportAsistenciaExcel');
    if (btnExport) {
      btnExport.addEventListener('click', () => this.exportExcel());
    }
  },

  getAllAttendancePeople() {
    const packers = (AppState.employees || [])
      .filter(e => e && e.activo !== false && !isJornalizadoEmployee(e))
      .map(e => ({
        key: `emp:${e.id || e.codigo_empleado}`,
        rawId: e.id || null,
        isJornalero: false,
        codigo_empleado: e.codigo_empleado || '',
        nombre_completo: e.nombre_completo || '',
        dni_rut: e.dni_rut || ''
      }));
    const jornaleros = (AppState.jornaleros || [])
      .filter(j => j && j.activo !== false)
      .map(j => ({
        key: `jor:${j.id}`,
        rawId: j.id || null,
        isJornalero: true,
        codigo_empleado: '',
        nombre_completo: j.nombre_completo || '',
        dni_rut: j.dni_rut || ''
      }));
    return [...packers, ...jornaleros].sort((a, b) => (a.nombre_completo || '').localeCompare(b.nombre_completo || ''));
  },

  findAttendancePerson(empKey) {
    if (!empKey) return null;
    const all = this.getAllAttendancePeople();
    return all.find(p =>
      p.key === empKey ||
      (p.rawId && String(p.rawId) === String(empKey)) ||
      (p.codigo_empleado && p.codigo_empleado === empKey)
    ) || null;
  },

  renderEmployeeOptions(filterText = '') {
    const listEl = document.getElementById('asistenciaEmpList');
    if (!listEl) return;

    const q = (filterText || '').trim().toLowerCase();
    const selectedId = document.getElementById('asistenciaEmpleadoId')?.value || '';
    const people = this.getAllAttendancePeople().filter(p => {
      if (!q) return true;
      return (
        (p.nombre_completo || '').toLowerCase().includes(q) ||
        (p.codigo_empleado || '').toLowerCase().includes(q) ||
        (p.dni_rut || '').toLowerCase().includes(q)
      );
    });

    if (people.length === 0) {
      listEl.innerHTML = `
        <div class="asistencia-combo-empty">
          <div>No se encontraron personas para "${escapeHtml(filterText)}".</div>
          <button type="button" class="btn-primary" id="btnAsistenciaComboQuickAdd" style="margin-top:0.6rem; padding:0.45rem 0.85rem; font-size:0.84rem; display:inline-flex;">
            <i class="fa-solid fa-user-plus"></i> Dar de alta nuevo jornalero
          </button>
        </div>
      `;
      const quickAdd = document.getElementById('btnAsistenciaComboQuickAdd');
      if (quickAdd) {
        quickAdd.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const dropdown = document.getElementById('asistenciaEmpDropdown');
          if (dropdown) dropdown.style.display = 'none';
          this._awaitingNewEmployee = true;
          if (typeof openEditJornaleroModal === 'function') openEditJornaleroModal(null);
        });
      }
      return;
    }

    listEl.innerHTML = people.map(p => {
      const isSelected = selectedId === p.key;
      return `
        <button type="button" class="asistencia-combo-item ${isSelected ? 'selected' : ''}" data-emp-key="${escapeHtml(p.key)}">
          <span>
            <strong>${escapeHtml(p.nombre_completo)}</strong>
            ${p.dni_rut ? `<small style="color:var(--text-muted); margin-left:0.35rem;">DNI ${escapeHtml(p.dni_rut)}</small>` : ''}
            <small class="ui-badge ${p.isJornalero ? 'ui-badge-warning' : 'ui-badge-info'}" style="margin-left:0.35rem; font-size:0.7rem;">${p.isJornalero ? 'Jornalero' : 'Empacador'}</small>
          </span>
          <span class="ui-badge ui-badge-info" style="font-family:var(--font-mono);">${escapeHtml(p.isJornalero ? 'Sin código' : (p.codigo_empleado || '-'))}</span>
        </button>
      `;
    }).join('');

    listEl.querySelectorAll('.asistencia-combo-item').forEach(item => {
      item.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.selectEmployee(item.dataset.empKey);
      });
    });
  },

  selectEmployee(empKey) {
    const person = this.findAttendancePerson(empKey);
    const hiddenId = document.getElementById('asistenciaEmpleadoId');
    const lbl = document.getElementById('lblAsistenciaEmpSelected');
    const dropdown = document.getElementById('asistenciaEmpDropdown');
    const trigger = document.getElementById('btnAsistenciaEmpTrigger');

    if (!person) {
      if (hiddenId) hiddenId.value = '';
      if (lbl) {
        lbl.textContent = '-- Toca para buscar y elegir empleado --';
        lbl.classList.add('placeholder');
      }
      this.updateEmployeeStatusBanner(null);
      return;
    }

    if (hiddenId) hiddenId.value = person.key;
    if (lbl) {
      lbl.textContent = person.isJornalero
        ? `${person.nombre_completo} (Jornalero)`
        : `${person.nombre_completo} (${person.codigo_empleado || '-'})`;
      lbl.classList.remove('placeholder');
    }
    if (dropdown) dropdown.style.display = 'none';
    if (trigger) trigger.setAttribute('aria-expanded', 'false');

    this.updateEmployeeStatusBanner(person);
  },

  onEmployeeSaved(newEmpData) {
    this.renderEmployeeOptions();
    if (!this._awaitingNewEmployee || !newEmpData) return;
    this._awaitingNewEmployee = false;
    const matched = this.getAllAttendancePeople().find(p =>
      (newEmpData.id && p.rawId === newEmpData.id) ||
      (newEmpData.codigo_empleado && p.codigo_empleado === newEmpData.codigo_empleado)
    );
    if (matched) {
      this.selectEmployee(matched.key);
    }
  },

  matchesRecordPerson(r, person) {
    if (!r || !person) return false;
    if (person.isJornalero) {
      return (person.rawId && r.jornalero_id === person.rawId) ||
        ((r.nombre_empleado || '').toLowerCase() === (person.nombre_completo || '').toLowerCase());
    }
    return (person.rawId && r.empleado_id === person.rawId) ||
      (person.codigo_empleado && r.codigo_empleado === person.codigo_empleado);
  },

  updateEmployeeStatusBanner(person) {
    const banner = document.getElementById('asistenciaEmpStatusBanner');
    if (!banner) return;
    if (!person) {
      banner.style.display = 'none';
      return;
    }

    const today = this.getLocalDateStr();
    const todayRecs = (AppState.asistencia.registros || [])
      .filter(r => r.fecha === today && this.matchesRecordPerson(r, person))
      .sort((a, b) => new Date(a.timestamp_iso) - new Date(b.timestamp_iso));

    banner.style.display = 'block';
    if (todayRecs.length === 0) {
      banner.innerHTML = `<i class="fa-solid fa-circle-info" style="color:var(--accent-primary);"></i> Sin marcaciones registradas hoy para <strong>${escapeHtml(person.nombre_completo)}</strong>.`;
      return;
    }

    const last = todayRecs[todayRecs.length - 1];
    if (last.tipo === 'ENTRADA') {
      banner.innerHTML = `<i class="fa-solid fa-circle-check" style="color:var(--status-success);"></i> Jornada abierta: <strong>ENTRADA</strong> registrada a las <strong>${escapeHtml(last.hora)}</strong>.`;
    } else {
      banner.innerHTML = `<i class="fa-solid fa-flag-checkered" style="color:var(--text-secondary);"></i> Última marcación hoy: <strong>SALIDA</strong> a las <strong>${escapeHtml(last.hora)}</strong>.`;
    }
  },

  async registrarMarcacion() {
    if (this._isSavingMarcacion) return;
    const tipo = document.getElementById('asistenciaTipo')?.value || 'ENTRADA';
    const empKey = document.getElementById('asistenciaEmpleadoId')?.value;

    if (!empKey) {
      showToast('Selecciona primero una persona de la lista.', 'warning');
      return;
    }

    const person = this.findAttendancePerson(empKey);
    if (!person) {
      showToast('La persona seleccionada no es válida.', 'error');
      return;
    }

    // Fecha y hora exactas tomadas automáticamente en el momento del clic (no editables)
    const now = new Date();
    const fecha = this.getLocalDateStr(now);
    const hora = this.getLocalTimeStr(now);
    const timestampIso = now.toISOString();

    // Evitar doble toque accidental en menos de 10 segundos
    const recentDup = (AppState.asistencia.registros || []).find(r =>
      this.matchesRecordPerson(r, person) &&
      r.tipo === tipo &&
      Math.abs(now.getTime() - new Date(r.timestamp_iso).getTime()) < 10000
    );
    if (recentDup) {
      showToast(`Marcación de ${tipo} ya registrada hace unos segundos para ${person.nombre_completo}.`, 'info');
      return;
    }

    const submitBtn = document.querySelector('#asistenciaForm button[type="submit"]');
    const prevHtml = submitBtn ? submitBtn.innerHTML : '';
    this._isSavingMarcacion = true;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Registrando...';
    }

    try {
      const isUUID = (str) => typeof str === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str);
      const record = {
        id: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : ('asist_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7)),
        fecha,
        hora,
        timestamp_iso: timestampIso,
        tipo,
        empleado_id: (!person.isJornalero && isUUID(person.rawId)) ? person.rawId : null,
        jornalero_id: (person.isJornalero && isUUID(person.rawId)) ? person.rawId : null,
        codigo_empleado: person.isJornalero ? 'JORNALERO' : (person.codigo_empleado || ''),
        nombre_empleado: person.nombre_completo || '',
        registrado_por: AppState.currentUser?.nombre_completo || AppState.currentUser?.username || 'operador',
        created_at: timestampIso
      };

      AppState.asistencia.registros.unshift(record);
      this.saveToLocalStorage();
      this.renderTodayTable();
      this.renderDashboard();
      this.updateBadge();
      this.updateEmployeeStatusBanner(person);

      if (typeof AudioPlayer !== 'undefined') AudioPlayer.playSuccessBeep();

      let synced = false;
      if (navigator.onLine && AppState.supabaseClient && AppState.supabaseConnected) {
        try {
          const { error } = await AppState.supabaseClient.from('asistencia_personal').upsert([record]);
          if (!error) synced = true;
        } catch (e) {
          console.warn('No se pudo sincronizar asistencia con Supabase:', e);
        }
      }

      if (!synced) {
        if (!Array.isArray(AppState.asistencia.pendingQueue)) AppState.asistencia.pendingQueue = [];
        AppState.asistencia.pendingQueue.push(record);
        this.saveToLocalStorage();
      }

      showToast(`${tipo} registrada: ${person.nombre_completo} (${hora})`, 'success');

      // Limpiar selección para la siguiente persona
      this.selectEmployee(null);
      const searchInput = document.getElementById('asistenciaEmpSearch');
      if (searchInput) searchInput.value = '';
    } finally {
      this._isSavingMarcacion = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = prevHtml;
      }
    }
  },

  formatHoursHM(decimalHours) {
    const totalMins = Math.round((decimalHours || 0) * 60);
    const h = Math.floor(totalMins / 60);
    const m = totalMins % 60;
    return `${h}h ${String(m).padStart(2, '0')}m`;
  },

  computePairDurationsMap(records) {
    const map = new Map();
    const byEmp = new Map();
    records.forEach(r => {
      const k = r.codigo_empleado || r.empleado_id || r.nombre_empleado;
      if (!byEmp.has(k)) byEmp.set(k, []);
      byEmp.get(k).push(r);
    });

    byEmp.forEach(list => {
      const ordered = [...list].sort((a, b) => new Date(a.timestamp_iso) - new Date(b.timestamp_iso));
      let openEntry = null;
      ordered.forEach(r => {
        if (r.tipo === 'ENTRADA') {
          openEntry = r;
        } else if (r.tipo === 'SALIDA' && openEntry) {
          const diffMs = new Date(r.timestamp_iso).getTime() - new Date(openEntry.timestamp_iso).getTime();
          if (diffMs >= 0) {
            map.set(r.id, diffMs / 3600000);
          }
          openEntry = null;
        }
      });
    });

    return map;
  },

  renderTodayTable() {
    const tbody = document.getElementById('tableAsistenciaHoyBody');
    const sub = document.getElementById('asistenciaHoySubtitle');
    if (!tbody) return;

    const today = this.getLocalDateStr();
    const allRecs = AppState.asistencia.registros || [];
    const todayRecs = allRecs
      .filter(r => r.fecha === today)
      .sort((a, b) => new Date(b.timestamp_iso) - new Date(a.timestamp_iso));

    if (sub) sub.textContent = `Fecha ${today} · ${todayRecs.length} marcación(es) registradas hoy`;

    if (todayRecs.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:2rem; color:var(--text-muted);">Aún no hay marcaciones registradas hoy.</td></tr>`;
      return;
    }

    const durMap = this.computePairDurationsMap(todayRecs);

    tbody.innerHTML = todayRecs.map(r => {
      const isEntrada = r.tipo === 'ENTRADA';
      const dur = durMap.get(r.id);
      const durStr = dur !== undefined ? this.formatHoursHM(dur) : (isEntrada ? 'En curso' : '-');
      return `
        <tr>
          <td style="font-family:var(--font-mono); font-weight:700;">${escapeHtml(r.hora)}</td>
          <td>
            <span class="ui-badge ${isEntrada ? 'ui-badge-success' : 'ui-badge-warning'}">${escapeHtml(r.tipo)}</span>
          </td>
          <td>
            <strong>${escapeHtml(r.nombre_empleado)}</strong>
            <div style="font-size:0.75rem; color:var(--text-muted); font-family:var(--font-mono);">${escapeHtml(r.codigo_empleado || '-')}</div>
          </td>
          <td style="font-family:var(--font-mono); font-weight:600;">${escapeHtml(durStr)}</td>
          <td class="text-right">
            <button type="button" class="btn-action-sm btn-delete-user" onclick="AsistenciaManager.deleteRegistro('${r.id}')" title="Eliminar marcación">
              <i class="fa-solid fa-trash-can"></i>
            </button>
          </td>
        </tr>
      `;
    }).join('');
  },

  updateBadge() {
    const badge = document.getElementById('navAsistenciaBadge');
    if (!badge) return;
    const today = this.getLocalDateStr();
    const count = (AppState.asistencia.registros || []).filter(r => r.fecha === today).length;
    badge.textContent = String(count);
  },

  async deleteRegistro(regId) {
    const reg = (AppState.asistencia.registros || []).find(r => r.id === regId);
    if (!reg) return;
    if (!confirm(`¿Eliminar marcación de ${reg.tipo} de "${reg.nombre_empleado}" (${reg.fecha} ${reg.hora})?`)) return;

    AppState.asistencia.registros = AppState.asistencia.registros.filter(r => r.id !== regId);
    AppState.asistencia.pendingQueue = (AppState.asistencia.pendingQueue || []).filter(r => r.id !== regId);
    this.saveToLocalStorage();
    this.renderTodayTable();
    this.renderDashboard();
    this.updateBadge();

    if (AppState.supabaseClient && AppState.supabaseConnected && !String(regId).startsWith('asist_')) {
      try {
        await AppState.supabaseClient.from('asistencia_personal').delete().eq('id', regId);
      } catch (_) {}
    }
    showToast('Marcación eliminada.', 'info');
  },

  setDashPeriod(periodType) {
    const now = new Date();
    let dateFrom = this.getLocalDateStr(now);
    const dateTo = this.getLocalDateStr(now);

    if (periodType === 'hoy') {
      dateFrom = dateTo;
    } else if (periodType === 'esta_semana') {
      const day = now.getDay();
      const diff = day === 0 ? -6 : 1 - day;
      const mon = new Date(now);
      mon.setDate(now.getDate() + diff);
      dateFrom = this.getLocalDateStr(mon);
    } else if (periodType === 'este_mes') {
      dateFrom = this.getLocalDateStr(new Date(now.getFullYear(), now.getMonth(), 1));
    } else if (periodType === 'ultimos_30') {
      const d30 = new Date(now);
      d30.setDate(now.getDate() - 29);
      dateFrom = this.getLocalDateStr(d30);
    }

    const fromEl = document.getElementById('asistenciaDashFrom');
    const toEl = document.getElementById('asistenciaDashTo');
    if (fromEl) fromEl.value = dateFrom;
    if (toEl) toEl.value = dateTo;
  },

  getReportData() {
    const dateFrom = document.getElementById('asistenciaDashFrom')?.value || this.getLocalDateStr();
    const dateTo = document.getElementById('asistenciaDashTo')?.value || this.getLocalDateStr();
    const query = (document.getElementById('asistenciaDashSearch')?.value || '').trim().toLowerCase();

    const filtered = (AppState.asistencia.registros || []).filter(r => {
      if (r.fecha < dateFrom || r.fecha > dateTo) return false;
      if (query) {
        const matchName = (r.nombre_empleado || '').toLowerCase().includes(query);
        const matchCode = (r.codigo_empleado || '').toLowerCase().includes(query);
        if (!matchName && !matchCode) return false;
      }
      return true;
    });

    const empMap = new Map();
    const ordered = [...filtered].sort((a, b) => new Date(a.timestamp_iso) - new Date(b.timestamp_iso));

    ordered.forEach(r => {
      const key = r.jornalero_id || r.empleado_id || r.codigo_empleado || r.nombre_empleado;
      if (!empMap.has(key)) {
        const empRef = (AppState.employees || []).find(e => (e.codigo_empleado && e.codigo_empleado === r.codigo_empleado) || (e.id && e.id === r.empleado_id));
        const jorRef = !empRef ? (AppState.jornaleros || []).find(j => (r.jornalero_id && j.id === r.jornalero_id) || (j.nombre_completo && j.nombre_completo === r.nombre_empleado)) : null;
        empMap.set(key, {
          codigo: r.codigo_empleado || (jorRef ? 'JORNALERO' : '-'),
          nombre: r.nombre_empleado || 'Sin nombre',
          dni: empRef?.dni_rut || jorRef?.dni_rut || '-',
          diasSet: new Set(),
          entradas: 0,
          salidas: 0,
          totalHours: 0,
          openEntry: null,
          lastRecord: null
        });
      }

      const item = empMap.get(key);
      item.diasSet.add(r.fecha);
      item.lastRecord = r;
      if (r.tipo === 'ENTRADA') {
        item.entradas++;
        item.openEntry = r;
      } else if (r.tipo === 'SALIDA') {
        item.salidas++;
        if (item.openEntry) {
          const diffMs = new Date(r.timestamp_iso).getTime() - new Date(item.openEntry.timestamp_iso).getTime();
          if (diffMs >= 0) {
            item.totalHours += diffMs / 3600000;
          }
          item.openEntry = null;
        }
      }
    });

    const summary = Array.from(empMap.values())
      .map(item => ({
        codigo: item.codigo,
        nombre: item.nombre,
        dni: item.dni,
        dias: item.diasSet.size,
        entradas: item.entradas,
        salidas: item.salidas,
        totalHours: Number(item.totalHours.toFixed(2)),
        formattedHours: this.formatHoursHM(item.totalHours),
        statusText: item.openEntry
          ? `En jornada (${item.openEntry.fecha} ${item.openEntry.hora})`
          : (item.lastRecord ? `Últ. ${item.lastRecord.tipo} (${item.lastRecord.fecha} ${item.lastRecord.hora})` : '-')
      }))
      .sort((a, b) => b.totalHours - a.totalHours);

    const detail = [...filtered].sort((a, b) => new Date(b.timestamp_iso) - new Date(a.timestamp_iso));

    return { dateFrom, dateTo, summary, detail };
  },

  renderDashboard() {
    const { dateFrom, dateTo, summary, detail } = this.getReportData();

    const totalHoras = summary.reduce((acc, s) => acc + s.totalHours, 0);
    const totalEmps = summary.length;
    const totalMarc = detail.length;
    const avgHoras = totalEmps > 0 ? (totalHoras / totalEmps) : 0;

    const elHoras = document.getElementById('kpiAsistenciaHorasTotales');
    const elEmps = document.getElementById('kpiAsistenciaEmpleados');
    const elMarc = document.getElementById('kpiAsistenciaMarcaciones');
    const elAvg = document.getElementById('kpiAsistenciaPromedio');
    const elSub = document.getElementById('asistenciaDashSubtitle');

    if (elHoras) elHoras.textContent = `${totalHoras.toFixed(2)} hs`;
    if (elEmps) elEmps.textContent = String(totalEmps);
    if (elMarc) elMarc.textContent = String(totalMarc);
    if (elAvg) elAvg.textContent = `${avgHoras.toFixed(2)} hs`;
    if (elSub) elSub.textContent = `Período filtrado: ${dateFrom} al ${dateTo}`;

    const resumenBody = document.getElementById('tableAsistenciaResumenBody');
    if (resumenBody) {
      if (summary.length === 0) {
        resumenBody.innerHTML = `<tr><td colspan="7" style="text-align:center; padding:2rem; color:var(--text-muted);">No hay asistencias registradas en el rango seleccionado.</td></tr>`;
      } else {
        resumenBody.innerHTML = summary.map(s => `
          <tr>
            <td style="font-family:var(--font-mono); font-weight:700; color:var(--accent-primary);">${escapeHtml(s.codigo)}</td>
            <td><strong>${escapeHtml(s.nombre)}</strong></td>
            <td style="text-align:center; font-family:var(--font-mono); font-weight:700;">${s.dias}</td>
            <td style="text-align:center; font-family:var(--font-mono); color:var(--status-success);">${s.entradas}</td>
            <td style="text-align:center; font-family:var(--font-mono); color:var(--status-warning);">${s.salidas}</td>
            <td style="font-size:0.85rem; color:var(--text-secondary);">${escapeHtml(s.statusText)}</td>
            <td style="text-align:right; font-family:var(--font-mono); font-weight:800; color:var(--accent-primary);">
              ${s.totalHours.toFixed(2)} hs <small style="color:var(--text-muted); font-weight:500;">(${s.formattedHours})</small>
            </td>
          </tr>
        `).join('');
      }
    }

    const detalleBody = document.getElementById('tableAsistenciaDetalleBody');
    if (detalleBody) {
      if (detail.length === 0) {
        detalleBody.innerHTML = `<tr><td colspan="7" style="text-align:center; padding:2rem; color:var(--text-muted);">Sin marcaciones en este rango.</td></tr>`;
      } else {
        detalleBody.innerHTML = detail.map(r => `
          <tr>
            <td style="font-family:var(--font-mono);">${escapeHtml(r.fecha)}</td>
            <td style="font-family:var(--font-mono); font-weight:700;">${escapeHtml(r.hora)}</td>
            <td><span class="ui-badge ${r.tipo === 'ENTRADA' ? 'ui-badge-success' : 'ui-badge-warning'}">${escapeHtml(r.tipo)}</span></td>
            <td style="font-family:var(--font-mono);">${escapeHtml(r.codigo_empleado || '-')}</td>
            <td><strong>${escapeHtml(r.nombre_empleado)}</strong></td>
            <td style="color:var(--text-secondary);">${escapeHtml(r.registrado_por || '-')}</td>
            <td class="text-right">
              <button type="button" class="btn-action-sm btn-delete-user" onclick="AsistenciaManager.deleteRegistro('${r.id}')" title="Eliminar">
                <i class="fa-solid fa-trash-can"></i>
              </button>
            </td>
          </tr>
        `).join('');
      }
    }
  },

  exportExcel() {
    const { dateFrom, dateTo, summary, detail } = this.getReportData();
    if (summary.length === 0 && detail.length === 0) {
      showToast('No hay datos de asistencia en el rango filtrado para exportar.', 'warning');
      return;
    }

    const headerTitle = `MAGARETTO - ASISTENCIA DE PERSONAL (Rango: ${dateFrom} al ${dateTo})`;
    const totalHoras = summary.reduce((acc, s) => acc + s.totalHours, 0);

    const resumenSheetData = [
      [headerTitle],
      [`Fecha de exportación: ${new Date().toLocaleString('es-AR')}`],
      [],
      ['Código', 'Empleado', 'DNI / RUT', 'Días Trabajados', 'Entradas', 'Salidas', 'Horas Trabajadas (hs)', 'Detalle (hh:mm)'],
      ...summary.map(s => [s.codigo, s.nombre, s.dni, s.dias, s.entradas, s.salidas, s.totalHours, s.formattedHours]),
      [],
      ['TOTAL', `${summary.length} empleado(s)`, '', '', '', '', Number(totalHoras.toFixed(2)), this.formatHoursHM(totalHoras)]
    ];

    const detalleSheetData = [
      [headerTitle],
      [],
      ['Fecha', 'Hora', 'Tipo', 'Código', 'Empleado', 'Registrado Por'],
      ...detail.map(r => [r.fecha, r.hora, r.tipo, r.codigo_empleado || '', r.nombre_empleado || '', r.registrado_por || ''])
    ];

    const fileName = `MAGARETTO_Asistencia_Personal_${dateFrom}_al_${dateTo}.xlsx`;

    if (typeof XLSX !== 'undefined') {
      try {
        const wb = XLSX.utils.book_new();
        const wsResumen = XLSX.utils.aoa_to_sheet(resumenSheetData);
        wsResumen['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 7 } }];
        wsResumen['!cols'] = [
          { wch: 14 }, { wch: 28 }, { wch: 16 }, { wch: 16 }, { wch: 12 }, { wch: 12 }, { wch: 22 }, { wch: 16 }
        ];
        XLSX.utils.book_append_sheet(wb, wsResumen, 'Horas por Empleado');

        const wsDetalle = XLSX.utils.aoa_to_sheet(detalleSheetData);
        wsDetalle['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 5 } }];
        wsDetalle['!cols'] = [
          { wch: 14 }, { wch: 12 }, { wch: 12 }, { wch: 14 }, { wch: 28 }, { wch: 20 }
        ];
        XLSX.utils.book_append_sheet(wb, wsDetalle, 'Detalle Marcaciones');

        try {
          XLSX.writeFile(wb, fileName);
        } catch (writeErr) {
          const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
          const blob = new Blob([wbout], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = fileName;
          document.body.appendChild(a);
          a.click();
          setTimeout(() => {
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
          }, 1500);
        }
        showToast('Excel de asistencia exportado con éxito.', 'success');
        return;
      } catch (err) {
        console.error('Error exportando Excel de asistencia:', err);
      }
    }

    const csvRows = resumenSheetData.map(row =>
      row.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';')
    );
    const blob = new Blob(['\uFEFF' + csvRows.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName.replace('.xlsx', '.csv');
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 1500);
    showToast('Planilla CSV de asistencia exportada con éxito.', 'success');
  }
};

// ==============================================================================
// ASIGNACIÓN GLOBAL EXPLÍCITA EN WINDOW
// ==============================================================================
window.FincaManager = FincaManager;
window.AsistenciaManager = AsistenciaManager;
window.DashboardManager = DashboardManager;
window.DescarteManager = DescarteManager;
window.SearchPaletteManager = SearchPaletteManager;
window.PwaInstallManager = PwaInstallManager;


// ==============================================================================
// 9G. MÓDULO: HISTORIAL DE CAJAS (SOLO ADMINISTRADORES, PAGINADO DE 12 EN 12)
// ==============================================================================
const BoxHistoryManager = {
  PAGE_SIZE: 12,
  initialized: false,
  currentPage: 1,
  totalCount: 0,
  rows: [],
  selectedIds: new Set(),
  _searchTimer: null,
  _requestSeq: 0,
  _isLoading: false,

  filters: {
    search: '',
    dateFrom: '',
    dateTo: '',
    quality: '',
    calibre: '',
    envase: '',
    turno: '',
    linea: ''
  },

  canAccess() {
    return Boolean(AppState.currentUser && isAdminLikeRole(AppState.currentUser.rol));
  },

  init() {
    if (this.initialized) return;
    this.initialized = true;

    const searchInput = document.getElementById('boxHistorySearchEmp');
    const clearSearchBtn = document.getElementById('btnBoxHistoryClearSearch');
    const dateFromEl = document.getElementById('boxHistoryDateFrom');
    const dateToEl = document.getElementById('boxHistoryDateTo');
    const qualityEl = document.getElementById('boxHistoryFilterQuality');
    const calibreEl = document.getElementById('boxHistoryFilterCalibre');
    const envaseEl = document.getElementById('boxHistoryFilterEnvase');
    const turnoEl = document.getElementById('boxHistoryFilterTurno');
    const lineaEl = document.getElementById('boxHistoryFilterLinea');
    const btnRefresh = document.getElementById('btnBoxHistoryRefresh');
    const btnReset = document.getElementById('btnBoxHistoryResetFilters');
    const selectAllEl = document.getElementById('boxHistorySelectAll');
    const btnClearSel = document.getElementById('btnBoxHistoryClearSelection');
    const btnDeleteSel = document.getElementById('btnBoxHistoryDeleteSelected');

    if (searchInput) {
      searchInput.addEventListener('input', () => {
        const val = searchInput.value.trim();
        this.filters.search = val;
        if (clearSearchBtn) clearSearchBtn.style.display = val ? 'inline-flex' : 'none';
        clearTimeout(this._searchTimer);
        this._searchTimer = setTimeout(() => {
          this.loadPage(1);
        }, 300);
      });
    }

    if (clearSearchBtn && searchInput) {
      clearSearchBtn.addEventListener('click', () => {
        searchInput.value = '';
        this.filters.search = '';
        clearSearchBtn.style.display = 'none';
        this.loadPage(1);
        searchInput.focus();
      });
    }

    const bindFilter = (el, key) => {
      if (!el) return;
      el.addEventListener('change', () => {
        this.filters[key] = el.value;
        this.loadPage(1);
      });
    };

    bindFilter(dateFromEl, 'dateFrom');
    bindFilter(dateToEl, 'dateTo');
    bindFilter(qualityEl, 'quality');
    bindFilter(calibreEl, 'calibre');
    bindFilter(envaseEl, 'envase');
    bindFilter(turnoEl, 'turno');
    bindFilter(lineaEl, 'linea');

    if (btnRefresh) {
      btnRefresh.addEventListener('click', () => this.loadPage(this.currentPage));
    }

    if (btnReset) {
      btnReset.addEventListener('click', () => this.resetFilters());
    }

    if (selectAllEl) {
      selectAllEl.addEventListener('change', () => {
        const checked = selectAllEl.checked;
        this.rows.forEach(r => {
          if (!r || !r.id) return;
          if (checked) this.selectedIds.add(String(r.id));
          else this.selectedIds.delete(String(r.id));
        });
        this.syncCheckboxesUI();
      });
    }

    if (btnClearSel) {
      btnClearSel.addEventListener('click', () => {
        this.selectedIds.clear();
        this.syncCheckboxesUI();
      });
    }

    if (btnDeleteSel) {
      btnDeleteSel.addEventListener('click', () => this.deleteSelected());
    }

    this.syncFilterOptions();
  },

  onTabActivated() {
    if (!this.canAccess()) {
      showToast('Acceso restringido: solo los administradores pueden ver el Historial de Cajas.', 'warning');
      switchTab('tab-scanner');
      return;
    }
    this.syncFilterOptions();
    this.loadPage(this.currentPage || 1);
  },

  syncFilterOptions() {
    // 1. Calidades
    const qualityEl = document.getElementById('boxHistoryFilterQuality');
    if (qualityEl) {
      const prev = qualityEl.value;
      const activeQuals = (typeof PickingCatalogConfig !== 'undefined') ? PickingCatalogConfig.getActiveQualities() : [];
      const opts = [
        '<option value="">Todas las calidades</option>',
        ...activeQuals.map(q => `<option value="${escapeHtml(q.id)}">${escapeHtml(q.name)} (${escapeHtml(q.code)})</option>`),
        '<option value="descarte">Descarte (DESC)</option>'
      ];
      qualityEl.innerHTML = opts.join('');
      qualityEl.value = prev;
    }

    // 2. Calibres
    const calibreEl = document.getElementById('boxHistoryFilterCalibre');
    if (calibreEl) {
      const prev = calibreEl.value;
      const activeCalibres = (typeof PickingCatalogConfig !== 'undefined') ? PickingCatalogConfig.getActiveCalibres() : [];
      const opts = [
        '<option value="">Todos los calibres</option>',
        ...activeCalibres.map(c => `<option value="${escapeHtml(c.code)}">${escapeHtml(c.label)}</option>`),
        '<option value="SIN_CALIBRE">Sin Calibre / Legacy</option>'
      ];
      calibreEl.innerHTML = opts.join('');
      calibreEl.value = prev;
    }

    // 3. Envases
    const envaseEl = document.getElementById('boxHistoryFilterEnvase');
    if (envaseEl) {
      const prev = envaseEl.value;
      const boxSet = new Set(['Caja 10 kgs.', 'Caja 14 kgs.', 'Caja Araña', 'Industria / Granel', 'Descarte']);
      if (typeof PickingCatalogConfig !== 'undefined') {
        PickingCatalogConfig.getActiveQualities().forEach(q => {
          if (q.defaultBox) boxSet.add(q.defaultBox);
        });
      }
      if (typeof PackingOptions !== 'undefined' && Array.isArray(PackingOptions.availableTypes)) {
        PackingOptions.availableTypes.forEach(t => {
          if (t && t.nombre) boxSet.add(t.nombre);
        });
      }
      const opts = [
        '<option value="">Todos los envases</option>',
        ...Array.from(boxSet).map(b => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`)
      ];
      envaseEl.innerHTML = opts.join('');
      envaseEl.value = prev;
    }

    // 4. Líneas / Origen
    const lineaEl = document.getElementById('boxHistoryFilterLinea');
    if (lineaEl) {
      const prev = lineaEl.value;
      const lineSet = new Set(['Línea 1', 'Línea 2', 'Línea Descarte']);
      if (APP_CONFIG && APP_CONFIG.LINEA_EMPAQUE) lineSet.add(APP_CONFIG.LINEA_EMPAQUE);
      if (typeof MultiZoneScannerManager !== 'undefined' && MultiZoneScannerManager.config && Array.isArray(MultiZoneScannerManager.config.zones)) {
        MultiZoneScannerManager.config.zones.forEach(z => {
          if (z && z.name) lineSet.add(z.name);
        });
      }
      (AppState.todayScans || []).slice(0, 100).forEach(s => {
        if (s && s.linea_empaque) lineSet.add(s.linea_empaque);
      });
      const opts = [
        '<option value="">Todas las líneas</option>',
        ...Array.from(lineSet).map(l => `<option value="${escapeHtml(l)}">${escapeHtml(l)}</option>`)
      ];
      lineaEl.innerHTML = opts.join('');
      lineaEl.value = prev;
    }
  },

  resetFilters() {
    this.filters = {
      search: '',
      dateFrom: '',
      dateTo: '',
      quality: '',
      calibre: '',
      envase: '',
      turno: '',
      linea: ''
    };
    const setVal = (id, v) => {
      const el = document.getElementById(id);
      if (el) el.value = v;
    };
    setVal('boxHistorySearchEmp', '');
    setVal('boxHistoryDateFrom', '');
    setVal('boxHistoryDateTo', '');
    setVal('boxHistoryFilterQuality', '');
    setVal('boxHistoryFilterCalibre', '');
    setVal('boxHistoryFilterEnvase', '');
    setVal('boxHistoryFilterTurno', '');
    setVal('boxHistoryFilterLinea', '');
    const clearSearchBtn = document.getElementById('btnBoxHistoryClearSearch');
    if (clearSearchBtn) clearSearchBtn.style.display = 'none';
    this.selectedIds.clear();
    this.loadPage(1);
  },

  getQualityCodesForFilter(qualityId) {
    if (!qualityId) return [];
    if (qualityId === 'descarte') return ['DESCARTE', 'DS', 'descarte', 'DESC'];
    if (typeof PickingCatalogConfig === 'undefined') return [qualityId];
    const q = PickingCatalogConfig.qualities.find(item => item.id === qualityId);
    if (!q) return [qualityId];
    const codes = new Set([q.code, ...(Array.isArray(q.legacyCodes) ? q.legacyCodes : [])]);
    return Array.from(codes).filter(Boolean);
  },

  getCalibreVariantsForFilter(calCode) {
    if (!calCode || calCode === 'SIN_CALIBRE') return [];
    const trimmed = String(calCode).trim();
    const numeric = trimmed.replace(/^0+/, '') || trimmed;
    const padded = numeric.length === 1 ? `0${numeric}` : numeric;
    return Array.from(new Set([trimmed, numeric, padded]));
  },

  async loadPage(page = 1, options = {}) {
    if (!this.canAccess()) return;
    const seq = ++this._requestSeq;
    const targetPage = Math.max(1, parseInt(page, 10) || 1);
    this.currentPage = targetPage;

    if (!options.silent) {
      this.renderLoadingState();
    }

    const from = (targetPage - 1) * this.PAGE_SIZE;
    const to = from + this.PAGE_SIZE - 1;

    try {
      if (AppState.supabaseConnected && AppState.supabaseClient) {
        let query = AppState.supabaseClient
          .from('registros_cajas')
          .select('*', { count: 'exact' });

        if (this.filters.search) {
          const safeTerm = this.filters.search.replace(/[(),]/g, ' ').trim();
          if (safeTerm) {
            query = query.or(
              `empleado_nombre_snapshot.ilike.%${safeTerm}%,codigo_empleado_extraido.ilike.%${safeTerm}%,codigo_barra_leido.ilike.%${safeTerm}%,numero_correlativo.ilike.%${safeTerm}%`
            );
          }
        }

        if (this.filters.dateFrom) {
          query = query.gte('fecha_dia', this.filters.dateFrom);
        }
        if (this.filters.dateTo) {
          query = query.lte('fecha_dia', this.filters.dateTo);
        }

        if (this.filters.quality) {
          const codes = this.getQualityCodesForFilter(this.filters.quality);
          if (codes.length > 0) query = query.in('codigo_calidad', codes);
        }

        if (this.filters.calibre) {
          // La tabla registros_cajas no posee columna física calibre; resolver desde el código en memoria
          this.loadLocalFallback(targetPage);
          return;
        }

        if (this.filters.envase) {
          const safeEnv = this.filters.envase.replace(/[(),]/g, ' ').trim();
          query = query.or(`nombre_tipo_caja.ilike.%${safeEnv}%,codigo_tipo_caja.ilike.%${safeEnv}%`);
        }

        if (this.filters.turno) {
          query = query.eq('turno', this.filters.turno);
        }

        if (this.filters.linea) {
          query = query.eq('linea_empaque', this.filters.linea);
        }

        const { data, count, error } = await query
          .order('fecha_hora', { ascending: false })
          .range(from, to);

        if (seq !== this._requestSeq) return;

        if (error) {
          console.error('Error cargando historial de cajas:', error);
          showToast(`Error consultando historial: ${error.message}`, 'error');
          this.loadLocalFallback(targetPage);
          return;
        }

        this.rows = Array.isArray(data) ? data : [];
        this.totalCount = typeof count === 'number' ? count : this.rows.length;

        if (this.rows.length === 0 && this.totalCount > 0 && targetPage > 1) {
          const lastPage = Math.max(1, Math.ceil(this.totalCount / this.PAGE_SIZE));
          return this.loadPage(lastPage, options);
        }

        this.renderTable();
        this.renderPagination();
      } else {
        this.loadLocalFallback(targetPage);
      }
    } catch (err) {
      if (seq !== this._requestSeq) return;
      console.error('Error inesperado en BoxHistoryManager.loadPage:', err);
      this.loadLocalFallback(targetPage);
    }
  },

  loadLocalFallback(targetPage) {
    const mergedMap = new Map();
    [...(AppState.todayScans || []), ...(AppState.recentScans || []), ...(AppState.historicalScansMeta || [])].forEach(r => {
      if (!r) return;
      const key = r.id || `${r.codigo_barra_leido}_${r.fecha_hora}`;
      if (!mergedMap.has(key)) mergedMap.set(key, r);
    });

    const term = this.filters.search.toLowerCase();
    const qualCodes = this.filters.quality ? new Set(this.getQualityCodesForFilter(this.filters.quality).map(c => c.toUpperCase())) : null;
    const calVariants = (this.filters.calibre && this.filters.calibre !== 'SIN_CALIBRE')
      ? new Set(this.getCalibreVariantsForFilter(this.filters.calibre).map(c => c.toUpperCase()))
      : null;

    const filtered = Array.from(mergedMap.values()).filter(r => {
      if (term) {
        const hay = `${r.empleado_nombre_snapshot || ''} ${r.codigo_empleado_extraido || ''} ${r.codigo_barra_leido || ''} ${r.numero_correlativo || ''}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      const dia = r.fecha_dia || (r.fecha_hora ? String(r.fecha_hora).split('T')[0] : '');
      if (this.filters.dateFrom && dia < this.filters.dateFrom) return false;
      if (this.filters.dateTo && dia > this.filters.dateTo) return false;
      if (qualCodes && !qualCodes.has(String(r.codigo_calidad || '').toUpperCase())) return false;
      const det = typeof PickingCatalogConfig !== 'undefined' ? PickingCatalogConfig.extractRecordDetails(r) : null;
      const recCal = String(r.calibre || det?.calibreCode || '').trim().toUpperCase();
      if (this.filters.calibre === 'SIN_CALIBRE') {
        if (recCal && recCal !== '00') return false;
      } else if (calVariants) {
        if (!calVariants.has(recCal)) return false;
      }
      if (this.filters.envase) {
        const envTxt = `${r.nombre_tipo_caja || ''} ${r.codigo_tipo_caja || ''}`.toLowerCase();
        if (!envTxt.includes(this.filters.envase.toLowerCase())) return false;
      }
      if (this.filters.turno && r.turno !== this.filters.turno) return false;
      if (this.filters.linea && r.linea_empaque !== this.filters.linea) return false;
      return true;
    }).sort((a, b) => new Date(b.fecha_hora || 0) - new Date(a.fecha_hora || 0));

    this.totalCount = filtered.length;
    const maxPage = Math.max(1, Math.ceil(this.totalCount / this.PAGE_SIZE));
    this.currentPage = Math.min(targetPage, maxPage);
    const from = (this.currentPage - 1) * this.PAGE_SIZE;
    this.rows = filtered.slice(from, from + this.PAGE_SIZE);

    this.renderTable();
    this.renderPagination();
  },

  renderLoadingState() {
    const tbody = document.getElementById('boxHistoryTableBody');
    if (!tbody) return;
    tbody.innerHTML = `
      <tr>
        <td colspan="9" class="box-history-empty-cell">
          <i class="fa-solid fa-spinner fa-spin" style="margin-right:8px;"></i> Cargando cajas...
        </td>
      </tr>
    `;
  },

  renderTable() {
    const tbody = document.getElementById('boxHistoryTableBody');
    const totalEl = document.getElementById('boxHistoryTotalCountText');
    if (totalEl) {
      totalEl.textContent = `${this.totalCount.toLocaleString('es-AR')} ${this.totalCount === 1 ? 'caja' : 'cajas'}`;
    }
    if (!tbody) return;

    if (this.rows.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="9" class="box-history-empty-cell">
            <i class="fa-solid fa-box-open" style="font-size:1.4rem; display:block; margin-bottom:8px;"></i>
            No se encontraron cajas con los filtros seleccionados.
          </td>
        </tr>
      `;
      this.syncCheckboxesUI();
      return;
    }

    tbody.innerHTML = this.rows.map(r => {
      const idStr = String(r.id || '');
      const det = (typeof PickingCatalogConfig !== 'undefined')
        ? PickingCatalogConfig.extractRecordDetails(r)
        : { qualityName: r.nombre_calidad || 'Primera', qualityCode: r.codigo_calidad || '-', qualityId: 'cat1', calibreLabel: r.calibre || '-', boxName: r.nombre_tipo_caja || 'Caja', correlativo: r.numero_correlativo || '' };

      const dt = new Date(r.fecha_hora || Date.now());
      const timeStr = dt.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const dateStr = dt.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });
      const tagClass = det.qualityId === 'descarte' ? 'descarte' : (det.qualityId === 'cat2' ? 'segunda' : (det.qualityId === 'arana' ? 'arana' : 'primera'));
      const calibreStr = det.calibreLabel || (det.calibreCode ? `Calibre ${det.calibreCode}` : 'Sin calibre');
      const checkedAttr = this.selectedIds.has(idStr) ? 'checked' : '';
      const safeIdAttr = escapeHtml(idStr);

      return `
        <tr data-row-id="${safeIdAttr}">
          <td class="text-center">
            <input type="checkbox" class="box-history-row-check" value="${safeIdAttr}" ${checkedAttr} aria-label="Seleccionar caja ${escapeHtml(r.codigo_barra_leido || '')}">
          </td>
          <td>
            <div class="box-history-mono">${escapeHtml(timeStr)}</div>
            <div class="box-history-subtext">${escapeHtml(dateStr)}</div>
          </td>
          <td>
            <div class="box-history-mono">${escapeHtml(r.codigo_barra_leido || '-')}</div>
            <div class="box-history-subtext">${det.correlativo ? `Correlativo #${escapeHtml(det.correlativo)}` : 'Sin correlativo'}</div>
          </td>
          <td>
            <div class="box-history-emp-cell">
              <span class="box-history-emp-name">${escapeHtml(r.empleado_nombre_snapshot || 'Sin nombre')}</span>
              <span class="box-history-subtext">Cód. ${escapeHtml(r.codigo_empleado_extraido || det.empCode || '-')}</span>
            </div>
          </td>
          <td>
            <span class="dash-matrix-tag ${tagClass}">${escapeHtml(det.qualityName)} (${escapeHtml(det.qualityCode)})</span>
          </td>
          <td>${escapeHtml(calibreStr)}</td>
          <td>${escapeHtml(det.boxName || r.nombre_tipo_caja || 'Caja')}</td>
          <td>
            <div>${escapeHtml(r.turno || 'Mañana')}</div>
            <div class="box-history-subtext">${escapeHtml(r.linea_empaque || 'Línea 1')} · ${escapeHtml(r.origen_dispositivo || 'Pistola')}</div>
          </td>
          <td class="text-right">
            <button type="button" class="box-history-btn-del" data-delete-id="${safeIdAttr}" title="Eliminar caja de la base de datos">
              <i class="fa-solid fa-trash-can"></i> Borrar
            </button>
          </td>
        </tr>
      `;
    }).join('');

    tbody.querySelectorAll('.box-history-row-check').forEach(cb => {
      cb.addEventListener('change', () => {
        if (cb.checked) this.selectedIds.add(cb.value);
        else this.selectedIds.delete(cb.value);
        this.syncCheckboxesUI();
      });
    });

    tbody.querySelectorAll('.box-history-btn-del').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-delete-id');
        if (id) this.deleteBoxById(id);
      });
    });

    this.syncCheckboxesUI();
  },

  syncCheckboxesUI() {
    const selectAllEl = document.getElementById('boxHistorySelectAll');
    const bulkBar = document.getElementById('boxHistoryBulkBar');
    const selectedText = document.getElementById('boxHistorySelectedCountText');

    const visibleIds = this.rows.map(r => String(r && r.id || '')).filter(Boolean);
    const allVisibleSelected = visibleIds.length > 0 && visibleIds.every(id => this.selectedIds.has(id));
    if (selectAllEl) {
      selectAllEl.checked = allVisibleSelected;
      selectAllEl.indeterminate = !allVisibleSelected && visibleIds.some(id => this.selectedIds.has(id));
    }

    const selCount = this.selectedIds.size;
    if (bulkBar) {
      bulkBar.style.display = selCount > 0 ? 'flex' : 'none';
    }
    if (selectedText) {
      selectedText.textContent = `${selCount} ${selCount === 1 ? 'caja seleccionada' : 'cajas seleccionadas'}`;
    }
  },

  renderPagination() {
    const infoEl = document.getElementById('boxHistoryPageInfo');
    const controlsEl = document.getElementById('boxHistoryPageControls');
    const totalPages = Math.max(1, Math.ceil(this.totalCount / this.PAGE_SIZE));

    if (infoEl) {
      if (this.totalCount === 0) {
        infoEl.textContent = 'Mostrando 0 de 0 cajas';
      } else {
        const start = (this.currentPage - 1) * this.PAGE_SIZE + 1;
        const end = Math.min(this.totalCount, start + this.rows.length - 1);
        infoEl.textContent = `Mostrando ${start}–${end} de ${this.totalCount.toLocaleString('es-AR')} cajas (pág. ${this.currentPage} de ${totalPages})`;
      }
    }

    if (!controlsEl) return;
    if (totalPages <= 1) {
      controlsEl.innerHTML = '';
      return;
    }

    const pages = [];
    const addPage = (p) => {
      if (!pages.includes(p)) pages.push(p);
    };

    addPage(1);
    for (let p = Math.max(2, this.currentPage - 1); p <= Math.min(totalPages - 1, this.currentPage + 1); p++) {
      addPage(p);
    }
    addPage(totalPages);

    const buttonsHtml = [];
    buttonsHtml.push(
      `<button type="button" class="box-history-page-btn" data-page="${this.currentPage - 1}" ${this.currentPage <= 1 ? 'disabled' : ''} aria-label="Página anterior"><i class="fa-solid fa-chevron-left"></i></button>`
    );

    let prevP = 0;
    pages.forEach(p => {
      if (prevP && p - prevP > 1) {
        buttonsHtml.push('<span class="box-history-page-ellipsis">…</span>');
      }
      buttonsHtml.push(
        `<button type="button" class="box-history-page-btn${p === this.currentPage ? ' active' : ''}" data-page="${p}">${p}</button>`
      );
      prevP = p;
    });

    buttonsHtml.push(
      `<button type="button" class="box-history-page-btn" data-page="${this.currentPage + 1}" ${this.currentPage >= totalPages ? 'disabled' : ''} aria-label="Página siguiente"><i class="fa-solid fa-chevron-right"></i></button>`
    );

    controlsEl.innerHTML = buttonsHtml.join('');
    controlsEl.querySelectorAll('.box-history-page-btn[data-page]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        const p = parseInt(btn.getAttribute('data-page'), 10);
        if (p && p !== this.currentPage) {
          this.loadPage(p);
        }
      });
    });
  },

  cleanupLocalRecords(idsToDelete, deletedRows = []) {
    const idSet = new Set(idsToDelete.map(String));
    if (typeof DB !== 'undefined' && typeof DB._removeHistoricalRecords === 'function') {
      DB._removeHistoricalRecords(s => idSet.has(String(s.id)));
    } else {
      AppState.historicalScansMeta = (AppState.historicalScansMeta || []).filter(s => !idSet.has(String(s.id)));
    }
    AppState.todayScans = (AppState.todayScans || []).filter(s => !idSet.has(String(s.id)));
    AppState.recentScans = (AppState.recentScans || []).filter(s => !idSet.has(String(s.id)));

    if (typeof PickingCatalogConfig !== 'undefined') {
      deletedRows.forEach(row => {
        if (!row) return;
        const det = PickingCatalogConfig.extractRecordDetails(row);
        PickingCatalogConfig.clearCorrelativoGuard(det.empCode, det.correlativo);
      });
      PickingCatalogConfig.rebuildCorrelativoIndex('both');
    }

    if (DB && DB.db) {
      try {
        const tx = DB.db.transaction(['scans_queue'], 'readwrite');
        const store = tx.objectStore('scans_queue');
        const req = store.getAll();
        req.onsuccess = () => {
          (req.result || []).forEach(item => {
            if (item && idSet.has(String(item.id)) && item.local_id) {
              store.delete(item.local_id);
            }
          });
        };
      } catch (_) {}
    }

    idsToDelete.forEach(id => this.selectedIds.delete(String(id)));
    updateAllDashboardStats();
    renderLiveScansList();
  },

  async deleteBoxById(scanId) {
    if (!this.canAccess()) {
      showToast('Solo los administradores pueden eliminar cajas.', 'error');
      return;
    }

    const row = this.rows.find(r => String(r.id) === String(scanId));
    const desc = row
      ? `${row.empleado_nombre_snapshot || 'Empacador'} · ${row.codigo_barra_leido || ''}`
      : 'esta caja';

    if (!confirm(`¿Eliminar definitivamente ${desc} de la base de datos?`)) return;

    await this.executeDelete([scanId], row ? [row] : []);
  },

  async deleteSelected() {
    if (!this.canAccess()) {
      showToast('Solo los administradores pueden eliminar cajas.', 'error');
      return;
    }

    const ids = Array.from(this.selectedIds);
    if (ids.length === 0) return;

    if (!confirm(`¿Eliminar definitivamente las ${ids.length} cajas seleccionadas de la base de datos? Esta acción no se puede deshacer.`)) {
      return;
    }

    const matchedRows = this.rows.filter(r => this.selectedIds.has(String(r.id)));
    await this.executeDelete(ids, matchedRows);
  },

  async executeDelete(ids, matchedRows = []) {
    const remoteIds = ids.filter(id => !String(id).startsWith('scan_') && !String(id).startsWith('waste_'));

    try {
      if (AppState.supabaseConnected && AppState.supabaseClient && remoteIds.length > 0) {
        const { error } = await AppState.supabaseClient
          .from('registros_cajas')
          .delete()
          .in('id', remoteIds);

        if (error) {
          console.error('Error eliminando cajas en Supabase:', error);
          showToast(`Error al eliminar en Supabase: ${error.message}`, 'error');
          return;
        }
      }

      this.cleanupLocalRecords(ids, matchedRows);
      showToast(
        ids.length === 1
          ? '🗑️ Caja eliminada definitivamente.'
          : `🗑️ ${ids.length} cajas eliminadas definitivamente.`,
        'success'
      );

      await this.loadPage(this.currentPage);
    } catch (err) {
      console.error('Error en BoxHistoryManager.executeDelete:', err);
      showToast(`Error eliminando cajas: ${err.message || err}`, 'error');
    }
  }
};

window.BoxHistoryManager = BoxHistoryManager;

// ==============================================================================
// 9D. GESTOR DE LECTURAS OBSERVADAS (SUPERVISIÓN DIRECTA EN SUPABASE, SIN OFFLINE)
// ==============================================================================
const ObservedScansManager = {
  items: [],
  filterStatus: 'pendiente',
  searchText: '',
  _inFlightCodes: new Set(),
  _isLoading: false,
  _isReprocessingAll: false,
  initialized: false,

  MOTIVO_LABELS: {
    empleado_no_registrado: 'Empleado no registrado',
    empleado_inactivo: 'Empleado inactivo',
    calidad_invalida: 'Calidad inválida',
    calibre_invalido: 'Calibre inválido',
    formato_invalido: 'Formato inválido',
    prefijo_desconocido: 'Prefijo desconocido',
    error_registro: 'Error de registro'
  },

  init() {
    if (this.initialized) return;
    this.initialized = true;

    const statusSel = document.getElementById('observedFilterStatus');
    const searchInput = document.getElementById('observedSearchInput');
    const btnRefresh = document.getElementById('btnObservedRefresh');
    const btnReprocessAll = document.getElementById('btnObservedReprocessAll');
    const tbody = document.getElementById('observedTableBody');

    if (statusSel) {
      statusSel.value = this.filterStatus;
      statusSel.addEventListener('change', () => {
        this.filterStatus = statusSel.value;
        this.renderTable();
      });
    }
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        this.searchText = searchInput.value.trim();
        this.renderTable();
      });
    }
    if (btnRefresh) {
      btnRefresh.addEventListener('click', () => this.loadFromSupabase());
    }
    if (btnReprocessAll) {
      btnReprocessAll.addEventListener('click', () => this.reprocessAllPending());
    }
    if (tbody && !tbody.dataset.obsDelegated) {
      tbody.dataset.obsDelegated = '1';
      tbody.addEventListener('click', (ev) => {
        const addBtn = ev.target.closest('.btn-obs-add-emp');
        if (addBtn) {
          this.openCreateEmployeeForCode(addBtn.dataset.empCode || '');
          return;
        }
        const repBtn = ev.target.closest('.btn-obs-reprocess');
        if (repBtn) {
          this.reprocessSingleWithFeedback(repBtn.dataset.obsId);
          return;
        }
        const discBtn = ev.target.closest('.btn-obs-discard');
        if (discBtn) {
          this.discardById(discBtn.dataset.obsId);
        }
      });
    }
  },

  onTabActivated() {
    this.loadFromSupabase();
    this.renderTable();
  },

  canManage() {
    const rol = AppState.currentUser && AppState.currentUser.rol;
    return rol === 'Administrador' || rol === 'Admin Escáneres';
  },

  async captureRejectedScan(details = {}) {
    const cleanCode = String(details.codigo_barra_leido || '').trim().replace(/[^0-9a-zA-Z]/g, '').toUpperCase();
    if (!cleanCode) return { inserted: false, reason: 'empty_code' };

    if (!AppState.supabaseConnected || !AppState.supabaseClient) {
      showToast('Sin conexión a Supabase: no se pudo guardar la lectura observada en la nube.', 'warning');
      return { inserted: false, reason: 'offline' };
    }

    if (this._inFlightCodes.has(cleanCode)) {
      return { inserted: false, reason: 'in_flight' };
    }
    this._inFlightCodes.add(cleanCode);

    const parsed = details.parsed || {};
    const nowDate = details.fecha_hora ? new Date(details.fecha_hora) : new Date();
    const fechaDia = details.fecha_dia || getLocalDateString(nowDate);
    let turno = details.turno;
    if (!turno) {
      const h = nowDate.getHours();
      turno = (h >= 6 && h < 14) ? 'Mañana' : (h >= 14 && h < 22 ? 'Tarde' : 'Noche');
    }

    try {
      const { data, error } = await AppState.supabaseClient.rpc('registrar_escaneo_observado', {
        p_codigo_barra_leido: cleanCode,
        p_codigo_raw: details.codigo_raw || cleanCode,
        p_motivo_rechazo: details.motivo_rechazo || 'error_validacion',
        p_detalle_motivo: details.detalle_motivo || '',
        p_codigo_empleado_extraido: parsed.empCode || details.codigo_empleado_extraido || null,
        p_codigo_calidad: parsed.barcodeQualityCode || parsed.qualityCode || details.codigo_calidad || null,
        p_calibre: parsed.calibreCode || details.calibre || null,
        p_numero_correlativo: parsed.correlativo || details.numero_correlativo || null,
        p_linea_empaque: details.linea_empaque || APP_CONFIG.LINEA_EMPAQUE || 'Zona 1',
        p_origen_dispositivo: details.origen_dispositivo || 'Pistola USB',
        p_fecha_hora: nowDate.toISOString(),
        p_fecha_dia: fechaDia,
        p_turno: turno
      });

      if (error) {
        console.warn('Error guardando lectura observada en Supabase:', error);
        return { inserted: false, error };
      }

      const res = Array.isArray(data) ? data[0] : data;
      if (res && res.inserted && res.record) {
        const exists = this.items.some(x => x && x.id === res.record.id);
        if (!exists) {
          this.items.unshift(res.record);
        }
        this.updatePendingBadge();
        if (AppState.activeTab === 'tab-observed') {
          this.renderTable();
        }
      }
      return res || { inserted: false };
    } catch (err) {
      console.warn('Excepción guardando lectura observada en Supabase:', err);
      return { inserted: false, error: err };
    } finally {
      this._inFlightCodes.delete(cleanCode);
    }
  },

  async loadFromSupabase(options = {}) {
    if (!AppState.supabaseConnected || !AppState.supabaseClient || this._isLoading) return;
    this._isLoading = true;
    try {
      const { data, error } = await AppState.supabaseClient
        .from('escaneos_observados')
        .select('*')
        .order('fecha_hora', { ascending: false })
        .limit(500);

      if (error) {
        if (!options.silent) console.warn('Error cargando escaneos_observados:', error);
        return;
      }

      this.items = Array.isArray(data) ? data : [];
      this.updatePendingBadge();
      if (AppState.activeTab === 'tab-observed') {
        this.renderTable();
      }
    } finally {
      this._isLoading = false;
    }
  },

  updatePendingBadge() {
    const pendingCount = (this.items || []).filter(r => r && r.estado === 'pendiente').length;
    const badge = document.getElementById('navObservedCountBadge');
    if (badge) {
      badge.textContent = String(pendingCount);
      badge.style.display = pendingCount > 0 ? 'inline-flex' : 'none';
    }
  },

  openCreateEmployeeForCode(rawEmpCode) {
    if (!this.canManage()) {
      showToast('Solo los administradores pueden dar de alta empacadores.', 'error');
      return;
    }
    if (typeof openEditEmployeeModal === 'function') {
      openEditEmployeeModal(null);
      const codeInput = document.getElementById('empFormCode');
      if (codeInput && rawEmpCode) {
        codeInput.value = normalizeEmployeeCode(rawEmpCode);
      }
      const nameInput = document.getElementById('empFormFirstName');
      if (nameInput) setTimeout(() => nameInput.focus(), 50);
    }
  },

  async reprocessSingle(obsId) {
    if (!AppState.supabaseConnected || !AppState.supabaseClient) {
      return { ok: false, reason: 'Sin conexión a Supabase' };
    }
    const item = (this.items || []).find(r => String(r.id) === String(obsId));
    if (!item || item.estado !== 'pendiente') {
      return { ok: false, reason: 'La lectura ya no está pendiente' };
    }

    const cleanCode = String(item.codigo_barra_leido || '').trim().replace(/[^0-9a-zA-Z]/g, '').toUpperCase();
    const parsed = parseVeteBarcode(cleanCode);
    if (!parsed.isValid) {
      const reason = parsed.invalidQuality
        ? `Calidad "${parsed.barcodeQualityCode}" sigue sin figurar en el catálogo`
        : parsed.invalidCalibre
          ? `Calibre "${parsed.calibreCode}" sigue sin habilitarse`
          : `Formato inválido (${cleanCode.length} dígitos)`;
      return { ok: false, reason };
    }

    const normTarget = normalizeEmployeeCode(parsed.empCode);
    const matchedEmployee = (AppState.employees || []).find(emp =>
      normalizeEmployeeCode(emp.codigo_empleado) === normTarget
    );
    if (!matchedEmployee) {
      return { ok: false, reason: `Empacador "${normTarget}" todavía no está registrado` };
    }
    if (matchedEmployee.activo === false) {
      return { ok: false, reason: `Empacador "${matchedEmployee.nombre_completo}" está INACTIVO` };
    }

    const appliedRate = (matchedEmployee.tarifa_personalizada && matchedEmployee.tarifa_personalizada > 0)
      ? parseFloat(matchedEmployee.tarifa_personalizada)
      : APP_CONFIG.TARIFA_BASE;

    const fechaHora = item.fecha_hora || new Date().toISOString();
    const fechaDia = item.fecha_dia || getLocalDateString(new Date(fechaHora));

    const { data, error } = await AppState.supabaseClient.rpc('registrar_caja_atomica', {
      p_empleado_id: matchedEmployee.id || null,
      p_codigo_barra_leido: cleanCode,
      p_codigo_empleado_extraido: parsed.empCode,
      p_codigo_calidad: parsed.qualityCode,
      p_nombre_calidad: parsed.calidadNombre,
      p_codigo_tipo_caja: parsed.boxTypeCode,
      p_nombre_tipo_caja: parsed.tipoCajaNombre,
      p_numero_correlativo: parsed.correlativo || null,
      p_empleado_nombre_snapshot: matchedEmployee.nombre_completo,
      p_tarifa_aplicada: appliedRate,
      p_fecha_hora: fechaHora,
      p_fecha_dia: fechaDia,
      p_turno: item.turno || 'Mañana',
      p_linea_empaque: item.linea_empaque || 'Zona 1',
      p_origen_dispositivo: item.origen_dispositivo || 'Reprocesado Observadas'
    });

    if (error) {
      return { ok: false, reason: error.message || 'Error en Supabase' };
    }

    const rpcRes = Array.isArray(data) ? data[0] : data;
    const actor = (AppState.currentUser && AppState.currentUser.username) || 'admin';
    const nowIso = new Date().toISOString();

    if (rpcRes && rpcRes.inserted) {
      await AppState.supabaseClient
        .from('escaneos_observados')
        .update({
          estado: 'reprocesada',
          registro_caja_id: rpcRes.record?.id || null,
          resuelto_at: nowIso,
          resuelto_por: actor
        })
        .eq('id', item.id);
      return { ok: true, status: 'reprocesada', record: rpcRes.record };
    }

    if (rpcRes && rpcRes.reason === 'duplicate_conflict') {
      await AppState.supabaseClient
        .from('escaneos_observados')
        .update({
          estado: 'descartada',
          detalle_motivo: `${item.detalle_motivo ? item.detalle_motivo + ' · ' : ''}Ya existía registrada en Historial de Cajas`,
          resuelto_at: nowIso,
          resuelto_por: actor
        })
        .eq('id', item.id);
      return { ok: true, status: 'duplicate_existing' };
    }

    return { ok: false, reason: 'No se pudo insertar en registros_cajas' };
  },

  async reprocessSingleWithFeedback(obsId) {
    if (!this.canManage()) {
      showToast('Solo los administradores pueden reprocesar lecturas.', 'error');
      return;
    }
    const res = await this.reprocessSingle(obsId);
    if (!res.ok) {
      showToast(`⚠️ No se pudo reprocesar: ${res.reason}`, 'warning');
      return;
    }
    if (res.status === 'duplicate_existing') {
      showToast('ℹ️ Esa caja ya estaba registrada en producción; marcada como resuelta.', 'info');
    } else {
      showToast('✅ Lectura reprocesada e incorporada al historial de cajas.', 'success');
    }
    await DB.loadTodayScans(true);
    await this.loadFromSupabase();
  },

  async reprocessAllPending() {
    if (!this.canManage()) {
      showToast('Solo los administradores pueden reprocesar lecturas.', 'error');
      return;
    }
    if (this._isReprocessingAll) return;
    const pending = (this.items || []).filter(r => r && r.estado === 'pendiente');
    if (pending.length === 0) {
      showToast('No hay lecturas pendientes para reprocesar.', 'info');
      return;
    }

    this._isReprocessingAll = true;
    let okCount = 0;
    let dupCount = 0;
    let failCount = 0;
    let lastFailReason = '';

    try {
      for (const item of pending) {
        const res = await this.reprocessSingle(item.id);
        if (res.ok && res.status === 'reprocesada') okCount++;
        else if (res.ok && res.status === 'duplicate_existing') dupCount++;
        else {
          failCount++;
          if (res.reason) lastFailReason = res.reason;
        }
      }

      await DB.loadTodayScans(true);
      await this.loadFromSupabase();

      const parts = [];
      if (okCount > 0) parts.push(`✅ ${okCount} reprocesada(s)`);
      if (dupCount > 0) parts.push(`${dupCount} ya registrada(s)`);
      if (failCount > 0) parts.push(`⚠️ ${failCount} siguen pendientes (${lastFailReason})`);
      showToast(parts.join(' · ') || 'Sin cambios', okCount > 0 ? 'success' : 'warning');
    } finally {
      this._isReprocessingAll = false;
    }
  },

  async discardById(obsId) {
    if (!this.canManage()) {
      showToast('Solo los administradores pueden descartar lecturas.', 'error');
      return;
    }
    if (!AppState.supabaseConnected || !AppState.supabaseClient) {
      showToast('Sin conexión a Supabase.', 'error');
      return;
    }
    const actor = (AppState.currentUser && AppState.currentUser.username) || 'admin';
    const { error } = await AppState.supabaseClient
      .from('escaneos_observados')
      .update({
        estado: 'descartada',
        resuelto_at: new Date().toISOString(),
        resuelto_por: actor
      })
      .eq('id', obsId);

    if (error) {
      showToast(`Error descartando lectura: ${error.message}`, 'error');
      return;
    }
    showToast('Lectura observada marcada como descartada.', 'info');
    await this.loadFromSupabase();
  },

  renderTable() {
    const tbody = document.getElementById('observedTableBody');
    const countEl = document.getElementById('observedTotalCountText');
    const term = String(this.searchText || '').trim().toLowerCase();

    const filtered = (this.items || []).filter(r => {
      if (!r) return false;
      if (this.filterStatus && r.estado !== this.filterStatus) return false;
      if (term) {
        const hay = `${r.codigo_barra_leido || ''} ${r.codigo_raw || ''} ${r.codigo_empleado_extraido || ''} ${r.motivo_rechazo || ''} ${r.detalle_motivo || ''} ${r.origen_dispositivo || ''} ${r.linea_empaque || ''}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      return true;
    });

    if (countEl) {
      countEl.textContent = `${filtered.length} ${filtered.length === 1 ? 'lectura' : 'lecturas'}`;
    }
    if (!tbody) return;

    if (filtered.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" class="box-history-empty-cell">
            <i class="fa-solid fa-circle-check" style="font-size:1.35rem; color:var(--status-success); display:block; margin-bottom:8px;"></i>
            No hay lecturas observadas para el filtro seleccionado.
          </td>
        </tr>
      `;
      return;
    }

    const canEdit = this.canManage();
    tbody.innerHTML = filtered.map(r => {
      const dt = r.fecha_hora ? new Date(r.fecha_hora) : null;
      const dateStr = dt ? dt.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: '2-digit' }) : (r.fecha_dia || '-');
      const timeStr = dt ? dt.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
      const reasonTitle = this.MOTIVO_LABELS[r.motivo_rechazo] || r.motivo_rechazo || 'Rechazada';
      const estadoBadge = r.estado === 'pendiente'
        ? '<span class="ui-badge ui-badge-warning">Pendiente</span>'
        : r.estado === 'reprocesada'
          ? '<span class="ui-badge ui-badge-success">Reprocesada</span>'
          : '<span class="ui-badge ui-badge-neutral">Descartada</span>';

      let actionsHtml = '<span style="color:var(--text-muted); font-size:0.78rem;">—</span>';
      if (canEdit && r.estado === 'pendiente') {
        const addEmpBtn = (r.motivo_rechazo === 'empleado_no_registrado' && r.codigo_empleado_extraido)
          ? `<button type="button" class="btn-secondary btn-sm btn-obs-add-emp" data-emp-code="${escapeHtml(r.codigo_empleado_extraido)}" title="Dar de alta al empacador ${escapeHtml(r.codigo_empleado_extraido)}"><i class="fa-solid fa-user-plus"></i> Alta ${escapeHtml(r.codigo_empleado_extraido)}</button>`
          : '';
        actionsHtml = `
          <div style="display:inline-flex; gap:6px; flex-wrap:wrap; justify-content:flex-end;">
            ${addEmpBtn}
            <button type="button" class="btn-primary btn-sm btn-obs-reprocess" data-obs-id="${escapeHtml(r.id)}" title="Reprocesar y enviar al historial de cajas"><i class="fa-solid fa-arrows-rotate"></i> Reprocesar</button>
            <button type="button" class="btn-action-sm btn-delete-user btn-obs-discard" data-obs-id="${escapeHtml(r.id)}" title="Descartar lectura"><i class="fa-solid fa-xmark"></i></button>
          </div>
        `;
      }

      return `
        <tr>
          <td>
            <div style="font-weight:700;">${escapeHtml(dateStr)}</div>
            <div style="font-size:0.78rem; color:var(--text-muted); font-family:var(--font-mono);">${escapeHtml(timeStr)}</div>
          </td>
          <td>
            <div style="font-family:var(--font-mono); font-weight:800; color:var(--accent-primary);">${escapeHtml(r.codigo_barra_leido || '-')}</div>
            <div style="font-size:0.76rem; color:var(--text-muted);">
              ${r.codigo_empleado_extraido ? `Emp: ${escapeHtml(r.codigo_empleado_extraido)}` : ''}
              ${r.numero_correlativo ? ` · #${escapeHtml(r.numero_correlativo)}` : ''}
            </div>
          </td>
          <td>
            <div style="font-weight:700; color:#fbbf24;">${escapeHtml(reasonTitle)}</div>
            <div style="font-size:0.76rem; color:var(--text-muted);">${escapeHtml(r.detalle_motivo || '')}</div>
          </td>
          <td>
            <div style="font-weight:600;">${escapeHtml(r.linea_empaque || '-')} · ${escapeHtml(r.turno || '-')}</div>
            <div style="font-size:0.76rem; color:var(--text-muted);">${escapeHtml(r.origen_dispositivo || '-')}</div>
          </td>
          <td>${estadoBadge}</td>
          <td class="text-right">${actionsHtml}</td>
        </tr>
      `;
    }).join('');
  }
};

window.ObservedScansManager = ObservedScansManager;

// ==============================================================================
// 9D. MÓDULO PRODUCTORES (REGISTRO, PREVISUALIZACIÓN DE EMPAQUETADOS Y TV)
// ==============================================================================
const ProducerModule = {
  CLOUD_DOC_ID: 'productor_jornada',
  STORAGE_KEY: 'magaretto_active_producer_v1',
  activeProducer: null,
  previewProducer: null,
  previewTab: 'resumen',
  previewRecords: [],
  _initialized: false,

  init() {
    this.loadLocalActiveProducer();
    if (!this._initialized) {
      this._initialized = true;
      this.bindEvents();
    }
    this.renderAll();
  },

  bindEvents() {
    document.getElementById('producerModuleSearch')?.addEventListener('input', () => this.renderTable());
    const btnActiveFilter = document.getElementById('btnFilterActiveProductoresModule');
    if (btnActiveFilter) {
      btnActiveFilter.addEventListener('click', () => {
        const next = btnActiveFilter.dataset.activeOnly !== 'true';
        btnActiveFilter.dataset.activeOnly = next ? 'true' : 'false';
        btnActiveFilter.classList.toggle('active', next);
        this.renderTable();
      });
    }
    document.getElementById('btnNewProducerModule')?.addEventListener('click', () => {
      if (typeof FincaManager !== 'undefined') FincaManager.openProductorModal(null);
    });
    document.getElementById('btnScannerNewProducer')?.addEventListener('click', () => {
      if (typeof FincaManager !== 'undefined') FincaManager.openProductorModal(null);
    });
    document.getElementById('scannerActiveProducerSelect')?.addEventListener('change', (e) => {
      this.setActiveProducerById(e.target.value, { syncCloud: true });
    });
    document.getElementById('btnScannerPreviewProducer')?.addEventListener('click', () => {
      if (this.activeProducer && this.activeProducer.id) {
        this.openPreviewModal(this.activeProducer.id);
      }
    });
    document.getElementById('prodPrevSearchInput')?.addEventListener('input', () => this.renderPreviewTable());
  },

  loadLocalActiveProducer() {
    try {
      const raw = localStorage.getItem(this.STORAGE_KEY);
      this.activeProducer = raw ? JSON.parse(raw) : null;
    } catch (_) {
      this.activeProducer = null;
    }
  },

  saveLocalActiveProducer(prod) {
    try {
      if (prod && prod.id) {
        localStorage.setItem(this.STORAGE_KEY, JSON.stringify(prod));
      } else {
        localStorage.removeItem(this.STORAGE_KEY);
      }
    } catch (_) {}
  },

  getProducersList() {
    return Array.isArray(AppState?.finca?.productores) ? AppState.finca.productores : [];
  },

  getProducerNameParts(prod) {
    if (!prod || typeof prod !== 'object') return { nombre: '', apellido: '' };
    const first = String(prod.nombre_pila || '').trim();
    const last = String(prod.apellido || '').trim();
    if (first || last) return { nombre: first, apellido: last };
    const full = String(prod.nombre || '').trim();
    const tokens = full.split(/\s+/).filter(Boolean);
    if (tokens.length <= 1) return { nombre: full, apellido: '' };
    const rs = String(prod.razon_social || '').trim().toLowerCase();
    if (rs && tokens[0].toLowerCase() === rs && tokens[tokens.length - 1].toLowerCase() !== rs) {
      return { nombre: tokens.slice(1).join(' '), apellido: tokens[0] };
    }
    return { nombre: tokens.slice(0, -1).join(' '), apellido: tokens[tokens.length - 1] };
  },

  getActiveProducer() {
    return this.activeProducer && (this.activeProducer.id || this.activeProducer.nombre) ? this.activeProducer : null;
  },

  async setActiveProducerById(prodId, options = {}) {
    const cleanId = String(prodId || '').trim();
    if (!cleanId) {
      this.activeProducer = null;
      this.saveLocalActiveProducer(null);
      this.syncScannerBarUI();
      if (typeof LabelStudio !== 'undefined' && LabelStudio.initialized) {
        LabelStudio.refreshVariantSelectors();
        LabelStudio.generateBatch();
      }
      if (options.syncCloud !== false) await this.saveActiveToSupabase();
      if (!options.silentToast) showToast('Sin productor seleccionado para el empaque actual.', 'info');
      return;
    }

    const found = this.getProducersList().find(p => String(p.id) === cleanId);
    if (!found) return;
    const parts = this.getProducerNameParts(found);

    this.activeProducer = {
      id: found.id,
      nombre: found.nombre || '',
      nombre_pila: parts.nombre || '',
      apellido: parts.apellido || '',
      razon_social: found.razon_social || '',
      telefono: found.telefono || '',
      updatedAt: new Date().toISOString()
    };
    this.saveLocalActiveProducer(this.activeProducer);
    this.syncScannerBarUI();
    if (typeof LabelStudio !== 'undefined' && LabelStudio.initialized) {
      LabelStudio.refreshVariantSelectors();
      LabelStudio.generateBatch();
    }
    if (options.syncCloud !== false) await this.saveActiveToSupabase();
    if (!options.silentToast) {
      const lbl = found.razon_social || found.nombre;
      showToast(`🌱 Productor en proceso: ${lbl}`, 'success');
    }
  },

  async saveActiveToSupabase() {
    if (!AppState.supabaseClient || !AppState.supabaseConnected) return;
    const payload = this.activeProducer
      ? {
          id: this.activeProducer.id || null,
          nombre: this.activeProducer.nombre || '',
          nombre_pila: this.activeProducer.nombre_pila || '',
          apellido: this.activeProducer.apellido || '',
          razon_social: this.activeProducer.razon_social || '',
          telefono: this.activeProducer.telefono || '',
          updatedAt: new Date().toISOString()
        }
      : { id: null, nombre: '', nombre_pila: '', apellido: '', razon_social: '', telefono: '', updatedAt: new Date().toISOString() };

    try {
      await AppState.supabaseClient
        .from('configuracion')
        .upsert({
          id: this.CLOUD_DOC_ID,
          nombre_empresa: JSON.stringify(payload),
          updated_at: new Date().toISOString()
        });
    } catch (e) {
      console.warn('Error guardando productor activo en Supabase:', e);
    }
  },

  async loadActiveFromSupabase() {
    if (!AppState.supabaseClient || !AppState.supabaseConnected) return;
    try {
      const { data, error } = await AppState.supabaseClient
        .from('configuracion')
        .select('id, nombre_empresa')
        .eq('id', this.CLOUD_DOC_ID)
        .maybeSingle();
      if (!error && data && data.nombre_empresa) {
        this.handleRemoteActiveUpdate(data.nombre_empresa, { silent: true });
      }
    } catch (e) {
      console.warn('Error leyendo productor activo desde Supabase:', e);
    }
  },

  handleRemoteActiveUpdate(rawValue, options = {}) {
    if (!rawValue || typeof rawValue !== 'string') return;
    let parsed = null;
    try { parsed = JSON.parse(rawValue); } catch (_) { return; }
    if (!parsed || typeof parsed !== 'object') return;

    const prevId = this.activeProducer?.id || '';
    const nextId = parsed.id || '';
    const nextProd = nextId || parsed.nombre
      ? {
          id: nextId,
          nombre: parsed.nombre || '',
          nombre_pila: parsed.nombre_pila || '',
          apellido: parsed.apellido || '',
          razon_social: parsed.razon_social || '',
          telefono: parsed.telefono || '',
          updatedAt: parsed.updatedAt || new Date().toISOString()
        }
      : null;

    this.activeProducer = nextProd;
    this.saveLocalActiveProducer(nextProd);
    this.syncScannerBarUI();
    if (typeof LabelStudio !== 'undefined' && LabelStudio.initialized) {
      LabelStudio.refreshVariantSelectors();
      LabelStudio.generateBatch();
    }

    if (!options.silent && prevId !== nextId && nextProd && (nextProd.razon_social || nextProd.nombre)) {
      showToast(`🌱 Productor actualizado: ${nextProd.razon_social || nextProd.nombre}`, 'info');
    }
  },

  onProducerSaved(savedProd) {
    this.renderAll();
    if (this.activeProducer && savedProd && String(this.activeProducer.id) === String(savedProd.id)) {
      const parts = this.getProducerNameParts(savedProd);
      this.activeProducer = {
        id: savedProd.id,
        nombre: savedProd.nombre || '',
        nombre_pila: parts.nombre || '',
        apellido: parts.apellido || '',
        razon_social: savedProd.razon_social || '',
        telefono: savedProd.telefono || '',
        updatedAt: new Date().toISOString()
      };
      this.saveLocalActiveProducer(this.activeProducer);
      this.syncScannerBarUI();
      this.saveActiveToSupabase();
    }
  },

  renderAll() {
    this.syncScannerBarUI();
    this.renderTable();
    if (typeof LabelStudio !== 'undefined' && LabelStudio.initialized) {
      LabelStudio.refreshVariantSelectors();
      LabelStudio.generateBatch();
    }
  },

  syncScannerBarUI() {
    const sel = document.getElementById('scannerActiveProducerSelect');
    const bar = document.getElementById('activeProducerScannerBar');
    const hint = document.getElementById('activeProducerMetaHint');
    const btnPrev = document.getElementById('btnScannerPreviewProducer');
    const navBadge = document.getElementById('navProductoresBadge');
    const prods = this.getProducersList().filter(p => p && p.activo !== false);

    if (navBadge) navBadge.textContent = String(prods.length);

    if (sel) {
      const currentVal = this.activeProducer?.id || '';
      sel.innerHTML = '<option value="">-- Sin productor asignado --</option>' +
        prods.map(p => {
          const rsOnly = (p.razon_social || '').trim() || p.nombre || '';
          return `<option value="${escapeHtml(p.id)}">${escapeHtml(rsOnly)}</option>`;
        }).join('');
      if (currentVal && prods.some(p => String(p.id) === String(currentVal))) {
        sel.value = currentVal;
      } else {
        sel.value = '';
      }
    }

    const active = this.getActiveProducer();
    if (bar) bar.classList.toggle('has-producer', Boolean(active && active.id));
    if (btnPrev) btnPrev.disabled = !(active && active.id);
    if (hint) {
      const activeDisplay = active ? ((active.razon_social || '').trim() || active.nombre || '') : '';
      if (activeDisplay) {
        hint.innerHTML = `Razón social: <strong>${escapeHtml(activeDisplay)}</strong>`;
      } else {
        hint.textContent = 'Seleccioná la razón social del productor actual.';
      }
    }
  },

  countBoxesForProducer(prod) {
    const matchFn = (r) => {
      if (!r) return false;
      const cal = String(r.codigo_calidad || '').trim().toUpperCase();
      if (cal === 'DS' || cal === 'DESCARTE') return false;
      if (r.productor_id && prod.id && String(r.productor_id) === String(prod.id)) return true;
      if (r.productor_nombre && prod.nombre && r.productor_nombre.trim().toLowerCase() === prod.nombre.trim().toLowerCase()) return true;
      return false;
    };
    const today = (AppState.todayScans || []).filter(matchFn).length;
    const hist = (AppState.historicalScansMeta || []).filter(matchFn).length;
    return { today, hist: Math.max(today, hist) };
  },

  renderTable() {
    const tbody = document.getElementById('producerModuleTableBody');
    const badge = document.getElementById('badgeTotalProductoresModule');
    if (!tbody) return;

    const term = (document.getElementById('producerModuleSearch')?.value || '').trim().toLowerCase();
    const onlyActive = document.getElementById('btnFilterActiveProductoresModule')?.dataset.activeOnly === 'true';
    const allProds = this.getProducersList();
    if (badge) badge.textContent = `${allProds.filter(p => p.activo !== false).length} Activos`;

    const filtered = allProds.filter(p => {
      if (onlyActive && p.activo === false) return false;
      if (!term) return true;
      return (
        (p.razon_social || '').toLowerCase().includes(term) ||
        (p.nombre_pila || '').toLowerCase().includes(term) ||
        (p.apellido || '').toLowerCase().includes(term) ||
        (p.nombre || '').toLowerCase().includes(term) ||
        (p.telefono || '').toLowerCase().includes(term) ||
        (p.cuit_dni || '').toLowerCase().includes(term)
      );
    });

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; padding:2rem; color:var(--text-muted);">No se encontraron productores con ese criterio.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered.map(p => {
      const counts = this.countBoxesForProducer(p);
      const parts = this.getProducerNameParts(p);
      const isCurrent = this.activeProducer && String(this.activeProducer.id) === String(p.id);
      const activeTag = isCurrent
        ? ' <span class="ui-badge ui-badge-success" style="margin-left:0.35rem; font-size:0.7rem;">En Proceso</span>'
        : '';
      const statusBadge = p.activo !== false
        ? '<span class="badge-active"><i class="fa-solid fa-check"></i> Activo</span>'
        : '<span class="badge-inactive"><i class="fa-solid fa-ban"></i> Inactivo</span>';

      return `
        <tr>
          <td style="color:var(--text-secondary);">${escapeHtml(p.razon_social || '-')}${activeTag}</td>
          <td><strong style="color:var(--text-primary);">${escapeHtml(parts.nombre || '-')}</strong></td>
          <td style="color:var(--text-primary); font-weight:600;">${escapeHtml(parts.apellido || '-')}</td>
          <td>${escapeHtml(p.telefono || '-')}</td>
          <td style="font-family:var(--font-mono); font-weight:700; color:var(--status-success);">${counts.today} cajas</td>
          <td style="font-family:var(--font-mono); font-weight:800; color:var(--accent-primary);">${counts.hist} cajas</td>
          <td>${statusBadge}</td>
          <td class="text-right">
            <div style="display:inline-flex; gap:0.4rem; flex-wrap:wrap; justify-content:flex-end;">
              <button type="button" class="btn-secondary" style="padding:0.32rem 0.65rem; font-size:0.78rem; display:inline-flex;" onclick="ProducerModule.openPreviewModal('${escapeHtml(p.id)}')" title="Previsualizar historial de empaquetados">
                <i class="fa-solid fa-eye"></i> Previsualizar
              </button>
              <button type="button" class="btn-action-sm btn-edit-user" onclick="FincaManager.openProductorModal('${escapeHtml(p.id)}')" title="Editar productor">
                <i class="fa-solid fa-pen-to-square"></i>
              </button>
              <button type="button" class="btn-action-sm btn-delete-user" onclick="FincaManager.deleteProductor('${escapeHtml(p.id)}')" title="Eliminar productor">
                <i class="fa-solid fa-trash-can"></i>
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  },

  async openPreviewModal(prodId) {
    const prod = this.getProducersList().find(p => String(p.id) === String(prodId));
    if (!prod) {
      showToast('No se encontró el productor seleccionado.', 'warning');
      return;
    }

    this.previewProducer = prod;
    this.previewTab = 'resumen';
    const modal = document.getElementById('modalProducerPreview');
    const profileEl = document.getElementById('producerPreviewProfile');
    const tbody = document.getElementById('producerPreviewTbody');
    const searchEl = document.getElementById('prodPrevSearchInput');
    if (searchEl) searchEl.value = '';

    document.getElementById('prodPrevTabResumen')?.classList.add('active');
    document.getElementById('prodPrevTabDetalle')?.classList.remove('active');

    if (profileEl) {
      const parts = this.getProducerNameParts(prod);
      profileEl.innerHTML = `
        <div class="producer-profile-item">
          <span class="producer-profile-label">Razón Social</span>
          <span class="producer-profile-val">${escapeHtml(prod.razon_social || '-')}</span>
        </div>
        <div class="producer-profile-item">
          <span class="producer-profile-label">Nombre</span>
          <span class="producer-profile-val">${escapeHtml(parts.nombre || '-')}</span>
        </div>
        <div class="producer-profile-item">
          <span class="producer-profile-label">Apellido</span>
          <span class="producer-profile-val">${escapeHtml(parts.apellido || '-')}</span>
        </div>
        <div class="producer-profile-item">
          <span class="producer-profile-label">Teléfono / Ubicación</span>
          <span class="producer-profile-val">${escapeHtml([prod.telefono, prod.ubicacion].filter(Boolean).join(' · ') || '-')}</span>
        </div>
      `;
    }

    if (tbody) {
      tbody.innerHTML = '<tr><td colspan="6" class="box-history-empty-cell"><i class="fa-solid fa-spinner fa-spin"></i> Cargando historial de empaquetados...</td></tr>';
    }
    if (modal) modal.classList.add('open');

    const records = await this.fetchPackagingHistoryForProducer(prod);
    this.previewRecords = records;
    this.renderPreviewSummary();
    this.renderPreviewTable();
  },

  closePreviewModal() {
    document.getElementById('modalProducerPreview')?.classList.remove('open');
  },

  async setActiveFromPreview() {
    if (!this.previewProducer) return;
    await this.setActiveProducerById(this.previewProducer.id, { syncCloud: true });
    this.closePreviewModal();
  },

  switchPreviewTab(tab) {
    this.previewTab = tab === 'detalle' ? 'detalle' : 'resumen';
    document.getElementById('prodPrevTabResumen')?.classList.toggle('active', this.previewTab === 'resumen');
    document.getElementById('prodPrevTabDetalle')?.classList.toggle('active', this.previewTab === 'detalle');
    this.renderPreviewTable();
  },

  async fetchPackagingHistoryForProducer(prod) {
    const isUuid = prod.id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(prod.id));
    if (AppState.supabaseClient && AppState.supabaseConnected && isUuid) {
      try {
        const { data, error } = await DB.fetchAllSupabaseRows(() => {
          let q = AppState.supabaseClient
            .from('registros_cajas')
            .select('id, codigo_barra_leido, codigo_empleado_extraido, empleado_nombre_snapshot, codigo_calidad, nombre_calidad, codigo_tipo_caja, nombre_tipo_caja, numero_correlativo, fecha_hora, fecha_dia, turno, linea_empaque, origen_dispositivo, productor_id, productor_nombre')
            .order('fecha_hora', { ascending: false });
          const safeNames = [prod.nombre, prod.razon_social]
            .map(v => String(v || '').replace(/[,%()]/g, ' ').trim())
            .filter(Boolean);
          const uniqueSafeNames = Array.from(new Set(safeNames));
          if (uniqueSafeNames.length > 0) {
            const orParts = [`productor_id.eq.${prod.id}`, ...uniqueSafeNames.map(n => `productor_nombre.ilike.${n}`)];
            q = q.or(orParts.join(','));
          } else {
            q = q.eq('productor_id', prod.id);
          }
          return q;
        });
        if (!error && Array.isArray(data)) {
          return data.filter(r => {
            const cal = String(r.codigo_calidad || '').trim().toUpperCase();
            return cal !== 'DS' && cal !== 'DESCARTE';
          });
        }
      } catch (e) {
        console.warn('Error consultando historial del productor en Supabase:', e);
      }
    }

    return (AppState.todayScans || []).filter(r => {
      const cal = String(r.codigo_calidad || '').trim().toUpperCase();
      if (cal === 'DS' || cal === 'DESCARTE') return false;
      const rName = (r.productor_nombre || '').trim().toLowerCase();
      return (r.productor_id && String(r.productor_id) === String(prod.id)) ||
        (rName && prod.nombre && rName === prod.nombre.trim().toLowerCase()) ||
        (rName && prod.razon_social && rName === prod.razon_social.trim().toLowerCase());
    });
  },

  /** Resuelve la etiqueta de calibre desde la columna local o desde el código de barras cuando la BD no almacena calibre. */
  getRecordCalibreLabel(r) {
    if (!r) return '';
    if (r.calibre) return `Calibre ${String(r.calibre).replace(/^0+/, '') || r.calibre}`;
    if (typeof PickingCatalogConfig !== 'undefined' && typeof PickingCatalogConfig.extractRecordDetails === 'function') {
      return PickingCatalogConfig.extractRecordDetails(r)?.calibreLabel || '';
    }
    return '';
  },

  getFilteredPreviewRecords() {
    const q = (document.getElementById('prodPrevSearchInput')?.value || '').trim().toLowerCase();
    return (this.previewRecords || []).filter(r => {
      if (!q) return true;
      const hay = [
        r.fecha_dia,
        r.codigo_barra_leido,
        r.empleado_nombre_snapshot,
        r.codigo_empleado_extraido,
        r.nombre_calidad,
        this.getRecordCalibreLabel(r),
        r.nombre_tipo_caja,
        r.linea_empaque
      ].join(' ').toLowerCase();
      return hay.includes(q);
    });
  },

  renderPreviewSummary() {
    const recs = this.previewRecords || [];
    const todayStr = getLocalDateString();
    const todayCount = recs.filter(r => r.fecha_dia === todayStr).length;
    const daysSet = new Set(recs.map(r => r.fecha_dia).filter(Boolean));
    const lastDt = recs[0]?.fecha_hora ? new Date(recs[0].fecha_hora) : null;
    const lastStr = lastDt && !isNaN(lastDt.getTime())
      ? `${lastDt.toLocaleDateString('es-AR')} ${lastDt.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}`
      : '-';

    const setEl = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v); };
    setEl('prodPrevTotalCajas', recs.length);
    setEl('prodPrevCajasHoy', todayCount);
    setEl('prodPrevJornadas', daysSet.size);
    setEl('prodPrevUltimo', lastStr);

    const qualEl = document.getElementById('producerPreviewQualities');
    if (qualEl) {
      const byQual = new Map();
      recs.forEach(r => {
        const label = `${r.nombre_calidad || 'Calidad ' + (r.codigo_calidad || '-')} · ${r.nombre_tipo_caja || 'Caja'}`;
        byQual.set(label, (byQual.get(label) || 0) + 1);
      });
      if (byQual.size === 0) {
        qualEl.innerHTML = '<span style="font-size:0.82rem; color:var(--text-muted);">Aún no hay empaquetados registrados para este productor.</span>';
      } else {
        qualEl.innerHTML = Array.from(byQual.entries())
          .sort((a, b) => b[1] - a[1])
          .map(([label, cnt]) => `<span class="ui-badge ui-badge-info">${escapeHtml(label)}: <strong>${cnt}</strong></span>`)
          .join('');
      }
    }
  },

  buildGroupedPreviewRows(recs) {
    const groups = new Map();
    recs.forEach(r => {
      const fecha = r.fecha_dia || '-';
      const calidad = r.nombre_calidad || `Calidad ${r.codigo_calidad || '-'}`;
      const calibre = this.getRecordCalibreLabel(r) || '-';
      const envase = r.nombre_tipo_caja || '-';
      const key = `${fecha}__${calidad}__${calibre}__${envase}`;
      if (!groups.has(key)) {
        groups.set(key, {
          fecha,
          calidad,
          calibre,
          envase,
          cajas: 0,
          empacadores: new Set(),
          ultimo: r.fecha_hora || ''
        });
      }
      const g = groups.get(key);
      g.cajas += 1;
      if (r.empleado_nombre_snapshot) g.empacadores.add(r.empleado_nombre_snapshot);
      if (r.fecha_hora && (!g.ultimo || r.fecha_hora > g.ultimo)) g.ultimo = r.fecha_hora;
    });
    return Array.from(groups.values()).sort((a, b) => b.fecha.localeCompare(a.fecha) || b.cajas - a.cajas);
  },

  renderPreviewTable() {
    const thead = document.getElementById('producerPreviewThead');
    const tbody = document.getElementById('producerPreviewTbody');
    if (!thead || !tbody) return;

    const recs = this.getFilteredPreviewRecords();

    if (this.previewTab === 'resumen') {
      thead.innerHTML = `
        <tr>
          <th>Fecha</th>
          <th>Calidad</th>
          <th>Calibre</th>
          <th>Envase</th>
          <th>Empacadores</th>
          <th class="text-right">Cajas</th>
        </tr>
      `;
      const grouped = this.buildGroupedPreviewRows(recs);
      if (grouped.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" class="box-history-empty-cell">No hay empaquetados registrados para este productor con el filtro actual.</td></tr>';
        return;
      }
      tbody.innerHTML = grouped.map(g => {
        const emps = Array.from(g.empacadores);
        const empStr = emps.length > 3 ? `${emps.slice(0, 3).join(', ')} (+${emps.length - 3})` : (emps.join(', ') || '-');
        return `
          <tr>
            <td style="font-family:var(--font-mono); font-weight:700;">${escapeHtml(g.fecha)}</td>
            <td><strong>${escapeHtml(g.calidad)}</strong></td>
            <td>${escapeHtml(g.calibre)}</td>
            <td>${escapeHtml(g.envase)}</td>
            <td style="font-size:0.84rem; color:var(--text-secondary);">${escapeHtml(empStr)}</td>
            <td class="text-right" style="font-family:var(--font-mono); font-weight:800; color:var(--accent-primary);">${g.cajas}</td>
          </tr>
        `;
      }).join('');
    } else {
      thead.innerHTML = `
        <tr>
          <th>Fecha / Hora</th>
          <th>Código</th>
          <th>Empacador</th>
          <th>Calidad / Calibre</th>
          <th>Envase</th>
          <th>Línea</th>
        </tr>
      `;
      if (recs.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" class="box-history-empty-cell">No hay cajas registradas para este productor.</td></tr>';
        return;
      }
      tbody.innerHTML = recs.slice(0, 500).map(r => {
        const dt = r.fecha_hora ? new Date(r.fecha_hora) : null;
        const dtStr = dt && !isNaN(dt.getTime())
          ? `${dt.toLocaleDateString('es-AR')} ${dt.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
          : (r.fecha_dia || '-');
        const calLabel = this.getRecordCalibreLabel(r);
        const calStr = calLabel ? ` · ${calLabel}` : '';
        return `
          <tr>
            <td style="font-family:var(--font-mono); font-size:0.82rem;">${escapeHtml(dtStr)}</td>
            <td style="font-family:var(--font-mono); font-weight:700; color:var(--accent-primary);">${escapeHtml(r.codigo_barra_leido || '-')}</td>
            <td><strong>${escapeHtml(r.empleado_nombre_snapshot || '-')}</strong></td>
            <td>${escapeHtml(r.nombre_calidad || '-')}${escapeHtml(calStr)}</td>
            <td>${escapeHtml(r.nombre_tipo_caja || '-')}</td>
            <td style="color:var(--text-secondary);">${escapeHtml(r.linea_empaque || '-')}</td>
          </tr>
        `;
      }).join('');
    }
  },

  exportPreviewExcel() {
    if (!this.previewProducer) return;
    const recs = this.getFilteredPreviewRecords();
    if (recs.length === 0) {
      showToast('No hay empaquetados para exportar.', 'warning');
      return;
    }
    const grouped = this.buildGroupedPreviewRows(recs);
    const prod = this.previewProducer;
    const fileName = `MAGARETTO_Productor_${String(prod.nombre || 'historial').replace(/[^a-zA-Z0-9_-]/g, '_')}.xlsx`;
    const resumenAoA = [
      [`MAGARETTO - HISTORIAL DE EMPAQUETADOS DEL PRODUCTOR`],
      [`Razón Social: ${prod.razon_social || '-'} | Productor: ${prod.nombre || '-'} | Teléfono: ${prod.telefono || '-'}`],
      [],
      ['Fecha', 'Calidad', 'Calibre', 'Envase', 'Empacadores', 'Cajas'],
      ...grouped.map(g => [g.fecha, g.calidad, g.calibre, g.envase, Array.from(g.empacadores).join(', '), g.cajas])
    ];
    const detalleAoA = [
      ['Fecha', 'Hora', 'Código', 'Empacador', 'Calidad', 'Calibre', 'Envase', 'Línea'],
      ...recs.map(r => {
        const dt = r.fecha_hora ? new Date(r.fecha_hora) : null;
        return [
          r.fecha_dia || '',
          dt && !isNaN(dt.getTime()) ? dt.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '',
          r.codigo_barra_leido || '',
          r.empleado_nombre_snapshot || '',
          r.nombre_calidad || '',
          this.getRecordCalibreLabel(r),
          r.nombre_tipo_caja || '',
          r.linea_empaque || ''
        ];
      })
    ];
    if (typeof XLSX !== 'undefined') {
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(resumenAoA), 'Resumen');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(detalleAoA), 'Detalle Cajas');
      XLSX.writeFile(wb, fileName);
      showToast('Historial del productor exportado a Excel.', 'success');
    }
  }
};

window.ProducerModule = ProducerModule;

// ==============================================================================
// MÓDULO DE STOCK EN GALPÓN Y CARGAS DE CAMIÓN (MAGARETTO)
// ==============================================================================
const StockGalponManager = {
  CLOUD_DOC_ID: 'stock_cargas_v1',
  STORAGE_KEY: 'magaretto_stock_cargas_v1',
  DEFAULT_START_DATE: '2026-12-14',

  data: {
    startDate: '2026-12-14',
    cargas: [],
    updatedAt: null
  },

  subTab: 'inventory',
  editingCargaId: null,
  detailCargaId: null,
  draftItems: [],
  _isSaving: false,
  _pendingSave: false,
  _bound: false,
  _lastInventorySnapshot: null,

  init() {
    this.loadFromLocalStorage();
    this.bindEvents();
    this.renderAll();
  },

  normalizeText(val) {
    return String(val || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .replace(/[^A-Z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  },

  levenshtein(a, b) {
    const s = String(a || '');
    const t = String(b || '');
    if (s === t) return 0;
    if (!s.length) return t.length;
    if (!t.length) return s.length;
    const dp = Array.from({ length: s.length + 1 }, () => new Array(t.length + 1).fill(0));
    for (let i = 0; i <= s.length; i++) dp[i][0] = i;
    for (let j = 0; j <= t.length; j++) dp[0][j] = j;
    for (let i = 1; i <= s.length; i++) {
      for (let j = 1; j <= t.length; j++) {
        const cost = s[i - 1] === t[j - 1] ? 0 : 1;
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      }
    }
    return dp[s.length][t.length];
  },

  createId(prefix = 'carga') {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `${prefix}_${crypto.randomUUID()}`;
    }
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  },

  getCatalogProducers() {
    const prods = (typeof AppState !== 'undefined' && AppState.finca && Array.isArray(AppState.finca.productores))
      ? AppState.finca.productores
      : [];
    return prods.filter(Boolean).map(p => {
      const razon = String(p.razon_social || '').trim();
      const nombre = String(p.nombre || '').trim();
      const pila = String(p.nombre_pila || '').trim();
      const apellido = String(p.apellido || '').trim();
      const label = razon || nombre || [pila, apellido].filter(Boolean).join(' ') || 'Sin Nombre';
      const variants = [razon, nombre, pila, apellido, [pila, apellido].filter(Boolean).join(' ')]
        .map(v => this.normalizeText(v))
        .filter(Boolean);
      return {
        key: String(p.id || `NAME:${this.normalizeText(label)}`),
        id: p.id ? String(p.id) : '',
        label,
        activo: p.activo !== false,
        variants: Array.from(new Set(variants))
      };
    });
  },

  resolveProducer(rawId, rawName) {
    const catalog = this.getCatalogProducers();
    const idStr = String(rawId || '').trim();
    if (idStr) {
      const byId = catalog.find(p => p.id === idStr || p.key === idStr);
      if (byId) return { key: byId.key, id: byId.id, label: byId.label };
    }

    const norm = this.normalizeText(rawName);
    if (!norm || norm === 'SIN PRODUCTOR' || norm === 'S P' || norm === 'NINGUNO' || norm === 'NO ASIGNADO') {
      return { key: 'SIN_PRODUCTOR', id: '', label: 'Sin Productor' };
    }

    // Coincidencia exacta por razón social, nombre o apellido
    for (const p of catalog) {
      if (p.variants.includes(norm)) {
        return { key: p.key, id: p.id, label: p.label };
      }
    }

    // Coincidencia por tokens o tolerancia tipográfica (ej: SGOBA -> FINCA SGOBBA)
    const inputTokens = norm.split(' ').filter(t => t.length >= 3);
    let bestMatch = null;
    let bestScore = Infinity;
    for (const p of catalog) {
      for (const variant of p.variants) {
        if (variant.includes(norm) || norm.includes(variant)) {
          return { key: p.key, id: p.id, label: p.label };
        }
        const varTokens = variant.split(' ').filter(t => t.length >= 3);
        for (const it of inputTokens) {
          for (const vt of varTokens) {
            const dist = this.levenshtein(it, vt);
            if (dist <= 1 && dist < bestScore && Math.min(it.length, vt.length) >= 4) {
              bestScore = dist;
              bestMatch = p;
            }
          }
        }
      }
    }
    if (bestMatch) {
      return { key: bestMatch.key, id: bestMatch.id, label: bestMatch.label };
    }

    return {
      key: `NAME:${norm}`,
      id: '',
      label: String(rawName || norm).trim()
    };
  },

  resolveQuality(rawQuality) {
    const cleanRaw = String(rawQuality || '').trim();
    const norm = this.normalizeText(cleanRaw);

    if (typeof PickingCatalogConfig !== 'undefined') {
      const direct = PickingCatalogConfig.getQualityByCode(cleanRaw, true);
      if (direct) {
        return {
          code: String(direct.code).trim().toUpperCase(),
          label: String(direct.name || direct.shortName || `Calidad ${direct.code}`).trim()
        };
      }
      const catalogQ = (PickingCatalogConfig.qualities || []).find(q => {
        const qn = this.normalizeText(q.name);
        const qs = this.normalizeText(q.shortName);
        return qn === norm || qs === norm || q.code === norm;
      });
      if (catalogQ) {
        return {
          code: String(catalogQ.code).trim().toUpperCase(),
          label: String(catalogQ.name || catalogQ.shortName).trim()
        };
      }
    }

    if (!norm || norm === 'SIN CALIDAD') return { code: '1', label: 'Categoría 1' };
    if (norm.includes('PRIMERA') || norm === '1' || norm === 'CAT 1' || norm === 'CATEGORIA 1' || norm.includes('PRIM')) {
      return this.resolveQuality('1');
    }
    if (norm.includes('SEGUNDA') || norm === '2' || norm === 'CAT 2' || norm === 'CATEGORIA 2' || norm.includes('SEG')) {
      return this.resolveQuality('2');
    }
    if (norm.includes('ARANITA') || norm.includes('ARANADITA') || norm === '3' || norm === 'CAT 3' || norm === 'CATEGORIA 3' || norm.includes('ARAN')) {
      return this.resolveQuality('3');
    }
    if (norm.includes('INDUSTRIA') || norm === '4' || norm === 'CAT 4' || norm === 'CATEGORIA 4' || norm === 'IND') {
      return this.resolveQuality('4');
    }
    return { code: norm || '1', label: cleanRaw || norm || 'Categoría 1' };
  },

  resolveCalibre(rawCalibre) {
    const clean = String(rawCalibre || '').trim();
    const norm = this.normalizeText(clean);
    if (!norm || norm === 'SC' || norm === 'S C' || norm === 'SIN CALIBRE' || norm === '0' || norm === '00' || norm === 'NA' || norm === 'N A') {
      return { code: 'SC', label: 'Sin Calibre' };
    }

    const numMatch = norm.match(/\d+/);
    if (numMatch) {
      const n = parseInt(numMatch[0], 10);
      if (n <= 0) return { code: 'SC', label: 'Sin Calibre' };
      const padded = String(n).padStart(2, '0');
      if (typeof PickingCatalogConfig !== 'undefined') {
        const calObj = PickingCatalogConfig.getCalibreByCode(padded) || PickingCatalogConfig.getCalibreByCode(String(n));
        if (calObj) {
          return { code: String(calObj.code).trim().toUpperCase(), label: String(calObj.label || `Calibre ${n}`).trim() };
        }
      }
      return { code: padded, label: `Calibre ${n}` };
    }

    if (typeof PickingCatalogConfig !== 'undefined') {
      const calObj = PickingCatalogConfig.getCalibreByCode(clean);
      if (calObj) {
        return { code: String(calObj.code).trim().toUpperCase(), label: String(calObj.label || clean).trim() };
      }
    }
    return { code: norm, label: clean };
  },

  normalizeCargaRecord(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const tipo = raw.tipo === 'ajuste' ? 'ajuste' : 'carga';
    const numero = String(raw.numero || '').trim() || '1';
    const fecha = this.normalizeDateStr(raw.fecha) || (typeof getLocalDateString === 'function' ? getLocalDateString(new Date()) : new Date().toISOString().slice(0, 10));
    const itemsRaw = Array.isArray(raw.items) ? raw.items : [];
    const items = itemsRaw
      .filter(it => it && Number(it.cantidad) !== 0)
      .map(it => {
        const prod = this.resolveProducer(it.productorId || it.productorKey, it.productorLabel || it.productorNombre || it.productor);
        const qual = this.resolveQuality(it.calidadCode || it.calidadLabel || it.calidad);
        const cal = this.resolveCalibre(it.calibreCode || it.calibreLabel || it.calibre);
        const qtyNum = parseInt(it.cantidad, 10) || 0;
        return {
          productorKey: prod.key,
          productorId: prod.id,
          productorLabel: prod.label,
          calidadCode: qual.code,
          calidadLabel: qual.label,
          calibreCode: cal.code,
          calibreLabel: cal.label,
          cantidad: qtyNum
        };
      })
      .filter(it => it.cantidad !== 0);

    return {
      id: String(raw.id || this.createId(tipo)),
      tipo,
      numero,
      fecha,
      remito: String(raw.remito || '').trim(),
      destino: String(raw.destino || '').trim(),
      observaciones: String(raw.observaciones || '').trim(),
      items,
      createdBy: String(raw.createdBy || '').trim(),
      createdAt: raw.createdAt || new Date().toISOString(),
      updatedAt: raw.updatedAt || new Date().toISOString()
    };
  },

  normalizeDateStr(val) {
    if (!val) return '';
    if (val instanceof Date && !isNaN(val.getTime())) {
      return typeof getLocalDateString === 'function' ? getLocalDateString(val) : val.toISOString().slice(0, 10);
    }
    if (typeof val === 'number' && val > 20000 && val < 80000) {
      const utcDays = Math.floor(val - 25569);
      const dt = new Date(utcDays * 86400 * 1000);
      return dt.toISOString().slice(0, 10);
    }
    const str = String(val).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
    const dmy = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
    if (dmy) {
      const d = dmy[1].padStart(2, '0');
      const m = dmy[2].padStart(2, '0');
      let y = dmy[3];
      if (y.length === 2) y = `20${y}`;
      return `${y}-${m}-${d}`;
    }
    const d = new Date(str);
    if (!isNaN(d.getTime())) return d.toISOString().slice(0, 10);
    return '';
  },

  loadFromLocalStorage() {
    try {
      const raw = localStorage.getItem(this.STORAGE_KEY);
      if (raw) {
        this.applyRemoteObject(JSON.parse(raw), { persistLocal: false });
      }
    } catch (e) {
      console.warn('Error leyendo stock/cargas desde localStorage:', e);
    }
  },

  saveToLocalStorage() {
    try {
      localStorage.setItem(this.STORAGE_KEY, JSON.stringify(this.data));
    } catch (e) {
      console.warn('Error guardando stock/cargas en localStorage:', e);
    }
  },

  applyRemoteObject(obj, { persistLocal = true } = {}) {
    if (!obj || typeof obj !== 'object') return;
    const startDate = this.normalizeDateStr(obj.startDate) || this.DEFAULT_START_DATE;
    const rawCargas = Array.isArray(obj.cargas) ? obj.cargas : [];
    const normalizedCargas = rawCargas.map(c => this.normalizeCargaRecord(c)).filter(Boolean);
    this.data = {
      startDate,
      cargas: normalizedCargas,
      updatedAt: obj.updatedAt || new Date().toISOString()
    };
    if (persistLocal) this.saveToLocalStorage();
  },

  handleRemoteUpdate(rawVal) {
    if (!rawVal) return;
    try {
      const parsed = typeof rawVal === 'string' ? JSON.parse(rawVal) : rawVal;
      this.applyRemoteObject(parsed, { persistLocal: true });
      this.renderAll();
    } catch (e) {
      console.warn('Error procesando actualización remota de stock/cargas:', e);
    }
  },

  async loadFromSupabase() {
    if (!AppState.supabaseClient || !AppState.supabaseConnected) return false;
    try {
      const { data, error } = await AppState.supabaseClient
        .from('configuracion')
        .select('id, nombre_empresa')
        .eq('id', this.CLOUD_DOC_ID)
        .maybeSingle();

      if (!error && data && data.nombre_empresa) {
        this.handleRemoteUpdate(data.nombre_empresa);
        return true;
      }
      return false;
    } catch (e) {
      console.warn('Error leyendo stock/cargas desde Supabase:', e);
      return false;
    }
  },

  async saveToSupabase() {
    this.data.updatedAt = new Date().toISOString();
    this.saveToLocalStorage();

    if (!AppState.supabaseClient || !AppState.supabaseConnected) return false;
    if (this._isSaving) {
      this._pendingSave = true;
      return false;
    }
    this._isSaving = true;
    try {
      const payloadStr = JSON.stringify(this.data);
      const { error } = await AppState.supabaseClient
        .from('configuracion')
        .upsert({
          id: this.CLOUD_DOC_ID,
          nombre_empresa: payloadStr,
          updated_at: this.data.updatedAt
        });
      if (error) {
        console.warn('Error guardando stock/cargas en Supabase:', error);
        return false;
      }
      return true;
    } catch (e) {
      console.warn('Excepción guardando stock/cargas en Supabase:', e);
      return false;
    } finally {
      this._isSaving = false;
      if (this._pendingSave) {
        this._pendingSave = false;
        this.saveToSupabase();
      }
    }
  },

  getCombinedPackedRecords() {
    const startDate = this.data.startDate || this.DEFAULT_START_DATE;
    const hist = Array.isArray(AppState.historicalScansMeta) ? AppState.historicalScansMeta : [];
    const today = Array.isArray(AppState.todayScans) ? AppState.todayScans : [];
    const combined = [...hist, ...today];
    const seenIds = new Set();
    const seenSigs = new Set();
    const result = [];

    for (const r of combined) {
      if (!r || r.es_prueba) continue;
      const id = r.id ? String(r.id) : '';
      const isTempId = id.startsWith('temp_');
      if (id && !isTempId) {
        if (seenIds.has(id)) continue;
        seenIds.add(id);
      }
      const sig = `${r.codigo_barra_leido || ''}|${r.fecha_hora || ''}`;
      if (r.codigo_barra_leido && r.fecha_hora) {
        if (seenSigs.has(sig)) continue;
        seenSigs.add(sig);
      }

      const calRaw = String(r.codigo_calidad || '').trim().toUpperCase();
      if (calRaw === 'DS' || calRaw === 'DESCARTE') continue;

      let fechaDia = String(r.fecha_dia || '').trim();
      if (!fechaDia && r.fecha_hora) {
        const dt = new Date(r.fecha_hora);
        if (!isNaN(dt.getTime())) {
          fechaDia = typeof getLocalDateString === 'function' ? getLocalDateString(dt) : dt.toISOString().slice(0, 10);
        }
      }
      if (fechaDia && fechaDia >= '2099-01-01') continue;
      if (startDate && fechaDia && fechaDia < startDate) continue;

      result.push(r);
    }

    return result;
  },

  computeInventory({ excludeCargaId = null } = {}) {
    const startDate = this.data.startDate || this.DEFAULT_START_DATE;
    const rowsMap = new Map();
    const qualityTotals = new Map();

    const ensureRow = (prod, qual, cal) => {
      const key = `${prod.key}||${qual.code}||${cal.code}`;
      let row = rowsMap.get(key);
      if (!row) {
        row = {
          key,
          productorKey: prod.key,
          productorId: prod.id || '',
          productorLabel: prod.label,
          calidadCode: qual.code,
          calidadLabel: qual.label,
          calibreCode: cal.code,
          calibreLabel: cal.label,
          empacado: 0,
          ajustado: 0,
          cargado: 0,
          enGalpon: 0
        };
        rowsMap.set(key, row);
      }
      return row;
    };

    const packedRecords = this.getCombinedPackedRecords();
    for (const r of packedRecords) {
      const prod = this.resolveProducer(r.productor_id, r.productor_nombre);
      const details = (typeof PickingCatalogConfig !== 'undefined')
        ? PickingCatalogConfig.extractRecordDetails(r)
        : { qualityCode: r.codigo_calidad || '1', qualityName: r.nombre_calidad || 'Categoría 1', calibreCode: '' };
      const qual = this.resolveQuality(details.qualityCode || r.codigo_calidad || r.nombre_calidad);
      const cal = this.resolveCalibre(details.calibreCode || details.calibreLabel);

      const row = ensureRow(prod, qual, cal);
      row.empacado += 1;
    }

    let totalTrucks = 0;
    let totalAdjustments = 0;
    const activeCargas = (this.data.cargas || []).filter(c => {
      if (!c || (excludeCargaId && c.id === excludeCargaId)) return false;
      if (startDate && c.fecha && c.fecha < startDate) return false;
      return true;
    });

    for (const c of activeCargas) {
      if (c.tipo === 'ajuste') totalAdjustments += 1;
      else totalTrucks += 1;

      for (const it of (c.items || [])) {
        const prod = this.resolveProducer(it.productorId || it.productorKey, it.productorLabel);
        const qual = this.resolveQuality(it.calidadCode || it.calidadLabel);
        const cal = this.resolveCalibre(it.calibreCode || it.calibreLabel);
        const qty = parseInt(it.cantidad, 10) || 0;
        if (qty === 0) continue;

        const row = ensureRow(prod, qual, cal);
        if (c.tipo === 'ajuste') {
          row.ajustado += qty;
        } else {
          row.cargado += qty;
        }
      }
    }

    let totalPacked = 0;
    let totalLoaded = 0;
    let totalAdjusted = 0;
    let totalInGalpon = 0;

    const rows = Array.from(rowsMap.values()).map(row => {
      row.enGalpon = row.empacado + row.ajustado - row.cargado;
      totalPacked += row.empacado;
      totalAdjusted += row.ajustado;
      totalLoaded += row.cargado;
      totalInGalpon += row.enGalpon;

      const qKey = row.calidadCode;
      const qAgg = qualityTotals.get(qKey) || { code: qKey, label: row.calidadLabel, empacado: 0, cargado: 0, ajustado: 0, enGalpon: 0 };
      qAgg.empacado += row.empacado;
      qAgg.ajustado += row.ajustado;
      qAgg.cargado += row.cargado;
      qAgg.enGalpon += row.enGalpon;
      qualityTotals.set(qKey, qAgg);
      return row;
    });

    rows.sort((a, b) => {
      const pCmp = a.productorLabel.localeCompare(b.productorLabel, 'es');
      if (pCmp !== 0) return pCmp;
      const qCmp = String(a.calidadCode).localeCompare(String(b.calidadCode), 'es', { numeric: true });
      if (qCmp !== 0) return qCmp;
      return String(a.calibreCode).localeCompare(String(b.calibreCode), 'es', { numeric: true });
    });

    const sortedLoads = [...activeCargas]
      .filter(c => c.tipo !== 'ajuste')
      .sort((a, b) => {
        const dCmp = String(b.fecha || '').localeCompare(String(a.fecha || ''));
        if (dCmp !== 0) return dCmp;
        return String(b.numero || '').localeCompare(String(a.numero || ''), 'es', { numeric: true });
      });

    const lastLoad = sortedLoads[0] || null;
    const lastLoadTotal = lastLoad ? (lastLoad.items || []).reduce((acc, it) => acc + (parseInt(it.cantidad, 10) || 0), 0) : 0;

    return {
      rows,
      qualitySummary: Array.from(qualityTotals.values()).sort((a, b) => String(a.code).localeCompare(String(b.code), 'es', { numeric: true })),
      totalPacked,
      totalAdjusted,
      totalLoaded,
      totalInGalpon,
      totalTrucks,
      totalAdjustments,
      lastLoad,
      lastLoadTotal
    };
  },

  updateSidebarBadge(snapshot = null) {
    const snap = snapshot || this.computeInventory();
    const badge = document.getElementById('navStockGalponBadge');
    if (badge) {
      badge.textContent = Number(snap.totalInGalpon || 0).toLocaleString('es-AR');
    }
    return snap;
  },

  renderAll() {
    const snap = this.computeInventory();
    this._lastInventorySnapshot = snap;
    this.updateSidebarBadge(snap);

    const startInput = document.getElementById('stockStartDateInput');
    if (startInput && startInput.value !== (this.data.startDate || this.DEFAULT_START_DATE)) {
      startInput.value = this.data.startDate || this.DEFAULT_START_DATE;
    }

    const elPacked = document.getElementById('stockKpiPacked');
    const elPackedSub = document.getElementById('stockKpiPackedSub');
    const elLoaded = document.getElementById('stockKpiLoaded');
    const elTrucks = document.getElementById('stockKpiTrucksCount');
    const elGalpon = document.getElementById('stockKpiInGalpon');
    const elLastLoad = document.getElementById('stockKpiLastLoad');
    const elLastMeta = document.getElementById('stockKpiLastLoadMeta');

    if (elPacked) elPacked.textContent = snap.totalPacked.toLocaleString('es-AR');
    if (elPackedSub) {
      elPackedSub.textContent = snap.totalAdjusted !== 0
        ? `Desde ${this.formatDateAR(this.data.startDate)} · Saldo/Aj: ${snap.totalAdjusted >= 0 ? '+' : ''}${snap.totalAdjusted.toLocaleString('es-AR')}`
        : `Desde ${this.formatDateAR(this.data.startDate)} (sin descartes)`;
    }
    if (elLoaded) elLoaded.textContent = snap.totalLoaded.toLocaleString('es-AR');
    if (elTrucks) {
      const adjStr = snap.totalAdjustments > 0 ? ` · ${snap.totalAdjustments} ajuste(s)` : '';
      elTrucks.textContent = `${snap.totalTrucks} carga(s) registrada(s)${adjStr}`;
    }
    if (elGalpon) {
      elGalpon.textContent = snap.totalInGalpon.toLocaleString('es-AR');
      elGalpon.classList.toggle('is-negative', snap.totalInGalpon < 0);
    }
    if (elLastLoad) {
      elLastLoad.textContent = snap.lastLoad
        ? `Carga #${snap.lastLoad.numero} (${snap.lastLoadTotal.toLocaleString('es-AR')} cjs)`
        : '-';
    }
    if (elLastMeta) {
      elLastMeta.textContent = snap.lastLoad
        ? `${this.formatDateAR(snap.lastLoad.fecha)}${snap.lastLoad.destino ? ' · ' + snap.lastLoad.destino : ''}`
        : 'Sin cargas registradas aún';
    }

    const canWrite = !AppState.currentUser || AppState.currentUser.rol !== 'Ejecutivo';
    const btnNew = document.getElementById('btnNewStockCarga');
    const btnImp = document.getElementById('btnStockImportExcel');
    if (btnNew) btnNew.style.display = canWrite ? '' : 'none';
    if (btnImp) btnImp.style.display = canWrite ? '' : 'none';

    this.populateFilterSelects(snap);
    this.renderQualitySummaryBar(snap);
    this.renderInventoryTable(snap);
    this.renderLoadsTable();
  },

  formatDateAR(iso) {
    if (!iso) return '-';
    const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
  },

  populateFilterSelects(snap) {
    const prodMap = new Map();
    for (const p of this.getCatalogProducers()) {
      prodMap.set(p.key, p.label);
    }
    for (const r of (snap?.rows || [])) {
      if (!prodMap.has(r.productorKey)) prodMap.set(r.productorKey, r.productorLabel);
    }
    const sortedProds = Array.from(prodMap.entries()).sort((a, b) => a[1].localeCompare(b[1], 'es'));

    ['stockFilterProducer', 'stockLoadsFilterProducer'].forEach(selId => {
      const sel = document.getElementById(selId);
      if (!sel) return;
      const prev = sel.value;
      sel.innerHTML = `<option value="">Todos los productores</option>` +
        sortedProds.map(([k, lbl]) => `<option value="${escapeHtml(k)}">${escapeHtml(lbl)}</option>`).join('');
      if (prev && prodMap.has(prev)) sel.value = prev;
    });

    const qualMap = new Map();
    if (typeof PickingCatalogConfig !== 'undefined') {
      PickingCatalogConfig.getActiveQualities().forEach(q => qualMap.set(q.code, q.name));
    }
    for (const r of (snap?.rows || [])) {
      if (!qualMap.has(r.calidadCode)) qualMap.set(r.calidadCode, r.calidadLabel);
    }
    const qSel = document.getElementById('stockFilterQuality');
    if (qSel) {
      const prevQ = qSel.value;
      qSel.innerHTML = `<option value="">Todas las calidades</option>` +
        Array.from(qualMap.entries())
          .sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'es', { numeric: true }))
          .map(([c, n]) => `<option value="${escapeHtml(c)}">${escapeHtml(n)}</option>`)
          .join('');
      if (prevQ && qualMap.has(prevQ)) qSel.value = prevQ;
    }

    const calMap = new Map();
    if (typeof PickingCatalogConfig !== 'undefined') {
      PickingCatalogConfig.getActiveCalibres().forEach(c => calMap.set(c.code, c.label));
    }
    for (const r of (snap?.rows || [])) {
      if (!calMap.has(r.calibreCode)) calMap.set(r.calibreCode, r.calibreLabel);
    }
    const cSel = document.getElementById('stockFilterCalibre');
    if (cSel) {
      const prevC = cSel.value;
      cSel.innerHTML = `<option value="">Todos los calibres</option>` +
        Array.from(calMap.entries())
          .sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'es', { numeric: true }))
          .map(([c, l]) => `<option value="${escapeHtml(c)}">${escapeHtml(l)}</option>`)
          .join('');
      if (prevC && calMap.has(prevC)) cSel.value = prevC;
    }
  },

  renderQualitySummaryBar(snap) {
    const bar = document.getElementById('stockQualitySummaryBar');
    if (!bar) return;
    if (!snap || !snap.qualitySummary || snap.qualitySummary.length === 0) {
      bar.innerHTML = '';
      return;
    }
    bar.innerHTML = snap.qualitySummary.map(q => {
      const negCls = q.enGalpon < 0 ? ' stock-neg' : '';
      return `
        <div class="stock-quality-pill">
          <span class="sqp-title">${escapeHtml(q.label)}</span>
          <strong class="sqp-val${negCls}">${q.enGalpon.toLocaleString('es-AR')} en galpón</strong>
          <span class="sqp-sub">Emp: ${q.empacado.toLocaleString('es-AR')} · Carg: ${q.cargado.toLocaleString('es-AR')}</span>
        </div>
      `;
    }).join('');
  },

  renderInventoryTable(snap = null) {
    const tbody = document.getElementById('stockInventoryTableBody');
    if (!tbody) return;
    const data = snap || this._lastInventorySnapshot || this.computeInventory();

    const search = this.normalizeText(document.getElementById('stockSearchInput')?.value || '');
    const prodFilter = document.getElementById('stockFilterProducer')?.value || '';
    const qualFilter = document.getElementById('stockFilterQuality')?.value || '';
    const calFilter = document.getElementById('stockFilterCalibre')?.value || '';
    const hideZero = Boolean(document.getElementById('stockHideZeroToggle')?.checked);

    const filtered = data.rows.filter(r => {
      if (prodFilter && r.productorKey !== prodFilter) return false;
      if (qualFilter && r.calidadCode !== qualFilter) return false;
      if (calFilter && r.calibreCode !== calFilter) return false;
      if (hideZero && r.enGalpon === 0) return false;
      if (search) {
        const hay = this.normalizeText(`${r.productorLabel} ${r.calidadLabel} ${r.calibreLabel}`);
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="box-history-empty-cell">No hay filas de stock que coincidan con el filtro actual.</td></tr>`;
      return;
    }

    let subPacked = 0;
    let subAdj = 0;
    let subLoaded = 0;
    let subGalpon = 0;

    const rowsHtml = filtered.map(r => {
      subPacked += r.empacado;
      subAdj += r.ajustado;
      subLoaded += r.cargado;
      subGalpon += r.enGalpon;

      let statusHtml = '<span class="badge-active">Disponible</span>';
      let galponColor = 'var(--status-success)';
      if (r.enGalpon === 0) {
        statusHtml = '<span class="badge-inactive">Despachado (0)</span>';
        galponColor = 'var(--text-muted)';
      } else if (r.enGalpon < 0) {
        statusHtml = '<span class="ui-badge ui-badge-danger"><i class="fa-solid fa-triangle-exclamation"></i> Excede empaque</span>';
        galponColor = 'var(--status-error)';
      }

      const adjSub = r.ajustado !== 0
        ? `<div style="font-size:0.7rem; color:var(--text-muted);">Aj: ${r.ajustado >= 0 ? '+' : ''}${r.ajustado}</div>`
        : '';

      return `
        <tr>
          <td><strong>${escapeHtml(r.productorLabel)}</strong></td>
          <td>${escapeHtml(r.calidadLabel)}</td>
          <td>${escapeHtml(r.calibreLabel)}</td>
          <td class="text-right" style="font-family:var(--font-mono);">${r.empacado.toLocaleString('es-AR')}${adjSub}</td>
          <td class="text-right" style="font-family:var(--font-mono); color:var(--text-secondary);">${r.cargado.toLocaleString('es-AR')}</td>
          <td class="text-right" style="font-family:var(--font-mono); font-weight:800; color:${galponColor};">${r.enGalpon.toLocaleString('es-AR')}</td>
          <td>${statusHtml}</td>
        </tr>
      `;
    }).join('');

    const totalRowHtml = `
      <tr class="stock-total-row">
        <td colspan="3"><strong>TOTAL FILTRADO (${filtered.length} combinaciones)</strong></td>
        <td class="text-right" style="font-family:var(--font-mono); font-weight:800;">${subPacked.toLocaleString('es-AR')}${subAdj !== 0 ? ` (${subAdj >= 0 ? '+' : ''}${subAdj})` : ''}</td>
        <td class="text-right" style="font-family:var(--font-mono); font-weight:800;">${subLoaded.toLocaleString('es-AR')}</td>
        <td class="text-right" style="font-family:var(--font-mono); font-weight:900; color:${subGalpon < 0 ? 'var(--status-error)' : 'var(--accent-primary)'};">${subGalpon.toLocaleString('es-AR')}</td>
        <td></td>
      </tr>
    `;

    tbody.innerHTML = rowsHtml + totalRowHtml;
  },

  renderLoadsTable() {
    const tbody = document.getElementById('stockLoadsTableBody');
    if (!tbody) return;

    const search = this.normalizeText(document.getElementById('stockLoadsSearchInput')?.value || '');
    const prodFilter = document.getElementById('stockLoadsFilterProducer')?.value || '';
    const startDate = this.data.startDate || this.DEFAULT_START_DATE;

    const cargas = [...(this.data.cargas || [])]
      .filter(c => {
        if (startDate && c.fecha && c.fecha < startDate) return false;
        if (prodFilter && !(c.items || []).some(it => it.productorKey === prodFilter)) return false;
        if (search) {
          const itemsStr = (c.items || []).map(it => `${it.productorLabel} ${it.calidadLabel} ${it.calibreLabel}`).join(' ');
          const hay = this.normalizeText(`${c.numero} ${c.remito} ${c.destino} ${c.observaciones} ${itemsStr}`);
          if (!hay.includes(search)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const dCmp = String(b.fecha || '').localeCompare(String(a.fecha || ''));
        if (dCmp !== 0) return dCmp;
        return String(b.numero || '').localeCompare(String(a.numero || ''), 'es', { numeric: true });
      });

    if (cargas.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="box-history-empty-cell">No hay cargas de camión o ajustes registrados para el período seleccionado.</td></tr>`;
      return;
    }

    const canWrite = !AppState.currentUser || AppState.currentUser.rol !== 'Ejecutivo';

    tbody.innerHTML = cargas.map(c => {
      const totalBoxes = (c.items || []).reduce((acc, it) => acc + (parseInt(it.cantidad, 10) || 0), 0);
      const prodNames = Array.from(new Set((c.items || []).map(it => it.productorLabel))).slice(0, 3).join(', ');
      const extraProds = Array.from(new Set((c.items || []).map(it => it.productorLabel))).length > 3 ? '…' : '';
      const typeBadge = c.tipo === 'ajuste'
        ? '<span class="ui-badge ui-badge-warning">Ajuste / Saldo</span>'
        : '<span class="ui-badge ui-badge-info">Carga Camión</span>';

      const actionsHtml = canWrite
        ? `
          <button type="button" class="btn-secondary" style="padding:0.3rem 0.6rem; font-size:0.76rem; display:inline-flex;" onclick="StockGalponManager.openDetailModal('${escapeHtml(c.id)}')" title="Ver detalle">
            <i class="fa-solid fa-eye"></i>
          </button>
          <button type="button" class="btn-action-sm btn-edit-user" onclick="StockGalponManager.openCargaModal('${escapeHtml(c.id)}')" title="Editar carga">
            <i class="fa-solid fa-pen-to-square"></i>
          </button>
          <button type="button" class="btn-action-sm btn-delete-user" onclick="StockGalponManager.deleteCarga('${escapeHtml(c.id)}')" title="Eliminar carga">
            <i class="fa-solid fa-trash-can"></i>
          </button>
        `
        : `
          <button type="button" class="btn-secondary" style="padding:0.3rem 0.6rem; font-size:0.76rem; display:inline-flex;" onclick="StockGalponManager.openDetailModal('${escapeHtml(c.id)}')" title="Ver detalle">
            <i class="fa-solid fa-eye"></i> Ver
          </button>
        `;

      return `
        <tr>
          <td style="font-family:var(--font-mono); font-weight:800; color:var(--accent-primary);">#${escapeHtml(c.numero)}</td>
          <td style="font-family:var(--font-mono);">${escapeHtml(this.formatDateAR(c.fecha))}</td>
          <td>${typeBadge}</td>
          <td>${escapeHtml(c.remito || '-')}</td>
          <td>${escapeHtml(c.destino || '-')}</td>
          <td style="font-size:0.84rem; color:var(--text-secondary);">${escapeHtml(prodNames + extraProds)} <span style="opacity:0.75;">(${(c.items || []).length} ítems)</span></td>
          <td class="text-right" style="font-family:var(--font-mono); font-weight:800;">${totalBoxes.toLocaleString('es-AR')}</td>
          <td class="text-right"><div style="display:inline-flex; gap:0.35rem; justify-content:flex-end;">${actionsHtml}</div></td>
        </tr>
      `;
    }).join('');
  },

  switchSubTab(tab) {
    this.subTab = tab === 'loads' ? 'loads' : 'inventory';
    const invBtn = document.getElementById('stockTabInventory');
    const loadsBtn = document.getElementById('stockTabLoads');
    const invPanel = document.getElementById('stockPanelInventory');
    const loadsPanel = document.getElementById('stockPanelLoads');

    if (invBtn) {
      invBtn.classList.toggle('active', this.subTab === 'inventory');
      invBtn.setAttribute('aria-selected', this.subTab === 'inventory' ? 'true' : 'false');
    }
    if (loadsBtn) {
      loadsBtn.classList.toggle('active', this.subTab === 'loads');
      loadsBtn.setAttribute('aria-selected', this.subTab === 'loads' ? 'true' : 'false');
    }
    if (invPanel) invPanel.style.display = this.subTab === 'inventory' ? '' : 'none';
    if (loadsPanel) loadsPanel.style.display = this.subTab === 'loads' ? '' : 'none';
  },

  populateDestinosDatalist() {
    const dl = document.getElementById('stockDestinosList');
    if (!dl) return;
    const set = new Set();
    if (AppState.finca && Array.isArray(AppState.finca.destinos)) {
      AppState.finca.destinos.forEach(d => {
        if (d && d.nombre && d.activo !== false) set.add(String(d.nombre).trim());
      });
    }
    (this.data.cargas || []).forEach(c => {
      if (c && c.destino) set.add(String(c.destino).trim());
    });
    dl.innerHTML = Array.from(set).sort((a, b) => a.localeCompare(b, 'es')).map(d => `<option value="${escapeHtml(d)}">`).join('');
  },

  suggestNextCargaNumero() {
    let maxN = 0;
    for (const c of (this.data.cargas || [])) {
      if (!c || c.tipo === 'ajuste') continue;
      const m = String(c.numero || '').match(/\d+/);
      if (m) maxN = Math.max(maxN, parseInt(m[0], 10) || 0);
    }
    return String(maxN + 1);
  },

  openCargaModal(cargaId = null) {
    this.editingCargaId = cargaId || null;
    this.populateDestinosDatalist();

    const modal = document.getElementById('modalStockCarga');
    const titleEl = document.getElementById('stockCargaModalTitle');
    const typeEl = document.getElementById('stockCargaType');
    const numEl = document.getElementById('stockCargaNumero');
    const fechaEl = document.getElementById('stockCargaFecha');
    const remitoEl = document.getElementById('stockCargaRemito');
    const destinoEl = document.getElementById('stockCargaDestino');
    const obsEl = document.getElementById('stockCargaObservaciones');

    const todayStr = typeof getLocalDateString === 'function' ? getLocalDateString(new Date()) : new Date().toISOString().slice(0, 10);

    if (cargaId) {
      const existing = (this.data.cargas || []).find(c => c.id === cargaId);
      if (existing) {
        if (titleEl) titleEl.textContent = existing.tipo === 'ajuste' ? `Editar Ajuste #${existing.numero}` : `Editar Carga #${existing.numero}`;
        if (typeEl) typeEl.value = existing.tipo;
        if (numEl) numEl.value = existing.numero;
        if (fechaEl) fechaEl.value = existing.fecha || todayStr;
        if (remitoEl) remitoEl.value = existing.remito || '';
        if (destinoEl) destinoEl.value = existing.destino || '';
        if (obsEl) obsEl.value = existing.observaciones || '';
        this.draftItems = (existing.items || []).map(it => ({ ...it }));
      }
    } else {
      if (titleEl) titleEl.textContent = 'Nueva Carga de Camión';
      if (typeEl) typeEl.value = 'carga';
      if (numEl) numEl.value = this.suggestNextCargaNumero();
      if (fechaEl) fechaEl.value = todayStr;
      if (remitoEl) remitoEl.value = '';
      if (destinoEl) destinoEl.value = '';
      if (obsEl) obsEl.value = '';
      this.draftItems = [this.createDefaultDraftItem()];
    }

    if (this.draftItems.length === 0) this.draftItems = [this.createDefaultDraftItem()];
    this.renderDraftItems();
    if (modal) modal.classList.add('open');
  },

  closeCargaModal() {
    document.getElementById('modalStockCarga')?.classList.remove('open');
    this.editingCargaId = null;
    this.draftItems = [];
  },

  createDefaultDraftItem() {
    const prods = this.getCatalogProducers();
    const activeProd = (typeof ProducerModule !== 'undefined' && ProducerModule.getActiveProducer) ? ProducerModule.getActiveProducer() : null;
    const defaultProd = activeProd
      ? this.resolveProducer(activeProd.id, activeProd.razon_social || activeProd.nombre)
      : (prods[0] ? { key: prods[0].key, id: prods[0].id, label: prods[0].label } : { key: 'SIN_PRODUCTOR', id: '', label: 'Sin Productor' });
    const quals = (typeof PickingCatalogConfig !== 'undefined') ? PickingCatalogConfig.getActiveQualities() : [{ code: '1', name: 'Categoría 1' }];
    const cals = (typeof PickingCatalogConfig !== 'undefined') ? PickingCatalogConfig.getActiveCalibres() : [{ code: '03', label: 'Calibre 3' }];
    const q = quals[0] || { code: '1', name: 'Categoría 1' };
    const c = cals[0] || { code: 'SC', label: 'Sin Calibre' };
    return {
      productorKey: defaultProd.key,
      productorId: defaultProd.id,
      productorLabel: defaultProd.label,
      calidadCode: q.code,
      calidadLabel: q.name,
      calibreCode: c.code,
      calibreLabel: c.label,
      cantidad: ''
    };
  },

  addDraftItem() {
    const last = this.draftItems[this.draftItems.length - 1];
    const next = last ? { ...last, cantidad: '' } : this.createDefaultDraftItem();
    this.draftItems.push(next);
    this.renderDraftItems();
  },

  removeDraftItem(idx) {
    if (this.draftItems.length <= 1) {
      this.draftItems[0].cantidad = '';
    } else {
      this.draftItems.splice(idx, 1);
    }
    this.renderDraftItems();
  },

  getAvailableForItem(item, preSnap) {
    const snap = preSnap || this.computeInventory({ excludeCargaId: this.editingCargaId });
    const key = `${item.productorKey}||${item.calidadCode}||${item.calibreCode}`;
    const found = (snap.rows || []).find(r => r.key === key);
    return found ? found.enGalpon : 0;
  },

  renderDraftItems() {
    const tbody = document.getElementById('stockCargaItemsBody');
    const totalEl = document.getElementById('stockCargaTotalBoxes');
    if (!tbody) return;

    const preSnap = this.computeInventory({ excludeCargaId: this.editingCargaId });
    const tipo = document.getElementById('stockCargaType')?.value || 'carga';

    const prodsMap = new Map();
    for (const p of this.getCatalogProducers()) prodsMap.set(p.key, p);
    for (const r of (preSnap.rows || [])) {
      if (!prodsMap.has(r.productorKey)) prodsMap.set(r.productorKey, { key: r.productorKey, id: r.productorId, label: r.productorLabel });
    }
    for (const it of this.draftItems) {
      if (it.productorKey && !prodsMap.has(it.productorKey)) prodsMap.set(it.productorKey, { key: it.productorKey, id: it.productorId, label: it.productorLabel });
    }
    if (prodsMap.size === 0) prodsMap.set('SIN_PRODUCTOR', { key: 'SIN_PRODUCTOR', id: '', label: 'Sin Productor' });
    const prodOpts = Array.from(prodsMap.values()).sort((a, b) => a.label.localeCompare(b.label, 'es'));

    const qualsList = (typeof PickingCatalogConfig !== 'undefined') ? PickingCatalogConfig.getActiveQualities() : [{ code: '1', name: 'Categoría 1' }];
    const calsList = [
      ...(typeof PickingCatalogConfig !== 'undefined' ? PickingCatalogConfig.getActiveCalibres() : []),
      { code: 'SC', label: 'Sin Calibre' }
    ];

    tbody.innerHTML = this.draftItems.map((it, idx) => {
      const avail = this.getAvailableForItem(it, preSnap);
      const qtyVal = it.cantidad === '' || it.cantidad === null || it.cantidad === undefined ? '' : Number(it.cantidad);
      const qtyNum = parseInt(qtyVal, 10) || 0;
      const after = tipo === 'ajuste' ? (avail + qtyNum) : (avail - qtyNum);
      const availColor = after < 0 ? 'var(--status-error)' : (avail > 0 ? 'var(--status-success)' : 'var(--text-muted)');

      const pSelectHtml = prodOpts.map(p =>
        `<option value="${escapeHtml(p.key)}" ${p.key === it.productorKey ? 'selected' : ''}>${escapeHtml(p.label)}</option>`
      ).join('');
      const qSelectHtml = qualsList.map(q =>
        `<option value="${escapeHtml(q.code)}" ${q.code === it.calidadCode ? 'selected' : ''}>${escapeHtml(q.name)}</option>`
      ).join('');
      const cSelectHtml = calsList.map(c =>
        `<option value="${escapeHtml(c.code)}" ${c.code === it.calibreCode ? 'selected' : ''}>${escapeHtml(c.label)}</option>`
      ).join('');

      return `
        <tr data-draft-idx="${idx}">
          <td>
            <select class="form-control stock-draft-prod" data-idx="${idx}" style="min-width:150px;">${pSelectHtml}</select>
          </td>
          <td>
            <select class="form-control stock-draft-qual" data-idx="${idx}" style="min-width:125px;">${qSelectHtml}</select>
          </td>
          <td>
            <select class="form-control stock-draft-cal" data-idx="${idx}" style="min-width:115px;">${cSelectHtml}</select>
          </td>
          <td class="text-right stock-draft-avail" data-idx="${idx}" style="font-family:var(--font-mono); font-weight:700; color:${availColor};" title="Disponible previo en galpón: ${avail}">
            ${avail.toLocaleString('es-AR')}
          </td>
          <td>
            <input type="number" class="form-control stock-draft-qty" data-idx="${idx}" value="${qtyVal}" min="${tipo === 'ajuste' ? -99999 : 1}" max="99999" placeholder="0" style="text-align:right; font-family:var(--font-mono); font-weight:700;">
          </td>
          <td class="text-right">
            <button type="button" class="btn-action-sm btn-delete-user stock-draft-remove" data-idx="${idx}" title="Quitar fila">
              <i class="fa-solid fa-xmark"></i>
            </button>
          </td>
        </tr>
      `;
    }).join('');

    this.updateDraftTotal(preSnap);
  },

  updateDraftTotal(preSnap = null) {
    const snap = preSnap || this.computeInventory({ excludeCargaId: this.editingCargaId });
    const tipo = document.getElementById('stockCargaType')?.value || 'carga';
    const totalEl = document.getElementById('stockCargaTotalBoxes');
    let total = 0;

    this.draftItems.forEach((it, idx) => {
      const q = parseInt(it.cantidad, 10) || 0;
      total += q;
      const availCell = document.querySelector(`.stock-draft-avail[data-idx="${idx}"]`);
      if (availCell) {
        const avail = this.getAvailableForItem(it, snap);
        const after = tipo === 'ajuste' ? (avail + q) : (avail - q);
        availCell.textContent = avail.toLocaleString('es-AR');
        availCell.style.color = after < 0 ? 'var(--status-error)' : (avail > 0 ? 'var(--status-success)' : 'var(--text-muted)');
        availCell.title = `En galpón antes de guardar: ${avail} · Quedarán: ${after}`;
      }
    });

    if (totalEl) {
      totalEl.textContent = `${total.toLocaleString('es-AR')} cajas`;
    }
  },

  async saveCargaFromModal() {
    const tipo = document.getElementById('stockCargaType')?.value === 'ajuste' ? 'ajuste' : 'carga';
    const numero = String(document.getElementById('stockCargaNumero')?.value || '').trim();
    const fecha = String(document.getElementById('stockCargaFecha')?.value || '').trim();
    const remito = String(document.getElementById('stockCargaRemito')?.value || '').trim();
    const destino = String(document.getElementById('stockCargaDestino')?.value || '').trim();
    const observaciones = String(document.getElementById('stockCargaObservaciones')?.value || '').trim();

    if (!numero) {
      showToast('Ingresá el N° de Carga.', 'warning');
      return;
    }
    if (!fecha) {
      showToast('Seleccioná la fecha de carga.', 'warning');
      return;
    }

    const cleanItems = this.draftItems
      .map(it => ({ ...it, cantidad: parseInt(it.cantidad, 10) || 0 }))
      .filter(it => it.cantidad !== 0);

    if (cleanItems.length === 0) {
      showToast('Ingresá al menos una fila con cantidad de cajas distinta de 0.', 'warning');
      return;
    }
    if (tipo === 'carga' && cleanItems.some(it => it.cantidad < 0)) {
      showToast('En una Carga de Camión las cantidades deben ser positivas.', 'warning');
      return;
    }

    const record = this.normalizeCargaRecord({
      id: this.editingCargaId || this.createId(tipo),
      tipo,
      numero,
      fecha,
      remito,
      destino,
      observaciones,
      items: cleanItems,
      createdBy: (AppState.currentUser && (AppState.currentUser.nombre || AppState.currentUser.username)) || '',
      updatedAt: new Date().toISOString()
    });

    const idx = (this.data.cargas || []).findIndex(c => c.id === record.id);
    if (idx !== -1) {
      record.createdAt = this.data.cargas[idx].createdAt || record.createdAt;
      this.data.cargas[idx] = record;
    } else {
      this.data.cargas.push(record);
    }

    await this.saveToSupabase();
    this.renderAll();
    this.closeCargaModal();
    showToast(`${tipo === 'ajuste' ? 'Ajuste' : 'Carga #' + numero} guardado correctamente.`, 'success');
  },

  async deleteCarga(cargaId) {
    const existing = (this.data.cargas || []).find(c => c.id === cargaId);
    if (!existing) return;
    const total = (existing.items || []).reduce((acc, it) => acc + (parseInt(it.cantidad, 10) || 0), 0);
    const label = existing.tipo === 'ajuste' ? `el ajuste #${existing.numero}` : `la Carga #${existing.numero}`;
    if (!window.confirm(`¿Eliminar ${label} (${total} cajas del ${this.formatDateAR(existing.fecha)})?`)) {
      return;
    }
    this.data.cargas = (this.data.cargas || []).filter(c => c.id !== cargaId);
    await this.saveToSupabase();
    this.renderAll();
    showToast(`Registro eliminado del historial de cargas.`, 'info');
  },

  openDetailModal(cargaId) {
    const carga = (this.data.cargas || []).find(c => c.id === cargaId);
    if (!carga) return;
    this.detailCargaId = carga.id;

    const modal = document.getElementById('modalStockCargaDetail');
    const titleEl = document.getElementById('stockDetailModalTitle');
    const metaEl = document.getElementById('stockDetailMeta');
    const tbody = document.getElementById('stockDetailItemsBody');
    const editBtn = document.getElementById('btnStockDetailEdit');

    const total = (carga.items || []).reduce((acc, it) => acc + (parseInt(it.cantidad, 10) || 0), 0);
    if (titleEl) {
      titleEl.textContent = carga.tipo === 'ajuste'
        ? `Ajuste / Saldo #${carga.numero}`
        : `Carga de Camión #${carga.numero}`;
    }
    if (metaEl) {
      metaEl.innerHTML = `
        <div class="producer-profile-item">
          <span class="producer-profile-label">Fecha</span>
          <span class="producer-profile-val">${escapeHtml(this.formatDateAR(carga.fecha))}</span>
        </div>
        <div class="producer-profile-item">
          <span class="producer-profile-label">Remito</span>
          <span class="producer-profile-val">${escapeHtml(carga.remito || '-')}</span>
        </div>
        <div class="producer-profile-item">
          <span class="producer-profile-label">Destino / Cliente</span>
          <span class="producer-profile-val">${escapeHtml(carga.destino || '-')}</span>
        </div>
        <div class="producer-profile-item">
          <span class="producer-profile-label">Total Cajas</span>
          <span class="producer-profile-val" style="color:var(--accent-primary); font-family:var(--font-mono);">${total.toLocaleString('es-AR')} cajas</span>
        </div>
      `;
    }
    if (tbody) {
      tbody.innerHTML = (carga.items || []).map(it => `
        <tr>
          <td><strong>${escapeHtml(it.productorLabel)}</strong></td>
          <td>${escapeHtml(it.calidadLabel)}</td>
          <td>${escapeHtml(it.calibreLabel)}</td>
          <td class="text-right" style="font-family:var(--font-mono); font-weight:800;">${Number(it.cantidad || 0).toLocaleString('es-AR')}</td>
        </tr>
      `).join('');
    }
    if (editBtn) {
      const canWrite = !AppState.currentUser || AppState.currentUser.rol !== 'Ejecutivo';
      editBtn.style.display = canWrite ? '' : 'none';
      editBtn.onclick = () => {
        this.closeDetailModal();
        this.openCargaModal(carga.id);
      };
    }
    if (modal) modal.classList.add('open');
  },

  closeDetailModal() {
    document.getElementById('modalStockCargaDetail')?.classList.remove('open');
    this.detailCargaId = null;
  },

  parseExcelRowsToCargas(aoaRows) {
    if (!Array.isArray(aoaRows) || aoaRows.length === 0) return [];

    // Encontrar fila de encabezado
    let headerIdx = -1;
    let colMap = {};
    for (let i = 0; i < Math.min(aoaRows.length, 20); i++) {
      const row = aoaRows[i];
      if (!Array.isArray(row)) continue;
      const norms = row.map(cell => this.normalizeText(cell));
      const hasQty = norms.some(n => n === 'CAJAS' || n === 'CANTIDAD' || n === 'CANT' || n === 'BULTOS');
      const hasProdOrQual = norms.some(n => n.includes('PRODUCTOR') || n.includes('CALIDAD') || n.includes('RAZON SOCIAL'));
      if (hasQty && hasProdOrQual) {
        headerIdx = i;
        norms.forEach((n, col) => {
          if (!n) return;
          if (n === 'FECHA' || n.includes('FECHA')) colMap.fecha = col;
          else if (n === 'CARGA N' || n === 'CARGA' || n === 'N CARGA' || n === 'NUMERO' || n === 'CAMION') colMap.numero = col;
          else if (n === 'TIPO') colMap.tipo = col;
          else if (n.includes('REMITO')) colMap.remito = col;
          else if (n.includes('DESTINO') || n.includes('CLIENTE')) colMap.destino = col;
          else if (n.includes('OBSERV') || n === 'OBS' || n === 'NOTAS') colMap.observaciones = col;
          else if (n.includes('PRODUCTOR') || n.includes('RAZON SOCIAL') || n.includes('FINCA')) colMap.productor = col;
          else if (n.includes('CALIDAD') || n.includes('CATEGORIA') || n === 'CAT') colMap.calidad = col;
          else if (n.includes('CALIBRE') || n === 'CAL') colMap.calibre = col;
          else if (n === 'CAJAS' || n === 'CANTIDAD' || n === 'CANT' || n === 'BULTOS' || n === 'UNIDADES') colMap.cajas = col;
        });
        break;
      }
    }

    if (headerIdx === -1 || colMap.cajas === undefined) {
      return null;
    }

    const grouped = new Map();
    let fallbackNum = 1;

    for (let i = headerIdx + 1; i < aoaRows.length; i++) {
      const row = aoaRows[i];
      if (!Array.isArray(row)) continue;

      const rawCajas = row[colMap.cajas];
      const qty = parseInt(String(rawCajas ?? '').replace(/[^\d\-]/g, ''), 10) || 0;
      if (qty === 0) continue;

      const rawProd = colMap.productor !== undefined ? String(row[colMap.productor] || '').trim() : '';
      const prodNorm = this.normalizeText(rawProd);
      if (prodNorm === 'TOTAL' || prodNorm === 'TOTALES' || prodNorm === 'SUBTOTAL') continue;

      const rawFecha = colMap.fecha !== undefined ? row[colMap.fecha] : '';
      const fecha = this.normalizeDateStr(rawFecha) || (typeof getLocalDateString === 'function' ? getLocalDateString(new Date()) : new Date().toISOString().slice(0, 10));
      const rawNum = colMap.numero !== undefined ? String(row[colMap.numero] || '').trim() : '';
      const numero = rawNum ? rawNum.replace(/^#/, '') : String(fallbackNum);
      const rawTipo = colMap.tipo !== undefined ? this.normalizeText(row[colMap.tipo]) : '';
      const tipo = rawTipo.includes('AJUSTE') || rawTipo.includes('SALDO') ? 'ajuste' : 'carga';

      const gKey = `${tipo}||${numero}||${fecha}`;
      if (!grouped.has(gKey)) {
        grouped.set(gKey, {
          tipo,
          numero,
          fecha,
          remito: colMap.remito !== undefined ? String(row[colMap.remito] || '').trim() : '',
          destino: colMap.destino !== undefined ? String(row[colMap.destino] || '').trim() : '',
          observaciones: colMap.observaciones !== undefined ? String(row[colMap.observaciones] || '').trim() : 'Importado desde Excel',
          items: []
        });
        if (!rawNum) fallbackNum += 1;
      }

      const prod = this.resolveProducer('', rawProd);
      const qual = this.resolveQuality(colMap.calidad !== undefined ? row[colMap.calidad] : '1');
      const cal = this.resolveCalibre(colMap.calibre !== undefined ? row[colMap.calibre] : 'SC');

      const entry = grouped.get(gKey);
      const existingItem = entry.items.find(it =>
        it.productorKey === prod.key && it.calidadCode === qual.code && it.calibreCode === cal.code
      );
      if (existingItem) {
        existingItem.cantidad += qty;
      } else {
        entry.items.push({
          productorKey: prod.key,
          productorId: prod.id,
          productorLabel: prod.label,
          calidadCode: qual.code,
          calidadLabel: qual.label,
          calibreCode: cal.code,
          calibreLabel: cal.label,
          cantidad: qty
        });
      }
    }

    return Array.from(grouped.values()).map(g => this.normalizeCargaRecord(g)).filter(Boolean);
  },

  async handleExcelFileSelected(file) {
    if (!file) return;
    if (typeof XLSX === 'undefined') {
      showToast('La librería Excel (XLSX) aún no está lista.', 'error');
      return;
    }
    try {
      const buffer = await file.arrayBuffer();
      const wb = XLSX.read(buffer, { type: 'array', cellDates: true });
      let imported = [];

      for (const sheetName of wb.SheetNames) {
        const ws = wb.Sheets[sheetName];
        const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
        const parsed = this.parseExcelRowsToCargas(aoa);
        if (parsed && parsed.length > 0) {
          imported = parsed;
          break;
        }
      }

      if (!imported || imported.length === 0) {
        showToast('No se encontraron columnas válidas (Fecha, Carga N°, Productor, Calidad, Calibre, Cajas).', 'warning');
        return;
      }

      let addedCount = 0;
      let updatedCount = 0;
      for (const imp of imported) {
        const matchIdx = (this.data.cargas || []).findIndex(c =>
          c.tipo === imp.tipo &&
          this.normalizeText(c.numero) === this.normalizeText(imp.numero) &&
          c.fecha === imp.fecha
        );
        if (matchIdx !== -1) {
          imp.id = this.data.cargas[matchIdx].id;
          imp.createdAt = this.data.cargas[matchIdx].createdAt || imp.createdAt;
          this.data.cargas[matchIdx] = imp;
          updatedCount += 1;
        } else {
          this.data.cargas.push(imp);
          addedCount += 1;
        }
      }

      await this.saveToSupabase();
      this.renderAll();
      this.switchSubTab('loads');
      showToast(`Excel importado: ${addedCount} carga(s) nueva(s), ${updatedCount} actualizada(s).`, 'success');
    } catch (e) {
      console.error('Error importando Excel de cargas:', e);
      showToast('No se pudo leer el archivo Excel de cargas.', 'error');
    }
  },

  exportExcel() {
    if (typeof XLSX === 'undefined') {
      showToast('La librería Excel (XLSX) no está disponible.', 'error');
      return;
    }
    const snap = this.computeInventory();
    const stockAoA = [
      ['MAGARETTO - STOCK EN GALPÓN'],
      [`Corte desde: ${this.formatDateAR(this.data.startDate)} | Generado: ${new Date().toLocaleString('es-AR')}`],
      [`Empacado: ${snap.totalPacked} | Ajustes: ${snap.totalAdjusted} | Cargado: ${snap.totalLoaded} | En Galpón: ${snap.totalInGalpon}`],
      [],
      ['Productor', 'Calidad', 'Calibre', 'Empacado', 'Ajustes', 'Cargado', 'En Galpón'],
      ...snap.rows.map(r => [r.productorLabel, r.calidadLabel, r.calibreLabel, r.empacado, r.ajustado, r.cargado, r.enGalpon])
    ];

    const loadsRows = [];
    for (const c of (this.data.cargas || [])) {
      for (const it of (c.items || [])) {
        loadsRows.push([
          c.numero,
          c.fecha,
          c.tipo === 'ajuste' ? 'Ajuste / Saldo' : 'Carga Camión',
          c.remito || '',
          c.destino || '',
          it.productorLabel,
          it.calidadLabel,
          it.calibreLabel,
          it.cantidad,
          c.observaciones || ''
        ]);
      }
    }
    const loadsAoA = [
      ['Carga N°', 'Fecha', 'Tipo', 'Remito', 'Destino / Cliente', 'Productor', 'Calidad', 'Calibre', 'Cajas', 'Observaciones'],
      ...loadsRows
    ];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(stockAoA), 'Stock en Galpón');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(loadsAoA), 'Cargas de Camión');
    const dateTag = typeof getLocalDateString === 'function' ? getLocalDateString(new Date()) : new Date().toISOString().slice(0, 10);
    XLSX.writeFile(wb, `MAGARETTO_Stock_Galpon_${dateTag}.xlsx`);
    showToast('Stock y cargas exportados a Excel.', 'success');
  },

  bindEvents() {
    if (this._bound) return;
    this._bound = true;

    const startInput = document.getElementById('stockStartDateInput');
    if (startInput) {
      startInput.addEventListener('change', async () => {
        this.data.startDate = this.normalizeDateStr(startInput.value) || this.DEFAULT_START_DATE;
        await this.saveToSupabase();
        this.renderAll();
      });
    }

    document.getElementById('stockTabInventory')?.addEventListener('click', () => this.switchSubTab('inventory'));
    document.getElementById('stockTabLoads')?.addEventListener('click', () => this.switchSubTab('loads'));
    document.getElementById('btnNewStockCarga')?.addEventListener('click', () => this.openCargaModal(null));
    document.getElementById('btnStockExportExcel')?.addEventListener('click', () => this.exportExcel());

    const importBtn = document.getElementById('btnStockImportExcel');
    const fileInput = document.getElementById('stockExcelFileInput');
    if (importBtn && fileInput) {
      importBtn.addEventListener('click', () => {
        fileInput.value = '';
        fileInput.click();
      });
      fileInput.addEventListener('change', (e) => {
        const f = e.target.files && e.target.files[0];
        if (f) this.handleExcelFileSelected(f);
      });
    }

    ['stockSearchInput', 'stockFilterProducer', 'stockFilterQuality', 'stockFilterCalibre', 'stockHideZeroToggle']
      .forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        const ev = el.tagName === 'INPUT' && el.type === 'text' ? 'input' : 'change';
        el.addEventListener(ev, () => this.renderInventoryTable());
      });

    ['stockLoadsSearchInput', 'stockLoadsFilterProducer']
      .forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        const ev = el.tagName === 'INPUT' ? 'input' : 'change';
        el.addEventListener(ev, () => this.renderLoadsTable());
      });

    document.getElementById('btnAddStockCargaItem')?.addEventListener('click', () => this.addDraftItem());
    document.getElementById('btnSaveStockCarga')?.addEventListener('click', () => this.saveCargaFromModal());
    document.getElementById('stockCargaType')?.addEventListener('change', () => this.renderDraftItems());

    const itemsBody = document.getElementById('stockCargaItemsBody');
    if (itemsBody) {
      itemsBody.addEventListener('change', (e) => {
        const target = e.target;
        const idx = parseInt(target?.dataset?.idx, 10);
        if (isNaN(idx) || !this.draftItems[idx]) return;

        if (target.classList.contains('stock-draft-prod')) {
          const opt = target.options[target.selectedIndex];
          const prod = this.resolveProducer(target.value, opt ? opt.textContent : '');
          this.draftItems[idx].productorKey = prod.key;
          this.draftItems[idx].productorId = prod.id;
          this.draftItems[idx].productorLabel = prod.label;
          this.updateDraftTotal();
        } else if (target.classList.contains('stock-draft-qual')) {
          const qual = this.resolveQuality(target.value);
          this.draftItems[idx].calidadCode = qual.code;
          this.draftItems[idx].calidadLabel = qual.label;
          this.updateDraftTotal();
        } else if (target.classList.contains('stock-draft-cal')) {
          const cal = this.resolveCalibre(target.value);
          this.draftItems[idx].calibreCode = cal.code;
          this.draftItems[idx].calibreLabel = cal.label;
          this.updateDraftTotal();
        }
      });

      itemsBody.addEventListener('input', (e) => {
        const target = e.target;
        if (!target || !target.classList.contains('stock-draft-qty')) return;
        const idx = parseInt(target.dataset.idx, 10);
        if (isNaN(idx) || !this.draftItems[idx]) return;
        this.draftItems[idx].cantidad = target.value;
        this.updateDraftTotal();
      });

      itemsBody.addEventListener('click', (e) => {
        const btn = e.target.closest('.stock-draft-remove');
        if (!btn) return;
        const idx = parseInt(btn.dataset.idx, 10);
        if (!isNaN(idx)) this.removeDraftItem(idx);
      });
    }

    document.getElementById('modalStockCarga')?.addEventListener('click', (e) => {
      if (e.target && e.target.id === 'modalStockCarga') this.closeCargaModal();
    });
    document.getElementById('modalStockCargaDetail')?.addEventListener('click', (e) => {
      if (e.target && e.target.id === 'modalStockCargaDetail') this.closeDetailModal();
    });
  }
};

window.StockGalponManager = StockGalponManager;

// ==============================================================================
// 10. INICIALIZACIÓN DE EVENTOS Y FORMULARIOS
// ==============================================================================
function initializeApp() {
  // 0. Inicializar Autenticación y Control de Roles (RBAC)
  AuthManager.init();

  // 0B. Inicializar Controlador de Barra Lateral (AGENTS.md)
  initSidebarController();

  // 0C. Inicializar Selector de Tema Claro / Oscuro
  ThemeManager.init();

  // 0D. Inicializar Paleta de Búsqueda Rápida (⌘K / Ctrl+K) y Atajos
  SearchPaletteManager.init();

  // 0E. Inicializar Gestor Multi-Zona (3 Zonas de Marcado x 2 Escáneres)
  MultiZoneScannerManager.init();
  syncSettingsInputs();

  // 0F. Inicializar Módulo Finca (Cosecha, Pesadas, Liquidaciones y Productores)
  if (typeof FincaManager !== 'undefined') {
    FincaManager.init();
  }

  // 0G. Inicializar Módulo Asistencia Personal
  if (typeof AsistenciaManager !== 'undefined') {
    AsistenciaManager.init();
  }

  // 0H. Inicializar Módulo Productores e Historial de Empaquetados
  if (typeof ProducerModule !== 'undefined') {
    ProducerModule.init();
  }

  // 0I. Inicializar Módulo Stock en Galpón y Cargas de Camión
  if (typeof StockGalponManager !== 'undefined') {
    StockGalponManager.init();
  }

  // 1. Inicializar Pestañas con switchTab
  document.querySelectorAll('.nav-tab[data-tab]').forEach(tabBtn => {
    tabBtn.addEventListener('click', () => {
      const targetTabId = tabBtn.dataset.tab;
      if (targetTabId) switchTab(targetTabId);
    });
  });

  // Asegurar que la pantalla inicial sea únicamente Estación Escáner
  switchTab('tab-scanner');

  // 1B. Configuración de Cámara para Celulares y Pistola Lectora para PC
  const barcodeInput = document.getElementById('barcodeInput');
  if (barcodeInput) {
    // En celular: al ubicarse o tocar el campo de escaneo, abrir la cámara automáticamente
    barcodeInput.addEventListener('focus', (e) => {
      if (MobileCameraScanner.isMobile()) {
        e.preventDefault();
        barcodeInput.blur(); // Evita el teclado virtual táctil que cubre la pantalla
        MobileCameraScanner.open();
      }
    });

    barcodeInput.addEventListener('click', (e) => {
      if (MobileCameraScanner.isMobile()) {
        e.preventDefault();
        barcodeInput.blur();
        MobileCameraScanner.open();
      }
    });
  }

  // Botón manual de cámara en la barra de escaneo
  const btnOpenCam = document.getElementById('btnOpenMobileCamera');
  if (btnOpenCam) {
    btnOpenCam.addEventListener('click', () => {
      MobileCameraScanner.open({ mode: 'scan' });
    });
  }

  // Botón de consulta de código con cámara (solo lectura, no registra)
  if (typeof CodeLookupManager !== 'undefined') {
    CodeLookupManager.init();
  }

  // Controles del modal de cámara
  const btnCloseCam = document.getElementById('btnCloseCameraModal');
  const btnCancelCam = document.getElementById('btnCancelCamera');
  if (btnCloseCam) btnCloseCam.addEventListener('click', () => MobileCameraScanner.close());
  if (btnCancelCam) btnCancelCam.addEventListener('click', () => MobileCameraScanner.close());

  const btnToggleTorch = document.getElementById('btnToggleTorch');
  if (btnToggleTorch) btnToggleTorch.addEventListener('click', () => MobileCameraScanner.toggleTorch());

  const btnSwitchCam = document.getElementById('btnSwitchCamera');
  if (btnSwitchCam) btnSwitchCam.addEventListener('click', () => MobileCameraScanner.switchCamera());

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && MobileCameraScanner.isScanning) {
      MobileCameraScanner.close();
    }
  });

  // Modal y Gestión de Usuarios (Exclusivo Administrador)
  const userForm = document.getElementById('userForm');
  const modalUser = document.getElementById('modalUser');
  const btnCloseUserModal = document.getElementById('btnCloseUserModal');
  const btnCancelUserModal = document.getElementById('btnCancelUserModal');
  const btnNewUserModal = document.getElementById('btnNewUserModal');

  if (btnNewUserModal) {
    btnNewUserModal.addEventListener('click', () => openEditUserModal(null));
  }

  [btnCloseUserModal, btnCancelUserModal].forEach(b => {
    if (b) b.addEventListener('click', () => modalUser && modalUser.classList.remove('open'));
  });

  if (userForm) {
    userForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const userId = document.getElementById('userFormId').value;
      const fullName = document.getElementById('userFormFullName').value.trim();
      const username = document.getElementById('userFormUsername').value.trim();
      const role = document.getElementById('userFormRole').value;
      const password = document.getElementById('userFormPassword').value;
      const active = document.getElementById('userFormActive').checked;

      if (!username || !fullName) {
        showToast('Nombre completo y usuario son obligatorios.', 'error');
        return;
      }

      if (!userId && (!password || password.length < 4)) {
        showToast('Ingrese una contraseña de al menos 4 caracteres.', 'error');
        return;
      }

      const userData = {
        id: userId || undefined,
        username: username,
        nombre_completo: fullName,
        rol: role,
        activo: active
      };

      if (password && password.trim().length > 0) {
        userData.password_hash = await hashPassword(password);
      }

      await DB.saveUser(userData);
      modalUser.classList.remove('open');
      showToast(`Usuario ${username} guardado correctamente.`, 'success');
    });
  }

  // Alternador de Pestañas en el Panel Lateral (Acumulado vs En Vivo)
  const btnTabEmpAccum = document.getElementById('btnTabEmpAccum');
  const btnTabLiveFeed = document.getElementById('btnTabLiveFeed');
  const empAccumList = document.getElementById('empAccumulatedList');
  const liveScansList = document.getElementById('liveScansList');

  if (btnTabEmpAccum && btnTabLiveFeed && empAccumList && liveScansList) {
    btnTabEmpAccum.addEventListener('click', () => {
      btnTabEmpAccum.classList.add('active');
      btnTabLiveFeed.classList.remove('active');
      empAccumList.style.display = 'block';
      liveScansList.style.display = 'none';
    });

    btnTabLiveFeed.addEventListener('click', () => {
      btnTabLiveFeed.classList.add('active');
      btnTabEmpAccum.classList.remove('active');
      liveScansList.style.display = 'block';
      empAccumList.style.display = 'none';
    });
  }

  // 2. Control de Volumen y Sonido Beep
  const volumeSlider = document.getElementById('volumeSlider');
  if (volumeSlider) {
    volumeSlider.value = APP_CONFIG.AUDIO_VOLUME;
    volumeSlider.addEventListener('input', (e) => {
      APP_CONFIG.AUDIO_VOLUME = parseFloat(e.target.value);
      localStorage.setItem('vete_audio_vol', APP_CONFIG.AUDIO_VOLUME);
    });
  }

  const btnTestBeep = document.getElementById('btnTestBeep');
  if (btnTestBeep) {
    btnTestBeep.addEventListener('click', () => {
      AudioPlayer.playSuccessBeep();
      showToast('🔊 Sonido de lectura correcto (1200Hz)', 'success');
    });
  }

  // 3. Formulario de Escaneo Manual / Enter
  const barcodeForm = document.getElementById('barcodeScanForm');
  if (barcodeForm && barcodeInput) {
    barcodeForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const code = barcodeInput.value.trim();
      if (code) {
        dispatchBarcodeBurst(code);
        barcodeInput.value = '';
      }
    });
  }

  // 4. Modal de Empleado
  const btnNewEmployee = document.getElementById('btnNewEmployeeModal');
  if (btnNewEmployee) {
    btnNewEmployee.addEventListener('click', () => openEditEmployeeModal(null));
  }

  const btnCloseEmpModal = document.getElementById('btnCloseEmployeeModal');
  const btnCancelEmpModal = document.getElementById('btnCancelEmployeeModal');
  const modalEmp = document.getElementById('modalEmployee');
  [btnCloseEmpModal, btnCancelEmpModal].forEach(b => {
    if (b) b.addEventListener('click', () => modalEmp.classList.remove('open'));
  });

  const empForm = document.getElementById('employeeForm');
  if (empForm) {
    empForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = normalizeEmployeeCode(document.getElementById('empFormCode').value);
      const firstName = document.getElementById('empFormFirstName').value.trim();
      const lastName = document.getElementById('empFormLastName').value.trim();
      const name = [firstName, lastName].filter(Boolean).join(' ');
      const editingId = document.getElementById('empFormId').value || undefined;
      if (!code || !firstName) {
        showToast('Código de empacador y nombre son obligatorios.', 'error');
        return;
      }
      const dupEmp = (AppState.employees || []).find(emp =>
        normalizeEmployeeCode(emp.codigo_empleado) === code &&
        (!editingId || String(emp.id) !== String(editingId))
      );
      if (dupEmp) {
        showToast(`El código ${code} ya pertenece a "${dupEmp.nombre_completo}". Usá otro código.`, 'error');
        return;
      }
      const rawRate = document.getElementById('empFormRate').value.trim();
      const parsedRate = rawRate === '' ? null : parseFloat(rawRate);
      if (parsedRate !== null && (isNaN(parsedRate) || parsedRate < 0)) {
        showToast('La tarifa personalizada no puede ser negativa.', 'error');
        return;
      }
      const newEmpData = {
        id: editingId,
        codigo_empleado: code,
        nombre: firstName,
        apellido: lastName,
        nombre_completo: name,
        dni_rut: document.getElementById('empFormDni').value.trim(),
        telefono: document.getElementById('empFormPhone').value.trim(),
        tipo_personal: 'empacador',
        tarifa_personalizada: parsedRate,
        activo: document.getElementById('empFormActive').checked
      };

      const savedOk = await DB.saveEmployee(newEmpData);
      if (!savedOk) return;
      if (!editingId) {
        recordEmployeeSequenceAssigned(newEmpData.codigo_empleado);
      }
      if (typeof AsistenciaManager !== 'undefined') {
        AsistenciaManager.onEmployeeSaved(newEmpData);
      }
      modalEmp.classList.remove('open');
      showToast(`Empacador ${newEmpData.nombre_completo} guardado.`, 'success');
    });
  }

  // 4B. Modal de Jornalero (sin código)
  const btnNewJornalero = document.getElementById('btnNewJornaleroModal');
  if (btnNewJornalero) {
    btnNewJornalero.addEventListener('click', () => openEditJornaleroModal(null));
  }
  const btnCloseJorModal = document.getElementById('btnCloseJornaleroModal');
  const btnCancelJorModal = document.getElementById('btnCancelJornaleroModal');
  const modalJor = document.getElementById('modalJornalero');
  [btnCloseJorModal, btnCancelJorModal].forEach(b => {
    if (b && modalJor) b.addEventListener('click', () => modalJor.classList.remove('open'));
  });
  const jorForm = document.getElementById('jornaleroForm');
  if (jorForm) {
    jorForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = document.getElementById('jorFormName').value.trim();
      if (!name) {
        showToast('El nombre y apellido del jornalero es obligatorio.', 'error');
        return;
      }
      const jorData = {
        id: document.getElementById('jorFormId').value || undefined,
        nombre_completo: name,
        dni_rut: document.getElementById('jorFormDni').value.trim(),
        telefono: document.getElementById('jorFormPhone').value.trim(),
        domicilio: (document.getElementById('jorFormAddress')?.value || '').trim(),
        activo: document.getElementById('jorFormActive').checked
      };
      const savedOk = await DB.saveJornalero(jorData);
      if (!savedOk) return;
      if (typeof AsistenciaManager !== 'undefined') {
        AsistenciaManager.onEmployeeSaved(jorData);
      }
      if (modalJor) modalJor.classList.remove('open');
      showToast(`Jornalero ${jorData.nombre_completo} guardado.`, 'success');
    });
  }

  // 5. Modal de Registro Manual
  const btnManualModal = document.getElementById('btnManualRegisterModal');
  const modalManual = document.getElementById('modalManualScan');
  const btnCloseManual = document.getElementById('btnCloseManualModal');
  const btnCancelManual = document.getElementById('btnCancelManualModal');
  const manualForm = document.getElementById('manualScanForm');

  if (btnManualModal && modalManual) {
    btnManualModal.addEventListener('click', () => {
      populateEmployeeSelects();
      modalManual.classList.add('open');
    });
  }

  [btnCloseManual, btnCancelManual].forEach(b => {
    if (b) b.addEventListener('click', () => modalManual.classList.remove('open'));
  });

  if (manualForm) {
    manualForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const empSelectVal = document.getElementById('manualSelectEmployee').value;
      const zoneIdVal = document.getElementById('manualSelectZone')?.value || MultiZoneScannerManager.config.activeZoneId || 'zona_1';
      const calVal = document.getElementById('manualSelectCalidad')?.value || (PickingCatalogConfig.getActiveQualities()[0]?.code || '1');
      const calibreVal = document.getElementById('manualSelectCalibre')?.value || (PickingCatalogConfig.getActiveCalibres()[0]?.code || '05');
      const count = parseInt(document.getElementById('manualBoxCount').value) || 1;
      const reason = document.getElementById('manualReason').value;

      const emp = AppState.employees.find(e => e.id === empSelectVal || e.codigo_empleado === empSelectVal);
      if (!emp) {
        showToast('Seleccione un empacador válido.', 'error');
        return;
      }

      const zoneMeta = MultiZoneScannerManager.getZoneMeta(zoneIdVal) || MultiZoneScannerManager.ZONES[0];
      const L = PickingCatalogConfig.schema?.lengths || DEFAULT_BARCODE_SCHEMA.lengths;
      const order = PickingCatalogConfig.schema?.order || DEFAULT_BARCODE_SCHEMA.order;
      const empCode4 = String(emp.codigo_empleado || '').replace(/\D/g, '').padStart(L.empacador || 4, '0').slice(-(L.empacador || 4));
      const reasonText = reason || 'Etiqueta ilegible / manual';
      const baseSeq = Math.floor((Date.now() % 9000) + 1000);
      for (let i = 0; i < count; i++) {
        const corrStr = String((baseSeq + i) % Math.pow(10, L.correlativo || 4)).padStart(L.correlativo || 4, '0').slice(-(L.correlativo || 4));
        const segMap = {
          calidad: String(calVal).padStart(L.calidad || 1, '0').slice(-(L.calidad || 1)),
          calibre: String(calibreVal).padStart(L.calibre || 2, '0').slice(-(L.calibre || 2)),
          empacador: empCode4,
          correlativo: corrStr
        };
        const manualBarcode = order.map(s => (L[s] || 0) > 0 ? segMap[s] : '').join('');
        handleBarcodeScanned(manualBarcode, {
          isManual: true,
          zoneId: zoneMeta.id,
          scannerId: zoneMeta.scanners[0],
          origenDispositivo: `Manual · ${zoneMeta.name} (${reasonText})`,
          ignoreDuplicate: true
        });
      }

      modalManual.classList.remove('open');
      const corrReminder = reason === 'correccion'
        ? ' Recordá eliminar del Historial la lectura errónea si la caja ya había sido escaneada.'
        : '';
      showToast(`Colocadas ${count} cajas manualmente en ${zoneMeta.name} para ${emp.nombre_completo}.${corrReminder}`, reason === 'correccion' ? 'info' : 'success');
    });
  }

  // 6. Recibo de Pago Modal Print
  const btnCloseReceipt = document.getElementById('btnCloseReceiptModal');
  const btnCancelReceipt = document.getElementById('btnCancelReceiptModal');
  const modalReceipt = document.getElementById('modalReceipt');
  const btnPrintReceipt = document.getElementById('btnPrintReceiptBtn');

  [btnCloseReceipt, btnCancelReceipt].forEach(b => {
    if (b) b.addEventListener('click', () => modalReceipt.classList.remove('open'));
  });

  if (btnPrintReceipt) {
    btnPrintReceipt.addEventListener('click', () => {
      window.print();
    });
  }

  // 7. Filtros de Liquidación
  const payrollPeriodSelect = document.getElementById('payrollPeriodSelect');
  if (payrollPeriodSelect) {
    payrollPeriodSelect.addEventListener('change', (e) => calculatePayroll(e.target.value));
  }

  const btnApplyPayroll = document.getElementById('btnApplyPayrollFilter');
  if (btnApplyPayroll) {
    btnApplyPayroll.addEventListener('click', () => calculatePayroll('personalizado'));
  }

  const btnExportCSV = document.getElementById('btnExportPayrollCSV');
  if (btnExportCSV) {
    btnExportCSV.addEventListener('click', exportPayrollToCSV);
  }

  const btnPrintPayroll = document.getElementById('btnPrintPayrollReport');
  if (btnPrintPayroll) {
    btnPrintPayroll.addEventListener('click', () => window.print());
  }

  // 7B. Filtros de Monitor de Producción
  ['prodFilterPeriod', 'prodFilterTurno', 'prodSortBy'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('change', () => renderProductionCharts());
  });

  // 8. Búsqueda y Filtros de Personal (Empacadores y Jornaleros)
  const searchInput = document.getElementById('employeeSearchInput');
  if (searchInput) {
    searchInput.addEventListener('input', renderEmployeesTable);
  }
  const btnFilterActiveEmployees = document.getElementById('btnFilterActiveEmployees');
  if (btnFilterActiveEmployees) {
    btnFilterActiveEmployees.addEventListener('click', () => {
      const next = btnFilterActiveEmployees.dataset.activeOnly !== 'true';
      btnFilterActiveEmployees.dataset.activeOnly = next ? 'true' : 'false';
      btnFilterActiveEmployees.classList.toggle('active', next);
      renderEmployeesTable();
    });
  }
  const jorSearchInput = document.getElementById('jornaleroSearchInput');
  if (jorSearchInput) {
    jorSearchInput.addEventListener('input', renderJornalerosTable);
  }
  const btnFilterActiveJornaleros = document.getElementById('btnFilterActiveJornaleros');
  if (btnFilterActiveJornaleros) {
    btnFilterActiveJornaleros.addEventListener('click', () => {
      const next = btnFilterActiveJornaleros.dataset.activeOnly !== 'true';
      btnFilterActiveJornaleros.dataset.activeOnly = next ? 'true' : 'false';
      btnFilterActiveJornaleros.classList.toggle('active', next);
      renderJornalerosTable();
    });
  }

  // 9. Configuración de Parámetros (Local + Supabase)
  const btnSaveParams = document.getElementById('btnSaveParamsConfig');
  if (btnSaveParams) {
    btnSaveParams.addEventListener('click', async () => {
      const tarifaVal = parseFloat(document.getElementById('cfgTarifaBase')?.value);
      if (!isNaN(tarifaVal) && tarifaVal >= 0) {
        APP_CONFIG.TARIFA_BASE = tarifaVal;
      }
      const tolRaw = document.getElementById('cfgToleranciaDuplicado')?.value;
      const tolVal = parseInt(tolRaw, 10);
      if (isNaN(tolVal) || tolVal < 0 || tolVal > 60000) {
        showToast('La tolerancia debe estar entre 0 y 60000 ms.', 'error');
        return;
      }
      APP_CONFIG.TOLERANCIA_DUPLICADO_MS = tolVal;

      const lineaVal = document.getElementById('cfgLineaEmpaque')?.value?.trim();
      if (lineaVal) {
        APP_CONFIG.LINEA_EMPAQUE = lineaVal;
      }

      localStorage.setItem('magaretto_tarifa_base', APP_CONFIG.TARIFA_BASE);
      localStorage.setItem('magaretto_tolerancia_dup', APP_CONFIG.TOLERANCIA_DUPLICADO_MS);
      localStorage.setItem('magaretto_linea', APP_CONFIG.LINEA_EMPAQUE);
      localStorage.setItem('vete_tarifa_base', APP_CONFIG.TARIFA_BASE);
      localStorage.setItem('vete_tolerancia_dup', APP_CONFIG.TOLERANCIA_DUPLICADO_MS);
      localStorage.setItem('vete_linea', APP_CONFIG.LINEA_EMPAQUE);

      const chkModoPrueba = document.getElementById('cfgModoPrueba');
      if (chkModoPrueba) {
        setTestMode(chkModoPrueba.checked, { syncCloud: false, silentToast: true });
      }

      const prevHtml = btnSaveParams.innerHTML;
      btnSaveParams.disabled = true;
      btnSaveParams.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Guardando...';
      let cloudSaved = false;
      try {
        if (typeof OperativeParamsConfig !== 'undefined') {
          cloudSaved = await OperativeParamsConfig.saveToSupabase();
        }
      } finally {
        btnSaveParams.disabled = false;
        btnSaveParams.innerHTML = prevHtml;
      }

      syncSettingsInputs();
      updateAllDashboardStats();
      const msVal = Number(APP_CONFIG.TOLERANCIA_DUPLICADO_MS);
      const tolDisplay = msVal === 0 ? '0 ms' : (msVal < 1000 ? `${msVal} ms` : `${(msVal / 1000).toFixed(1)} s`);
      if (cloudSaved) {
        showToast(`✅ Parámetros guardados en Supabase: Tolerancia ${tolDisplay}, Tarifa $${APP_CONFIG.TARIFA_BASE}.`, 'success');
      } else {
        showToast(`Parámetros guardados localmente (${tolDisplay}, sin conexión a Supabase).`, 'warning');
      }
    });
  }

  // Previsualización dinámica de milisegundos en tiempo real
  const elTolInput = document.getElementById('cfgToleranciaDuplicado');
  if (elTolInput) {
    elTolInput.addEventListener('input', () => {
      const elTolPreview = document.getElementById('cfgToleranciaPreview');
      if (elTolPreview) {
        const val = parseInt(elTolInput.value, 10);
        if (isNaN(val) || val < 0) {
          elTolPreview.textContent = '-';
        } else if (val === 0) {
          elTolPreview.textContent = '0 ms (Sin espera)';
        } else {
          elTolPreview.textContent = val < 1000 ? `${val} ms` : `${(val / 1000).toFixed(1)} s`;
        }
      }
    });
  }

  // 10. Diagnóstico y Pruebas en Configuración
  const btnTestSupabase = document.getElementById('btnTestSupabaseConnection');
  if (btnTestSupabase) {
    btnTestSupabase.addEventListener('click', async () => {
      showToast('Probando conexión con la base de datos...', 'warning');
      const ok = await DB.testConnection();
      if (ok) showToast('✅ Base de datos conectada en tiempo real.', 'success');
    });
  }

  const btnTestBeepSettings = document.getElementById('btnTestBeepSettings');
  if (btnTestBeepSettings) {
    btnTestBeepSettings.addEventListener('click', () => {
      if (typeof AudioPlayer !== 'undefined') AudioPlayer.playSuccessBeep();
      showToast('🔊 Beep emitido con éxito.', 'success');
    });
  }

  // 11. Control del Cartel Modal de Alerta de Duplicado
  const btnDismissDup = document.getElementById('btnDismissDuplicateAlert');
  const modalDup = document.getElementById('duplicateAlertModal');
  if (btnDismissDup) {
    btnDismissDup.addEventListener('click', () => dismissDuplicateAlertModal());
  }
  if (modalDup) {
    modalDup.addEventListener('click', (e) => {
      if (e.target === modalDup) dismissDuplicateAlertModal();
    });
  }
  document.addEventListener('keydown', (e) => {
    if ((e.key === 'Escape' || e.key === 'Enter') && modalDup && modalDup.style.display === 'flex') {
      if (e.key === 'Enter' && Date.now() - (modalDup._openedAt || 0) < 250) {
        return;
      }
      e.preventDefault();
      dismissDuplicateAlertModal();
    }
  });

  // 12. Inicializar Catálogo Configurable (Calidades, Calibres, Formato de Barra) y Envases de Jornada
  PickingCatalogConfig.init();
  PackingOptions.init();
  if (typeof BoxReturnManager !== 'undefined') {
    BoxReturnManager.init();
  }

  // 12B. Inicializar Gestor de Descarte Manual
  if (typeof DescarteManager !== 'undefined') {
    DescarteManager.init();
  }

  // 12C. Inicializar Tablero / Dashboard
  if (typeof DashboardManager !== 'undefined') {
    DashboardManager.init();
  }

  // 12C-1. Inicializar Historial de Cajas (Solo Administradores, paginado de 12 en 12)
  if (typeof BoxHistoryManager !== 'undefined') {
    BoxHistoryManager.init();
  }

  // 12C-1B. Inicializar Bandeja de Lecturas Observadas (Supabase directo, sin offline)
  if (typeof ObservedScansManager !== 'undefined') {
    ObservedScansManager.init();
  }

  // 12C-2. Inicializar Diseñador de Etiquetas e Impresión Térmica
  if (typeof LabelStudio !== 'undefined') {
    LabelStudio.init();
  }

  // 12D. Inicializar MODO DE PRUEBA (Aceptar cualquier código de barra)
  initTestModeControls();

  // Cargar escaneos del día
  DB.loadTodayScans();

  // Inicializar Gestor de Instalación PWA (Botón flotante en Celular y PC)
  PwaInstallManager.init();

  // Registro de Service Worker para PWA (Instalación en Celulares Android / iOS)
  if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js')
      .then((reg) => {
        console.log('PWA Service Worker registrado correctamente.');
        reg.update();
      })
      .catch((err) => console.warn('Error registrando Service Worker:', err));
  }
}

// Inicialización segura garantizada (si el DOM ya cargó, iniciar de inmediato)
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initializeApp);
} else {
  initializeApp();
}
