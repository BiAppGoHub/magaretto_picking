/* ==============================================================================
   MAGARETTO · VISTA TV EN VIVO (tv.js)
   Muestra en tiempo real las cajas del día corriente y el ranking por empacador.
   ============================================================================== */

(function () {
  const SUPABASE_URL = localStorage.getItem('magaretto_supabase_url') ||
    localStorage.getItem('vete_supabase_url') ||
    'https://dalhlqamxzmblggxffnt.supabase.co';
  const SUPABASE_KEY = localStorage.getItem('magaretto_supabase_key') ||
    localStorage.getItem('vete_supabase_key') ||
    'sb_publishable_eoaaNmuekqgQ2pl8T5a5Jg_uwhsHsLH';

  const ROTATE_MS = 9000;
  const VISIBILITY_RESYNC_MIN_MS = 15000;

  function getRowPageSize() {
    if (typeof window !== 'undefined') {
      if (window.innerWidth < 768) return 10;
      const rowHeightPx = Math.max(84, Math.min(128, Math.round(window.innerHeight * 0.115)));
      const availH = Math.max(320, window.innerHeight - 170);
      const rows = Math.max(3, Math.min(8, Math.floor(availH / rowHeightPx)));
      return rows * 2;
    }
    return 12;
  }

  function getFeedLimit() {
    if (typeof window !== 'undefined' && window.innerHeight < 760) return 3;
    return 4;
  }

  const LINE_FLASH_MS = 1800;

  const state = {
    client: null,
    todayStr: '',
    todayScans: [],
    employees: [],
    lastTotalBoxes: null,
    currentPage: 0,
    totalPages: 1,
    autoRotate: true,
    isLoading: false,
    realtimeChannel: null,
    realtimeRetryTimer: null,
    needsResyncOnSubscribe: false,
    lastHiddenAt: null,
    lastVisibilitySyncAt: 0,
    hasLoadedOnce: false,
    knownScanIds: new Set(),
    triggeredScanIds: new Set(),
    lineTimers: {},
    activeProducer: null
  };

  function renderActiveProducer(producerObj) {
    const pill = document.getElementById('tvActiveProducerPill');
    const nameEl = document.getElementById('tvActiveProducerName');
    if (!pill || !nameEl) return;

    const nombre = producerObj && producerObj.nombre ? String(producerObj.nombre).trim() : '';
    const razonSocial = producerObj && producerObj.razon_social ? String(producerObj.razon_social).trim() : '';
    const displayText = razonSocial || nombre;

    if (displayText) {
      nameEl.textContent = displayText;
      pill.classList.remove('is-empty');
      pill.title = razonSocial && nombre && razonSocial !== nombre ? `${razonSocial} (${nombre})` : displayText;
    } else {
      nameEl.textContent = 'Sin asignar';
      pill.classList.add('is-empty');
      pill.title = 'Sin productor activo asignado';
    }
  }

  function handleRemoteProducerValue(rawValue) {
    if (!rawValue) {
      state.activeProducer = null;
      renderActiveProducer(null);
      return;
    }
    try {
      const parsed = typeof rawValue === 'string' ? JSON.parse(rawValue) : rawValue;
      if (parsed && parsed.id && (parsed.razon_social || parsed.nombre)) {
        state.activeProducer = parsed;
      } else {
        state.activeProducer = null;
      }
    } catch (_) {
      state.activeProducer = null;
    }
    renderActiveProducer(state.activeProducer);
  }

  async function fetchActiveProducer() {
    if (!state.client) return;
    try {
      const { data, error } = await state.client
        .from('configuracion')
        .select('nombre_empresa')
        .eq('id', 'productor_jornada')
        .maybeSingle();

      if (!error) {
        handleRemoteProducerValue(data?.nombre_empresa || null);
      }
    } catch (_) {}
  }

  function resolveLineNumberFromScan(scan) {
    if (!scan || typeof scan !== 'object') return null;
    const cal = String(scan.codigo_calidad || '').trim().toUpperCase();
    if (cal === 'DS' || cal === 'DESCARTE') return null;

    const linea = String(scan.linea_empaque || '').trim();
    const lineaMatch = linea.match(/(?:zona|linea|línea)\s*([123])\b/i) || linea.match(/\b([123])\b/);
    if (lineaMatch) return lineaMatch[1];

    const origen = String(scan.origen_dispositivo || '').trim();
    const origenMatch = origen.match(/\b(?:esc[aá]ner\s*)?([123])[lr][12]\b/i) ||
      origen.match(/(?:zona|linea|línea)\s*([123])\b/i);
    if (origenMatch) return origenMatch[1];
    return null;
  }

  function triggerLineLight(lineNum) {
    if (lineNum !== '1' && lineNum !== '2' && lineNum !== '3') return;
    const el = document.getElementById(`tvLineInd${lineNum}`);
    if (!el) return;

    if (state.lineTimers[lineNum]) {
      clearTimeout(state.lineTimers[lineNum]);
    }
    el.classList.remove('is-active');
    void el.offsetWidth;
    el.classList.add('is-active');

    state.lineTimers[lineNum] = setTimeout(() => {
      el.classList.remove('is-active');
      delete state.lineTimers[lineNum];
    }, LINE_FLASH_MS);
  }

  function triggerLineLightForScan(scan) {
    if (!scan || !scan.id) return;
    const idStr = String(scan.id);
    if (state.triggeredScanIds.has(idStr)) return;
    state.triggeredScanIds.add(idStr);
    if (state.triggeredScanIds.size > 5000) {
      const first = state.triggeredScanIds.values().next().value;
      if (first) state.triggeredScanIds.delete(first);
    }
    const lineNum = resolveLineNumberFromScan(scan);
    if (lineNum) triggerLineLight(lineNum);
  }

  function getLocalDateString(dateObj = new Date()) {
    const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
    if (isNaN(d.getTime())) return getLocalDateString(new Date());
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function extractEmpCodeFromRecord(r) {
    if (!r) return '0000';
    if (r.codigo_empleado_extraido) return String(r.codigo_empleado_extraido).trim();
    const clean = String(r.codigo_barra_leido || '').trim().replace(/[^0-9A-Za-z]/g, '');
    if (clean.length === 11) return clean.substr(3, 4);
    if (clean.length >= 7 && (clean.startsWith('000') || clean.startsWith('002') || clean.startsWith('003'))) {
      return clean.substr(3, 4);
    }
    if (clean.length >= 4) return clean.slice(-4);
    return '0000';
  }

  function updateClock() {
    const now = new Date();
    const clockEl = document.getElementById('tvClock');
    const dateEl = document.getElementById('tvCurrentDate');
    const badgeEl = document.getElementById('tvDateBadge');

    if (clockEl) {
      clockEl.textContent = now.toLocaleTimeString('es-AR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });
    }
    if (dateEl) {
      dateEl.textContent = now.toLocaleDateString('es-AR', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric'
      });
    }
    const localIso = getLocalDateString(now);
    if (badgeEl) {
      badgeEl.textContent = now.toLocaleDateString('es-AR', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric'
      });
    }
    if (state.todayStr && localIso !== state.todayStr) {
      rolloverToLocalDate(localIso);
      renderDashboard();
    } else if (!state.todayStr) {
      state.todayStr = localIso;
    }
  }

  function updateLastUpdateTag() {
    const updateTag = document.getElementById('tvLastUpdateTag');
    if (updateTag) {
      updateTag.textContent = 'Act: ' + new Date().toLocaleTimeString('es-AR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });
    }
  }

  function rolloverToLocalDate(newDateStr) {
    state.todayStr = newDateStr;
    state.currentPage = 0;
    state.todayScans = (state.todayScans || []).filter(s => s && s.fecha_dia === newDateStr);
    const nextKnown = new Set();
    state.todayScans.forEach(s => {
      if (s && s.id != null) nextKnown.add(String(s.id));
    });
    state.knownScanIds = nextKnown;
    state.triggeredScanIds.clear();
    state.lastTotalBoxes = state.todayScans.length;
  }

  function setConnectionPill(isOnline, label) {
    const pill = document.getElementById('tvLiveStatus');
    const text = document.getElementById('tvLiveText');
    if (pill) pill.classList.toggle('offline', !isOnline);
    if (text) text.textContent = label || (isOnline ? 'EN VIVO' : 'SIN CONEXIÓN');
  }

  async function fetchAllRows(buildQuery) {
    const pageSize = 1000;
    const all = [];
    let from = 0;
    while (true) {
      const { data, error } = await buildQuery().range(from, from + pageSize - 1);
      if (error) return { data: null, error };
      const chunk = data || [];
      all.push(...chunk);
      if (chunk.length < pageSize) break;
      from += pageSize;
    }
    return { data: all, error: null };
  }

  async function fetchEmployees() {
    if (!state.client) return;
    try {
      const { data, error } = await state.client
        .from('empleados')
        .select('id, codigo_empleado, nombre_completo, activo')
        .order('nombre_completo', { ascending: true });
      if (!error && Array.isArray(data)) {
        state.employees = data;
      }
    } catch (e) {
      console.warn('Error cargando empleados en Vista TV:', e);
    }
  }

  async function fetchTodayScans() {
    if (!state.client || state.isLoading) return;
    state.isLoading = true;

    const todayLocal = getLocalDateString(new Date());
    state.todayStr = todayLocal;

    try {
      const { data, error } = await fetchAllRows(() =>
        state.client
          .from('registros_cajas')
          .select('id, empleado_id, codigo_barra_leido, codigo_empleado_extraido, empleado_nombre_snapshot, codigo_calidad, nombre_calidad, nombre_tipo_caja, fecha_hora, fecha_dia, linea_empaque, origen_dispositivo')
          .eq('fecha_dia', todayLocal)
          .order('fecha_hora', { ascending: false })
      );

      if (error) {
        console.warn('Error leyendo escaneos de hoy en Vista TV:', error);
        state.needsResyncOnSubscribe = true;
        setConnectionPill(false, 'REINTENTANDO...');
        return false;
      }

      const incoming = Array.isArray(data) ? data : [];
      const nextKnown = new Set();
      incoming.forEach(s => {
        if (!s || s.id == null) return;
        const sid = String(s.id);
        nextKnown.add(sid);
        if (state.hasLoadedOnce && !state.knownScanIds.has(sid)) {
          triggerLineLightForScan(s);
        }
      });
      state.knownScanIds = nextKnown;
      state.hasLoadedOnce = true;

      state.todayScans = incoming;
      setConnectionPill(true, 'EN VIVO');
      updateLastUpdateTag();
      renderDashboard();
      return true;
    } catch (e) {
      console.warn('Excepción en fetchTodayScans TV:', e);
      state.needsResyncOnSubscribe = true;
      setConnectionPill(false, 'SIN CONEXIÓN');
      return false;
    } finally {
      state.isLoading = false;
    }
  }

  async function resyncAll() {
    if (!state.client) return;
    await Promise.all([
      fetchEmployees(),
      fetchActiveProducer()
    ]);
    await fetchTodayScans();
  }

  function buildRanking(scans) {
    const empById = new Map();
    const empByCode = new Map();

    (state.employees || []).forEach(emp => {
      if (!emp) return;
      if (emp.id) empById.set(String(emp.id), emp);
      if (emp.codigo_empleado) {
        empByCode.set(String(emp.codigo_empleado).trim().toUpperCase(), emp);
      }
    });

    const grouped = new Map();

    scans.forEach(s => {
      const code = extractEmpCodeFromRecord(s).toUpperCase();
      const matchedEmp = (s.empleado_id && empById.get(String(s.empleado_id))) ||
        (code && empByCode.get(code)) ||
        null;

      const displayName = (matchedEmp && matchedEmp.nombre_completo) ||
        s.empleado_nombre_snapshot ||
        `Empacador ${code || '0000'}`;
      const displayCode = (matchedEmp && matchedEmp.codigo_empleado) || code || '----';
      const groupKey = matchedEmp
        ? `emp_${matchedEmp.id || displayCode}`
        : `snap_${displayCode}__${displayName.toLowerCase().trim()}`;

      if (!grouped.has(groupKey)) {
        grouped.set(groupKey, {
          key: groupKey,
          name: displayName,
          code: displayCode,
          count: 0,
          wasteCount: 0,
          lastScanAt: s.fecha_hora || ''
        });
      }

      const entry = grouped.get(groupKey);
      entry.count += 1;

      const qCode = String(s.codigo_calidad || '').trim().toUpperCase();
      const qName = String(s.nombre_calidad || '').toLowerCase();
      if (qCode === 'DESCARTE' || qCode === 'DS' || qName.includes('descarte')) {
        entry.wasteCount += 1;
      }
    });

    return Array.from(grouped.values()).sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return a.name.localeCompare(b.name, 'es');
    });
  }

  function renderQualityBreakdown(scans) {
    const container = document.getElementById('tvQualityChips');
    if (!container) return;

    if (!scans || scans.length === 0) {
      container.innerHTML = '';
      return;
    }

    const qualityMap = new Map();
    const colorByName = (name, code) => {
      const n = String(name || '').toLowerCase();
      const c = String(code || '').toUpperCase();
      if (c === 'DS' || c === 'DESCARTE' || n.includes('descarte')) return '#EF4444';
      if (n.includes('primera') || c === '1' || c === '000') return '#22C55E';
      if (n.includes('segunda') || c === '2' || c === '002') return '#F59E0B';
      if (n.includes('ara') || c === '3' || c === '003') return '#3B82F6';
      return '#A78BFA';
    };

    scans.forEach(s => {
      const qName = String(s.nombre_calidad || '').trim() || `Calidad ${s.codigo_calidad || '?'}`;
      const qCode = String(s.codigo_calidad || '').trim();
      if (!qualityMap.has(qName)) {
        qualityMap.set(qName, {
          name: qName,
          count: 0,
          color: colorByName(qName, qCode)
        });
      }
      qualityMap.get(qName).count += 1;
    });

    const items = Array.from(qualityMap.values()).sort((a, b) => b.count - a.count);
    container.innerHTML = items.map(item => `
      <span class="tv-qual-chip">
        <span class="tv-qual-dot" style="background:${item.color};"></span>
        <span>${escapeHtml(item.name)}:</span>
        <strong>${item.count.toLocaleString('es-AR')}</strong>
      </span>
    `).join('');
  }

  function renderLiveFeed(scans) {
    const feedEl = document.getElementById('tvLiveFeed');
    if (!feedEl) return;

    const latest = scans.slice(0, getFeedLimit());
    if (latest.length === 0) {
      feedEl.innerHTML = `
        <div class="tv-empty-state">
          <i class="fa-solid fa-barcode"></i>
          <strong>Esperando lecturas del día...</strong>
        </div>
      `;
      return;
    }

    feedEl.innerHTML = latest.map((s, idx) => {
      const empName = s.empleado_nombre_snapshot || `Empacador ${extractEmpCodeFromRecord(s)}`;
      const qual = s.nombre_calidad || 'Caja';
      const box = s.nombre_tipo_caja ? ` · ${s.nombre_tipo_caja}` : '';
      const zone = s.linea_empaque ? ` · ${s.linea_empaque}` : '';
      const dt = new Date(s.fecha_hora || Date.now());
      const timeStr = isNaN(dt.getTime())
        ? '--:--:--'
        : dt.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

      return `
        <div class="tv-feed-item${idx === 0 ? ' is-latest' : ''}">
          <div style="min-width:0;">
            <div class="tv-feed-emp">${escapeHtml(empName)}</div>
            <div class="tv-feed-sub">${escapeHtml(qual)}${escapeHtml(box)}${escapeHtml(zone)}</div>
          </div>
          <span class="tv-feed-badge">#${escapeHtml(extractEmpCodeFromRecord(s))}</span>
          <span class="tv-feed-time">${timeStr}</span>
        </div>
      `;
    }).join('');
  }

  function renderRanking(ranking, totalBoxes) {
    const listEl = document.getElementById('tvRankingList');
    const countEl = document.getElementById('tvRankingCount');
    const pageEl = document.getElementById('tvPageIndicator');

    if (countEl) {
      countEl.textContent = `${ranking.length} ${ranking.length === 1 ? 'empacador' : 'empacadores'}`;
    }

    if (!ranking || ranking.length === 0) {
      if (pageEl) pageEl.style.display = 'none';
      if (listEl) {
        listEl.innerHTML = `
          <div class="tv-empty-state">
            <i class="fa-solid fa-ranking-star"></i>
            <strong>Sin ranking todavía en la jornada de hoy</strong>
            <span>Cuando comiencen los escaneos, el ranking aparecerá automáticamente aquí.</span>
          </div>
        `;
      }
      return;
    }

    const pageSize = getRowPageSize();
    state.totalPages = Math.max(1, Math.ceil(ranking.length / pageSize));
    if (state.currentPage >= state.totalPages) state.currentPage = 0;

    if (pageEl) {
      if (state.totalPages > 1) {
        pageEl.style.display = 'inline-flex';
        pageEl.textContent = `Pág. ${state.currentPage + 1} / ${state.totalPages}`;
      } else {
        pageEl.style.display = 'none';
      }
    }

    if (!listEl) return;

    const start = state.currentPage * pageSize;
    const slice = ranking.slice(start, start + pageSize);
    const medalIcons = { 1: '🥇 ', 2: '🥈 ', 3: '🥉 ' };

    listEl.innerHTML = slice.map((emp, idx) => {
      const globalRank = 1 + start + idx;
      const rankClass = globalRank <= 3 ? ` rank-${globalRank}` : '';
      const posLabel = `${medalIcons[globalRank] || ''}${globalRank}°`;
      const unitLabel = emp.count === 1 ? 'CAJA' : 'CAJAS';
      const upperName = String(emp.name || '').toUpperCase();
      return `
        <div class="tv-rank-row${rankClass}">
          <span class="tv-rank-pos">${posLabel}</span>
          <span class="tv-rank-name" title="${escapeHtml(upperName)}">${escapeHtml(upperName)}</span>
          <span class="tv-rank-score">
            <span class="tv-rank-boxes">${emp.count.toLocaleString('es-AR')}</span>
            <span class="tv-rank-unit">${unitLabel}</span>
          </span>
        </div>
      `;
    }).join('');
  }

  function renderDashboard() {
    const scans = state.todayScans || [];
    const totalBoxes = scans.length;
    const ranking = buildRanking(scans);

    const totalEl = document.getElementById('tvTotalBoxes');
    if (totalEl) {
      totalEl.textContent = totalBoxes.toLocaleString('es-AR');
      if (state.lastTotalBoxes !== null && totalBoxes > state.lastTotalBoxes) {
        totalEl.classList.remove('bump');
        void totalEl.offsetWidth;
        totalEl.classList.add('bump');
        setTimeout(() => totalEl.classList.remove('bump'), 650);
      }
    }
    state.lastTotalBoxes = totalBoxes;

    const activeEl = document.getElementById('tvActivePackers');
    if (activeEl) activeEl.textContent = ranking.length.toLocaleString('es-AR');

    let ritmoHora = 0;
    if (scans.length > 1) {
      const timestamps = scans.map(s => new Date(s.fecha_hora).getTime()).filter(t => !isNaN(t));
      if (timestamps.length > 1) {
        const spanHrs = (Math.max(...timestamps) - Math.min(...timestamps)) / (1000 * 60 * 60);
        ritmoHora = spanHrs > 0.05 ? Math.round(totalBoxes / spanHrs) : totalBoxes * 10;
      }
    } else if (totalBoxes === 1) {
      ritmoHora = 15;
    }
    const ritmoEl = document.getElementById('tvBoxesPerHour');
    if (ritmoEl) ritmoEl.textContent = ritmoHora.toLocaleString('es-AR');

    const leader = ranking[0] || null;
    const leaderBoxesEl = document.getElementById('tvLeaderBoxes');
    const leaderNameEl = document.getElementById('tvLeaderName');
    if (leaderBoxesEl) leaderBoxesEl.textContent = leader ? leader.count.toLocaleString('es-AR') : '0';
    if (leaderNameEl) leaderNameEl.textContent = leader ? leader.name : '-';

    renderQualityBreakdown(scans);
    renderLiveFeed(scans);
    renderRanking(ranking, totalBoxes);
  }

  function applyScanRealtimeEvent(payload) {
    if (!payload) return;
    const localToday = getLocalDateString(new Date());
    const didRollover = Boolean(state.todayStr && localToday !== state.todayStr);
    if (didRollover) {
      rolloverToLocalDate(localToday);
    } else if (!state.todayStr) {
      state.todayStr = localToday;
    }

    const eventType = payload.eventType;
    if (eventType === 'INSERT') {
      const rec = payload.new;
      if (!rec || rec.fecha_dia !== state.todayStr) {
        if (didRollover) renderDashboard();
        return;
      }
      const recId = rec.id != null ? String(rec.id) : null;
      const isNewId = recId ? !state.knownScanIds.has(recId) : true;
      if (recId) {
        const existingIdx = state.todayScans.findIndex(s => s && String(s.id) === recId);
        if (existingIdx !== -1) {
          state.todayScans.splice(existingIdx, 1);
        }
        state.knownScanIds.add(recId);
      }
      const recTs = rec.fecha_hora ? new Date(rec.fecha_hora).getTime() : NaN;
      const headTs = state.todayScans[0]?.fecha_hora ? new Date(state.todayScans[0].fecha_hora).getTime() : NaN;
      state.todayScans.unshift(rec);
      if (!isNaN(recTs) && !isNaN(headTs) && recTs < headTs) {
        state.todayScans.sort((a, b) => new Date(b.fecha_hora || 0) - new Date(a.fecha_hora || 0));
      }
      if (isNewId) {
        triggerLineLightForScan(rec);
      }
      updateLastUpdateTag();
      renderDashboard();
      return;
    }

    if (eventType === 'UPDATE') {
      const rec = payload.new;
      if (!rec || rec.id == null) {
        if (didRollover) renderDashboard();
        return;
      }
      const recId = String(rec.id);
      const idx = state.todayScans.findIndex(s => s && String(s.id) === recId);
      let changed = false;
      if (rec.fecha_dia === state.todayStr) {
        if (idx !== -1) {
          state.todayScans[idx] = rec;
        } else {
          state.todayScans.unshift(rec);
          state.todayScans.sort((a, b) => new Date(b.fecha_hora || 0) - new Date(a.fecha_hora || 0));
        }
        state.knownScanIds.add(recId);
        changed = true;
      } else if (idx !== -1) {
        state.todayScans.splice(idx, 1);
        state.knownScanIds.delete(recId);
        changed = true;
      }
      if (changed) updateLastUpdateTag();
      if (changed || didRollover) renderDashboard();
      return;
    }

    if (eventType === 'DELETE') {
      const oldId = payload.old && payload.old.id != null ? String(payload.old.id) : null;
      let changed = false;
      if (oldId) {
        const beforeLen = state.todayScans.length;
        state.todayScans = state.todayScans.filter(s => s && String(s.id) !== oldId);
        state.knownScanIds.delete(oldId);
        changed = state.todayScans.length !== beforeLen;
      }
      if (changed) updateLastUpdateTag();
      if (changed || didRollover) renderDashboard();
      return;
    }

    if (didRollover) {
      renderDashboard();
    }
  }

  function applyEmployeeRealtimeEvent(payload) {
    if (!payload) return;
    const eventType = payload.eventType;
    if (eventType === 'INSERT' || eventType === 'UPDATE') {
      const rec = payload.new;
      if (!rec || rec.id == null) return;
      const recId = String(rec.id);
      const idx = state.employees.findIndex(e => e && String(e.id) === recId);
      if (idx !== -1) {
        state.employees[idx] = { ...state.employees[idx], ...rec };
      } else {
        state.employees.push(rec);
      }
      renderDashboard();
    } else if (eventType === 'DELETE') {
      const oldId = payload.old && payload.old.id != null ? String(payload.old.id) : null;
      if (!oldId) return;
      state.employees = state.employees.filter(e => e && String(e.id) !== oldId);
      renderDashboard();
    }
  }

  function setupRealtime(forceReset = false) {
    if (!state.client) return;
    if (forceReset && state.realtimeChannel && typeof state.client.removeChannel === 'function') {
      const prevChannel = state.realtimeChannel;
      state.realtimeChannel = null;
      try { state.client.removeChannel(prevChannel); } catch (_) {}
    }
    const chState = state.realtimeChannel && state.realtimeChannel.state;
    if (state.realtimeChannel && (chState === 'joined' || chState === 'joining')) return;
    if (state.realtimeRetryTimer) {
      clearTimeout(state.realtimeRetryTimer);
      state.realtimeRetryTimer = null;
    }
    try {
      const channel = state.client
        .channel('magaretto-tv-live')
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'registros_cajas' },
          applyScanRealtimeEvent
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'empleados' },
          applyEmployeeRealtimeEvent
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'configuracion' },
          (payload) => {
            const row = payload?.new || payload?.old;
            if (row && row.id === 'productor_jornada') {
              handleRemoteProducerValue(payload?.eventType === 'DELETE' ? null : payload?.new?.nombre_empresa);
            }
          }
        );

      state.realtimeChannel = channel;
      channel.subscribe((status) => {
        if (state.realtimeChannel !== channel) return;
        if (status === 'SUBSCRIBED') {
          setConnectionPill(true, 'EN VIVO');
          if (state.needsResyncOnSubscribe) {
            state.needsResyncOnSubscribe = false;
            resyncAll();
          }
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          state.needsResyncOnSubscribe = true;
          setConnectionPill(false, 'RECONECTANDO...');
          state.realtimeChannel = null;
          if (typeof state.client.removeChannel === 'function') {
            try { state.client.removeChannel(channel); } catch (_) {}
          }
          if (state.realtimeRetryTimer) clearTimeout(state.realtimeRetryTimer);
          state.realtimeRetryTimer = setTimeout(() => setupRealtime(), 5000);
        }
      });
    } catch (e) {
      state.realtimeChannel = null;
      state.needsResyncOnSubscribe = true;
      console.warn('Error en Realtime Vista TV:', e);
    }
  }

  function bindControls() {
    const btnTheme = document.getElementById('btnTvTheme');
    const themeIcon = document.getElementById('tvThemeIcon');
    const syncThemeIcon = () => {
      const isLight = document.documentElement.getAttribute('data-theme') === 'light';
      if (themeIcon) themeIcon.className = isLight ? 'fa-solid fa-moon' : 'fa-solid fa-sun';
    };
    syncThemeIcon();

    if (btnTheme) {
      btnTheme.addEventListener('click', () => {
        const isLight = document.documentElement.getAttribute('data-theme') === 'light';
        const next = isLight ? 'dark' : 'light';
        document.documentElement.setAttribute('data-theme', next);
        try {
          localStorage.setItem('magaretto_tv_theme', next);
        } catch (_) {}
        syncThemeIcon();
      });
    }

    const btnRefresh = document.getElementById('btnTvRefresh');
    if (btnRefresh) {
      btnRefresh.addEventListener('click', () => {
        resyncAll();
      });
    }

    const btnRotate = document.getElementById('btnTvRotate');
    const rotateIcon = document.getElementById('tvRotateIcon');
    const rotateLbl = document.getElementById('tvRotateLabel');
    const syncRotateUI = () => {
      if (rotateIcon) rotateIcon.className = state.autoRotate ? 'fa-solid fa-pause' : 'fa-solid fa-play';
      if (rotateLbl) rotateLbl.textContent = state.autoRotate ? 'Auto ON' : 'Pausa';
    };
    syncRotateUI();

    if (btnRotate) {
      btnRotate.addEventListener('click', () => {
        if (state.totalPages > 1 && !state.autoRotate) {
          state.currentPage = (state.currentPage + 1) % state.totalPages;
          renderDashboard();
        }
        state.autoRotate = !state.autoRotate;
        syncRotateUI();
      });
    }

    const btnFs = document.getElementById('btnTvFullscreen');
    const fsIcon = document.getElementById('tvFullscreenIcon');
    if (btnFs) {
      btnFs.addEventListener('click', () => {
        if (!document.fullscreenElement) {
          document.documentElement.requestFullscreen?.().catch(() => {});
        } else {
          document.exitFullscreen?.().catch(() => {});
        }
      });
      document.addEventListener('fullscreenchange', () => {
        if (fsIcon) {
          fsIcon.className = document.fullscreenElement ? 'fa-solid fa-compress' : 'fa-solid fa-expand';
        }
      });
    }
  }

  async function init() {
    bindControls();
    updateClock();
    setInterval(updateClock, 1000);

    if (!window.supabase || typeof window.supabase.createClient !== 'function') {
      setConnectionPill(false, 'SIN LIBRERÍA');
      return;
    }

    state.client = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: { persistSession: false },
      realtime: { params: { eventsPerSecond: 10 } }
    });
    state.needsResyncOnSubscribe = false;
    await resyncAll();
    setupRealtime();

    window.addEventListener('offline', () => {
      state.needsResyncOnSubscribe = true;
      setConnectionPill(false, 'SIN CONEXIÓN');
    });

    window.addEventListener('online', () => {
      state.needsResyncOnSubscribe = false;
      setupRealtime(true);
      resyncAll();
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        state.lastHiddenAt = Date.now();
        return;
      }
      if (document.visibilityState === 'visible') {
        const now = Date.now();
        const hiddenMs = state.lastHiddenAt ? (now - state.lastHiddenAt) : 0;
        state.lastHiddenAt = null;
        const chState = state.realtimeChannel && state.realtimeChannel.state;
        const socketHealthy = Boolean(state.realtimeChannel && chState === 'joined');
        const canThrottleRun = (now - state.lastVisibilitySyncAt) > VISIBILITY_RESYNC_MIN_MS;

        if (!socketHealthy) {
          setupRealtime();
          if (canThrottleRun) {
            state.lastVisibilitySyncAt = now;
            state.needsResyncOnSubscribe = false;
            resyncAll();
          }
        } else if (hiddenMs > VISIBILITY_RESYNC_MIN_MS && canThrottleRun) {
          state.lastVisibilitySyncAt = now;
          resyncAll();
        }
      }
    });

    setInterval(() => {
      if (state.autoRotate && state.totalPages > 1) {
        state.currentPage = (state.currentPage + 1) % state.totalPages;
        renderDashboard();
      }
    }, ROTATE_MS);

    let resizeTimer = null;
    window.addEventListener('resize', () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => renderDashboard(), 150);
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
