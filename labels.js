/**
 * ==============================================================================
 * MAGARETTO - GENERADOR DE CÓDIGOS DE BARRA (CODE 128) & DISEÑADOR DE ETIQUETAS
 * Impresión térmica directa (Driver Windows / TSPL2 / WebSerial) para SCH-TEC
 * ==============================================================================
 */

(function (global) {
  'use strict';

  // ----------------------------------------------------------------------------
  // 1. GENERADOR VECTORIAL CODE 128 (B/C AUTO) 100% OFFLINE
  // ----------------------------------------------------------------------------
  const CODE128_PATTERNS = [
    '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
    '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
    '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
    '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
    '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
    '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
    '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
    '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
    '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
    '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
    '114131', '311141', '411131', '211412', '211214', '211232', '2331112'
  ];

  const START_B = 104;
  const START_C = 105;
  const CODE_C = 99;
  const CODE_B = 100;
  const STOP_CODE = 106;

  function encodeCode128(rawText) {
    const text = String(rawText || '').replace(/[^\x20-\x7E]/g, '');
    if (!text) return null;

    const values = [];
    let i = 0;

    // Contar dígitos consecutivos desde el inicio
    const leadingDigitsMatch = text.match(/^\d+/);
    const leadingDigits = leadingDigitsMatch ? leadingDigitsMatch[0].length : 0;

    // Usar Start C si hay >= 4 dígitos al inicio o toda la cadena son >= 2 dígitos pares
    let mode = (leadingDigits >= 4 || (leadingDigits === text.length && text.length >= 2 && text.length % 2 === 0)) ? 'C' : 'B';
    values.push(mode === 'C' ? START_C : START_B);

    while (i < text.length) {
      if (mode === 'C') {
        const remainingDigits = (text.slice(i).match(/^\d+/) || [''])[0].length;
        if (remainingDigits >= 2) {
          values.push(parseInt(text.substr(i, 2), 10));
          i += 2;
        } else {
          values.push(CODE_B);
          mode = 'B';
        }
      } else {
        const remainingDigits = (text.slice(i).match(/^\d+/) || [''])[0].length;
        // Cambiar a Code C si hay 4 o más dígitos seguidos (par)
        if (remainingDigits >= 4) {
          if (remainingDigits % 2 === 1) {
            // Emitir 1 dígito en B para dejar cantidad par para C
            values.push(text.charCodeAt(i) - 32);
            i += 1;
          }
          values.push(CODE_C);
          mode = 'C';
        } else {
          values.push(text.charCodeAt(i) - 32);
          i += 1;
        }
      }
    }

    // Calcular dígito verificador módulo 103
    let checksum = values[0];
    for (let idx = 1; idx < values.length; idx++) {
      checksum += values[idx] * idx;
    }
    values.push(checksum % 103);
    values.push(STOP_CODE);

    // Convertir a secuencia de módulos (barras y espacios) con zona silenciosa ISO 15417 (>= 10X)
    const quietModules = 10;
    let totalModules = quietModules * 2;
    const bars = [];
    let x = quietModules;

    values.forEach(val => {
      const pattern = CODE128_PATTERNS[val];
      for (let p = 0; p < pattern.length; p++) {
        const w = parseInt(pattern[p], 10);
        const isBar = (p % 2 === 0);
        if (isBar) {
          bars.push({ x, w });
        }
        x += w;
        totalModules += w;
      }
    });

    return { text, bars, totalModules };
  }

  function renderCode128SVG(rawText, options = {}) {
    const encoded = encodeCode128(rawText);
    if (!encoded) {
      return '<svg viewBox="0 0 120 40" xmlns="http://www.w3.org/2000/svg"><text x="60" y="24" text-anchor="middle" font-size="10" fill="#666">Sin código</text></svg>';
    }

    const barHeight = options.barHeight || 48;
    const svgClass = options.className ? ` class="${options.className}"` : '';

    const rects = encoded.bars
      .map(b => `<rect x="${b.x}" y="0" width="${b.w}" height="${barHeight}" />`)
      .join('');

    return `<svg${svgClass} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${encoded.totalModules} ${barHeight}" preserveAspectRatio="none" shape-rendering="crispEdges"><rect x="0" y="0" width="${encoded.totalModules}" height="${barHeight}" fill="#FFFFFF"/><g fill="#000000">${rects}</g></svg>`;
  }

  function escapeXml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function escapeHtmlSafe(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function normalizeSearchText(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  }

  // ----------------------------------------------------------------------------
  // 2. ESTADO Y PERSISTENCIA DEL DISEÑADOR DE ETIQUETAS
  // ----------------------------------------------------------------------------
  const STORAGE_KEY_DESIGN = 'magaretto_label_design_v1';
  const STORAGE_KEY_TEMPLATES = 'magaretto_label_templates_v1';
  const STORAGE_KEY_DELETED_TEMPLATES = 'magaretto_label_deleted_templates_v1';
  const STORAGE_KEY_LEGACY_LAST_CORR = 'magaretto_label_last_correlativo_v1';
  const STORAGE_KEY_CORR_BY_EMP = 'magaretto_label_corr_by_emp_v2';

  const LABEL_SIZE_PRESETS = {
    '50x30_2col': { widthMm: 50, heightMm: 30, columns: 2, colGapMm: 2, paddingMm: 1.5, barcodeHeightMm: 14, fontScale: 'sm', subtitleText: '', showEnvase: false, showFecha: false, name: '50 × 30 mm (2 Columnas · 5×3 cm)' },
    '50x30':  { widthMm: 50,  heightMm: 30, columns: 1, colGapMm: 2, paddingMm: 1.5, barcodeHeightMm: 14, fontScale: 'sm', subtitleText: '', showEnvase: false, showFecha: false, name: '50 × 30 mm (1 Columna)' },
    '100x50': { widthMm: 100, heightMm: 50, columns: 1, colGapMm: 2, name: '100 × 50 mm (Caja Estándar)' },
    '100x70': { widthMm: 100, heightMm: 70, columns: 1, colGapMm: 2, name: '100 × 70 mm (Horizontal)' },
    '70x100': { widthMm: 70,  heightMm: 100, columns: 1, colGapMm: 2, name: '70 × 100 mm (Vertical)' },
    '80x50':  { widthMm: 80,  heightMm: 50, columns: 1, colGapMm: 2, name: '80 × 50 mm (Media)' },
    '60x40':  { widthMm: 60,  heightMm: 40, columns: 1, colGapMm: 2, name: '60 × 40 mm (Compacta)' },
    '50x25':  { widthMm: 50,  heightMm: 25, columns: 1, colGapMm: 2, paddingMm: 1, barcodeHeightMm: 9, fontScale: 'sm', subtitleText: '', showEnvase: false, showFecha: false, name: '50 × 25 mm (Chica)' }
  };

  const DEFAULT_DESIGN = {
    sizePreset: '50x30_2col',
    widthMm: 50,
    heightMm: 30,
    columns: 2,
    colGapMm: 2,
    paddingMm: 1.5,
    gapMm: 2,
    rotate90: false,
    useDriverPaper: false,
    layout: 'classic', // 'classic' | 'compact2col' | 'industrial'
    fontScale: 'sm',   // 'sm' | 'md' | 'lg'
    showBorder: false,
    showDividers: true,

    // Encabezado
    showHeader: true,
    headerText: 'MAGARETTO',
    subtitleText: '',

    // Variantes del código de barras
    showCalidad: true,
    calidadFormat: 'full',      // 'full' | 'short' | 'code_name'
    calidadStyle: 'inverted',   // 'inverted' | 'badge' | 'plain'

    showCalibre: true,
    calibreFormat: 'label',     // 'label' | 'cal_code' | 'code'

    showEmpacador: true,
    empacadorFormat: 'both',    // 'both' | 'code' | 'name' | 'lastname' | 'fullname' | 'full'
    showProductor: true,
    productorFormat: 'name',    // 'name' | 'razon_social' | 'first_name' | 'last_name'

    showEnvase: false,
    showCorrelativo: true,

    // Extras
    showFecha: false,
    showTurno: false,
    customText: '',

    // Código de barras
    barcodeHeightMm: 14,
    showBarcodeText: true
  };

  const DEFAULT_TEMPLATES = [];

  // ----------------------------------------------------------------------------
  // 3. CONTROLADOR PRINCIPAL: LabelStudio
  // ----------------------------------------------------------------------------
  const LabelStudio = {
    design: { ...DEFAULT_DESIGN },
    templates: [],
    deletedTemplateIds: [],
    correlativosByEmp: {},
    _isReservingCorrelativos: false,
    multiQualitySelection: {},
    multiCalibreSelection: {},
    _singleQtyBackup: 10,
    _empDropdownOpen: false,
    _empHighlightIdx: -1,
    _empCurrentMatches: [],
    _prodDropdownOpen: false,
    _prodHighlightIdx: -1,
    _prodCurrentMatches: [],
    batch: [],
    previewIndex: 0,
    mainTab: 'designer',
    auditSubTab: 'comparativa',
    auditLotes: [],
    auditReconciliation: [],
    auditDetailRows: [],
    auditDetailContext: null,
    auditDetailFilter: '',
    auditLoading: false,
    _auditRefreshTimer: null,
    initialized: false,

    getLocalDateStr(dateObj = new Date()) {
      const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
      if (isNaN(d.getTime())) return '';
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    },

    init() {
      try {
        localStorage.removeItem(STORAGE_KEY_LEGACY_LAST_CORR);
      } catch (_) {}
      this.loadDesign();
      this.loadTemplates();
      this.loadLocalCorrelativos();
      this.initAuditDefaults();
      this.bindEvents();
      this.bindAuditEvents();
      this.refreshVariantSelectors();
      this.syncDesignToControls();
      this.generateBatch();
      this.initialized = true;
      if (global.AppState && global.AppState.supabaseClient && global.AppState.supabaseConnected) {
        this.loadTemplatesFromSupabase();
        this.loadCorrelativosFromSupabase();
        if (global.AppState.activeTab === 'tab-labels' && this.mainTab && this.mainTab !== 'designer') {
          this.loadAuditData({ silent: true });
        }
      }
    },

    loadDesign() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY_DESIGN);
        if (raw) {
          this.design = { ...DEFAULT_DESIGN, ...JSON.parse(raw) };
        }
      } catch (e) {
        console.warn('Error cargando diseño de etiqueta:', e);
      }
    },

    saveDesign() {
      try {
        localStorage.setItem(STORAGE_KEY_DESIGN, JSON.stringify(this.design));
      } catch (e) {
        console.warn('Error guardando diseño de etiqueta:', e);
      }
    },

    loadTemplates() {
      try {
        const rawDel = localStorage.getItem(STORAGE_KEY_DELETED_TEMPLATES);
        const parsedDel = rawDel ? JSON.parse(rawDel) : [];
        this.deletedTemplateIds = Array.isArray(parsedDel) ? parsedDel.map(String) : [];
      } catch (_) {
        this.deletedTemplateIds = [];
      }
      const deletedSet = new Set(this.deletedTemplateIds);
      try {
        const raw = localStorage.getItem(STORAGE_KEY_TEMPLATES);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length > 0) {
            this.templates = parsed.filter(t => t && t.id && !deletedSet.has(String(t.id)));
            return;
          }
        }
      } catch (_) {}
      this.templates = JSON.parse(JSON.stringify(DEFAULT_TEMPLATES));
    },

    mergeDeletedIds(listA, listB) {
      const set = new Set();
      (Array.isArray(listA) ? listA : []).forEach(id => { if (id) set.add(String(id)); });
      (Array.isArray(listB) ? listB : []).forEach(id => { if (id) set.add(String(id)); });
      return Array.from(set).slice(-200);
    },

    mergeTemplatesList(primaryList, secondaryList, deletedIds = []) {
      const deletedSet = new Set((Array.isArray(deletedIds) ? deletedIds : []).map(String));
      const merged = [];
      const idxById = new Map();
      const pushOrUpdate = (tpl) => {
        if (!tpl || typeof tpl !== 'object' || !tpl.id) return;
        const idStr = String(tpl.id);
        if (deletedSet.has(idStr)) return;
        if (idxById.has(idStr)) {
          const existing = merged[idxById.get(idStr)];
          const existingTs = existing && existing.updatedAt ? Date.parse(existing.updatedAt) || 0 : 0;
          const nextTs = tpl.updatedAt ? Date.parse(tpl.updatedAt) || 0 : 0;
          if (nextTs >= existingTs) {
            merged[idxById.get(idStr)] = tpl;
          }
        } else {
          idxById.set(idStr, merged.length);
          merged.push(tpl);
        }
      };
      (Array.isArray(primaryList) ? primaryList : []).forEach(pushOrUpdate);
      (Array.isArray(secondaryList) ? secondaryList : []).forEach(pushOrUpdate);
      return merged;
    },

    saveLocalTemplates() {
      try {
        localStorage.setItem(STORAGE_KEY_TEMPLATES, JSON.stringify(this.templates));
        localStorage.setItem(STORAGE_KEY_DELETED_TEMPLATES, JSON.stringify(this.deletedTemplateIds || []));
      } catch (_) {}
    },

    saveTemplates(options = {}) {
      this.saveLocalTemplates();
      return this.saveTemplatesToSupabase(options);
    },

    async saveTemplatesToSupabase(options = {}) {
      const client = global.AppState && global.AppState.supabaseClient;
      const connected = global.AppState && global.AppState.supabaseConnected;
      if (!client || !connected) return false;
      try {
        let finalList = Array.isArray(this.templates) ? [...this.templates] : [];
        let finalDeletedIds = Array.isArray(this.deletedTemplateIds) ? [...this.deletedTemplateIds] : [];
        if (!options.skipReadMerge) {
          try {
            const { data } = await client
              .from('configuracion')
              .select('id, nombre_empresa')
              .eq('id', 'label_templates_v1')
              .maybeSingle();
            if (data && data.nombre_empresa) {
              const parsed = JSON.parse(data.nombre_empresa);
              if (parsed && Array.isArray(parsed.templates)) {
                finalDeletedIds = this.mergeDeletedIds(finalDeletedIds, parsed.deletedIds);
                finalList = this.mergeTemplatesList(parsed.templates, finalList, finalDeletedIds);
                this.deletedTemplateIds = finalDeletedIds;
                this.templates = finalList;
                this.saveLocalTemplates();
                this.renderTemplateSelect();
              }
            }
          } catch (_) {}
        } else {
          const delSet = new Set(finalDeletedIds.map(String));
          finalList = finalList.filter(t => t && t.id && !delSet.has(String(t.id)));
        }

        const { error } = await client
          .from('configuracion')
          .upsert({
            id: 'label_templates_v1',
            nombre_empresa: JSON.stringify({
              templates: finalList,
              deletedIds: finalDeletedIds,
              updatedAt: new Date().toISOString()
            }),
            updated_at: new Date().toISOString()
          });
        if (error) {
          console.warn('Error guardando plantillas en Supabase:', error);
          return false;
        }
        return true;
      } catch (e) {
        console.warn('Error guardando plantillas en Supabase:', e);
        return false;
      }
    },

    handleRemoteUpdate(rawVal) {
      if (!rawVal) return;
      try {
        const parsed = typeof rawVal === 'string' ? JSON.parse(rawVal) : rawVal;
        if (parsed && Array.isArray(parsed.templates)) {
          const remoteDeleted = Array.isArray(parsed.deletedIds) ? parsed.deletedIds : [];
          this.deletedTemplateIds = this.mergeDeletedIds(this.deletedTemplateIds, remoteDeleted);
          const delSet = new Set(this.deletedTemplateIds.map(String));
          const sel = document.getElementById('lblTemplateSelect');
          const selectedBefore = sel ? String(sel.value || '') : '';

          // La lista remota es autoritativa para altas, ediciones y eliminaciones globales
          this.templates = parsed.templates.filter(t => t && t.id && !delSet.has(String(t.id)));
          this.saveLocalTemplates();
          this.renderTemplateSelect();

          if (selectedBefore) {
            const updatedSelected = this.templates.find(t => String(t.id) === selectedBefore);
            if (!updatedSelected) {
              if (sel) sel.value = '';
              this.syncTemplateActionButtons();
              if (typeof global.showToast === 'function') {
                global.showToast('La plantilla seleccionada fue eliminada por otro usuario.', 'info');
              }
            } else if (updatedSelected.design) {
              this.design = { ...DEFAULT_DESIGN, ...updatedSelected.design };
              this.saveDesign();
              this.syncDesignToControls();
              this.renderPreview();
            }
          }
        }
      } catch (e) {
        console.warn('Error procesando actualización remota de plantillas:', e);
      }
    },

    async loadTemplatesFromSupabase() {
      const client = global.AppState && global.AppState.supabaseClient;
      const connected = global.AppState && global.AppState.supabaseConnected;
      if (!client || !connected) return;
      try {
        const { data, error } = await client
          .from('configuracion')
          .select('id, nombre_empresa')
          .eq('id', 'label_templates_v1')
          .maybeSingle();

        const parsedRemote = (!error && data && data.nombre_empresa) ? JSON.parse(data.nombre_empresa) : null;
        const remoteTemplates = (parsedRemote && Array.isArray(parsedRemote.templates)) ? parsedRemote.templates : [];
        const remoteDeletedIds = (parsedRemote && Array.isArray(parsedRemote.deletedIds)) ? parsedRemote.deletedIds : [];
        this.deletedTemplateIds = this.mergeDeletedIds(this.deletedTemplateIds, remoteDeletedIds);
        const delSet = new Set(this.deletedTemplateIds.map(String));

        const localTemplates = (Array.isArray(this.templates) ? this.templates : []).filter(t => t && t.id && !delSet.has(String(t.id)));
        const remoteIds = new Set(remoteTemplates.map(t => String(t?.id || '')));
        const hasLocalOnly = localTemplates.some(t => t && t.id && !remoteIds.has(String(t.id)));
        const merged = this.mergeTemplatesList(remoteTemplates, localTemplates, this.deletedTemplateIds);

        if (parsedRemote || merged.length > 0) {
          this.templates = merged;
          this.saveLocalTemplates();
          this.renderTemplateSelect();
        }
        // Si este equipo tenía plantillas nuevas localmente (no eliminadas), subirlas para todos
        if (hasLocalOnly && merged.length > 0) {
          await this.saveTemplatesToSupabase({ skipReadMerge: true });
        }
      } catch (e) {
        console.warn('Error cargando plantillas desde Supabase:', e);
      }
    },

    normalizeEmpCode(raw) {
      const clean = String(raw || '').trim().toUpperCase();
      if (!clean) return '0101';
      if (/^[0-9]+$/.test(clean) && clean.length < 4) return clean.padStart(4, '0');
      return clean;
    },

    getSelectedEmpCode() {
      const empSelVal = document.getElementById('lblVarEmpacador')?.value || '0101';
      const manualEmpVal = document.getElementById('lblVarEmpacadorManual')?.value || '0101';
      const raw = empSelVal === '__MANUAL__' ? manualEmpVal : empSelVal;
      return this.normalizeEmpCode(raw);
    },

    loadLocalCorrelativos() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY_CORR_BY_EMP);
        const parsed = raw ? JSON.parse(raw) : null;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const clean = {};
          Object.keys(parsed).forEach(k => {
            const val = parseInt(parsed[k], 10);
            if (!isNaN(val) && val >= 0) clean[this.normalizeEmpCode(k)] = val;
          });
          this.correlativosByEmp = clean;
          return;
        }
      } catch (_) {}
      this.correlativosByEmp = {};
    },

    saveLocalCorrelativos() {
      try {
        localStorage.setItem(STORAGE_KEY_CORR_BY_EMP, JSON.stringify(this.correlativosByEmp || {}));
      } catch (_) {}
    },

    getEmployeeLastCorrelativo(empCode) {
      const key = this.normalizeEmpCode(empCode || this.getSelectedEmpCode());
      const val = parseInt(this.correlativosByEmp[key], 10);
      return (!isNaN(val) && val >= 0) ? val : 0;
    },

    getNextCorrelativoForEmployee(empCode) {
      return this.getEmployeeLastCorrelativo(empCode) + 1;
    },

    async loadCorrelativosFromSupabase() {
      const client = global.AppState && global.AppState.supabaseClient;
      const connected = global.AppState && global.AppState.supabaseConnected;
      if (!client || !connected) return;
      try {
        const { data, error } = await client
          .from('etiquetas_correlativos_empleado')
          .select('codigo_empleado, ultimo_correlativo');
        if (error) {
          console.warn('Error cargando correlativos de etiquetas desde Supabase:', error);
          return;
        }
        const remoteMap = {};
        (data || []).forEach(row => {
          if (!row || !row.codigo_empleado) return;
          const val = parseInt(row.ultimo_correlativo, 10);
          remoteMap[this.normalizeEmpCode(row.codigo_empleado)] = (!isNaN(val) && val >= 0) ? val : 0;
        });
        this.correlativosByEmp = remoteMap;
        this.saveLocalCorrelativos();
        if (this.initialized && !this._isReservingCorrelativos) {
          this.generateBatch();
        } else {
          this.syncCorrelativoInputUI();
        }
      } catch (e) {
        console.warn('Error cargando correlativos de etiquetas desde Supabase:', e);
      }
    },

    handleRemoteCorrelativoUpdate(payload) {
      if (!payload) return;
      if (payload.eventType === 'DELETE') {
        const oldCode = payload.old && payload.old.codigo_empleado ? this.normalizeEmpCode(payload.old.codigo_empleado) : '';
        if (oldCode) {
          delete this.correlativosByEmp[oldCode];
        } else {
          this.loadCorrelativosFromSupabase();
          return;
        }
      } else if (payload.new && payload.new.codigo_empleado) {
        const code = this.normalizeEmpCode(payload.new.codigo_empleado);
        const val = parseInt(payload.new.ultimo_correlativo, 10);
        this.correlativosByEmp[code] = (!isNaN(val) && val >= 0) ? val : 0;
      } else {
        this.loadCorrelativosFromSupabase();
        return;
      }
      this.saveLocalCorrelativos();
      if (this.initialized && !this._isReservingCorrelativos) {
        this.generateBatch();
      } else {
        this.syncCorrelativoInputUI();
      }
    },

    syncCorrelativoInputUI(batchItems = null) {
      const empCode = this.getSelectedEmpCode();
      const lastUsed = this.getEmployeeLastCorrelativo(empCode);
      const nextStart = lastUsed + 1;
      const inpCorr = document.getElementById('lblVarCorrelativoStart');
      if (inpCorr) {
        inpCorr.value = nextStart;
        inpCorr.readOnly = true;
      }
      const hintEl = document.getElementById('lblVarCorrelativoHint');
      if (hintEl) {
        const items = Array.isArray(batchItems) ? batchItems : this.batch;
        if (items && items.length > 0) {
          const firstCorr = items[0].correlativo;
          const lastCorr = items[items.length - 1].correlativo;
          hintEl.textContent = `Último emitido: ${lastUsed} · Lote actual: #${firstCorr} → #${lastCorr}`;
        } else {
          hintEl.textContent = `Último emitido: ${lastUsed} · Próximo: #${String(nextStart).padStart(4, '0')}`;
        }
      }
    },

    // Poblar selectores de variantes desde PickingCatalogConfig y AppState.employees
    refreshVariantSelectors() {
      const catalog = global.PickingCatalogConfig;
      const employees = (global.AppState && Array.isArray(global.AppState.employees)) ? global.AppState.employees : [];

      // 1. Calidades
      const selQual = document.getElementById('lblVarCalidad');
      if (selQual && catalog) {
        const prev = selQual.value;
        const activeQuals = catalog.getActiveQualities();
        selQual.innerHTML = activeQuals.map(q =>
          `<option value="${escapeHtmlSafe(q.code)}">${escapeHtmlSafe(q.code)} — ${escapeHtmlSafe(q.name)}</option>`
        ).join('') + '<option value="__ALL__">Todas las calidades activas</option>';
        if (prev && [...selQual.options].some(o => o.value === prev)) selQual.value = prev;
      }

      // 2. Calibres
      const selCal = document.getElementById('lblVarCalibre');
      if (selCal && catalog) {
        const prev = selCal.value;
        const activeCals = catalog.getActiveCalibres();
        selCal.innerHTML = activeCals.map(c =>
          `<option value="${escapeHtmlSafe(c.code)}">${escapeHtmlSafe(c.code)} — ${escapeHtmlSafe(c.label)}</option>`
        ).join('') + '<option value="00">00 — Sin Calibre</option><option value="__ALL__">Todos los calibres activos</option>';
        if (prev && [...selCal.options].some(o => o.value === prev)) selCal.value = prev;
      }

      // 2b. Listas de selección múltiple (cuando se elige "Todas las calidades activas" / "Todos los calibres activos")
      this.renderMultiSelectors();

      // 3. Empacadores (Buscador unificado y flexible por código, nombre o apellido)
      const selEmp = document.getElementById('lblVarEmpacador');
      if (selEmp) {
        const activeEmps = this.getActiveEmployeesSorted();
        const prev = selEmp.value;
        const isExisting = prev && (
          prev === '__MANUAL__' ||
          activeEmps.some(e => this.normalizeEmpCode(e.codigo_empleado) === this.normalizeEmpCode(prev))
        );
        if (!isExisting) {
          selEmp.value = activeEmps[0] ? activeEmps[0].codigo_empleado : '0101';
        }
        this.syncEmpacadorSearchDisplay();
        if (this._empDropdownOpen) {
          const srch = document.getElementById('lblVarEmpacadorSearch');
          this.renderEmpacadorDropdown(srch ? srch.value : '');
        }
        this.toggleManualEmpacadorInput();
      }

      // 4. Correlativo inicial automático del empleado seleccionado (solo lectura)
      this.syncCorrelativoInputUI();

      // 5. Plantillas guardadas
      this.renderTemplateSelect();

      // 6. Selector de filtro de empacador para historial y conciliación
      this.refreshAuditEmpFilter();

      // 7. Buscador flexible de productor para etiqueta
      const selProd = document.getElementById('lblVarProductor');
      if (selProd) {
        const prevProd = String(selProd.value || '').trim();
        const activeProds = this.getActiveProducersSorted();
        if (prevProd && !activeProds.some(p => String(p.id) === prevProd)) {
          selProd.value = '';
        }
        this.syncProductorSearchDisplay();
        if (this._prodDropdownOpen) {
          const srchProd = document.getElementById('lblVarProductorSearch');
          this.renderProductorDropdown(srchProd ? srchProd.value : '');
        }
      }
    },

    getActiveProducersSorted() {
      const producers = (global.AppState && global.AppState.finca && Array.isArray(global.AppState.finca.productores))
        ? global.AppState.finca.productores
        : [];
      return producers
        .filter(p => p && p.activo !== false)
        .slice()
        .sort((a, b) => String(a.nombre || '').localeCompare(String(b.nombre || ''), 'es', { sensitivity: 'base' }));
    },

    getProductorDisplayLabel() {
      const selProd = document.getElementById('lblVarProductor');
      const val = selProd ? String(selProd.value || '').trim() : '';
      if (val) {
        const found = this.getActiveProducersSorted().find(p => String(p.id) === val);
        if (found) {
          return found.razon_social ? `${found.nombre} — ${found.razon_social}` : (found.nombre || val);
        }
      }
      const activeProd = (global.ProducerModule && typeof global.ProducerModule.getActiveProducer === 'function')
        ? global.ProducerModule.getActiveProducer()
        : null;
      return activeProd && activeProd.nombre
        ? `Automático · En proceso (${activeProd.nombre})`
        : 'Automático · Sin productor asignado';
    },

    syncProductorSearchDisplay() {
      const searchEl = document.getElementById('lblVarProductorSearch');
      if (searchEl && !this._prodDropdownOpen) {
        searchEl.value = this.getProductorDisplayLabel();
      }
    },

    filterProducerMatches(rawQuery = '') {
      const activeProds = this.getActiveProducersSorted();
      const normQ = normalizeSearchText(rawQuery);
      const activeProd = (global.ProducerModule && typeof global.ProducerModule.getActiveProducer === 'function')
        ? global.ProducerModule.getActiveProducer()
        : null;
      const autoTitle = activeProd && activeProd.nombre
        ? `Automático · En proceso (${activeProd.nombre})`
        : 'Automático · Sin productor asignado';

      const matches = [];
      const autoHaystack = normalizeSearchText(`automatico en proceso ${activeProd?.nombre || ''} ${activeProd?.razon_social || ''}`);
      const tokens = normQ ? normQ.split(' ').filter(Boolean) : [];
      if (!normQ || tokens.every(tok => autoHaystack.includes(tok))) {
        matches.push({ type: 'auto', title: autoTitle, activeName: activeProd?.nombre || '', score: -1 });
      }

      activeProds.forEach(prod => {
        const normName = normalizeSearchText(prod.nombre || '');
        const normRs = normalizeSearchText(prod.razon_social || '');
        const normTel = normalizeSearchText(prod.telefono || '');
        const normCuit = normalizeSearchText(prod.cuit_dni || '');
        const words = `${normName} ${normRs}`.split(' ').filter(Boolean);
        const haystack = `${normName} ${normRs} ${normTel} ${normCuit}`;

        if (tokens.length > 0 && !tokens.every(tok => haystack.includes(tok))) {
          return;
        }

        let score = 2;
        if (!normQ) score = 0;
        else if (normName.startsWith(normQ) || normRs.startsWith(normQ)) score = 0;
        else if (tokens.every(tok => words.some(w => w.startsWith(tok)))) score = 1;

        matches.push({ type: 'prod', prod, score });
      });

      matches.sort((a, b) => {
        if (a.type === 'auto') return -1;
        if (b.type === 'auto') return 1;
        if (a.score !== b.score) return a.score - b.score;
        return String(a.prod.nombre || '').localeCompare(String(b.prod.nombre || ''), 'es', { sensitivity: 'base' });
      });

      return matches;
    },

    renderProductorDropdown(rawQuery = '') {
      const dropdown = document.getElementById('lblVarProductorDropdown');
      if (!dropdown) return;

      const selectedVal = String(document.getElementById('lblVarProductor')?.value || '').trim();
      const options = this.filterProducerMatches(rawQuery);
      this._prodCurrentMatches = options;
      if (this._prodHighlightIdx >= options.length) {
        this._prodHighlightIdx = options.length > 0 ? 0 : -1;
      }

      if (options.length === 0) {
        dropdown.innerHTML = `<div class="lbl-emp-empty">Sin coincidencias para "${escapeHtmlSafe(rawQuery)}". Probá otro nombre o razón social.</div>`;
        return;
      }

      dropdown.innerHTML = options.map((opt, idx) => {
        const isActive = idx === this._prodHighlightIdx;
        if (opt.type === 'auto') {
          const isSelected = !selectedVal;
          return `
            <button type="button" class="lbl-emp-option${isSelected ? ' selected' : ''}${isActive ? ' active' : ''}" role="option" aria-selected="${isSelected}" data-prod-idx="${idx}">
              <span class="lbl-emp-option-name"><i class="fa-solid fa-rotate" style="margin-right:6px;"></i>${escapeHtmlSafe(opt.title)}</span>
              <span class="lbl-emp-option-code">Auto</span>
            </button>
          `;
        }
        const p = opt.prod;
        const isSelected = selectedVal && String(p.id) === selectedVal;
        const subBadge = p.razon_social ? escapeHtmlSafe(p.razon_social) : 'Productor';
        return `
          <button type="button" class="lbl-emp-option${isSelected ? ' selected' : ''}${isActive ? ' active' : ''}" role="option" aria-selected="${isSelected}" data-prod-idx="${idx}">
            <span class="lbl-emp-option-name">${escapeHtmlSafe(p.nombre || '')}</span>
            <span class="lbl-emp-option-code">${subBadge}</span>
          </button>
        `;
      }).join('');
    },

    openProductorDropdown(filterQuery = '') {
      const dropdown = document.getElementById('lblVarProductorDropdown');
      const searchEl = document.getElementById('lblVarProductorSearch');
      if (!dropdown) return;
      this._prodDropdownOpen = true;
      this._prodHighlightIdx = 0;
      this.renderProductorDropdown(filterQuery);
      dropdown.style.display = 'block';
      if (searchEl) searchEl.setAttribute('aria-expanded', 'true');
    },

    closeProductorDropdown(restoreDisplay = true) {
      const dropdown = document.getElementById('lblVarProductorDropdown');
      const searchEl = document.getElementById('lblVarProductorSearch');
      this._prodDropdownOpen = false;
      this._prodHighlightIdx = -1;
      if (dropdown) dropdown.style.display = 'none';
      if (searchEl) searchEl.setAttribute('aria-expanded', 'false');
      if (restoreDisplay) this.syncProductorSearchDisplay();
    },

    selectProductorOption(opt) {
      const selProd = document.getElementById('lblVarProductor');
      if (!selProd || !opt) return;
      selProd.value = opt.type === 'prod' && opt.prod ? String(opt.prod.id) : '';
      this.closeProductorDropdown(true);
      this.generateBatch();
    },

    getEmployeeFirstName(empObj, empCode = '') {
      if (empObj && typeof empObj === 'object') {
        const first = String(empObj.nombre || '').trim();
        if (first) return first;
        const full = String(empObj.nombre_completo || '').trim();
        if (full) {
          const tokens = full.split(/\s+/).filter(Boolean);
          return tokens[0] || full;
        }
      }
      return empCode ? `Empacador ${empCode}` : 'Empacador';
    },

    getEmployeeLastName(empObj, empCode = '') {
      if (empObj && typeof empObj === 'object') {
        const last = String(empObj.apellido || '').trim();
        if (last) return last;
        const full = String(empObj.nombre_completo || '').trim();
        if (full) {
          const tokens = full.split(/\s+/).filter(Boolean);
          if (tokens.length > 1) return tokens.slice(1).join(' ');
        }
      }
      return '';
    },

    getSelectedProducerObject() {
      const selProd = document.getElementById('lblVarProductor');
      const selVal = selProd ? String(selProd.value || '').trim() : '';
      if (selVal) {
        const producers = (global.AppState && global.AppState.finca && Array.isArray(global.AppState.finca.productores))
          ? global.AppState.finca.productores
          : [];
        const found = producers.find(p => p && String(p.id) === selVal);
        if (found) return found;
      }
      const activeProd = (global.ProducerModule && typeof global.ProducerModule.getActiveProducer === 'function')
        ? global.ProducerModule.getActiveProducer()
        : null;
      return activeProd || null;
    },

    formatProducerNameParts(prodObj) {
      if (!prodObj || typeof prodObj !== 'object') {
        return { fullName: '', razonSocial: '', firstName: '', lastName: '' };
      }
      const fullName = String(prodObj.nombre || '').trim();
      const razonSocial = String(prodObj.razon_social || '').trim();
      const explicitFirst = String(prodObj.nombre_pila || '').trim();
      const explicitLast = String(prodObj.apellido || '').trim();
      if (explicitFirst || explicitLast) {
        return {
          fullName: fullName || [explicitFirst, explicitLast].filter(Boolean).join(' '),
          razonSocial: razonSocial || fullName,
          firstName: explicitFirst || fullName,
          lastName: explicitLast || fullName
        };
      }
      const tokens = fullName.split(/\s+/).filter(Boolean);
      let firstName = fullName;
      let lastName = fullName;
      if (tokens.length >= 2) {
        const normRs = normalizeSearchText(razonSocial);
        const normFirstTok = normalizeSearchText(tokens[0]);
        const normLastTok = normalizeSearchText(tokens[tokens.length - 1]);
        // Si la primera palabra coincide con la razón social (ej: "Morgani Emanuel" / RAZON SOCIAL "MORGANI"), es Apellido + Nombre
        if (normRs && normFirstTok === normRs && normLastTok !== normRs) {
          lastName = tokens[0];
          firstName = tokens.slice(1).join(' ');
        } else {
          firstName = tokens.slice(0, -1).join(' ');
          lastName = tokens[tokens.length - 1];
        }
      }
      return {
        fullName,
        razonSocial: razonSocial || fullName,
        firstName,
        lastName
      };
    },

    getSelectedProducerName() {
      const prodObj = this.getSelectedProducerObject();
      return prodObj && prodObj.nombre ? String(prodObj.nombre).trim() : '';
    },

    resolveEmpacadorText(item, format, useDot = true) {
      const sep = useDot ? ' · ' : ' ';
      const first = item.empFirstName || item.empName || '';
      const last = item.empLastName || first;
      const fullName = item.empName || [item.empFirstName, item.empLastName].filter(Boolean).join(' ');
      if (format === 'code') return `EMP ${item.empCode}`;
      if (format === 'name') return first;
      if (format === 'lastname') return last;
      if (format === 'fullname') return fullName;
      if (format === 'full') return `${item.empCode}${sep}${fullName}`;
      return `${item.empCode}${sep}${first}`;
    },

    resolveProducerText(item, format) {
      const full = String(item.producerName || '').trim();
      if (!full && !item.producerRazonSocial) return '';
      if (format === 'razon_social') return String(item.producerRazonSocial || full).trim();
      if (format === 'first_name') return String(item.producerFirstName || full).trim();
      if (format === 'last_name') return String(item.producerLastName || full).trim();
      return full;
    },

    getActiveEmployeesSorted() {
      const employees = (global.AppState && Array.isArray(global.AppState.employees)) ? global.AppState.employees : [];
      return employees
        .filter(e => e && e.activo !== false && String(e.tipo_personal || 'empacador').toLowerCase() !== 'jornalizado')
        .slice()
        .sort((a, b) => String(a.codigo_empleado || '').localeCompare(String(b.codigo_empleado || ''), undefined, { numeric: true }));
    },

    findEmployeeByCode(rawCode) {
      const target = this.normalizeEmpCode(rawCode);
      return this.getActiveEmployeesSorted().find(e => this.normalizeEmpCode(e.codigo_empleado) === target) || null;
    },

    getEmpacadorDisplayLabel() {
      const selEmp = document.getElementById('lblVarEmpacador');
      const val = selEmp ? selEmp.value : '';
      if (val === '__MANUAL__') {
        const manualVal = document.getElementById('lblVarEmpacadorManual')?.value || '0101';
        return `Manual — ${this.normalizeEmpCode(manualVal)}`;
      }
      const emp = this.findEmployeeByCode(val) || this.getActiveEmployeesSorted()[0];
      if (!emp) return this.normalizeEmpCode(val || '0101');
      return `${emp.codigo_empleado} — ${emp.nombre_completo}`;
    },

    syncEmpacadorSearchDisplay() {
      const searchEl = document.getElementById('lblVarEmpacadorSearch');
      if (searchEl && !this._empDropdownOpen) {
        searchEl.value = this.getEmpacadorDisplayLabel();
      }
    },

    filterEmployeeMatches(rawQuery = '') {
      const activeEmps = this.getActiveEmployeesSorted();
      const normQ = normalizeSearchText(rawQuery);
      if (!normQ) {
        return activeEmps.map(emp => ({ type: 'emp', emp, score: 0 }));
      }

      const tokens = normQ.split(' ').filter(Boolean);
      const qNoZeros = normQ.replace(/^0+(?=\d)/, '');

      const matches = [];
      activeEmps.forEach(emp => {
        const rawCode = String(emp.codigo_empleado || '').trim();
        const codeLower = normalizeSearchText(rawCode);
        const normCodeLower = normalizeSearchText(this.normalizeEmpCode(rawCode));
        const codeNoZeros = codeLower.replace(/^0+(?=\d)/, '');
        const normName = normalizeSearchText([emp.nombre_completo, emp.nombre, emp.apellido].filter(Boolean).join(' '));
        const normDni = normalizeSearchText(emp.dni_rut || '');
        const nameWords = normName.split(' ').filter(Boolean);
        const haystack = `${normCodeLower} ${codeNoZeros} ${normName} ${normDni}`;

        // Todos los términos buscados deben coincidir en cualquier orden (código, nombre, apellido o DNI)
        const allMatch = tokens.every(tok => {
          const tokNoZeros = tok.replace(/^0+(?=\d)/, '');
          return haystack.includes(tok) || (tokNoZeros && (codeNoZeros.includes(tokNoZeros) || normCodeLower.includes(tokNoZeros)));
        });
        if (!allMatch) return;

        let score = 3;
        if (normCodeLower === normQ || codeNoZeros === qNoZeros) {
          score = 0;
        } else if (normCodeLower.startsWith(normQ) || codeNoZeros.startsWith(qNoZeros)) {
          score = 1;
        } else if (tokens.every(tok => nameWords.some(w => w.startsWith(tok)) || codeNoZeros.startsWith(tok.replace(/^0+(?=\d)/, '')))) {
          score = 2;
        }

        matches.push({ type: 'emp', emp, score });
      });

      matches.sort((a, b) => {
        if (a.score !== b.score) return a.score - b.score;
        return String(a.emp.codigo_empleado || '').localeCompare(String(b.emp.codigo_empleado || ''), undefined, { numeric: true });
      });

      return matches;
    },

    renderEmpacadorDropdown(rawQuery = '') {
      const dropdown = document.getElementById('lblVarEmpacadorDropdown');
      if (!dropdown) return;

      const selectedVal = document.getElementById('lblVarEmpacador')?.value || '';
      const normSelected = selectedVal && selectedVal !== '__MANUAL__' ? this.normalizeEmpCode(selectedVal) : '';
      const matches = this.filterEmployeeMatches(rawQuery);

      const cleanAlnum = String(rawQuery || '').trim().replace(/[^0-9A-Za-z]/g, '').toUpperCase();
      const options = [...matches];
      if (cleanAlnum && cleanAlnum.length <= 6 && !this.findEmployeeByCode(cleanAlnum)) {
        options.push({ type: 'manual', manualCode: this.normalizeEmpCode(cleanAlnum), score: 99 });
      } else if (!rawQuery) {
        options.push({ type: 'manual_prompt', score: 99 });
      }

      this._empCurrentMatches = options;
      if (this._empHighlightIdx >= options.length) {
        this._empHighlightIdx = options.length > 0 ? 0 : -1;
      }

      if (options.length === 0) {
        dropdown.innerHTML = `<div class="lbl-emp-empty">Sin coincidencias para "${escapeHtmlSafe(rawQuery)}". Probá otro código, nombre o apellido.</div>`;
        return;
      }

      dropdown.innerHTML = options.map((opt, idx) => {
        const isActive = idx === this._empHighlightIdx;
        if (opt.type === 'emp') {
          const e = opt.emp;
          const isSelected = normSelected && this.normalizeEmpCode(e.codigo_empleado) === normSelected;
          return `
            <button type="button" class="lbl-emp-option${isSelected ? ' selected' : ''}${isActive ? ' active' : ''}" role="option" aria-selected="${isSelected}" data-emp-idx="${idx}">
              <span class="lbl-emp-option-name">${escapeHtmlSafe(e.nombre_completo)}</span>
              <span class="lbl-emp-option-code">${escapeHtmlSafe(e.codigo_empleado)}</span>
            </button>
          `;
        }
        if (opt.type === 'manual') {
          return `
            <button type="button" class="lbl-emp-option${isActive ? ' active' : ''}" role="option" data-emp-idx="${idx}">
              <span class="lbl-emp-option-name"><i class="fa-solid fa-keyboard" style="margin-right:6px;"></i>Usar código manual "${escapeHtmlSafe(opt.manualCode)}"</span>
              <span class="lbl-emp-option-code">${escapeHtmlSafe(opt.manualCode)}</span>
            </button>
          `;
        }
        return `
          <button type="button" class="lbl-emp-option${selectedVal === '__MANUAL__' ? ' selected' : ''}${isActive ? ' active' : ''}" role="option" data-emp-idx="${idx}">
            <span class="lbl-emp-option-name"><i class="fa-solid fa-keyboard" style="margin-right:6px;"></i>Ingresar código manual...</span>
            <span class="lbl-emp-option-code">Manual</span>
          </button>
        `;
      }).join('');
    },

    openEmpacadorDropdown(filterQuery = '') {
      const dropdown = document.getElementById('lblVarEmpacadorDropdown');
      const searchEl = document.getElementById('lblVarEmpacadorSearch');
      if (!dropdown) return;
      this._empDropdownOpen = true;
      this._empHighlightIdx = 0;
      this.renderEmpacadorDropdown(filterQuery);
      dropdown.style.display = 'block';
      if (searchEl) searchEl.setAttribute('aria-expanded', 'true');
    },

    closeEmpacadorDropdown(restoreDisplay = true) {
      const dropdown = document.getElementById('lblVarEmpacadorDropdown');
      const searchEl = document.getElementById('lblVarEmpacadorSearch');
      this._empDropdownOpen = false;
      this._empHighlightIdx = -1;
      if (dropdown) dropdown.style.display = 'none';
      if (searchEl) searchEl.setAttribute('aria-expanded', 'false');
      if (restoreDisplay) this.syncEmpacadorSearchDisplay();
    },

    selectEmpacadorOption(opt) {
      const selEmp = document.getElementById('lblVarEmpacador');
      const manualInput = document.getElementById('lblVarEmpacadorManual');
      if (!selEmp || !opt) return;

      if (opt.type === 'emp') {
        selEmp.value = opt.emp.codigo_empleado;
      } else if (opt.type === 'manual') {
        selEmp.value = '__MANUAL__';
        if (manualInput) manualInput.value = opt.manualCode;
      } else if (opt.type === 'manual_prompt') {
        selEmp.value = '__MANUAL__';
      }

      this.toggleManualEmpacadorInput();
      this.closeEmpacadorDropdown(true);
      this.generateBatch();

      if (opt.type === 'manual_prompt' && manualInput) {
        setTimeout(() => { manualInput.focus(); manualInput.select(); }, 30);
      }
    },

    toggleManualEmpacadorInput() {
      const selEmp = document.getElementById('lblVarEmpacador');
      const wrapManual = document.getElementById('lblVarEmpacadorManualWrap');
      if (!selEmp || !wrapManual) return;
      wrapManual.style.display = selEmp.value === '__MANUAL__' ? 'block' : 'none';
    },

    renderTemplateSelect() {
      const sel = document.getElementById('lblTemplateSelect');
      if (!sel) return;
      const prev = sel.value;
      sel.innerHTML = '<option value="">— Seleccionar plantilla —</option>' +
        this.templates.map(t => `<option value="${escapeHtmlSafe(t.id)}">${escapeHtmlSafe(t.name)}</option>`).join('');
      if (prev && this.templates.some(t => String(t.id) === String(prev))) {
        sel.value = prev;
      }
      this.syncTemplateActionButtons();
    },

    syncTemplateActionButtons() {
      const sel = document.getElementById('lblTemplateSelect');
      const hasSel = Boolean(sel && sel.value && this.templates.some(t => String(t.id) === String(sel.value)));
      const btnEdit = document.getElementById('lblBtnEditTemplate');
      const btnDel = document.getElementById('lblBtnDeleteTemplate');
      if (btnEdit) btnEdit.disabled = !hasSel;
      if (btnDel) btnDel.disabled = !hasSel;
    },

    async editSelectedTemplate() {
      const sel = document.getElementById('lblTemplateSelect');
      const targetId = sel ? String(sel.value || '') : '';
      const idx = this.templates.findIndex(t => String(t.id) === targetId);
      if (idx < 0) {
        if (typeof global.showToast === 'function') global.showToast('Seleccioná una plantilla para editar.', 'warning');
        return false;
      }
      const currentTpl = this.templates[idx];
      const nextNameRaw = window.prompt(
        'Nombre de la plantilla (se guardará el diseño actual para todos los usuarios):',
        currentTpl.name
      );
      if (nextNameRaw === null) return false;
      const nextName = nextNameRaw.trim();
      if (!nextName) {
        if (typeof global.showToast === 'function') global.showToast('El nombre de la plantilla no puede estar vacío.', 'warning');
        return false;
      }
      this.templates[idx] = {
        ...currentTpl,
        name: nextName,
        design: JSON.parse(JSON.stringify(this.design)),
        updatedAt: new Date().toISOString()
      };
      this.deletedTemplateIds = (this.deletedTemplateIds || []).filter(id => String(id) !== targetId);
      this.renderTemplateSelect();
      if (sel) sel.value = targetId;
      this.syncTemplateActionButtons();
      await this.saveTemplates();
      if (typeof global.showToast === 'function') {
        global.showToast(`Plantilla "${nextName}" actualizada para todos los usuarios.`, 'success');
      }
      return true;
    },

    async deleteSelectedTemplate() {
      const sel = document.getElementById('lblTemplateSelect');
      const targetId = sel ? String(sel.value || '') : '';
      const tpl = this.templates.find(t => String(t.id) === targetId);
      if (!tpl) {
        if (typeof global.showToast === 'function') global.showToast('Seleccioná una plantilla para eliminar.', 'warning');
        return false;
      }
      const ok = window.confirm(`¿Eliminar la plantilla "${tpl.name}" para todos los usuarios?`);
      if (!ok) return false;

      this.templates = this.templates.filter(t => String(t.id) !== targetId);
      this.deletedTemplateIds = this.mergeDeletedIds(this.deletedTemplateIds, [targetId]);
      if (sel) sel.value = '';
      this.renderTemplateSelect();
      this.syncTemplateActionButtons();
      await this.saveTemplates({ skipReadMerge: true });
      if (typeof global.showToast === 'function') {
        global.showToast(`Plantilla "${tpl.name}" eliminada para todos los usuarios.`, 'success');
      }
      return true;
    },

    // Construir código de barras respetando PickingCatalogConfig.schema (order & lengths)
    buildBarcodeString(calidadCode, calibreCode, empCode, correlativoNum) {
      const catalog = global.PickingCatalogConfig;
      const schema = (catalog && catalog.schema) ? catalog.schema : {
        order: ['calidad', 'calibre', 'empacador', 'correlativo'],
        lengths: { calidad: 1, calibre: 2, empacador: 4, correlativo: 4 }
      };
      const L = schema.lengths || { calidad: 1, calibre: 2, empacador: 4, correlativo: 4 };

      const padSeg = (val, len) => {
        if (!len || len <= 0) return '';
        const clean = String(val || '').replace(/[^0-9A-Za-z]/g, '').toUpperCase();
        return clean.padStart(len, '0').slice(-len);
      };

      const map = {
        calidad: padSeg(calidadCode, L.calidad),
        calibre: padSeg(calibreCode, L.calibre),
        empacador: padSeg(empCode, L.empacador),
        correlativo: padSeg(correlativoNum, L.correlativo)
      };

      return schema.order.map(seg => map[seg] || '').join('');
    },

    clampMultiQty(val) {
      const parsed = parseInt(val, 10);
      if (isNaN(parsed) || parsed < 1) return 1;
      return Math.min(500, parsed);
    },

    syncMultiSelectionState(stateMap, activeItems, getCode) {
      const activeCodes = new Set();
      activeItems.forEach(item => {
        const code = String(getCode(item));
        activeCodes.add(code);
        if (!stateMap[code]) {
          stateMap[code] = { checked: true, qty: 1 };
        } else {
          stateMap[code] = {
            checked: Boolean(stateMap[code].checked),
            qty: this.clampMultiQty(stateMap[code].qty)
          };
        }
      });
      Object.keys(stateMap).forEach(code => {
        if (!activeCodes.has(code)) delete stateMap[code];
      });
    },

    renderMultiSelectorList({ wrapId, selectElId, activeItems, stateMap, getCode, getLabel }) {
      const wrap = document.getElementById(wrapId);
      const selectEl = document.getElementById(selectElId);
      if (!wrap || !selectEl) return;

      if (selectEl.value !== '__ALL__' || !Array.isArray(activeItems) || activeItems.length === 0) {
        wrap.style.display = 'none';
        wrap.innerHTML = '';
        return;
      }

      this.syncMultiSelectionState(stateMap, activeItems, getCode);

      const selectedCount = activeItems.filter(it => stateMap[String(getCode(it))]?.checked).length;
      wrap.style.display = 'flex';
      wrap.innerHTML = `
        <div class="lbl-multi-list-header">
          <span class="lbl-multi-count">${selectedCount} de ${activeItems.length} seleccionados</span>
          <div class="lbl-multi-list-actions">
            <button type="button" class="lbl-multi-action-btn" data-multi-action="all">Todos</button>
            <button type="button" class="lbl-multi-action-btn" data-multi-action="none">Ninguno</button>
          </div>
        </div>
        <div class="lbl-multi-items">
          ${activeItems.map(item => {
            const code = String(getCode(item));
            const entry = stateMap[code] || { checked: true, qty: 1 };
            const checkedAttr = entry.checked ? 'checked' : '';
            const disabledAttr = entry.checked ? '' : 'disabled';
            const uncheckedClass = entry.checked ? '' : ' unchecked';
            return `
              <div class="lbl-multi-item${uncheckedClass}" data-multi-code="${escapeHtmlSafe(code)}">
                <label class="lbl-multi-check-label">
                  <input type="checkbox" class="ui-checkbox lbl-multi-checkbox" data-multi-code="${escapeHtmlSafe(code)}" ${checkedAttr}>
                  <span class="lbl-multi-check-text">${escapeHtmlSafe(code)} — ${escapeHtmlSafe(getLabel(item))}</span>
                </label>
                <div class="lbl-multi-qty-wrap">
                  <span class="lbl-multi-qty-label">Cant.</span>
                  <input type="number" class="form-control lbl-multi-qty-input" data-multi-code="${escapeHtmlSafe(code)}" value="${entry.qty}" min="1" max="500" ${disabledAttr} aria-label="Cantidad para ${escapeHtmlSafe(getLabel(item))}">
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;

      const updateHeaderCount = () => {
        const countEl = wrap.querySelector('.lbl-multi-count');
        if (!countEl) return;
        const count = activeItems.filter(it => stateMap[String(getCode(it))]?.checked).length;
        countEl.textContent = `${count} de ${activeItems.length} seleccionados`;
      };

      wrap.querySelectorAll('[data-multi-action]').forEach(btn => {
        btn.addEventListener('click', () => {
          const checkAll = btn.getAttribute('data-multi-action') === 'all';
          activeItems.forEach(item => {
            const code = String(getCode(item));
            if (stateMap[code]) stateMap[code].checked = checkAll;
          });
          this.renderMultiSelectorList({ wrapId, selectElId, activeItems, stateMap, getCode, getLabel });
          this.generateBatch();
        });
      });

      wrap.querySelectorAll('.lbl-multi-checkbox').forEach(chk => {
        chk.addEventListener('change', () => {
          const code = chk.getAttribute('data-multi-code');
          if (!code || !stateMap[code]) return;
          stateMap[code].checked = chk.checked;
          const row = chk.closest('.lbl-multi-item');
          const qtyInput = row ? row.querySelector('.lbl-multi-qty-input') : null;
          if (row) row.classList.toggle('unchecked', !chk.checked);
          if (qtyInput) qtyInput.disabled = !chk.checked;
          updateHeaderCount();
          this.generateBatch();
        });
      });

      wrap.querySelectorAll('.lbl-multi-qty-input').forEach(inp => {
        inp.addEventListener('input', () => {
          const code = inp.getAttribute('data-multi-code');
          if (!code || !stateMap[code]) return;
          const parsed = parseInt(inp.value, 10);
          if (!isNaN(parsed) && parsed >= 1) {
            stateMap[code].qty = Math.min(500, parsed);
            this.generateBatch();
          }
        });
        inp.addEventListener('change', () => {
          const code = inp.getAttribute('data-multi-code');
          if (!code || !stateMap[code]) return;
          const clamped = this.clampMultiQty(inp.value);
          stateMap[code].qty = clamped;
          inp.value = clamped;
          this.generateBatch();
        });
      });
    },

    renderMultiSelectors() {
      const catalog = global.PickingCatalogConfig;
      if (!catalog) return;

      this.renderMultiSelectorList({
        wrapId: 'lblVarCalidadMultiWrap',
        selectElId: 'lblVarCalidad',
        activeItems: catalog.getActiveQualities(),
        stateMap: this.multiQualitySelection,
        getCode: q => q.code,
        getLabel: q => q.name
      });

      this.renderMultiSelectorList({
        wrapId: 'lblVarCalibreMultiWrap',
        selectElId: 'lblVarCalibre',
        activeItems: catalog.getActiveCalibres(),
        stateMap: this.multiCalibreSelection,
        getCode: c => c.code,
        getLabel: c => c.label
      });
    },

    syncQuantityInputUI(isMultiQual, isMultiCal, totalItems) {
      const inpQty = document.getElementById('lblVarCantidad');
      const hintEl = document.getElementById('lblVarCantidadHint');
      const isMulti = isMultiQual || isMultiCal;

      if (inpQty) {
        if (isMulti) {
          if (!inpQty.disabled) {
            this._singleQtyBackup = this.clampMultiQty(inpQty.value);
          }
          inpQty.disabled = true;
          inpQty.value = totalItems;
        } else {
          if (inpQty.disabled) {
            inpQty.disabled = false;
            inpQty.value = this._singleQtyBackup || 10;
          }
        }
      }

      if (hintEl) {
        if (isMultiQual && isMultiCal) {
          hintEl.style.display = 'block';
          hintEl.textContent = `Total calculado: ${totalItems} (cantidad por calidad × cantidad por calibre).`;
        } else if (isMulti) {
          hintEl.style.display = 'block';
          hintEl.textContent = 'Total calculado según las cantidades seleccionadas arriba.';
        } else {
          hintEl.style.display = 'none';
          hintEl.textContent = '';
        }
      }
    },

    // Generar el lote de etiquetas en base a las variantes seleccionadas
    // El correlativo inicial es automático por empacador y siempre autoincrementa.
    generateBatch(overrideStartCorr = null) {
      const catalog = global.PickingCatalogConfig;
      const employees = (global.AppState && Array.isArray(global.AppState.employees)) ? global.AppState.employees : [];

      const qualVal = document.getElementById('lblVarCalidad')?.value || '1';
      const calVal = document.getElementById('lblVarCalibre')?.value || '05';
      const empCode = this.getSelectedEmpCode();
      const corrStart = (typeof overrideStartCorr === 'number' && !isNaN(overrideStartCorr) && overrideStartCorr >= 1)
        ? Math.floor(overrideStartCorr)
        : this.getNextCorrelativoForEmployee(empCode);

      const isMultiQual = qualVal === '__ALL__' && Boolean(catalog);
      const isMultiCal = calVal === '__ALL__' && Boolean(catalog);

      const inpQtyEl = document.getElementById('lblVarCantidad');
      const rawSingleQty = (inpQtyEl && !inpQtyEl.disabled) ? inpQtyEl.value : this._singleQtyBackup;
      const singleQty = this.clampMultiQty(rawSingleQty || 1);

      // Resolver listas de variantes
      let qualities = [];
      if (isMultiQual) {
        const activeQuals = catalog.getActiveQualities();
        this.syncMultiSelectionState(this.multiQualitySelection, activeQuals, q => q.code);
        qualities = activeQuals
          .filter(q => this.multiQualitySelection[String(q.code)]?.checked)
          .map(q => ({ ...q, _batchQty: this.clampMultiQty(this.multiQualitySelection[String(q.code)].qty) }));
      } else {
        const qObj = catalog
          ? (catalog.getQualityByCode(qualVal, false) || { code: qualVal, name: `Calidad ${qualVal}`, shortName: qualVal, defaultBox: 'Caja 10 kgs.' })
          : { code: qualVal, name: `Calidad ${qualVal}`, shortName: qualVal, defaultBox: 'Caja 10 kgs.' };
        qualities = [{ ...qObj, _batchQty: null }];
      }

      let calibres = [];
      if (isMultiCal) {
        const activeCals = catalog.getActiveCalibres();
        this.syncMultiSelectionState(this.multiCalibreSelection, activeCals, c => c.code);
        calibres = activeCals
          .filter(c => this.multiCalibreSelection[String(c.code)]?.checked)
          .map(c => ({ ...c, _batchQty: this.clampMultiQty(this.multiCalibreSelection[String(c.code)].qty) }));
      } else if (calVal === '00') {
        calibres = [{ code: '00', label: 'Sin Calibre', numeric: '0', _batchQty: null }];
      } else {
        const cObj = catalog ? catalog.getCalibreByCode(calVal) : null;
        calibres = [{ ...(cObj || { code: calVal, label: `Calibre ${parseInt(calVal, 10) || calVal}`, numeric: calVal }), _batchQty: null }];
      }

      const empObj = employees.find(e => String(e.codigo_empleado).padStart(4, '0') === empCode.padStart(4, '0') || e.codigo_empleado === empCode);
      const empName = empObj ? empObj.nombre_completo : `Empacador ${empCode}`;
      const empFirstName = this.getEmployeeFirstName(empObj, empCode);
      const empLastName = this.getEmployeeLastName(empObj, empCode);
      const producerParts = this.formatProducerNameParts(this.getSelectedProducerObject());
      const producerName = producerParts.fullName;

      // Calcular turno actual
      const hour = new Date().getHours();
      const turno = (hour >= 6 && hour < 14) ? 'Mañana' : (hour >= 14 && hour < 22 ? 'Tarde' : 'Noche');
      const fechaStr = new Date().toLocaleDateString('es-AR');

      const items = [];
      let currentCorr = corrStart;

      qualities.forEach(q => {
        const boxInfo = (global.PackingOptions && typeof global.PackingOptions.getDetailsForQuality === 'function')
          ? global.PackingOptions.getDetailsForQuality(q.code)
          : { boxName: q.defaultBox || 'Caja 10 kgs.' };

        calibres.forEach(cal => {
          let pairQty = singleQty;
          if (isMultiQual && isMultiCal) {
            pairQty = q._batchQty * cal._batchQty;
          } else if (isMultiQual) {
            pairQty = q._batchQty;
          } else if (isMultiCal) {
            pairQty = cal._batchQty;
          }

          for (let n = 0; n < pairQty; n++) {
            const corrNum = currentCorr++;
            const L = (catalog && catalog.schema && catalog.schema.lengths) ? catalog.schema.lengths : { correlativo: 4 };
            const corrStr = String(corrNum).padStart(L.correlativo || 4, '0');
            const barcode = this.buildBarcodeString(q.code, cal.code, empCode, corrNum);

            items.push({
              barcode,
              calidadCode: q.code,
              calidadName: q.name,
              calidadShort: q.shortName || q.name,
              calibreCode: cal.code,
              calibreLabel: cal.label,
              empCode: empCode.padStart((L && L.empacador) || 4, '0'),
              empName,
              empFirstName,
              empLastName,
              producerName,
              producerRazonSocial: producerParts.razonSocial,
              producerFirstName: producerParts.firstName,
              producerLastName: producerParts.lastName,
              envase: boxInfo.boxName || q.defaultBox || 'Caja 10 kgs.',
              correlativo: corrStr,
              fecha: fechaStr,
              turno
            });
          }
        });
      });

      this.batch = items;
      if (this.previewIndex >= items.length) this.previewIndex = 0;
      this.syncQuantityInputUI(isMultiQual, isMultiCal, items.length);
      this.syncCorrelativoInputUI(items);
      this.renderBatchSummary();
      this.renderPreview();
    },

    renderBatchSummary() {
      const countEl = document.getElementById('lblBatchCountBadge');
      const codeEl = document.getElementById('lblPreviewBarcodeText');
      const breakdownEl = document.getElementById('lblPreviewBreakdown');
      const navEl = document.getElementById('lblPreviewNavCounter');

      if (countEl) {
        countEl.textContent = `${this.batch.length} ${this.batch.length === 1 ? 'etiqueta' : 'etiquetas'}`;
      }

      const item = this.batch[this.previewIndex];
      if (item) {
        if (codeEl) codeEl.textContent = item.barcode;
        if (breakdownEl) {
          breakdownEl.innerHTML = `
            <span class="lbl-seg-chip"><strong>Calidad:</strong> ${escapeHtmlSafe(item.calidadCode)} (${escapeHtmlSafe(item.calidadShort)})</span>
            <span class="lbl-seg-chip"><strong>Calibre:</strong> ${escapeHtmlSafe(item.calibreCode)}</span>
            <span class="lbl-seg-chip"><strong>Empacador:</strong> ${escapeHtmlSafe(item.empCode)}</span>
            <span class="lbl-seg-chip"><strong>Corr:</strong> #${escapeHtmlSafe(item.correlativo)}</span>
          `;
        }
      } else {
        if (codeEl) codeEl.textContent = '—';
        if (breakdownEl) {
          breakdownEl.innerHTML = '<span class="lbl-seg-chip">Seleccioná al menos una calidad y un calibre para generar etiquetas.</span>';
        }
      }
      if (navEl) {
        navEl.textContent = this.batch.length > 0 ? `${this.previewIndex + 1} / ${this.batch.length}` : '0 / 0';
      }

      const hasItems = this.batch.length > 0;
      ['lblBtnPrintDriver', 'lblBtnPrintSerial', 'lblBtnPrintTSPL'].forEach(btnId => {
        const btn = document.getElementById(btnId);
        if (btn) btn.disabled = !hasItems;
      });
    },

    // Construir HTML de una etiqueta individual según this.design
    renderLabelHTML(item, forPrint = false) {
      const d = this.design;
      const isCompactSmall = d.heightMm <= 35 || d.widthMm <= 55;
      const scaleMap = isCompactSmall ? { sm: 0.68, md: 0.78, lg: 0.9 } : { sm: 0.86, md: 1, lg: 1.16 };
      const fs = scaleMap[d.fontScale] || (isCompactSmall ? 0.68 : 1);

      // Textos formateados según configuración de variantes
      let calidadText = item.calidadName;
      if (d.calidadFormat === 'short') calidadText = item.calidadShort;
      else if (d.calidadFormat === 'code_name') calidadText = `[${item.calidadCode}] ${item.calidadName}`;

      let calibreText = item.calibreLabel;
      if (d.calibreFormat === 'cal_code') calibreText = `CAL ${item.calibreCode}`;
      else if (d.calibreFormat === 'code') calibreText = item.calibreCode;

      const empText = this.resolveEmpacadorText(item, d.empacadorFormat, true);
      const producerText = d.showProductor !== false ? this.resolveProducerText(item, d.productorFormat) : '';
      const buildEmpRow = (empPt, bottomCss = 'margin-bottom:1mm;') => {
        if (!d.showEmpacador || !empText) return '';
        return `<div style="font-size:${empPt}pt; font-weight:700; color:#000; ${bottomCss} white-space:nowrap; overflow:hidden; text-overflow:ellipsis; text-align:left; width:100%;">${escapeHtmlSafe(empText)}</div>`;
      };
      const buildTopRightProducer = (prodPt) => {
        if (!producerText) return '';
        return `<span style="font-size:${prodPt}pt; font-weight:800; color:#000; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:46%; margin-left:auto; text-align:right;">${escapeHtmlSafe(producerText)}</span>`;
      };

      // Escala de barra SVG
      const barPx = Math.max(32, Math.round(d.barcodeHeightMm * 3.5));
      const barsHeightMm = Math.max(6, d.barcodeHeightMm);
      const svgMarkup = renderCode128SVG(item.barcode, {
        barHeight: barPx
      });
      const numFontPt = Math.max(9.0, 10.5 * fs).toFixed(1);
      const barcodeHumanText = d.showBarcodeText
        ? `<div style="text-align:center; font-family:'JetBrains Mono', monospace; font-size:${numFontPt}pt; font-weight:800; letter-spacing:1.6px; color:#000; line-height:1.15; margin-top:1.1mm;">${escapeHtmlSafe(item.barcode)}</div>`
        : '';

      const borderStyle = d.showBorder ? 'border: 1px solid #000;' : (forPrint ? 'border: none;' : 'border: 1px dashed #cbd5e1;');
      const dividerStyle = d.showDividers ? 'border-bottom: 1px solid #000; padding-bottom: 1.2mm; margin-bottom: 1.2mm;' : 'margin-bottom: 1mm;';

      // Estilos de Calidad
      let calidadStyleCss = 'font-weight: 800; padding: 0.6mm 2mm; border-radius: 1mm; display: inline-block;';
      if (d.calidadStyle === 'inverted') {
        calidadStyleCss += ' background: #000; color: #fff;';
      } else if (d.calidadStyle === 'badge') {
        calidadStyleCss += ' border: 1.5px solid #000; color: #000;';
      } else {
        calidadStyleCss += ' color: #000; padding: 0;';
      }

      const headerHTML = d.showHeader ? `
        <div style="display:flex; justify-content:space-between; align-items:baseline; ${dividerStyle}">
          <span style="font-weight:900; font-size:${(11 * fs).toFixed(1)}pt; letter-spacing:0.4px; color:#000;">${escapeHtmlSafe(d.headerText || 'MAGARETTO')}</span>
          ${d.subtitleText ? `<span style="font-weight:700; font-size:${(6.5 * fs).toFixed(1)}pt; color:#111; text-transform:uppercase;">${escapeHtmlSafe(d.subtitleText)}</span>` : ''}
        </div>
      ` : '';

      const metaParts = [];
      if (d.showFecha) metaParts.push(item.fecha);
      if (d.showTurno) metaParts.push(`T. ${item.turno}`);
      if (d.showCorrelativo) metaParts.push(`#${item.correlativo}`);
      if (d.customText) metaParts.push(d.customText);

      let bodyHTML = '';

      if (d.layout === 'industrial') {
        bodyHTML = `
          ${headerHTML}
          <div style="display:flex; justify-content:space-between; align-items:center; gap:2mm; ${dividerStyle}">
            <div style="display:flex; flex-direction:column; gap:0.8mm; min-width:0;">
              ${d.showCalidad ? `<span style="${calidadStyleCss} font-size:${(11 * fs).toFixed(1)}pt;">${escapeHtmlSafe(calidadText)}</span>` : ''}
              ${d.showEnvase ? `<span style="font-size:${(8 * fs).toFixed(1)}pt; font-weight:700; color:#000;">${escapeHtmlSafe(item.envase)}</span>` : ''}
            </div>
            <div style="display:flex; align-items:center; gap:1.5mm; margin-left:auto; min-width:0;">
              ${d.showCalibre ? `<div style="text-align:right; font-weight:900; font-size:${(16 * fs).toFixed(1)}pt; line-height:1; color:#000; border:1.5px solid #000; padding:1mm 2.2mm; border-radius:1mm;">${escapeHtmlSafe(calibreText)}</div>` : ''}
              ${buildTopRightProducer((8.2 * fs).toFixed(1))}
            </div>
          </div>
          ${buildEmpRow((8.5 * fs).toFixed(1), 'margin-bottom:1mm;')}
        `;
      } else if (d.layout === 'compact2col') {
        bodyHTML = `
          ${headerHTML}
          <div style="display:flex; justify-content:space-between; align-items:center; gap:1.5mm; margin-bottom:0.8mm;">
            <div style="display:flex; align-items:center; gap:1.2mm; min-width:0;">
              ${d.showCalidad ? `<span style="${calidadStyleCss} font-size:${(8.5 * fs).toFixed(1)}pt;">${escapeHtmlSafe(calidadText)}</span>` : ''}
              ${d.showCalibre ? `<span style="font-weight:900; font-size:${(10.5 * fs).toFixed(1)}pt; color:#000;">${escapeHtmlSafe(calibreText)}</span>` : ''}
            </div>
            ${producerText ? buildTopRightProducer((7.5 * fs).toFixed(1)) : (d.showEnvase ? `<span style="font-size:${(7 * fs).toFixed(1)}pt; font-weight:600; color:#111; margin-left:auto;">${escapeHtmlSafe(item.envase)}</span>` : '')}
          </div>
          ${buildEmpRow((7.5 * fs).toFixed(1), 'margin-bottom:1mm;')}
        `;
      } else {
        // 'classic'
        bodyHTML = `
          ${headerHTML}
          <div style="display:flex; justify-content:space-between; align-items:center; gap:1.5mm; margin-bottom:1mm;">
            <div style="display:flex; align-items:center; gap:1.5mm; flex-wrap:nowrap; min-width:0;">
              ${d.showCalidad ? `<span style="${calidadStyleCss} font-size:${(9.5 * fs).toFixed(1)}pt;">${escapeHtmlSafe(calidadText)}</span>` : ''}
              ${d.showCalibre ? `<span style="font-weight:900; font-size:${(10.5 * fs).toFixed(1)}pt; color:#000;">${escapeHtmlSafe(calibreText)}</span>` : ''}
            </div>
            <div style="display:flex; align-items:center; gap:1.5mm; margin-left:auto; min-width:0; justify-content:flex-end;">
              ${d.showEnvase ? `<span style="font-size:${(7.5 * fs).toFixed(1)}pt; font-weight:700; color:#000; white-space:nowrap;">${escapeHtmlSafe(item.envase)}</span>` : ''}
              ${producerText ? `<span style="font-size:${(8.2 * fs).toFixed(1)}pt; font-weight:800; color:#000; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:44vw; text-align:right;">${escapeHtmlSafe(producerText)}</span>` : ''}
            </div>
          </div>
          ${buildEmpRow((8.5 * fs).toFixed(1), 'margin-bottom:1mm;')}
        `;
      }

      const footerHTML = metaParts.length > 0 ? `
        <div style="display:flex; justify-content:space-between; align-items:center; font-size:${(6.8 * fs).toFixed(1)}pt; font-weight:700; color:#111; margin-top:0.6mm;">
          <span>${escapeHtmlSafe(metaParts.join(' · '))}</span>
        </div>
      ` : '';

      const cols = Math.max(1, Math.min(2, parseInt(d.columns, 10) || 1));
      const useFluidPrint = forPrint && d.useDriverPaper && !d.rotate90 && cols === 1;
      const safePrintH = Math.max(10, d.heightMm - 1.5);
      const sheetW = useFluidPrint ? '100%' : `${d.widthMm}mm`;
      const sheetH = useFluidPrint ? 'auto' : `${safePrintH}mm`;
      const flexJustify = useFluidPrint ? 'flex-start' : 'space-between';

      return `
        <div class="thermal-label-sheet" style="
          width: ${sheetW};
          height: ${forPrint ? sheetH : `${d.heightMm}mm`};
          max-height: ${forPrint ? `${safePrintH}mm` : `${d.heightMm}mm`};
          padding: ${d.paddingMm}mm;
          box-sizing: border-box;
          background: #FFFFFF;
          color: #000000;
          font-family: 'Inter', Arial, Helvetica, sans-serif;
          display: flex;
          flex-direction: column;
          justify-content: ${flexJustify};
          gap: 1mm;
          overflow: hidden;
          ${borderStyle}
        ">
          <div style="min-width:0;">${bodyHTML}</div>
          <div style="width:100%; min-width:0; ${useFluidPrint ? '' : 'flex:1;'} display:flex; flex-direction:column; justify-content:flex-end;">
            <div style="width:100%; height:${barsHeightMm}mm; display:flex; align-items:center; justify-content:center;">
              ${svgMarkup.replace('<svg', `<svg style="width:100%; height:${barsHeightMm}mm; display:block;"`)}
            </div>
            ${barcodeHumanText}
            ${footerHTML}
          </div>
        </div>
      `;
    },

    renderRowHTML(leftItem, rightItem, forPrint = false) {
      const d = this.design;
      const cols = Math.max(1, Math.min(2, parseInt(d.columns, 10) || 1));
      if (cols === 1) {
        return this.renderLabelHTML(leftItem, forPrint);
      }
      const colGap = isNaN(parseFloat(d.colGapMm)) ? 2 : Math.max(0, parseFloat(d.colGapMm));
      const leftHTML = this.renderLabelHTML(leftItem, forPrint);
      const rightHTML = rightItem
        ? this.renderLabelHTML(rightItem, forPrint)
        : (forPrint
          ? `<div style="width:${d.widthMm}mm; height:${d.heightMm}mm;"></div>`
          : `<div style="width:${d.widthMm}mm; height:${d.heightMm}mm; border:1px dashed #cbd5e1; background:rgba(255,255,255,0.45); display:flex; align-items:center; justify-content:center; color:#64748b; font-size:7pt;">Sin etiqueta</div>`);

      return `
        <div style="display:grid; grid-template-columns:${d.widthMm}mm ${d.widthMm}mm; column-gap:${colGap}mm; align-items:start; background:${forPrint ? '#fff' : 'transparent'};">
          ${leftHTML}
          ${rightHTML}
        </div>
      `;
    },

    renderRotatedPrintHTML(leftItem, rightItem = null) {
      const d = this.design;
      const cols = Math.max(1, Math.min(2, parseInt(d.columns, 10) || 1));
      const colGap = isNaN(parseFloat(d.colGapMm)) ? 2 : Math.max(0, parseFloat(d.colGapMm));
      const totalW = cols === 2 ? (d.widthMm * 2 + colGap) : d.widthMm;
      const inner = this.renderRowHTML(leftItem, rightItem, true);
      if (!d.rotate90) return inner;
      // Rotar 90°: el papel físico tiene ancho = d.heightMm y alto = totalW
      return `
        <div style="width:${d.heightMm}mm; height:${totalW}mm; position:relative; overflow:hidden; background:#fff;">
          <div style="position:absolute; top:0; left:${d.heightMm}mm; width:${totalW}mm; height:${d.heightMm}mm; transform:rotate(90deg); transform-origin:top left;">
            ${inner}
          </div>
        </div>
      `;
    },

    renderPreview() {
      const stage = document.getElementById('lblPreviewStage');
      const dimBadge = document.getElementById('lblPreviewDimBadge');
      if (!stage) return;

      const d = this.design;
      const cols = Math.max(1, Math.min(2, parseInt(d.columns, 10) || 1));
      const colGap = isNaN(parseFloat(d.colGapMm)) ? 2 : Math.max(0, parseFloat(d.colGapMm));
      const totalW = cols === 2 ? (d.widthMm * 2 + colGap) : d.widthMm;

      if (dimBadge) {
        dimBadge.textContent = cols === 2
          ? `${d.widthMm}×${d.heightMm} mm · 2 col (${totalW}×${d.heightMm} mm)`
          : `${d.widthMm} × ${d.heightMm} mm`;
      }

      const item = this.batch[this.previewIndex];
      if (!item) {
        stage.innerHTML = '<div style="color:#64748b; padding:2rem;">No hay etiquetas generadas para previsualizar.</div>';
        return;
      }

      if (cols === 2) {
        const pairStart = Math.floor(this.previewIndex / 2) * 2;
        const leftItem = this.batch[pairStart];
        const rightItem = this.batch[pairStart + 1] || null;
        stage.innerHTML = this.renderRowHTML(leftItem, rightItem, false);
      } else {
        stage.innerHTML = this.renderLabelHTML(item, false);
      }
    },

    // --------------------------------------------------------------------------
    // 4. IMPRESIÓN EN IMPRESORA TÉRMICA SCH-TEC
    // --------------------------------------------------------------------------
    // Método A: Impresión directa vía Driver Windows / Chrome (iframe oculto con @page exacto)
    async printViaDriver() {
      if (!this.batch.length) {
        if (typeof global.showToast === 'function') global.showToast('Genera al menos una etiqueta antes de imprimir.', 'warning');
        return;
      }

      const reservedBatch = await this.reserveBatchCorrelativos();
      if (!reservedBatch || !reservedBatch.length) return;

      this.recordPrintBatchInSupabase(reservedBatch, 'Driver Windows');

      const d = this.design;
      const cols = Math.max(1, Math.min(2, parseInt(d.columns, 10) || 1));
      const colGap = isNaN(parseFloat(d.colGapMm)) ? 2 : Math.max(0, parseFloat(d.colGapMm));
      const rowW = cols === 2 ? (d.widthMm * 2 + colGap) : d.widthMm;
      const pageW = d.rotate90 ? d.heightMm : rowW;
      const pageH = d.rotate90 ? rowW : d.heightMm;
      const useDriverPaper = d.useDriverPaper && !d.rotate90;

      const rows = [];
      for (let i = 0; i < reservedBatch.length; i += cols) {
        rows.push([reservedBatch[i], cols === 2 ? (reservedBatch[i + 1] || null) : null]);
      }

      const pagesHTML = rows.map((pair, idx) => {
        const isLast = idx === rows.length - 1;
        return `<div class="print-page" style="${isLast ? '' : 'page-break-after: always; break-after: page;'}">${this.renderRotatedPrintHTML(pair[0], pair[1])}</div>`;
      }).join('');

      let iframe = document.getElementById('thermalPrintIframe');
      if (iframe) iframe.remove();

      iframe = document.createElement('iframe');
      iframe.id = 'thermalPrintIframe';
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      document.body.appendChild(iframe);

      const safePrintH = Math.max(10, d.heightMm - 1.5);
      const pageRule = useDriverPaper
        ? `@page { margin: 0mm; }`
        : `@page { size: ${pageW}mm ${pageH}mm; margin: 0mm; }`;
      const pageSizeCss = useDriverPaper
        ? `width: 100%; max-width: ${rowW}mm; height: ${safePrintH}mm;`
        : `width: ${pageW}mm; height: ${pageH}mm;`;

      const doc = iframe.contentWindow.document;
      doc.open();
      doc.write(`
        <!DOCTYPE html>
        <html lang="es">
        <head>
          <meta charset="UTF-8">
          <title>Impresión Etiquetas Magaretto</title>
          <style>
            ${pageRule}
            html, body {
              margin: 0;
              padding: 0;
              background: #fff;
              -webkit-print-color-adjust: exact;
              print-color-adjust: exact;
            }
            .print-page {
              ${pageSizeCss}
              overflow: hidden;
              box-sizing: border-box;
            }
          </style>
        </head>
        <body>
          ${pagesHTML}
        </body>
        </html>
      `);
      doc.close();

      // Regenerar vista previa con el nuevo correlativo disponible para ese empacador
      this.generateBatch();

      setTimeout(() => {
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
      }, 150);
    },

    // Método B: Generador de comandos nativos TSPL2 (compatible con SCH-TEC / TSC)
    buildTSPLPayload(batchItems = null) {
      const items = Array.isArray(batchItems) ? batchItems : this.batch;
      const d = this.design;
      const dpi = 8; // 203 DPI estándar (8 dots/mm)
      const cols = Math.max(1, Math.min(2, parseInt(d.columns, 10) || 1));
      const colGap = isNaN(parseFloat(d.colGapMm)) ? 2 : Math.max(0, parseFloat(d.colGapMm));
      const totalWidthMm = cols === 2 ? (d.widthMm * 2 + colGap) : d.widthMm;
      const padDots = Math.round(d.paddingMm * dpi);
      const widthDots = Math.round(d.widthMm * dpi);
      const barcodeH = Math.round(d.barcodeHeightMm * dpi);

      const escTSPL = (txt) => String(txt || '').replace(/"/g, '\\"');
      const lines = [
        `SIZE ${totalWidthMm} mm, ${d.heightMm} mm`,
        `GAP ${d.gapMm} mm, 0 mm`,
        `DIRECTION 1`,
        `REFERENCE 0,0`,
        `SPEED 4`,
        `DENSITY 10`
      ];

      const drawTSPLItem = (item, xOffsetDots) => {
        if (!item) return;
        const x = xOffsetDots + padDots;
        let y = padDots;

        if (d.showHeader) {
          lines.push(`TEXT ${x},${y},"2",0,1,1,"${escTSPL(d.headerText || 'MAGARETTO')}"`);
          y += 22;
        }

        const varLine = [];
        if (d.showCalidad) varLine.push(item.calidadShort);
        if (d.showCalibre) varLine.push(item.calibreLabel);
        if (d.showEnvase) varLine.push(item.envase);
        const tsplEmpTxt = this.resolveEmpacadorText(item, d.empacadorFormat, false);
        const tsplProdTxt = d.showProductor !== false ? this.resolveProducerText(item, d.productorFormat) : '';

        if (varLine.length || tsplProdTxt) {
          if (varLine.length) {
            lines.push(`TEXT ${x},${y},"2",0,1,1,"${escTSPL(varLine.join(' | '))}"`);
          }
          if (tsplProdTxt) {
            const xRight = xOffsetDots + Math.max(padDots + 120, Math.round(widthDots * 0.54));
            lines.push(`TEXT ${xRight},${y},"1",0,1,1,"${escTSPL(tsplProdTxt)}"`);
          }
          y += 22;
        }

        if (d.showEmpacador && tsplEmpTxt) {
          lines.push(`TEXT ${x},${y},"1",0,1,1,"${escTSPL(tsplEmpTxt)}"`);
          y += 18;
        }

        const human = d.showBarcodeText ? 1 : 0;
        const narrow = widthDots >= 700 ? 3 : 2;
        lines.push(`BARCODE ${x},${y},"128",${barcodeH},${human},0,${narrow},${narrow},"${escTSPL(item.barcode)}"`);
        y += barcodeH + (human ? 22 : 6);

        const footerParts = [];
        if (d.showFecha) footerParts.push(item.fecha);
        if (d.showCorrelativo) footerParts.push('#' + item.correlativo);
        if (d.customText) footerParts.push(d.customText);
        if (footerParts.length) {
          lines.push(`TEXT ${x},${y},"1",0,1,1,"${escTSPL(footerParts.join(' - '))}"`);
        }
      };

      for (let i = 0; i < items.length; i += cols) {
        lines.push('CLS');
        drawTSPLItem(items[i], 0);
        if (cols === 2 && items[i + 1]) {
          drawTSPLItem(items[i + 1], Math.round((d.widthMm + colGap) * dpi));
        }
        lines.push('PRINT 1,1');
      }

      return lines.join('\r\n') + '\r\n';
    },

    async downloadTSPL() {
      if (!this.batch.length) {
        if (typeof global.showToast === 'function') global.showToast('Genera al menos una etiqueta antes de descargar.', 'warning');
        return;
      }
      const reservedBatch = await this.reserveBatchCorrelativos();
      if (!reservedBatch || !reservedBatch.length) return;

      this.recordPrintBatchInSupabase(reservedBatch, 'TSPL (.prn)');

      const tspl = this.buildTSPLPayload(reservedBatch);
      const blob = new Blob([tspl], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `etiquetas_magaretto_${reservedBatch[0].barcode}.prn`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      this.generateBatch();
      if (typeof global.showToast === 'function') global.showToast('Archivo TSPL (.prn) descargado para impresora SCH-TEC.', 'success');
    },

    async printViaWebSerial() {
      if (!this.batch.length) return;
      if (!('serial' in navigator)) {
        if (typeof global.showToast === 'function') {
          global.showToast('Tu navegador no soporta WebSerial. Usa "Imprimir en SCH-TEC" (Driver Windows) o "Descargar TSPL".', 'warning');
        }
        return;
      }

      try {
        // Solicitar puerto dentro del gesto directo del usuario antes de reservar en red
        const port = await navigator.serial.requestPort();
        const reservedBatch = await this.reserveBatchCorrelativos();
        if (!reservedBatch || !reservedBatch.length) return;

        this.recordPrintBatchInSupabase(reservedBatch, 'USB Serial');

        await port.open({ baudRate: 9600 });
        const writer = port.writable.getWriter();
        const encoder = new TextEncoder();
        const payload = this.buildTSPLPayload(reservedBatch);
        await writer.write(encoder.encode(payload));
        writer.releaseLock();
        await port.close();
        this.generateBatch();
        if (typeof global.showToast === 'function') {
          global.showToast(`✅ ${reservedBatch.length} etiqueta(s) enviadas directo a la impresora SCH-TEC por puerto serie/USB.`, 'success');
        }
      } catch (err) {
        if (err && err.name === 'NotFoundError') return; // Usuario canceló selector
        console.error('Error WebSerial:', err);
        if (typeof global.showToast === 'function') {
          global.showToast('No se pudo abrir el puerto de la impresora. Prueba con "Imprimir en SCH-TEC" (Driver Windows).', 'error');
        }
      }
    },

    async reserveBatchCorrelativos() {
      if (!this.batch.length || this._isReservingCorrelativos) return null;
      this._isReservingCorrelativos = true;

      const empCode = this.getSelectedEmpCode();
      const count = this.batch.length;

      try {
        const client = global.AppState && global.AppState.supabaseClient;
        const connected = global.AppState && global.AppState.supabaseConnected;

        if (client && connected && typeof client.rpc === 'function') {
          const { data, error } = await client.rpc('reservar_correlativos_etiqueta', {
            p_codigo_empleado: empCode,
            p_cantidad: count
          });

          if (error || !data || typeof data.corr_start !== 'number') {
            console.error('Error reservando correlativos en Supabase:', error);
            if (typeof global.showToast === 'function') {
              global.showToast('No se pudo reservar el rango correlativo en Supabase. Reintentá.', 'error');
            }
            return null;
          }

          this.correlativosByEmp[empCode] = parseInt(data.ultimo_correlativo, 10) || data.corr_end;
          this.saveLocalCorrelativos();
          this.generateBatch(data.corr_start);
          return [...this.batch];
        }

        // Modo offline: avanzar contador local por empleado
        const start = this.getNextCorrelativoForEmployee(empCode);
        const end = start + count - 1;
        this.correlativosByEmp[empCode] = end;
        this.saveLocalCorrelativos();
        this.generateBatch(start);
        return [...this.batch];
      } finally {
        this._isReservingCorrelativos = false;
      }
    },

    // --------------------------------------------------------------------------
    // 4B. HISTORIAL DE IMPRESIONES Y CONCILIACIÓN VS CAJAS ESCANEADAS
    // --------------------------------------------------------------------------
    canManageAnulaciones() {
      const rol = global.AppState && global.AppState.currentUser && global.AppState.currentUser.rol;
      return ['Administrador', 'Admin Escáneres', 'RRHH', 'Ejecutivo'].includes(rol);
    },

    initAuditDefaults() {
      const today = this.getLocalDateStr();
      const fromEl = document.getElementById('lblAuditDateFrom');
      const toEl = document.getElementById('lblAuditDateTo');
      if (fromEl && !fromEl.value) fromEl.value = today;
      if (toEl && !toEl.value) toEl.value = today;
    },

    refreshAuditEmpFilter() {
      const sel = document.getElementById('lblAuditEmpFilter');
      if (!sel) return;
      const prev = sel.value;
      const activeEmps = this.getActiveEmployeesSorted();
      sel.innerHTML = '<option value="">Todos los empacadores</option>' + activeEmps.map(e => {
        const code = this.normalizeEmpCode(e.codigo_empleado);
        return `<option value="${escapeHtmlSafe(code)}">${escapeHtmlSafe(code)} — ${escapeHtmlSafe(e.nombre_completo)}</option>`;
      }).join('');
      if (prev && [...sel.options].some(o => o.value === prev)) {
        sel.value = prev;
      }
    },

    scheduleAuditRefresh(delayMs = 600) {
      const isAuditActive = Boolean(
        global.AppState &&
        global.AppState.activeTab === 'tab-labels' &&
        this.mainTab &&
        this.mainTab !== 'designer'
      );
      if (!isAuditActive) return;
      if (this._auditRefreshTimer) clearTimeout(this._auditRefreshTimer);
      this._auditRefreshTimer = setTimeout(() => {
        if (!global.AppState || global.AppState.activeTab !== 'tab-labels' || this.mainTab === 'designer') return;
        this.loadAuditData({ silent: true });
      }, delayMs);
    },

    async recordPrintBatchInSupabase(reservedBatch, canal = 'Driver Windows') {
      if (!Array.isArray(reservedBatch) || reservedBatch.length === 0) return;
      const client = global.AppState && global.AppState.supabaseClient;
      const connected = global.AppState && global.AppState.supabaseConnected;
      if (!client || !connected || typeof client.rpc !== 'function') return;

      const first = reservedBatch[0];
      const last = reservedBatch[reservedBatch.length - 1];
      const uniqueQuals = new Set(reservedBatch.map(i => String(i.calidadCode || '')).filter(Boolean));
      const uniqueCals = new Set(reservedBatch.map(i => String(i.calibreCode || '')).filter(Boolean));
      const corrNums = reservedBatch.map(i => parseInt(i.correlativo, 10)).filter(n => !isNaN(n));
      const corrDesde = corrNums.length ? Math.min(...corrNums) : 1;
      const corrHasta = corrNums.length ? Math.max(...corrNums) : reservedBatch.length;

      const user = global.AppState && global.AppState.currentUser;
      const impresoPor = (user && (user.nombre_completo || user.username)) || 'Operador';
      const now = new Date();
      const fechaDia = (typeof global.getLocalDateString === 'function')
        ? global.getLocalDateString(now)
        : this.getLocalDateStr(now);
      const h = now.getHours();
      const turno = (h >= 6 && h < 14) ? 'Mañana' : (h >= 14 && h < 22 ? 'Tarde' : 'Noche');

      const itemsPayload = reservedBatch.map(it => ({
        codigo_barra: it.barcode,
        codigo_calidad: it.calidadCode,
        nombre_calidad: it.calidadName,
        calibre: it.calibreCode,
        calibre_nombre: it.calibreLabel,
        correlativo: parseInt(it.correlativo, 10) || 0,
        correlativo_str: String(it.correlativo || '')
      }));

      try {
        const { error } = await client.rpc('registrar_lote_etiquetas', {
          p_codigo_empleado: first.empCode,
          p_empleado_nombre: first.empName,
          p_codigo_calidad: uniqueQuals.size > 1 ? 'MULTI' : String(first.calidadCode || '1'),
          p_nombre_calidad: uniqueQuals.size > 1 ? 'Varias calidades' : String(first.calidadName || 'Categoría 1'),
          p_calibre: uniqueCals.size > 1 ? 'MULTI' : String(first.calibreCode || ''),
          p_calibre_nombre: uniqueCals.size > 1 ? 'Varios calibres' : String(first.calibreLabel || ''),
          p_envase: String(first.envase || ''),
          p_corr_desde: corrDesde,
          p_corr_hasta: corrHasta,
          p_cantidad: reservedBatch.length,
          p_primer_codigo: first.barcode,
          p_ultimo_codigo: last.barcode,
          p_canal: canal,
          p_impreso_por: impresoPor,
          p_fecha_dia: fechaDia,
          p_turno: turno,
          p_items: itemsPayload
        });

        if (error) {
          console.warn('Error guardando historial de lote de etiquetas:', error);
          return;
        }
        this.scheduleAuditRefresh(250);
      } catch (err) {
        console.warn('Excepción guardando historial de impresión de etiquetas:', err);
      }
    },

    async loadAuditData(options = {}) {
      const client = global.AppState && global.AppState.supabaseClient;
      const connected = global.AppState && global.AppState.supabaseConnected;
      if (!client || !connected || typeof client.rpc !== 'function') return;
      if (this.auditLoading && options.silent) return;

      this.auditLoading = true;
      const fromEl = document.getElementById('lblAuditDateFrom');
      const toEl = document.getElementById('lblAuditDateTo');
      const empEl = document.getElementById('lblAuditEmpFilter');

      const pDesde = (fromEl && fromEl.value) ? fromEl.value : null;
      const pHasta = (toEl && toEl.value) ? toEl.value : null;
      const pEmp = (empEl && empEl.value) ? empEl.value : null;

      try {
        const [histRes, concRes] = await Promise.all([
          client.rpc('obtener_historial_lotes_etiquetas', {
            p_fecha_desde: pDesde,
            p_fecha_hasta: pHasta,
            p_codigo_empleado: pEmp,
            p_limit: 250
          }),
          client.rpc('obtener_conciliacion_etiquetas', {
            p_fecha_desde: pDesde,
            p_fecha_hasta: pHasta
          })
        ]);

        if (!histRes.error && Array.isArray(histRes.data)) {
          this.auditLotes = histRes.data;
        } else if (histRes.error) {
          console.warn('Error cargando historial de impresión:', histRes.error);
          if (!options.silent && typeof global.showToast === 'function') {
            global.showToast('No se pudo cargar el historial de etiquetas: ' + (histRes.error.message || 'error'), 'warning');
          }
        }

        if (!concRes.error && Array.isArray(concRes.data)) {
          this.auditReconciliation = concRes.data;
        } else if (concRes.error) {
          console.warn('Error cargando conciliación de etiquetas:', concRes.error);
          if (!options.silent && typeof global.showToast === 'function') {
            global.showToast('No se pudo cargar la comparativa de etiquetas: ' + (concRes.error.message || 'error'), 'warning');
          }
        }

        this.renderAuditKPIs();
        this.renderAuditTables();
      } catch (err) {
        if (!options.silent) console.warn('Excepción en loadAuditData:', err);
      } finally {
        this.auditLoading = false;
      }
    },

    setAuditDatePreset(preset) {
      const fromEl = document.getElementById('lblAuditDateFrom');
      const toEl = document.getElementById('lblAuditDateTo');
      const today = this.getLocalDateStr();

      if (preset === 'today') {
        if (fromEl) fromEl.value = today;
        if (toEl) toEl.value = today;
      } else if (preset === 'week') {
        const d = new Date();
        d.setDate(d.getDate() - 6);
        if (fromEl) fromEl.value = this.getLocalDateStr(d);
        if (toEl) toEl.value = today;
      } else if (preset === 'all') {
        if (fromEl) fromEl.value = '';
        if (toEl) toEl.value = '';
      }

      if (typeof document.querySelectorAll === 'function') {
        document.querySelectorAll('.lbl-audit-preset-btn').forEach(btn => {
          btn.classList.toggle('active', btn.dataset.preset === preset);
        });
      }
      this.loadAuditData();
    },

    switchMainTab(tab) {
      const next = (tab === 'comparativa' || tab === 'historial') ? tab : 'designer';
      this.mainTab = next;

      const btnDes = document.getElementById('lblMainTabDesigner');
      const btnComp = document.getElementById('lblMainTabComparativa');
      const btnHist = document.getElementById('lblMainTabHistorial');
      const secDes = document.getElementById('lblDesignerSection');
      const tplCtrl = document.getElementById('lblDesignerTemplateControls');
      const secAudit = document.getElementById('lblAuditSection');
      const titleEl = document.getElementById('lblAuditSectionTitle');

      const mapBtns = [
        [btnDes, next === 'designer'],
        [btnComp, next === 'comparativa'],
        [btnHist, next === 'historial']
      ];
      mapBtns.forEach(([el, active]) => {
        if (!el) return;
        if (el.classList && typeof el.classList.toggle === 'function') {
          el.classList.toggle('active', active);
        }
        if (typeof el.setAttribute === 'function') {
          el.setAttribute('aria-selected', active ? 'true' : 'false');
        }
      });

      if (secDes) secDes.style.display = next === 'designer' ? '' : 'none';
      if (tplCtrl) tplCtrl.style.display = next === 'designer' ? '' : 'none';
      if (secAudit) secAudit.style.display = next === 'designer' ? 'none' : '';

      if (next !== 'designer') {
        if (titleEl) {
          titleEl.textContent = next === 'historial'
            ? 'Historial de Impresiones por Día, Hora y Empacador'
            : 'Comparativa y Saldo vs. Cajas Escaneadas';
        }
        this.switchAuditSubTab(next);
        this.loadAuditData({ silent: true });
      }
    },

    switchAuditSubTab(subTab) {
      this.auditSubTab = subTab === 'historial' ? 'historial' : 'comparativa';
      const btnComp = document.getElementById('lblAuditTabComparativa');
      const btnHist = document.getElementById('lblAuditTabHistorial');
      const pnlComp = document.getElementById('lblAuditPanelComparativa');
      const pnlHist = document.getElementById('lblAuditPanelHistorial');

      if (btnComp && btnComp.classList) btnComp.classList.toggle('active', this.auditSubTab === 'comparativa');
      if (btnHist && btnHist.classList) btnHist.classList.toggle('active', this.auditSubTab === 'historial');
      if (pnlComp) pnlComp.style.display = this.auditSubTab === 'comparativa' ? '' : 'none';
      if (pnlHist) pnlHist.style.display = this.auditSubTab === 'historial' ? '' : 'none';
      this.renderAuditTables();
    },

    getFilteredReconciliationRows() {
      const empFilter = document.getElementById('lblAuditEmpFilter')?.value || '';
      const q = (document.getElementById('lblAuditSearchInput')?.value || '').trim().toLowerCase();
      return (this.auditReconciliation || []).filter(r => {
        if (empFilter && String(r.codigo_empleado) !== String(empFilter)) return false;
        if (q) {
          const hay = `${r.codigo_empleado || ''} ${r.empleado_nombre || ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    },

    getFilteredLoteRows() {
      const empFilter = document.getElementById('lblAuditEmpFilter')?.value || '';
      const q = (document.getElementById('lblAuditSearchInput')?.value || '').trim().toLowerCase();
      return (this.auditLotes || []).filter(r => {
        if (empFilter && String(r.codigo_empleado) !== String(empFilter)) return false;
        if (q) {
          const hay = [
            r.codigo_empleado,
            r.empleado_nombre,
            r.nombre_calidad,
            r.calibre_nombre,
            r.primer_codigo,
            r.ultimo_codigo,
            r.impreso_por,
            r.canal
          ].join(' ').toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    },

    renderAuditKPIs() {
      const rows = this.getFilteredReconciliationRows();
      const sum = (field) => rows.reduce((acc, r) => acc + (Number(r[field]) || 0), 0);

      const impresas = sum('impresas_periodo');
      const registradas = sum('total_registradas_periodo');
      const arrastre = sum('escaneadas_arrastre_anterior');
      const pendientes = sum('saldo_pendientes_total');
      const saltadas = sum('saltadas_count');

      const setTxt = (id, v) => {
        const el = document.getElementById(id);
        if (el) el.textContent = String(v);
      };
      setTxt('lblAuditKpiImpresas', impresas);
      setTxt('lblAuditKpiEscaneadas', registradas);
      setTxt('lblAuditKpiArrastre', arrastre);
      setTxt('lblAuditKpiPendientes', pendientes);
      setTxt('lblAuditKpiSaltadas', saltadas);
    },

    renderAuditTables() {
      if (this.auditSubTab === 'comparativa') {
        this.renderReconciliationTable();
      } else {
        this.renderPrintHistoryTable();
      }
    },

    formatDateShort(dateStr) {
      if (!dateStr) return '-';
      const parts = String(dateStr).split('-');
      if (parts.length === 3) return `${parts[2]}/${parts[1]}/${parts[0]}`;
      return dateStr;
    },

    formatTimeShort(isoStr) {
      if (!isoStr) return '-';
      const dt = new Date(isoStr);
      if (isNaN(dt.getTime())) return '-';
      return dt.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
    },

    formatDateTimeShort(isoStr) {
      if (!isoStr) return '-';
      const dt = new Date(isoStr);
      if (isNaN(dt.getTime())) return '-';
      return `${dt.toLocaleDateString('es-AR')} ${dt.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}`;
    },

    renderReconciliationTable() {
      const tbody = document.getElementById('lblReconciliationBody');
      if (!tbody) return;
      const rows = this.getFilteredReconciliationRows();

      if (rows.length === 0) {
        tbody.innerHTML = `
          <tr>
            <td colspan="7" class="box-history-empty-cell">
              Sin movimientos de impresión o cajas registradas para el filtro actual. Cuando imprimas etiquetas aparecerá aquí la comparativa automática.
            </td>
          </tr>
        `;
        return;
      }

      tbody.innerHTML = rows.map(r => {
        const empCode = escapeHtmlSafe(r.codigo_empleado || '');
        const empName = escapeHtmlSafe(r.empleado_nombre || `Empacador ${empCode}`);
        const impPeriodo = Number(r.impresas_periodo) || 0;
        const regPeriodo = Number(r.total_registradas_periodo) || 0;
        const escMismo = Number(r.escaneadas_mismo_periodo) || 0;
        const escArrastre = Number(r.escaneadas_arrastre_anterior) || 0;
        const escSinLote = Number(r.escaneadas_sin_lote) || 0;
        const difPeriodo = Number(r.diferencia_periodo) || 0;
        const pendientesSaldo = Number(r.saldo_pendientes_total) || 0;
        const saltadas = Number(r.saltadas_count) || 0;
        const observadas = Number(r.observadas_pendientes) || 0;
        const anuladas = Number(r.anuladas_total) || 0;
        const maxImp = Number(r.max_correlativo_impreso) || 0;
        const maxEsc = Number(r.max_correlativo_escaneado) || 0;

        let difBadge = `<span class="ui-badge ui-badge-success">0 · Al día</span>`;
        if (difPeriodo < 0) {
          difBadge = `<span class="ui-badge ui-badge-warning">${difPeriodo} sin usar</span>`;
        } else if (difPeriodo > 0) {
          difBadge = `<span class="ui-badge ui-badge-info">+${difPeriodo} (arrastre/previas)</span>`;
        }

        const subParts = [];
        if (escMismo > 0) subParts.push(`Del período: <strong>${escMismo}</strong>`);
        if (escArrastre > 0) subParts.push(`<span style="color:var(--accent-primary);">Días ant.: <strong>${escArrastre}</strong></span>`);
        if (escSinLote > 0) subParts.push(`<span style="color:var(--text-muted);">Previas al sist.: ${escSinLote}</span>`);

        const saldoExtras = [];
        if (saltadas > 0) {
          saldoExtras.push(`<span class="ui-badge ui-badge-danger" title="Correlativos anteriores al máximo ya escaneado que quedaron sin pasar">⚠️ ${saltadas} saltada(s)</span>`);
        }
        if (observadas > 0) {
          saldoExtras.push(`<span class="ui-badge ui-badge-warning">${observadas} en Observadas</span>`);
        }
        if (anuladas > 0) {
          saldoExtras.push(`<span style="font-size:0.72rem; color:var(--text-muted);">${anuladas} anulada(s)</span>`);
        }

        return `
          <tr>
            <td>
              <div style="font-weight:700;">${empName}</div>
              <div style="font-size:0.75rem; color:var(--text-muted); font-family:var(--font-mono);">Cód. ${empCode}</div>
            </td>
            <td>
              <div style="font-weight:800; font-size:1rem;">${impPeriodo}</div>
              <div style="font-size:0.73rem; color:var(--text-muted);">
                ${r.ultima_impresion_at ? `Últ: ${escapeHtmlSafe(this.formatDateTimeShort(r.ultima_impresion_at))}` : 'Sin impresión'}
              </div>
            </td>
            <td>
              <div style="font-weight:800; font-size:1rem;">${regPeriodo}</div>
              <div style="font-size:0.73rem; color:var(--text-secondary); display:flex; gap:8px; flex-wrap:wrap;">
                ${subParts.join(' · ') || 'Sin cajas en el período'}
              </div>
            </td>
            <td>${difBadge}</td>
            <td>
              <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                <span class="ui-badge ${pendientesSaldo > 0 ? 'ui-badge-info' : 'ui-badge-success'}" style="font-weight:800;">
                  ${pendientesSaldo} en mano
                </span>
                ${saldoExtras.join(' ')}
              </div>
            </td>
            <td style="font-family:var(--font-mono); font-size:0.78rem;">
              <div>Imp: #${String(maxImp).padStart(4, '0')}</div>
              <div style="color:var(--text-muted);">Esc: #${String(maxEsc).padStart(4, '0')}</div>
            </td>
            <td class="text-right">
              <div style="display:inline-flex; gap:6px; flex-wrap:wrap; justify-content:flex-end;">
                ${pendientesSaldo > 0 ? `
                  <button type="button" class="btn-secondary btn-sm lbl-audit-btn-detail"
                    data-emp="${empCode}" data-name="${empName}" data-pend="1"
                    title="Ver correlativos pendientes o saltados en mano de este empacador">
                    <i class="fa-solid fa-list-check"></i> Pendientes (${pendientesSaldo})
                  </button>
                ` : ''}
                <button type="button" class="btn-secondary btn-sm lbl-audit-btn-detail"
                  data-emp="${empCode}" data-name="${empName}" data-pend="0"
                  title="Ver todas las etiquetas emitidas a este empacador">
                  <i class="fa-solid fa-eye"></i> Detalle
                </button>
              </div>
            </td>
          </tr>
        `;
      }).join('');
    },

    renderPrintHistoryTable() {
      const tbody = document.getElementById('lblPrintHistoryBody');
      if (!tbody) return;
      const rows = this.getFilteredLoteRows();

      if (rows.length === 0) {
        tbody.innerHTML = `
          <tr>
            <td colspan="6" class="box-history-empty-cell">
              No hay impresiones de etiquetas registradas en el período seleccionado. Cada impresión o descarga TSPL se registrará automáticamente aquí.
            </td>
          </tr>
        `;
        return;
      }

      tbody.innerHTML = rows.map(l => {
        const loteId = escapeHtmlSafe(l.id);
        const empCode = escapeHtmlSafe(l.codigo_empleado || '');
        const empName = escapeHtmlSafe(l.empleado_nombre || '');
        const dia = this.formatDateShort(l.fecha_dia);
        const hora = this.formatTimeShort(l.created_at);
        const calText = escapeHtmlSafe(l.nombre_calidad || `Calidad ${l.codigo_calidad || ''}`);
        const calibreText = escapeHtmlSafe(l.calibre_nombre || l.calibre || '-');
        const desdeStr = String(l.corr_desde || 0).padStart(4, '0');
        const hastaStr = String(l.corr_hasta || 0).padStart(4, '0');
        const cant = Number(l.cantidad) || 0;
        const usadas = Number(l.usadas_count) || 0;
        const pendientes = Number(l.pendientes_count) || 0;
        const anuladas = Number(l.anuladas_count) || 0;
        const observadas = Number(l.observadas_count) || 0;

        let usoBadgeClass = 'ui-badge-warning';
        if (cant > 0 && usadas >= cant) usoBadgeClass = 'ui-badge-success';
        else if (usadas === 0 && pendientes > 0) usoBadgeClass = 'ui-badge-info';

        return `
          <tr>
            <td>
              <div style="font-weight:700;">${escapeHtmlSafe(dia)} · ${escapeHtmlSafe(hora)} hs</div>
              <div style="font-size:0.74rem; color:var(--text-muted);">${escapeHtmlSafe(l.turno || '')} · ${escapeHtmlSafe(l.canal || '')}</div>
            </td>
            <td>
              <div style="font-weight:700;">${empName}</div>
              <div style="font-size:0.74rem; color:var(--text-muted);">Cód. ${empCode} · Por: ${escapeHtmlSafe(l.impreso_por || '-')}</div>
            </td>
            <td>
              <div style="font-weight:600;">${calText} · ${calibreText}</div>
              <div style="font-size:0.74rem; color:var(--text-muted); font-family:var(--font-mono);">${escapeHtmlSafe(l.primer_codigo || '')}</div>
            </td>
            <td>
              <div style="font-family:var(--font-mono); font-weight:700;">#${desdeStr} → #${hastaStr}</div>
              <div style="font-size:0.75rem; color:var(--text-secondary);"><strong>${cant}</strong> etiqueta(s)</div>
            </td>
            <td>
              <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                <span class="ui-badge ${usoBadgeClass}">${usadas} / ${cant} usadas</span>
                ${pendientes > 0 ? `<span class="ui-badge ui-badge-info">${pendientes} sin pasar</span>` : ''}
                ${observadas > 0 ? `<span class="ui-badge ui-badge-warning">${observadas} obs.</span>` : ''}
                ${anuladas > 0 ? `<span style="font-size:0.72rem; color:var(--text-muted);">${anuladas} anul.</span>` : ''}
              </div>
              ${l.ultima_fecha_uso ? `<div style="font-size:0.72rem; color:var(--text-muted); margin-top:3px;">Últ. escaneo: ${escapeHtmlSafe(this.formatDateTimeShort(l.ultima_fecha_uso))}</div>` : ''}
            </td>
            <td class="text-right">
              <button type="button" class="btn-secondary btn-sm lbl-audit-btn-lote"
                data-lote="${loteId}"
                data-title="Tanda #${desdeStr} → #${hastaStr} · ${empName}">
                <i class="fa-solid fa-barcode"></i> Ver Etiquetas
              </button>
            </td>
          </tr>
        `;
      }).join('');
    },

    async openDetailModal({ loteId = null, empCode = null, empName = '', title = '', soloPendientes = false } = {}) {
      const client = global.AppState && global.AppState.supabaseClient;
      const connected = global.AppState && global.AppState.supabaseConnected;
      if (!client || !connected) return;

      const modal = document.getElementById('lblDetailModal');
      const titleEl = document.getElementById('lblDetailModalTitle');
      const bodyEl = document.getElementById('lblDetailTableBody');
      const filterEl = document.getElementById('lblDetailFilterStatus');

      this.auditDetailContext = { loteId, empCode, empName, title, soloPendientes };
      this.auditDetailFilter = soloPendientes ? 'pendientes_all' : '';
      if (filterEl) filterEl.value = this.auditDetailFilter;

      if (titleEl) {
        titleEl.textContent = title || (empCode ? `Etiquetas de ${empName || empCode} (${empCode})` : 'Detalle de Etiquetas Emitidas');
      }
      if (bodyEl) {
        bodyEl.innerHTML = '<tr><td colspan="6" class="box-history-empty-cell">Cargando detalle de etiquetas desde Supabase...</td></tr>';
      }
      if (modal) modal.classList.add('open');

      const { data, error } = await client.rpc('obtener_detalle_etiquetas_emitidas', {
        p_lote_id: loteId || null,
        p_codigo_empleado: empCode || null,
        p_solo_pendientes: false,
        p_limit: 500
      });

      if (error) {
        if (bodyEl) {
          bodyEl.innerHTML = `<tr><td colspan="6" class="box-history-empty-cell">Error cargando detalle: ${escapeHtmlSafe(error.message)}</td></tr>`;
        }
        return;
      }

      this.auditDetailRows = Array.isArray(data) ? data : [];
      this.renderDetailModal();
    },

    closeDetailModal() {
      const modal = document.getElementById('lblDetailModal');
      if (modal) modal.classList.remove('open');
      this.auditDetailContext = null;
    },

    renderDetailModal() {
      const bodyEl = document.getElementById('lblDetailTableBody');
      const summaryEl = document.getElementById('lblDetailSummaryText');
      if (!bodyEl) return;

      const f = this.auditDetailFilter || '';
      const all = this.auditDetailRows || [];
      const filtered = all.filter(r => {
        if (!f) return true;
        if (f === 'pendientes_all') {
          return r.estado_calculado === 'pendiente' || r.estado_calculado === 'saltada' || r.estado_calculado === 'observada';
        }
        return r.estado_calculado === f;
      });

      if (summaryEl) {
        const used = all.filter(r => r.estado_calculado === 'usada').length;
        const pend = all.filter(r => r.estado_calculado === 'pendiente').length;
        const skip = all.filter(r => r.estado_calculado === 'saltada').length;
        const obs = all.filter(r => r.estado_calculado === 'observada').length;
        const voided = all.filter(r => r.estado_calculado === 'anulada').length;
        summaryEl.textContent = `${all.length} emitidas · ${used} usadas · ${pend} pendientes · ${skip} saltadas · ${obs} observadas · ${voided} anuladas`;
      }

      if (filtered.length === 0) {
        bodyEl.innerHTML = '<tr><td colspan="6" class="box-history-empty-cell">No hay etiquetas para el filtro seleccionado.</td></tr>';
        return;
      }

      const canManage = this.canManageAnulaciones();
      bodyEl.innerHTML = filtered.map(r => {
        const st = r.estado_calculado;
        let badge = '<span class="ui-badge ui-badge-info">Pendiente en mano</span>';
        if (st === 'usada') badge = '<span class="ui-badge ui-badge-success">Usada ✓</span>';
        else if (st === 'saltada') badge = '<span class="ui-badge ui-badge-danger">Saltada ⚠️</span>';
        else if (st === 'observada') badge = '<span class="ui-badge ui-badge-warning">Observada</span>';
        else if (st === 'anulada') badge = '<span class="ui-badge" style="background:rgba(148,163,184,0.18); color:var(--text-muted);">Anulada</span>';

        let traceInfo = 'Sin pasar aún por escáner';
        if (st === 'usada') {
          traceInfo = `Escaneada: ${this.formatDateTimeShort(r.escaneada_at)} · ${r.escaneada_linea || '-'}`;
        } else if (st === 'saltada') {
          traceInfo = 'Correlativo inferior al máximo ya escaneado (posible rotura o caja sin leer)';
        } else if (st === 'observada') {
          traceInfo = 'Pasó por escáner pero quedó retenida en Observadas';
        } else if (st === 'anulada') {
          traceInfo = `${r.motivo_anulacion || 'Anulada'}${r.anulada_por ? ' · ' + r.anulada_por : ''}`;
        }

        let actionHtml = '<span style="font-size:0.74rem; color:var(--text-muted);">—</span>';
        if (canManage && st !== 'usada') {
          if (r.estado_fisico === 'anulada') {
            actionHtml = `<button type="button" class="btn-secondary btn-sm lbl-btn-toggle-void" data-id="${escapeHtmlSafe(r.id)}" data-action="restore">Reactivar</button>`;
          } else {
            actionHtml = `<button type="button" class="btn-secondary btn-sm lbl-btn-toggle-void" data-id="${escapeHtmlSafe(r.id)}" data-action="void" title="Marcar etiqueta como rota, mojada o devuelta de rollo">Anular</button>`;
          }
        }

        return `
          <tr>
            <td style="font-family:var(--font-mono); font-weight:800;">#${escapeHtmlSafe(r.correlativo_str || String(r.correlativo))}</td>
            <td style="font-family:var(--font-mono); font-size:0.82rem;">${escapeHtmlSafe(r.codigo_barra)}</td>
            <td style="font-size:0.82rem;">${escapeHtmlSafe(r.nombre_calidad || '')} · ${escapeHtmlSafe(r.calibre_nombre || r.calibre || '-')}</td>
            <td style="font-size:0.8rem;">${escapeHtmlSafe(this.formatDateTimeShort(r.created_at))}</td>
            <td>
              <div>${badge}</div>
              <div style="font-size:0.72rem; color:var(--text-muted); margin-top:3px;">${escapeHtmlSafe(traceInfo)}</div>
            </td>
            <td class="text-right">${actionHtml}</td>
          </tr>
        `;
      }).join('');
    },

    async toggleLabelAnulada(emitidaId, action) {
      if (!this.canManageAnulaciones()) {
        if (typeof global.showToast === 'function') global.showToast('Sin permisos para anular etiquetas.', 'error');
        return;
      }
      const client = global.AppState && global.AppState.supabaseClient;
      if (!client) return;

      const isVoid = action === 'void';
      let reason = null;
      if (isVoid) {
        reason = window.prompt('Motivo de anulación (opcional):', 'Etiqueta dañada / devuelta sin usar');
        if (reason === null) return;
        reason = reason.trim() || 'Etiqueta dañada / devuelta sin usar';
      }

      const actor = (global.AppState.currentUser && (global.AppState.currentUser.nombre_completo || global.AppState.currentUser.username)) || 'Admin';
      const patch = isVoid
        ? { estado: 'anulada', anulada_at: new Date().toISOString(), anulada_por: actor, motivo_anulacion: reason }
        : { estado: 'pendiente', anulada_at: null, anulada_por: null, motivo_anulacion: null };

      const { error } = await client
        .from('etiquetas_emitidas')
        .update(patch)
        .eq('id', emitidaId);

      if (error) {
        if (typeof global.showToast === 'function') global.showToast(`Error actualizando etiqueta: ${error.message}`, 'error');
        return;
      }

      if (typeof global.showToast === 'function') {
        global.showToast(isVoid ? 'Etiqueta marcada como anulada.' : 'Etiqueta reactivada como pendiente.', 'success');
      }
      if (this.auditDetailContext) {
        await this.openDetailModal(this.auditDetailContext);
      }
      this.loadAuditData({ silent: true });
    },

    bindAuditEvents() {
      document.getElementById('lblMainTabDesigner')?.addEventListener('click', () => this.switchMainTab('designer'));
      document.getElementById('lblMainTabComparativa')?.addEventListener('click', () => this.switchMainTab('comparativa'));
      document.getElementById('lblMainTabHistorial')?.addEventListener('click', () => this.switchMainTab('historial'));
      document.getElementById('lblAuditTabComparativa')?.addEventListener('click', () => this.switchMainTab('comparativa'));
      document.getElementById('lblAuditTabHistorial')?.addEventListener('click', () => this.switchMainTab('historial'));
      document.getElementById('lblBtnRefreshAudit')?.addEventListener('click', () => this.loadAuditData());

      if (typeof document.querySelectorAll === 'function') {
        document.querySelectorAll('.lbl-audit-preset-btn').forEach(btn => {
          btn.addEventListener('click', () => this.setAuditDatePreset(btn.dataset.preset));
        });
      }

      ['lblAuditDateFrom', 'lblAuditDateTo', 'lblAuditEmpFilter'].forEach(id => {
        document.getElementById(id)?.addEventListener('change', () => {
          if (typeof document.querySelectorAll === 'function') {
            document.querySelectorAll('.lbl-audit-preset-btn').forEach(b => b.classList.remove('active'));
          }
          this.loadAuditData();
        });
      });

      document.getElementById('lblAuditSearchInput')?.addEventListener('input', () => {
        this.renderAuditKPIs();
        this.renderAuditTables();
      });

      document.getElementById('lblReconciliationBody')?.addEventListener('click', (e) => {
        const btn = e.target.closest('.lbl-audit-btn-detail');
        if (!btn) return;
        this.openDetailModal({
          empCode: btn.dataset.emp,
          empName: btn.dataset.name,
          soloPendientes: btn.dataset.pend === '1'
        });
      });

      document.getElementById('lblPrintHistoryBody')?.addEventListener('click', (e) => {
        const btn = e.target.closest('.lbl-audit-btn-lote');
        if (!btn) return;
        this.openDetailModal({
          loteId: btn.dataset.lote,
          title: btn.dataset.title
        });
      });

      document.getElementById('lblBtnCloseDetailModal')?.addEventListener('click', () => this.closeDetailModal());
      const detailModal = document.getElementById('lblDetailModal');
      if (detailModal) {
        detailModal.addEventListener('click', (e) => {
          if (e.target === detailModal) this.closeDetailModal();
        });
      }
      document.getElementById('lblDetailFilterStatus')?.addEventListener('change', (e) => {
        this.auditDetailFilter = e.target.value || '';
        this.renderDetailModal();
      });
      document.getElementById('lblDetailTableBody')?.addEventListener('click', (e) => {
        const btn = e.target.closest('.lbl-btn-toggle-void');
        if (!btn) return;
        this.toggleLabelAnulada(btn.dataset.id, btn.dataset.action);
      });
    },

    // --------------------------------------------------------------------------
    // 5. SINCRONIZACIÓN UI <-> DISEÑO
    // --------------------------------------------------------------------------
    syncDesignToControls() {
      const d = this.design;
      const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
      const setChk = (id, v) => { const el = document.getElementById(id); if (el) el.checked = Boolean(v); };

      setVal('lblDesignSizePreset', d.sizePreset);
      setVal('lblDesignWidthMm', d.widthMm);
      setVal('lblDesignHeightMm', d.heightMm);
      setVal('lblDesignColumns', d.columns || 1);
      setVal('lblDesignColGapMm', d.colGapMm !== undefined ? d.colGapMm : 2);
      setVal('lblDesignPaddingMm', d.paddingMm);
      setVal('lblDesignGapMm', d.gapMm);
      setVal('lblDesignLayout', d.layout);
      setVal('lblDesignFontScale', d.fontScale);
      setChk('lblDesignShowBorder', d.showBorder);
      setChk('lblDesignShowDividers', d.showDividers);
      setChk('lblDesignRotate90', d.rotate90);
      setChk('lblDesignUseDriverPaper', Boolean(d.useDriverPaper));

      setChk('lblDesignShowHeader', d.showHeader);
      setVal('lblDesignHeaderText', d.headerText);
      setVal('lblDesignSubtitleText', d.subtitleText);

      setChk('lblDesignShowCalidad', d.showCalidad);
      setVal('lblDesignCalidadFormat', d.calidadFormat);
      setVal('lblDesignCalidadStyle', d.calidadStyle);

      setChk('lblDesignShowCalibre', d.showCalibre);
      setVal('lblDesignCalibreFormat', d.calibreFormat);

      setChk('lblDesignShowEmpacador', d.showEmpacador);
      setVal('lblDesignEmpacadorFormat', d.empacadorFormat);
      setChk('lblDesignShowProductor', d.showProductor !== false);
      setVal('lblDesignProductorFormat', d.productorFormat || 'name');

      setChk('lblDesignShowEnvase', d.showEnvase);
      setChk('lblDesignShowCorrelativo', d.showCorrelativo);
      setChk('lblDesignShowFecha', d.showFecha);
      setChk('lblDesignShowTurno', d.showTurno);
      setVal('lblDesignCustomText', d.customText);

      setVal('lblDesignBarcodeHeightMm', d.barcodeHeightMm);
      const bhLabel = document.getElementById('lblDesignBarcodeHeightVal');
      if (bhLabel) bhLabel.textContent = `${d.barcodeHeightMm} mm`;
      setChk('lblDesignShowBarcodeText', d.showBarcodeText);
    },

    readControlsToDesign() {
      const getVal = (id, fallback) => { const el = document.getElementById(id); return el ? el.value : fallback; };
      const getNum = (id, fallback, min, max) => {
        const v = parseFloat(getVal(id, fallback));
        if (isNaN(v)) return fallback;
        return Math.max(min, Math.min(max, v));
      };
      const getChk = (id, fallback) => { const el = document.getElementById(id); return el ? el.checked : fallback; };

      this.design = {
        ...this.design,
        sizePreset: getVal('lblDesignSizePreset', '50x30_2col'),
        widthMm: getNum('lblDesignWidthMm', 50, 20, 200),
        heightMm: getNum('lblDesignHeightMm', 30, 15, 200),
        columns: getNum('lblDesignColumns', 2, 1, 2),
        colGapMm: getNum('lblDesignColGapMm', 2, 0, 20),
        paddingMm: getNum('lblDesignPaddingMm', 1.5, 0, 15),
        gapMm: getNum('lblDesignGapMm', 2, 0, 10),
        layout: getVal('lblDesignLayout', 'classic'),
        fontScale: getVal('lblDesignFontScale', 'md'),
        showBorder: getChk('lblDesignShowBorder', false),
        showDividers: getChk('lblDesignShowDividers', true),
        rotate90: getChk('lblDesignRotate90', false),
        useDriverPaper: getChk('lblDesignUseDriverPaper', false),

        showHeader: getChk('lblDesignShowHeader', true),
        headerText: getVal('lblDesignHeaderText', 'MAGARETTO'),
        subtitleText: getVal('lblDesignSubtitleText', ''),

        showCalidad: getChk('lblDesignShowCalidad', true),
        calidadFormat: getVal('lblDesignCalidadFormat', 'full'),
        calidadStyle: getVal('lblDesignCalidadStyle', 'inverted'),

        showCalibre: getChk('lblDesignShowCalibre', true),
        calibreFormat: getVal('lblDesignCalibreFormat', 'label'),

        showEmpacador: getChk('lblDesignShowEmpacador', true),
        empacadorFormat: getVal('lblDesignEmpacadorFormat', 'both'),
        showProductor: getChk('lblDesignShowProductor', true),
        productorFormat: getVal('lblDesignProductorFormat', 'name'),

        showEnvase: getChk('lblDesignShowEnvase', true),
        showCorrelativo: getChk('lblDesignShowCorrelativo', true),
        showFecha: getChk('lblDesignShowFecha', true),
        showTurno: getChk('lblDesignShowTurno', false),
        customText: getVal('lblDesignCustomText', ''),

        barcodeHeightMm: getNum('lblDesignBarcodeHeightMm', 15, 6, 40),
        showBarcodeText: getChk('lblDesignShowBarcodeText', true)
      };

      const bhLabel = document.getElementById('lblDesignBarcodeHeightVal');
      if (bhLabel) bhLabel.textContent = `${this.design.barcodeHeightMm} mm`;

      this.saveDesign();
      this.renderPreview();
    },

    bindEvents() {
      // Eventos de Variantes (regeneran el lote; el correlativo es automático e irrepetible por empacador)
      const varIds = ['lblVarCalidad', 'lblVarCalibre', 'lblVarEmpacador', 'lblVarEmpacadorManual', 'lblVarProductor', 'lblVarCantidad'];
      varIds.forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        const evt = (el.tagName === 'INPUT' && el.type !== 'checkbox' && el.type !== 'hidden') ? 'input' : 'change';
        el.addEventListener(evt, () => {
          if (id === 'lblVarCalidad' || id === 'lblVarCalibre') {
            this.renderMultiSelectors();
          }
          if (id === 'lblVarCantidad' && !el.disabled) {
            this._singleQtyBackup = this.clampMultiQty(el.value);
          }
          if (id === 'lblVarEmpacador') {
            this.toggleManualEmpacadorInput();
            this.syncEmpacadorSearchDisplay();
          }
          if (id === 'lblVarEmpacadorManual') {
            this.syncEmpacadorSearchDisplay();
          }
          this.generateBatch();
        });
      });

      // Buscador unificado y flexible de Empacador (código, nombre y apellido en el mismo campo)
      const empCombo = document.getElementById('lblVarEmpacadorCombo');
      const empSearch = document.getElementById('lblVarEmpacadorSearch');
      const empDropdown = document.getElementById('lblVarEmpacadorDropdown');
      const empToggle = document.getElementById('btnLblEmpacadorToggle');

      if (empSearch) {
        empSearch.addEventListener('focus', () => {
          empSearch.select();
          this.openEmpacadorDropdown('');
        });

        empSearch.addEventListener('click', (e) => {
          e.stopPropagation();
          if (!this._empDropdownOpen) {
            empSearch.select();
            this.openEmpacadorDropdown('');
          }
        });

        empSearch.addEventListener('input', () => {
          this.openEmpacadorDropdown(empSearch.value);
        });

        empSearch.addEventListener('keydown', (e) => {
          const total = this._empCurrentMatches.length;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (!this._empDropdownOpen) {
              this.openEmpacadorDropdown(empSearch.value === this.getEmpacadorDisplayLabel() ? '' : empSearch.value);
              return;
            }
            if (total > 0) {
              this._empHighlightIdx = (this._empHighlightIdx + 1) % total;
              this.renderEmpacadorDropdown(empSearch.value === this.getEmpacadorDisplayLabel() ? '' : empSearch.value);
              const activeEl = empDropdown?.querySelector('.lbl-emp-option.active');
              if (activeEl && typeof activeEl.scrollIntoView === 'function') activeEl.scrollIntoView({ block: 'nearest' });
            }
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            if (this._empDropdownOpen && total > 0) {
              this._empHighlightIdx = (this._empHighlightIdx - 1 + total) % total;
              this.renderEmpacadorDropdown(empSearch.value === this.getEmpacadorDisplayLabel() ? '' : empSearch.value);
              const activeEl = empDropdown?.querySelector('.lbl-emp-option.active');
              if (activeEl && typeof activeEl.scrollIntoView === 'function') activeEl.scrollIntoView({ block: 'nearest' });
            }
          } else if (e.key === 'Enter') {
            if (this._empDropdownOpen && total > 0) {
              e.preventDefault();
              const chosen = this._empCurrentMatches[Math.max(0, this._empHighlightIdx)] || this._empCurrentMatches[0];
              this.selectEmpacadorOption(chosen);
            }
          } else if (e.key === 'Escape') {
            e.preventDefault();
            this.closeEmpacadorDropdown(true);
            empSearch.blur();
          }
        });
      }

      if (empToggle) {
        empToggle.addEventListener('click', (e) => {
          e.stopPropagation();
          if (this._empDropdownOpen) {
            this.closeEmpacadorDropdown(true);
          } else {
            this.openEmpacadorDropdown('');
            if (empSearch) {
              empSearch.focus();
              empSearch.select();
            }
          }
        });
      }

      if (empDropdown) {
        empDropdown.addEventListener('mousedown', (e) => {
          const btn = e.target.closest('.lbl-emp-option[data-emp-idx]');
          if (!btn) return;
          e.preventDefault();
          const idx = parseInt(btn.getAttribute('data-emp-idx'), 10);
          const opt = this._empCurrentMatches[idx];
          if (opt) this.selectEmpacadorOption(opt);
        });
      }

      document.addEventListener('click', (e) => {
        if (this._empDropdownOpen && empCombo && !empCombo.contains(e.target)) {
          this.closeEmpacadorDropdown(true);
        }
        if (this._prodDropdownOpen && prodCombo && !prodCombo.contains(e.target)) {
          this.closeProductorDropdown(true);
        }
      });

      // Buscador unificado y flexible de Productor (nombre, razón social o automático)
      const prodCombo = document.getElementById('lblVarProductorCombo');
      const prodSearch = document.getElementById('lblVarProductorSearch');
      const prodDropdown = document.getElementById('lblVarProductorDropdown');
      const prodToggle = document.getElementById('btnLblProductorToggle');

      if (prodSearch) {
        prodSearch.addEventListener('focus', () => {
          prodSearch.select();
          this.openProductorDropdown('');
        });

        prodSearch.addEventListener('click', (e) => {
          e.stopPropagation();
          if (!this._prodDropdownOpen) {
            prodSearch.select();
            this.openProductorDropdown('');
          }
        });

        prodSearch.addEventListener('input', () => {
          this.openProductorDropdown(prodSearch.value);
        });

        prodSearch.addEventListener('keydown', (e) => {
          const total = this._prodCurrentMatches.length;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (!this._prodDropdownOpen) {
              this.openProductorDropdown(prodSearch.value === this.getProductorDisplayLabel() ? '' : prodSearch.value);
              return;
            }
            if (total > 0) {
              this._prodHighlightIdx = (this._prodHighlightIdx + 1) % total;
              this.renderProductorDropdown(prodSearch.value === this.getProductorDisplayLabel() ? '' : prodSearch.value);
              const activeEl = prodDropdown?.querySelector('.lbl-emp-option.active');
              if (activeEl && typeof activeEl.scrollIntoView === 'function') activeEl.scrollIntoView({ block: 'nearest' });
            }
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            if (this._prodDropdownOpen && total > 0) {
              this._prodHighlightIdx = (this._prodHighlightIdx - 1 + total) % total;
              this.renderProductorDropdown(prodSearch.value === this.getProductorDisplayLabel() ? '' : prodSearch.value);
              const activeEl = prodDropdown?.querySelector('.lbl-emp-option.active');
              if (activeEl && typeof activeEl.scrollIntoView === 'function') activeEl.scrollIntoView({ block: 'nearest' });
            }
          } else if (e.key === 'Enter') {
            if (this._prodDropdownOpen && total > 0) {
              e.preventDefault();
              const chosen = this._prodCurrentMatches[Math.max(0, this._prodHighlightIdx)] || this._prodCurrentMatches[0];
              this.selectProductorOption(chosen);
            }
          } else if (e.key === 'Escape') {
            e.preventDefault();
            this.closeProductorDropdown(true);
            prodSearch.blur();
          }
        });
      }

      if (prodToggle) {
        prodToggle.addEventListener('click', (e) => {
          e.stopPropagation();
          if (this._prodDropdownOpen) {
            this.closeProductorDropdown(true);
          } else {
            this.openProductorDropdown('');
            if (prodSearch) {
              prodSearch.focus();
              prodSearch.select();
            }
          }
        });
      }

      if (prodDropdown) {
        prodDropdown.addEventListener('mousedown', (e) => {
          const btn = e.target.closest('.lbl-emp-option[data-prod-idx]');
          if (!btn) return;
          e.preventDefault();
          const idx = parseInt(btn.getAttribute('data-prod-idx'), 10);
          const opt = this._prodCurrentMatches[idx];
          if (opt) this.selectProductorOption(opt);
        });
      }

      // Preset de tamaño
      const selPreset = document.getElementById('lblDesignSizePreset');
      if (selPreset) {
        selPreset.addEventListener('change', () => {
          const p = LABEL_SIZE_PRESETS[selPreset.value];
          if (p) {
            const wEl = document.getElementById('lblDesignWidthMm');
            const hEl = document.getElementById('lblDesignHeightMm');
            const cEl = document.getElementById('lblDesignColumns');
            const gEl = document.getElementById('lblDesignColGapMm');
            const pEl = document.getElementById('lblDesignPaddingMm');
            const bEl = document.getElementById('lblDesignBarcodeHeightMm');
            const fEl = document.getElementById('lblDesignFontScale');
            if (wEl) wEl.value = p.widthMm;
            if (hEl) hEl.value = p.heightMm;
            if (cEl && p.columns) cEl.value = p.columns;
            if (gEl && p.colGapMm !== undefined) gEl.value = p.colGapMm;
            if (pEl && p.paddingMm !== undefined) pEl.value = p.paddingMm;
            if (bEl && p.barcodeHeightMm) bEl.value = p.barcodeHeightMm;
            if (fEl && p.fontScale) fEl.value = p.fontScale;
            const subEl = document.getElementById('lblDesignSubtitleText');
            const envEl = document.getElementById('lblDesignShowEnvase');
            const fecEl = document.getElementById('lblDesignShowFecha');
            if (subEl && p.subtitleText !== undefined) subEl.value = p.subtitleText;
            if (envEl && p.showEnvase !== undefined) envEl.checked = p.showEnvase;
            if (fecEl && p.showFecha !== undefined) fecEl.checked = p.showFecha;
          }
          this.readControlsToDesign();
        });
      }

      // Botón intercambiar Ancho <-> Alto
      document.getElementById('lblBtnSwapDims')?.addEventListener('click', () => {
        const wEl = document.getElementById('lblDesignWidthMm');
        const hEl = document.getElementById('lblDesignHeightMm');
        const ps = document.getElementById('lblDesignSizePreset');
        if (wEl && hEl) {
          const tmp = wEl.value;
          wEl.value = hEl.value;
          hEl.value = tmp;
          if (ps) {
            const key = `${wEl.value}x${hEl.value}`;
            ps.value = LABEL_SIZE_PRESETS[key] ? key : 'custom';
          }
          this.readControlsToDesign();
        }
      });

      // Controles de diseño
      const designIds = [
        'lblDesignWidthMm', 'lblDesignHeightMm', 'lblDesignColumns', 'lblDesignColGapMm', 'lblDesignPaddingMm', 'lblDesignGapMm',
        'lblDesignLayout', 'lblDesignFontScale', 'lblDesignShowBorder', 'lblDesignShowDividers', 'lblDesignRotate90', 'lblDesignUseDriverPaper',
        'lblDesignShowHeader', 'lblDesignHeaderText', 'lblDesignSubtitleText',
        'lblDesignShowCalidad', 'lblDesignCalidadFormat', 'lblDesignCalidadStyle',
        'lblDesignShowCalibre', 'lblDesignCalibreFormat',
        'lblDesignShowEmpacador', 'lblDesignEmpacadorFormat', 'lblDesignShowProductor', 'lblDesignProductorFormat',
        'lblDesignShowEnvase', 'lblDesignShowCorrelativo', 'lblDesignShowFecha', 'lblDesignShowTurno',
        'lblDesignCustomText', 'lblDesignBarcodeHeightMm', 'lblDesignShowBarcodeText'
      ];
      designIds.forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        const evt = (el.tagName === 'INPUT' && (el.type === 'text' || el.type === 'number' || el.type === 'range')) ? 'input' : 'change';
        el.addEventListener(evt, () => {
          if (id === 'lblDesignWidthMm' || id === 'lblDesignHeightMm') {
            const ps = document.getElementById('lblDesignSizePreset');
            if (ps) ps.value = 'custom';
          }
          this.readControlsToDesign();
        });
      });

      // Navegación de vista previa del lote
      document.getElementById('lblBtnPrevPreview')?.addEventListener('click', () => {
        if (!this.batch.length) return;
        this.previewIndex = (this.previewIndex - 1 + this.batch.length) % this.batch.length;
        this.renderBatchSummary();
        this.renderPreview();
      });

      document.getElementById('lblBtnNextPreview')?.addEventListener('click', () => {
        if (!this.batch.length) return;
        this.previewIndex = (this.previewIndex + 1) % this.batch.length;
        this.renderBatchSummary();
        this.renderPreview();
      });

      // Plantillas (compartidas globalmente en Supabase)
      document.getElementById('lblTemplateSelect')?.addEventListener('change', (e) => {
        this.syncTemplateActionButtons();
        const tpl = this.templates.find(t => String(t.id) === String(e.target.value));
        if (!tpl) return;
        this.design = { ...DEFAULT_DESIGN, ...tpl.design };
        this.saveDesign();
        this.syncDesignToControls();
        this.renderPreview();
        if (typeof global.showToast === 'function') global.showToast(`Plantilla "${tpl.name}" aplicada.`, 'info');
      });

      document.getElementById('lblBtnSaveTemplate')?.addEventListener('click', async () => {
        const name = window.prompt('Nombre para esta nueva plantilla de etiqueta (compartida para todos):', `Diseño ${this.design.widthMm}x${this.design.heightMm} mm`);
        if (!name || !name.trim()) return;
        const newTpl = {
          id: 'tpl-' + Date.now(),
          name: name.trim(),
          design: JSON.parse(JSON.stringify(this.design)),
          updatedAt: new Date().toISOString()
        };
        this.templates.push(newTpl);
        this.renderTemplateSelect();
        const sel = document.getElementById('lblTemplateSelect');
        if (sel) sel.value = newTpl.id;
        this.syncTemplateActionButtons();
        await this.saveTemplates();
        if (typeof global.showToast === 'function') global.showToast(`Plantilla "${newTpl.name}" guardada para todos.`, 'success');
      });

      document.getElementById('lblBtnEditTemplate')?.addEventListener('click', () => this.editSelectedTemplate());
      document.getElementById('lblBtnDeleteTemplate')?.addEventListener('click', () => this.deleteSelectedTemplate());

      document.getElementById('lblBtnResetDesign')?.addEventListener('click', () => {
        this.design = { ...DEFAULT_DESIGN };
        this.saveDesign();
        this.syncDesignToControls();
        this.renderPreview();
        if (typeof global.showToast === 'function') global.showToast('Diseño restablecido a valores por defecto.', 'info');
      });

      // Botones de Impresión
      document.getElementById('lblBtnPrintDriver')?.addEventListener('click', () => this.printViaDriver());
      document.getElementById('lblBtnPrintTSPL')?.addEventListener('click', () => this.downloadTSPL());
      document.getElementById('lblBtnPrintSerial')?.addEventListener('click', () => this.printViaWebSerial());
    }
  };

  global.Code128SVG = { encode: encodeCode128, render: renderCode128SVG };
  global.LabelStudio = LabelStudio;

})(window);
