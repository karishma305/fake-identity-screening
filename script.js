/* ============================================================================
   ShieldScan AI — AI-Based Fake Identity & Document Screening System
   Complete Client-Side Full-Stack Application (HTML + CSS + JS)
   ============================================================================ */

(() => {
  'use strict';

  // Configure PDF.js worker
  if (window.pdfjsLib) {
    pdfjsLib.GlobalWorkerOptions.workerSrc =
      'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  }

  // ==================== STORAGE KEYS & DATABASE LAYER ====================
  const DB_KEYS = {
    USERS: 'shieldscan_users_v1',
    DOCS: 'shieldscan_documents_v1',
    RESULTS: 'shieldscan_results_v1',
    REPORTS: 'shieldscan_reports_v1',
    SESSION: 'shieldscan_session_v1',
    SETTINGS: 'shieldscan_settings_v1',
    NOTIFS: 'shieldscan_notifs_v1'
  };

  const readTable = (key) => {
    try {
      return JSON.parse(localStorage.getItem(key) || '[]');
    } catch {
      return [];
    }
  };

  const writeTable = (key, data) => {
    localStorage.setItem(key, JSON.stringify(data));
  };

  const readObj = (key, fallback = {}) => {
    try {
      return JSON.parse(localStorage.getItem(key) || 'null') || fallback;
    } catch {
      return fallback;
    }
  };

  // ==================== CRYPTO / SHA-256 HELPERS ====================
  async function sha256FromBytes(uint8Array) {
    if (window.crypto && window.crypto.subtle) {
      const hashBuffer = await window.crypto.subtle.digest('SHA-256', uint8Array);
      return Array.from(new Uint8Array(hashBuffer))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
    // Fallback deterministic hash when opened via insecure non-HTTPS contexts
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < uint8Array.length; i++) {
      h1 ^= uint8Array[i];
      h1 = Math.imul(h1, 0x01000193);
      h2 = Math.imul(h2 ^ uint8Array[i], 0x85ebca6b);
    }
    return ((h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')).repeat(4);
  }

  async function sha256Text(text) {
    return sha256FromBytes(new TextEncoder().encode(text));
  }

  function generateId(prefix = 'id') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function generateRefId() {
    const d = new Date();
    const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    const rand = Math.floor(1000 + Math.random() * 9000);
    return `SCR-${ymd}-${rand}`;
  }

  // ==================== APPLICATION STATE ====================
  const state = {
    currentUser: null,
    currentPage: 'dashboard',
    stagedFile: null,      // Temporary uploaded file in memory
    activeScreening: null, // Active OCR + screening session object
    activeResult: null,    // Currently viewed ScreeningResult object
    sessionGeminiKey: '',  // Memory-only optional user key
    charts: { monthly: null, risk: null }
  };

  // ==================== UI HELPERS (TOAST, MODAL, ICONS) ====================
  function refreshIcons() {
    if (window.lucide) {
      lucide.createIcons();
    }
  }

  function showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, 3800);
  }

  function openConfirm(title, message) {
    return new Promise((resolve) => {
      const modal = document.getElementById('confirm-modal');
      document.getElementById('confirm-title').textContent = title;
      document.getElementById('confirm-message').textContent = message;
      modal.classList.remove('hidden');

      const okBtn = document.getElementById('confirm-ok-btn');
      const cancelBtn = document.getElementById('confirm-cancel-btn');

      const cleanup = (val) => {
        modal.classList.add('hidden');
        okBtn.removeEventListener('click', onOk);
        cancelBtn.removeEventListener('click', onCancel);
        resolve(val);
      };
      const onOk = () => cleanup(true);
      const onCancel = () => cleanup(false);

      okBtn.addEventListener('click', onOk);
      cancelBtn.addEventListener('click', onCancel);
    });
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function escapeHtml(str = '') {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getUserSettings() {
    const all = readObj(DB_KEYS.SETTINGS, {});
    const uid = state.currentUser?.id || 'default';
    return {
      notifAlerts: true,
      autoPurge: true,
      redactPii: true,
      aiProxyUrl: '',
      ...(all[uid] || {})
    };
  }

  function saveUserSettings(patch) {
    if (!state.currentUser) return;
    const all = readObj(DB_KEYS.SETTINGS, {});
    all[state.currentUser.id] = { ...getUserSettings(), ...patch };
    localStorage.setItem(DB_KEYS.SETTINGS, JSON.stringify(all));
  }

  function pushNotification(text) {
    if (!state.currentUser) return;
    const notifs = readTable(DB_KEYS.NOTIFS);
    notifs.unshift({
      id: generateId('ntf'),
      userId: state.currentUser.id,
      text,
      read: false,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    });
    writeTable(DB_KEYS.NOTIFS, notifs.slice(0, 40));
    renderNotifications();
  }

  function renderNotifications() {
    if (!state.currentUser) return;
    const notifs = readTable(DB_KEYS.NOTIFS).filter((n) => n.userId === state.currentUser.id);
    const unread = notifs.some((n) => !n.read);
    document.getElementById('notif-dot').classList.toggle('hidden', !unread);
    const list = document.getElementById('notif-list');
    if (!notifs.length) {
      list.innerHTML = `<div class="notif-item muted-text">No alerts yet.</div>`;
      return;
    }
    list.innerHTML = notifs
      .slice(0, 8)
      .map(
        (n) => `
      <div class="notif-item">
        <div>${escapeHtml(n.text)}</div>
        <small class="muted-text">${escapeHtml(n.time)}</small>
      </div>`
      )
      .join('');
  }

  // ==================== VIEW & NAVIGATION ROUTING ====================
  function showRootView(viewName) {
    document.getElementById('view-landing').classList.toggle('hidden', viewName !== 'landing');
    document.getElementById('view-auth').classList.toggle('hidden', viewName !== 'auth');
    document.getElementById('view-app').classList.toggle('hidden', viewName !== 'app');
    refreshIcons();
  }

  function navigateToPage(page) {
    if (!state.currentUser) {
      showRootView('auth');
      return;
    }
    state.currentPage = page;
    const titles = {
      dashboard: 'Dashboard',
      upload: 'Upload Document',
      screening: 'Document Screening',
      results: 'Screening Results',
      history: 'Screening History',
      reports: 'Verification Reports',
      profile: 'User Profile',
      settings: 'Settings'
    };

    document.getElementById('topbar-page-title').textContent = titles[page] || 'Dashboard';

    document.querySelectorAll('.app-page').forEach((sec) => {
      sec.classList.toggle('hidden', sec.id !== `page-${page}`);
    });

    document.querySelectorAll('.sidebar-nav .nav-item[data-nav]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.nav === page);
    });

    // Close mobile sidebar drawer
    document.getElementById('app-sidebar').classList.remove('open');
    document.getElementById('sidebar-backdrop').classList.add('hidden');

    if (page === 'dashboard') renderDashboard();
    if (page === 'screening') renderScreeningWorkspace();
    if (page === 'results') renderResultsPage();
    if (page === 'history') renderHistoryTable();
    if (page === 'reports') renderReportsTable();
    if (page === 'profile') renderProfilePage();
    if (page === 'settings') renderSettingsPage();

    refreshIcons();
  }

  // ==================== AUTHENTICATION ====================
  async function ensureDemoAccountAndSeed() {
    const users = readTable(DB_KEYS.USERS);
    const demoEmail = 'demo@shieldscan.edu';
    let demoUser = users.find((u) => u.email === demoEmail);
    if (!demoUser) {
      demoUser = {
        id: 'user_demo_student',
        fullName: 'Demo Student',
        email: demoEmail,
        passwordHash: await sha256Text('Demo@123'),
        createdAt: new Date().toISOString()
      };
      users.push(demoUser);
      writeTable(DB_KEYS.USERS, users);
    }
    return demoUser;
  }

  async function seedDemonstrationRecords(userId) {
    const existing = readTable(DB_KEYS.RESULTS).filter((r) => r.userId === userId);
    if (existing.some((r) => r.isDemoSeed)) {
      showToast('Demonstration records are already loaded in your dashboard.', 'info');
      return;
    }

    const now = Date.now();
    const day = 86400000;
    const samples = [
      {
        docName: '[DEMO] Synthetic_National_ID_Clear.png',
        docType: 'Identity Card',
        daysAgo: 28,
        score: 10,
        riskLevel: 'Low Risk',
        fields: { name: 'JOHNATHAN DOE', docId: 'SYN-9042-8810', dob: '1998-04-15', expiry: '2030-04-15', other: 'SYNTHETIC DEMO AUTHORITY' },
        checks: [
          { name: 'Image Quality', status: 'Passed', level: 'pass', explanation: 'Resolution (900x560), sharpness, and lighting fall within acceptable screening thresholds.', action: 'No quality remediation required.' },
          { name: 'OCR Extraction', status: 'Passed', level: 'pass', explanation: 'Text extracted cleanly with 93% mean confidence.', action: 'Verify extracted ID string visually.' },
          { name: 'Text Consistency', status: 'Passed', level: 'pass', explanation: 'Consistent YYYY-MM-DD date formatting and expected spacing.', action: 'Proceed with standard verification.' },
          { name: 'Missing Information', status: 'Passed', level: 'pass', explanation: 'All core fields expected for Identity Card were detected.', action: 'None.' },
          { name: 'Image Anomaly Checks', status: 'Passed', level: 'pass', explanation: 'Local block variance appears uniform across document regions.', action: 'No heuristic anomalies noted.' },
          { name: 'Duplicate Detection', status: 'Passed', level: 'pass', explanation: 'SHA-256 hash is unique in this user workspace.', action: 'None.' }
        ]
      },
      {
        docName: '[DEMO] Synthetic_Passport_LowLight.jpg',
        docType: 'Passport',
        daysAgo: 12,
        score: 42,
        riskLevel: 'Medium Risk',
        fields: { name: 'ELENA VANCE', docId: 'PASS-SYN-4412', dob: '1995-09-21', expiry: '2028-09-20', other: 'SYNTHETIC DEMO' },
        checks: [
          { name: 'Image Quality', status: 'Review Required', level: 'warn', explanation: 'Low luminance and elevated blur detected (Laplacian edge variance below threshold).', action: 'Request a sharper, well-lit re-capture.' },
          { name: 'OCR Extraction', status: 'Review Required', level: 'warn', explanation: 'Moderate OCR confidence (61%) due to dim contrast.', action: 'Manually confirm passport number.' },
          { name: 'Text Consistency', status: 'Passed', level: 'pass', explanation: 'Detected date values follow valid chronology.', action: 'None.' },
          { name: 'Missing Information', status: 'Passed', level: 'pass', explanation: 'Name, Passport ID, DOB, and Expiry are present.', action: 'None.' },
          { name: 'Image Anomaly Checks', status: 'Passed', level: 'pass', explanation: 'No sharp localized variance spikes detected.', action: 'None.' },
          { name: 'Duplicate Detection', status: 'Passed', level: 'pass', explanation: 'File hash is unique.', action: 'None.' }
        ]
      },
      {
        docName: '[DEMO] Synthetic_DriverLicence_Expired.png',
        docType: 'Driving Licence',
        daysAgo: 2,
        score: 74,
        riskLevel: 'High Risk',
        fields: { name: 'ALEX MERCER', docId: '', dob: '1992-01-10', expiry: '2022-05-01', other: 'SYNTHETIC DEMO' },
        checks: [
          { name: 'Image Quality', status: 'Passed', level: 'pass', explanation: 'Image resolution and lighting are adequate.', action: 'None.' },
          { name: 'OCR Extraction', status: 'Review Required', level: 'warn', explanation: 'Document identification number could not be parsed cleanly.', action: 'Inspect physical card or re-scan.' },
          { name: 'Text Consistency', status: 'High-Risk Indicator', level: 'danger', explanation: 'Expiry date (2022-05-01) is in the past; document appears expired.', action: 'Reject expired credential or request updated licence.' },
          { name: 'Missing Information', status: 'High-Risk Indicator', level: 'danger', explanation: 'Required field missing from OCR output: Document / ID Number.', action: 'Do not rely on automated approval; perform manual review.' },
          { name: 'Image Anomaly Checks', status: 'Review Required', level: 'warn', explanation: 'Localized block noise variance outlier detected near text band (heuristic indicator only).', action: 'Visually inspect text overlay area for artifacts.' },
          { name: 'Duplicate Detection', status: 'Passed', level: 'pass', explanation: 'No duplicate hash found.', action: 'None.' }
        ]
      }
    ];

    const docs = readTable(DB_KEYS.DOCS);
    const results = readTable(DB_KEYS.RESULTS);
    const reports = readTable(DB_KEYS.REPORTS);

    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const ts = new Date(now - s.daysAgo * day).toISOString();
      const docId = generateId('doc');
      const resId = generateId('res');
      const refId = `SCR-DEMO-10${i + 1}`;
      const fakeHash = await sha256Text(`demo_${s.docName}_${userId}`);

      docs.push({
        id: docId,
        userId,
        filename: s.docName,
        documentType: s.docType,
        fileHash: fakeHash,
        uploadDate: ts,
        processingStatus: 'Completed'
      });

      const summary = buildLocalAiSummary({
        docName: s.docName,
        docType: s.docType,
        riskScore: s.score,
        riskLevel: s.riskLevel,
        checks: s.checks,
        fields: s.fields,
        redactPii: true
      });

      results.push({
        id: resId,
        documentId: docId,
        userId,
        refId,
        docName: s.docName,
        docType: s.docType,
        fileHash: fakeHash,
        riskScore: s.score,
        riskLevel: s.riskLevel,
        extractedText: `[SYNTHETIC DEMO DATA]\nNAME: ${s.fields.name}\nID: ${s.fields.docId || 'N/A'}\nDOB: ${s.fields.dob}\nEXP: ${s.fields.expiry}`,
        fields: s.fields,
        checks: s.checks,
        formulaBreakdown: [
          { label: 'Demo Pre-Computed Screening Score', points: s.score, max: 100 }
        ],
        aiSummary: summary,
        aiEngine: 'Local Rule Explainer [DEMO DATA]',
        screeningDate: ts,
        previewDataUrl: null,
        isDemoSeed: true
      });

      reports.push({
        id: generateId('rpt'),
        userId,
        screeningId: resId,
        reportReference: `RPT-${refId}`,
        docName: s.docName,
        docType: s.docType,
        riskLevel: s.riskLevel,
        createdAt: ts
      });
    }

    writeTable(DB_KEYS.DOCS, docs);
    writeTable(DB_KEYS.RESULTS, results);
    writeTable(DB_KEYS.REPORTS, reports);
    pushNotification('Loaded 3 synthetic demonstration screening records.');
    showToast('3 synthetic demonstration records loaded!', 'success');
    renderDashboard();
  }

  function loginUser(user, remember = true) {
    state.currentUser = user;
    const sessionData = { userId: user.id, email: user.email };
    if (remember) {
      localStorage.setItem(DB_KEYS.SESSION, JSON.stringify(sessionData));
    } else {
      sessionStorage.setItem(DB_KEYS.SESSION, JSON.stringify(sessionData));
    }
    updateTopbarUser();
    renderNotifications();
    showRootView('app');
    navigateToPage('dashboard');
  }

  function logoutUser() {
    state.currentUser = null;
    state.stagedFile = null;
    state.activeScreening = null;
    state.activeResult = null;
    state.sessionGeminiKey = '';
    localStorage.removeItem(DB_KEYS.SESSION);
    sessionStorage.removeItem(DB_KEYS.SESSION);
    showRootView('landing');
    showToast('You have been logged out securely.', 'info');
  }

  function updateTopbarUser() {
    if (!state.currentUser) return;
    const initials = state.currentUser.fullName
      .split(' ')
      .map((p) => p[0])
      .join('')
      .slice(0, 2)
      .toUpperCase();
    document.getElementById('topbar-avatar').textContent = initials || 'U';
    document.getElementById('topbar-user-name').textContent = state.currentUser.fullName;
  }

  // ==================== DASHBOARD ====================
  function renderDashboard() {
    if (!state.currentUser) return;
    document.getElementById('dashboard-welcome').textContent = `Welcome back, ${state.currentUser.fullName}`;

    const userResults = readTable(DB_KEYS.RESULTS)
      .filter((r) => r.userId === state.currentUser.id)
      .sort((a, b) => new Date(b.screeningDate) - new Date(a.screeningDate));

    const total = userResults.length;
    const low = userResults.filter((r) => r.riskLevel === 'Low Risk').length;
    const med = userResults.filter((r) => r.riskLevel === 'Medium Risk').length;
    const high = userResults.filter((r) => r.riskLevel === 'High Risk').length;

    document.getElementById('stat-total').textContent = total;
    document.getElementById('stat-low').textContent = low;
    document.getElementById('stat-medium').textContent = med;
    document.getElementById('stat-high').textContent = high;

    const hasDemo = userResults.some((r) => r.isDemoSeed || r.docName.includes('[DEMO]'));
    document.getElementById('demo-data-banner').classList.toggle('hidden', !hasDemo);

    const tbody = document.getElementById('recent-activity-tbody');
    const empty = document.getElementById('recent-empty');
    if (!userResults.length) {
      tbody.innerHTML = '';
      empty.classList.remove('hidden');
    } else {
      empty.classList.add('hidden');
      tbody.innerHTML = userResults
        .slice(0, 6)
        .map((r) => {
          const badgeCls = r.riskLevel === 'Low Risk' ? 'green' : r.riskLevel === 'Medium Risk' ? 'orange' : 'red';
          return `
            <tr>
              <td><strong>${escapeHtml(r.docName)}</strong></td>
              <td>${escapeHtml(r.docType)}</td>
              <td>${new Date(r.screeningDate).toLocaleDateString()}</td>
              <td><strong>${r.riskScore}</strong> / 100</td>
              <td><span class="badge ${badgeCls}">${escapeHtml(r.riskLevel)}</span></td>
              <td>
                <button class="btn btn-secondary btn-sm" data-view-result="${r.id}">
                  View Report
                </button>
              </td>
            </tr>`;
        })
        .join('');
    }

    renderDashboardCharts(userResults, low, med, high);
  }

  function renderDashboardCharts(userResults, low, med, high) {
    if (!window.Chart) return;

    const monthLabels = [];
    const monthCounts = [];
    const now = new Date();
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const label = d.toLocaleString('default', { month: 'short', year: '2-digit' });
      monthLabels.push(label);
      const count = userResults.filter((r) => {
        const rd = new Date(r.screeningDate);
        return rd.getMonth() === d.getMonth() && rd.getFullYear() === d.getFullYear();
      }).length;
      monthCounts.push(count);
    }

    const ctxMonthly = document.getElementById('chart-monthly').getContext('2d');
    if (state.charts.monthly) state.charts.monthly.destroy();
    state.charts.monthly = new Chart(ctxMonthly, {
      type: 'bar',
      data: {
        labels: monthLabels,
        datasets: [
          {
            label: 'Documents Screened',
            data: monthCounts,
            backgroundColor: '#2563eb',
            borderRadius: 8,
            barThickness: 28
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          y: { beginAtZero: true, ticks: { stepSize: 1 } },
          x: { grid: { display: false } }
        }
      }
    });

    const ctxRisk = document.getElementById('chart-risk').getContext('2d');
    if (state.charts.risk) state.charts.risk.destroy();
    const hasAny = low + med + high > 0;
    state.charts.risk = new Chart(ctxRisk, {
      type: 'doughnut',
      data: {
        labels: hasAny ? ['Low Risk', 'Medium Risk', 'High Risk'] : ['No Data'],
        datasets: [
          {
            data: hasAny ? [low, med, high] : [1],
            backgroundColor: hasAny ? ['#10b981', '#f59e0b', '#ef4444'] : ['#e2e8f0'],
            borderWidth: 0
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '66%',
        plugins: {
          legend: { position: 'bottom' }
        }
      }
    });
  }

  // ==================== DOCUMENT UPLOAD & SYNTHETIC GENERATOR ====================
  function updateStartButtonState() {
    const consent = document.getElementById('upload-consent-check').checked;
    document.getElementById('start-screening-btn').disabled = !(state.stagedFile && consent);
  }

  function clearStagedFile() {
    state.stagedFile = null;
    document.getElementById('file-input').value = '';
    document.getElementById('upload-preview-box').classList.add('hidden');
    document.getElementById('upload-preview-img').classList.add('hidden');
    document.getElementById('upload-preview-canvas').classList.add('hidden');
    document.getElementById('upload-progress-bar').style.width = '0%';
    updateStartButtonState();
  }

  async function processIncomingFile(file, isDemo = false) {
    const allowedExt = ['jpg', 'jpeg', 'png', 'pdf'];
    const ext = file.name.split('.').pop().toLowerCase();
    if (!allowedExt.includes(ext)) {
      showToast('Unsupported format. Please upload JPG, JPEG, PNG, or PDF.', 'error');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      showToast('File size exceeds 10 MB limit.', 'error');
      return;
    }

    const previewBox = document.getElementById('upload-preview-box');
    const progBar = document.getElementById('upload-progress-bar');
    const progLbl = document.getElementById('upload-progress-label');
    const imgEl = document.getElementById('upload-preview-img');
    const cvsEl = document.getElementById('upload-preview-canvas');

    previewBox.classList.remove('hidden');
    document.getElementById('upload-filename').textContent = file.name;
    document.getElementById('upload-filesize').textContent = formatBytes(file.size);
    progBar.style.width = '25%';
    progLbl.textContent = 'Calculating SHA-256 hash & rendering preview...';

    try {
      const arrayBuf = await file.arrayBuffer();
      const fileHash = await sha256FromBytes(new Uint8Array(arrayBuf));
      progBar.style.width = '60%';

      let dataUrl = '';
      let width = 0;
      let height = 0;

      if (ext === 'pdf') {
        if (!window.pdfjsLib) {
          throw new Error('PDF.js failed to load. Check internet connection.');
        }
        const pdf = await pdfjsLib.getDocument({ data: arrayBuf }).promise;
        const page = await pdf.getPage(1);
        const viewport = page.getViewport({ scale: 2.0 });
        cvsEl.width = viewport.width;
        cvsEl.height = viewport.height;
        const ctx = cvsEl.getContext('2d');
        await page.render({ canvasContext: ctx, viewport }).promise;
        dataUrl = cvsEl.toDataURL('image/png');
        width = viewport.width;
        height = viewport.height;
        cvsEl.classList.remove('hidden');
        imgEl.classList.add('hidden');
      } else {
        dataUrl = await new Promise((res, rej) => {
          const reader = new FileReader();
          reader.onload = () => res(reader.result);
          reader.onerror = rej;
          reader.readAsDataURL(file);
        });
        const loadedImg = await loadImage(dataUrl);
        width = loadedImg.naturalWidth;
        height = loadedImg.naturalHeight;
        imgEl.src = dataUrl;
        imgEl.classList.remove('hidden');
        cvsEl.classList.add('hidden');
      }

      progBar.style.width = '100%';
      progLbl.textContent = `Ready (${width}×${height}px) • SHA-256: ${fileHash.slice(0, 12)}...`;

      state.stagedFile = {
        name: file.name,
        size: file.size,
        ext,
        fileHash,
        dataUrl,
        width,
        height,
        isDemo
      };
      updateStartButtonState();
    } catch (err) {
      console.error(err);
      showToast(`Could not process file: ${err.message}`, 'error');
      clearStagedFile();
    }
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Image decoding failed'));
      img.src = src;
    });
  }

  // Synthesize clearly watermarked synthetic ID documents on Canvas for Demonstration Mode
  async function generateSyntheticDemoDocument(scenario) {
    const canvas = document.createElement('canvas');
    canvas.width = 920;
    canvas.height = 560;
    const ctx = canvas.getContext('2d');

    const scenarios = {
      valid: {
        filename: '[DEMO]_Synthetic_ID_Clear.png',
        docType: 'Identity Card',
        bg1: '#eef4ff',
        bg2: '#dbeafe',
        blur: 0,
        brightness: 1,
        header: 'SYNTHETIC DEMO IDENTITY CARD',
        name: 'JOHNATHAN DOE',
        id: 'SYN-9042-8810',
        dob: '1998-04-15',
        exp: '2030-04-15',
        org: 'DEMO ACADEMIC AUTHORITY',
        patch: false
      },
      blurry: {
        filename: '[DEMO]_Synthetic_Passport_LowLight.png',
        docType: 'Passport',
        bg1: '#2d3748',
        bg2: '#1a202c',
        blur: 3.8,
        brightness: 0.45,
        header: 'SYNTHETIC DEMO PASSPORT',
        name: 'ELENA VANCE',
        id: 'PASS-SYN-4412',
        dob: '1995-09-21',
        exp: '2028-09-20',
        org: 'SYNTHETIC PASSPORT OFFICE',
        patch: false
      },
      missing: {
        filename: '[DEMO]_Synthetic_Licence_MissingExpired.png',
        docType: 'Driving Licence',
        bg1: '#f0fdf4',
        bg2: '#dcfce7',
        blur: 0,
        brightness: 1,
        header: 'SYNTHETIC DRIVING LICENCE',
        name: 'ALEX MERCER',
        id: '',
        dob: '1992-01-10',
        exp: '2021-05-01',
        org: 'DEMO TRANSPORT DEPT',
        patch: false
      },
      anomaly: {
        filename: '[DEMO]_Synthetic_ID_AnomalyArtifact.png',
        docType: 'Identity Card',
        bg1: '#f8fafc',
        bg2: '#e2e8f0',
        blur: 0,
        brightness: 1,
        header: 'SYNTHETIC DEMO IDENTITY CARD',
        name: 'MARCUS CHEN',
        id: 'SYN-7719-0032',
        dob: '2004-06-12',
        exp: '2001-01-15',
        org: 'DEMO ACADEMIC AUTHORITY',
        patch: true
      }
    };

    const cfg = scenarios[scenario] || scenarios.valid;
    document.getElementById('doc-type-select').value = cfg.docType;

    const drawScene = (targetCtx) => {
      const grad = targetCtx.createLinearGradient(0, 0, 920, 560);
      grad.addColorStop(0, cfg.bg1);
      grad.addColorStop(1, cfg.bg2);
      targetCtx.fillStyle = grad;
      targetCtx.fillRect(0, 0, 920, 560);

      targetCtx.strokeStyle = '#1e3a8a';
      targetCtx.lineWidth = 6;
      targetCtx.strokeRect(18, 18, 884, 524);

      targetCtx.fillStyle = '#0f172a';
      targetCtx.fillRect(18, 18, 884, 78);

      targetCtx.fillStyle = '#ffffff';
      targetCtx.font = 'bold 28px Inter, Arial, sans-serif';
      targetCtx.fillText(cfg.header, 44, 67);

      // Synthetic Avatar Placeholder
      targetCtx.fillStyle = '#cbd5e1';
      targetCtx.fillRect(46, 128, 190, 230);
      targetCtx.strokeStyle = '#475569';
      targetCtx.lineWidth = 2;
      targetCtx.strokeRect(46, 128, 190, 230);

      targetCtx.fillStyle = '#475569';
      targetCtx.beginPath();
      targetCtx.arc(141, 210, 42, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.beginPath();
      targetCtx.arc(141, 325, 68, Math.PI, 0);
      targetCtx.fill();

      const txtColor = cfg.brightness < 0.7 ? '#cbd5e1' : '#0f172a';
      targetCtx.fillStyle = txtColor;
      targetCtx.font = 'bold 24px Courier New, monospace';
      targetCtx.fillText(`NAME: ${cfg.name}`, 270, 165);
      if (cfg.id) {
        targetCtx.fillText(`ID NO: ${cfg.id}`, 270, 220);
      } else {
        targetCtx.fillText(`ID NO: [UNREADABLE]`, 270, 220);
      }
      targetCtx.fillText(`DOB: ${cfg.dob}`, 270, 275);
      targetCtx.fillText(`EXPIRY: ${cfg.exp}`, 270, 330);
      targetCtx.fillText(`ISSUER: ${cfg.org}`, 270, 385);

      if (cfg.patch) {
        targetCtx.fillStyle = '#ffffff';
        targetCtx.fillRect(264, 302, 370, 40);
        for (let x = 266; x < 630; x += 3) {
          for (let y = 304; y < 340; y += 3) {
            targetCtx.fillStyle = Math.random() > 0.5 ? 'rgba(0,0,0,0.22)' : 'rgba(255,255,255,0.4)';
            targetCtx.fillRect(x, y, 2, 2);
          }
        }
        targetCtx.fillStyle = '#0f172a';
        targetCtx.font = 'bold 24px Courier New, monospace';
        targetCtx.fillText(`EXPIRY: ${cfg.exp}`, 270, 330);
      }

      targetCtx.fillStyle = 'rgba(220, 38, 38, 0.25)';
      targetCtx.font = 'bold 26px Arial, sans-serif';
      targetCtx.fillText('SYNTHETIC EDUCATIONAL SAMPLE - NOT A REAL ID', 110, 490);
    };

    const off = document.createElement('canvas');
    off.width = 920;
    off.height = 560;
    drawScene(off.getContext('2d'));

    ctx.filter = `blur(${cfg.blur}px) brightness(${cfg.brightness})`;
    ctx.drawImage(off, 0, 0);
    ctx.filter = 'none';

    canvas.toBlob(async (blob) => {
      const file = new File([blob], cfg.filename, { type: 'image/png' });
      await processIncomingFile(file, true);
      showToast(`Generated synthetic sample: ${cfg.filename}`, 'success');
    }, 'image/png');
  }

  // ==================== OCR ENGINE & FIELD PARSER ====================
  function parseOcrFields(rawText) {
    const clean = rawText.replace(/\r/g, '\n');
    const lines = clean.split('\n').map((l) => l.trim()).filter(Boolean);

    let name = '';
    let docId = '';
    let dob = '';
    let expiry = '';
    let other = '';

    for (const line of lines) {
      const upper = line.toUpperCase();
      if (!name && (upper.includes('NAME') || upper.includes('HOLDER'))) {
        name = line.replace(/^.*?(NAME|HOLDER)\s*[:\-]?\s*/i, '').trim();
      }
      if (!docId && (upper.includes('ID NO') || upper.includes('DOC') || upper.includes('PASSPORT') || upper.includes('SYN-'))) {
        const m = line.match(/[A-Z]{2,5}[- ]?\d{3,6}(?:[- ]?\d{3,6})?/i);
        docId = m ? m[0].trim() : line.replace(/^.*?(ID NO|ID|NUMBER)\s*[:\-]?\s*/i, '').trim();
      }
      if (!dob && (upper.includes('DOB') || upper.includes('BIRTH'))) {
        const dm = line.match(/(\d{4}[-/]\d{2}[-/]\d{2}|\d{2}[-/]\d{2}[-/]\d{4})/);
        if (dm) dob = normalizeDateStr(dm[1]);
      }
      if (!expiry && (upper.includes('EXP') || upper.includes('VALID'))) {
        const em = line.match(/(\d{4}[-/]\d{2}[-/]\d{2}|\d{2}[-/]\d{2}[-/]\d{4})/);
        if (em) expiry = normalizeDateStr(em[1]);
      }
      if (!other && (upper.includes('ISSUER') || upper.includes('AUTHORITY') || upper.includes('DEPT') || upper.includes('OFFICE'))) {
        other = line.replace(/^.*?(ISSUER|AUTHORITY)\s*[:\-]?\s*/i, '').trim();
      }
    }

    if (!docId) {
      const idFallback = clean.match(/\b(SYN|PASS|LIC|ID)[A-Z0-9\-]{4,16}\b/i);
      if (idFallback && !clean.includes('[UNREADABLE]')) docId = idFallback[0];
    }
    if (docId.includes('UNREADABLE')) docId = '';

    const allDates = clean.match(/\b(\d{4}[-/]\d{2}[-/]\d{2}|\d{2}[-/]\d{2}[-/]\d{4})\b/g) || [];
    if (!dob && allDates[0]) dob = normalizeDateStr(allDates[0]);
    if (!expiry && allDates[1]) expiry = normalizeDateStr(allDates[1]);

    return { name, docId, dob, expiry, other };
  }

  function normalizeDateStr(str) {
    const s = str.replace(/\//g, '-');
    const dmy = s.match(/^(\d{2})-(\d{2})-(\d{4})$/);
    if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
    return s;
  }

  async function runOcrPipeline() {
    if (!state.activeScreening) return;

    const statusTxt = document.getElementById('ocr-status-text');
    const pctTxt = document.getElementById('ocr-pct-text');
    const fill = document.getElementById('ocr-progress-fill');
    const confBadge = document.getElementById('ocr-confidence-badge');

    confBadge.className = 'badge blue';
    confBadge.textContent = 'Extracting...';
    fill.style.width = '5%';
    pctTxt.textContent = '5%';
    statusTxt.textContent = 'Loading Tesseract.js OCR engine...';

    try {
      if (!window.Tesseract) {
        throw new Error('Tesseract.js CDN unavailable');
      }
      const result = await Tesseract.recognize(state.activeScreening.dataUrl, 'eng', {
        logger: (m) => {
          if (m.status === 'recognizing text' && typeof m.progress === 'number') {
            const p = Math.round(m.progress * 100);
            fill.style.width = `${p}%`;
            pctTxt.textContent = `${p}%`;
            statusTxt.textContent = 'Recognizing document text...';
          } else if (m.status) {
            statusTxt.textContent = `OCR: ${m.status}`;
          }
        }
      });

      const rawText = (result.data && result.data.text) || '';
      const confidence = Math.round((result.data && result.data.confidence) || 0);

      state.activeScreening.ocrText = rawText;
      state.activeScreening.ocrConfidence = confidence;
      state.activeScreening.fields = parseOcrFields(rawText);

      fill.style.width = '100%';
      pctTxt.textContent = '100%';
      statusTxt.textContent = 'OCR Extraction Complete';
      confBadge.textContent = `Confidence: ${confidence}%`;
      confBadge.className = `badge ${confidence >= 75 ? 'green' : confidence >= 45 ? 'orange' : 'red'}`;

      populateOcrInputs();
    } catch (err) {
      console.error(err);
      statusTxt.textContent = 'OCR unavailable offline — enter fields manually.';
      confBadge.textContent = 'Manual Entry';
      confBadge.className = 'badge orange';
      showToast('OCR engine failed or offline. You can enter/edit fields manually.', 'warning');
    }
  }

  function populateOcrInputs() {
    if (!state.activeScreening) return;
    const f = state.activeScreening.fields;
    document.getElementById('ext-name').value = f.name || '';
    document.getElementById('ext-doc-id').value = f.docId || '';
    document.getElementById('ext-dob').value = f.dob || '';
    document.getElementById('ext-expiry').value = f.expiry || '';
    document.getElementById('ext-other').value = f.other || '';
    document.getElementById('ext-raw-text').value = state.activeScreening.ocrText || '';

    const missing = [];
    if (!f.name) missing.push('Name');
    if (!f.docId) missing.push('Document ID');
    if (!f.dob) missing.push('Date of Birth');
    if (state.activeScreening.docType !== 'Other Document' && !f.expiry) missing.push('Expiry Date');

    const alertBox = document.getElementById('ocr-missing-alert');
    if (missing.length) {
      alertBox.classList.remove('hidden');
      document.getElementById('ocr-missing-text').textContent =
        `Fields not auto-detected: ${missing.join(', ')}. Review the preview and fill in if readable.`;
    } else {
      alertBox.classList.add('hidden');
    }
  }

  function renderScreeningWorkspace() {
    const guard = document.getElementById('screening-empty-guard');
    const ws = document.getElementById('screening-workspace');
    if (!state.activeScreening) {
      guard.classList.remove('hidden');
      ws.classList.add('hidden');
      return;
    }
    guard.classList.add('hidden');
    ws.classList.remove('hidden');
    document.getElementById('screening-img-preview').src = state.activeScreening.dataUrl;
    document.getElementById('screening-doc-type-badge').textContent = state.activeScreening.docType;
  }

  // ==================== IMAGE QUALITY & ANOMALY ENGINE (CANVAS PIXEL MATH) ====================
  async function analyzeDocumentImage(dataUrl) {
    const img = await loadImage(dataUrl);
    const maxW = 480;
    const scale = Math.min(1, maxW / img.naturalWidth);
    const w = Math.max(32, Math.round(img.naturalWidth * scale));
    const h = Math.max(32, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);

    const pixels = ctx.getImageData(0, 0, w, h).data;
    const gray = new Float32Array(w * h);

    let sumLum = 0;
    for (let i = 0; i < w * h; i++) {
      const r = pixels[i * 4];
      const g = pixels[i * 4 + 1];
      const b = pixels[i * 4 + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      gray[i] = lum;
      sumLum += lum;
    }
    const meanBrightness = sumLum / (w * h);

    let sumSqDiff = 0;
    for (let i = 0; i < gray.length; i++) {
      const d = gray[i] - meanBrightness;
      sumSqDiff += d * d;
    }
    const contrastStd = Math.sqrt(sumSqDiff / gray.length);

    // Laplacian edge-variance sharpness metric
    let lapSum = 0;
    let lapSqSum = 0;
    let count = 0;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const idx = y * w + x;
        const lap =
          gray[idx - w] + gray[idx + w] + gray[idx - 1] + gray[idx + 1] - 4 * gray[idx];
        lapSum += lap;
        lapSqSum += lap * lap;
        count++;
      }
    }
    const lapMean = lapSum / count;
    const lapVariance = lapSqSum / count - lapMean * lapMean;

    // Block-level variance outlier heuristic
    const blockSize = 24;
    const blockVars = [];
    for (let by = 0; by + blockSize <= h; by += blockSize) {
      for (let bx = 0; bx + blockSize <= w; bx += blockSize) {
        let bSum = 0;
        let bSq = 0;
        const n = blockSize * blockSize;
        for (let dy = 0; dy < blockSize; dy++) {
          for (let dx = 0; dx < blockSize; dx++) {
            const val = gray[(by + dy) * w + (bx + dx)];
            bSum += val;
            bSq += val * val;
          }
        }
        const m = bSum / n;
        blockVars.push(Math.max(0, bSq / n - m * m));
      }
    }
    blockVars.sort((a, b) => a - b);
    const medianVar = blockVars[Math.floor(blockVars.length / 2)] || 1;
    const p95Var = blockVars[Math.floor(blockVars.length * 0.96)] || medianVar;
    const spikeRatio = p95Var / Math.max(medianVar, 20);

    const aspectRatio = img.naturalWidth / Math.max(1, img.naturalHeight);

    return {
      origWidth: img.naturalWidth,
      origHeight: img.naturalHeight,
      meanBrightness: Math.round(meanBrightness),
      contrastStd: Math.round(contrastStd),
      lapVariance: Math.round(lapVariance),
      spikeRatio: Number(spikeRatio.toFixed(2)),
      aspectRatio: Number(aspectRatio.toFixed(2))
    };
  }

  // ==================== RISK SCORING & RULE ENGINE ====================
  function evaluateScreeningRules({ docType, fields, rawText, ocrConfidence, imageMetrics, duplicateMatch }) {
    const checks = [];
    const formulaBreakdown = [];
    let totalScore = 0;

    // A. Image Quality Analysis (max 25 pts)
    let imgPts = 0;
    const imgIssues = [];
    if (imageMetrics.origWidth < 500 || imageMetrics.origHeight < 320) {
      imgPts += 10;
      imgIssues.push(`low resolution (${imageMetrics.origWidth}×${imageMetrics.origHeight}px)`);
    }
    if (imageMetrics.lapVariance < 140) {
      imgPts += 12;
      imgIssues.push(`excessive blur (sharpness variance: ${imageMetrics.lapVariance})`);
    }
    if (imageMetrics.meanBrightness < 65 || imageMetrics.meanBrightness > 235) {
      imgPts += 8;
      imgIssues.push(`poor lighting (brightness ${imageMetrics.meanBrightness}/255)`);
    }
    if (imageMetrics.aspectRatio < 0.6 || imageMetrics.aspectRatio > 2.6) {
      imgPts += 5;
      imgIssues.push(`unusual aspect ratio (${imageMetrics.aspectRatio})`);
    }
    imgPts = Math.min(25, imgPts);
    totalScore += imgPts;
    formulaBreakdown.push({ label: 'A. Image Quality Indicators', points: imgPts, max: 25 });

    checks.push({
      name: 'Image Quality',
      status: imgPts === 0 ? 'Passed' : imgPts >= 15 ? 'High-Risk Indicator' : 'Review Required',
      level: imgPts === 0 ? 'pass' : imgPts >= 15 ? 'danger' : 'warn',
      explanation:
        imgIssues.length === 0
          ? `Resolution (${imageMetrics.origWidth}×${imageMetrics.origHeight}), sharpness (${imageMetrics.lapVariance}), and brightness (${imageMetrics.meanBrightness}/255) are healthy.`
          : `Detected ${imgIssues.join('; ')}.`,
      action:
        imgIssues.length === 0
          ? 'No image recapture needed.'
          : 'Request a clearer, glare-free, well-lit photograph of the document.'
    });

    // B. OCR Extraction Quality (max 15 pts)
    let ocrPts = 0;
    if (ocrConfidence > 0 && ocrConfidence < 45) ocrPts = 15;
    else if (ocrConfidence > 0 && ocrConfidence < 70) ocrPts = 8;
    else if (!rawText.trim()) ocrPts = 10;
    totalScore += ocrPts;
    formulaBreakdown.push({ label: 'B. OCR Readability & Confidence', points: ocrPts, max: 15 });

    checks.push({
      name: 'OCR Extraction',
      status: ocrPts === 0 ? 'Passed' : ocrPts >= 12 ? 'High-Risk Indicator' : 'Review Required',
      level: ocrPts === 0 ? 'pass' : ocrPts >= 12 ? 'danger' : 'warn',
      explanation:
        ocrConfidence > 0
          ? `Tesseract OCR extracted ${rawText.trim().length} characters at ${ocrConfidence}% mean confidence.`
          : 'OCR confidence unavailable or manual entry used.',
      action:
        ocrPts === 0
          ? 'Extracted text is suitable for downstream checks.'
          : 'Verify extracted ID number and name manually against the document preview.'
    });

    // C. Text Consistency & Logical Date Checks (max 20 pts)
    let textPts = 0;
    const textIssues = [];

    const isoDates = (rawText.match(/\b\d{4}[-/]\d{2}[-/]\d{2}\b/g) || []).length;
    const dmyDates = (rawText.match(/\b\d{2}[-/]\d{2}[-/]\d{4}\b/g) || []).length;
    if (isoDates > 0 && dmyDates > 0) {
      textPts += 6;
      textIssues.push('mixed date formats detected in text');
    }

    if (/\s{5,}/.test(rawText)) {
      textPts += 4;
      textIssues.push('unusual spacing patterns in extracted text');
    }

    const todayStr = new Date().toISOString().slice(0, 10);
    if (fields.dob && fields.dob > todayStr) {
      textPts += 15;
      textIssues.push(`date of birth (${fields.dob}) is in the future`);
    }
    if (fields.expiry) {
      if (fields.expiry < todayStr) {
        textPts += 12;
        textIssues.push(`document expiry date (${fields.expiry}) has passed`);
      }
      if (fields.dob && fields.expiry <= fields.dob) {
        textPts += 15;
        textIssues.push(`expiry date (${fields.expiry}) is on or before DOB (${fields.dob})`);
      }
    }

    textPts = Math.min(20, textPts);
    totalScore += textPts;
    formulaBreakdown.push({ label: 'C. Text & Logical Date Consistency', points: textPts, max: 20 });

    checks.push({
      name: 'Text Consistency',
      status: textPts === 0 ? 'Passed' : textPts >= 12 ? 'High-Risk Indicator' : 'Review Required',
      level: textPts === 0 ? 'pass' : textPts >= 12 ? 'danger' : 'warn',
      explanation:
        textIssues.length === 0
          ? 'No logical date conflicts or formatting anomalies identified.'
          : `Consistency indicators: ${textIssues.join('; ')}.`,
      action:
        textIssues.length === 0
          ? 'Text formatting appears internally consistent.'
          : 'Cross-check dates and formatting directly with the physical document or user.'
    });

    // D. Missing Required Information (max 20 pts)
    const missingFields = [];
    if (!fields.name) missingFields.push('Full Name');
    if (docType !== 'Other Document') {
      if (!fields.docId) missingFields.push('Document ID Number');
      if (!fields.dob) missingFields.push('Date of Birth');
      if (!fields.expiry) missingFields.push('Expiry Date');
    }
    const missingPts = Math.min(20, missingFields.length * 7);
    totalScore += missingPts;
    formulaBreakdown.push({ label: 'D. Missing Required Fields', points: missingPts, max: 20 });

    checks.push({
      name: 'Missing Information',
      status: missingPts === 0 ? 'Passed' : missingPts >= 14 ? 'High-Risk Indicator' : 'Review Required',
      level: missingPts === 0 ? 'pass' : missingPts >= 14 ? 'danger' : 'warn',
      explanation:
        missingFields.length === 0
          ? `All expected core fields for ${docType} are present.`
          : `Missing or unread fields for ${docType}: ${missingFields.join(', ')}. (Missing OCR fields are not proof of fraud.)`,
      action:
        missingFields.length === 0
          ? 'Required metadata satisfied.'
          : 'Inspect document image directly to verify whether fields are obscured or absent.'
    });

    // E. Image Anomaly Checks (max 15 pts)
    let anomPts = 0;
    if (imageMetrics.spikeRatio >= 18) anomPts = 15;
    else if (imageMetrics.spikeRatio >= 9) anomPts = 8;
    totalScore += anomPts;
    formulaBreakdown.push({ label: 'E. Image Anomaly Heuristics', points: anomPts, max: 15 });

    checks.push({
      name: 'Image Anomaly Checks',
      status: anomPts === 0 ? 'Passed' : anomPts >= 12 ? 'High-Risk Indicator' : 'Review Required',
      level: anomPts === 0 ? 'pass' : anomPts >= 12 ? 'danger' : 'warn',
      explanation:
        anomPts === 0
          ? `Regional block noise variance ratio (${imageMetrics.spikeRatio}x) shows no strong localized editing artifacts.`
          : `Elevated local noise/contrast spike ratio (${imageMetrics.spikeRatio}x) detected in sub-regions. Heuristic indicator only—does not prove tampering.`,
      action:
        anomPts === 0
          ? 'No visual artifact review triggered.'
          : 'Zoom into text and photo boundaries to visually check for pasted patches or compression seams.'
    });

    // F. Duplicate Document Check (max 5 pts)
    const dupPts = duplicateMatch ? 5 : 0;
    totalScore += dupPts;
    formulaBreakdown.push({ label: 'F. Duplicate File Hash Match', points: dupPts, max: 5 });

    checks.push({
      name: 'Duplicate Detection',
      status: duplicateMatch ? 'Review Required' : 'Passed',
      level: duplicateMatch ? 'warn' : 'pass',
      explanation: duplicateMatch
        ? `Exact SHA-256 file match found with earlier screening (${duplicateMatch.refId} on ${new Date(duplicateMatch.screeningDate).toLocaleDateString()}).`
        : 'SHA-256 hash is unique among your previously screened documents.',
      action: duplicateMatch
        ? 'Confirm whether this document was intentionally re-submitted or duplicated.'
        : 'No duplicate submission recorded.'
    });

    const clampedScore = Math.min(100, Math.max(0, totalScore));
    const riskLevel = clampedScore <= 29 ? 'Low Risk' : clampedScore <= 59 ? 'Medium Risk' : 'High Risk';

    return { riskScore: clampedScore, riskLevel, checks, formulaBreakdown };
  }

  // ==================== AI EXPLANATION ENGINE (LOCAL + OPTIONAL PROXY/GEMINI) ====================
  function buildLocalAiSummary({ docName, docType, riskScore, riskLevel, checks, fields, redactPii }) {
    const flagged = checks.filter((c) => c.level === 'danger');
    const warned = checks.filter((c) => c.level === 'warn');
    const maskedId = fields.docId
      ? redactPii
        ? `${fields.docId.slice(0, 3)}***${fields.docId.slice(-2)}`
        : fields.docId
      : 'Not Detected';

    const findings = [...flagged, ...warned].map((c) => `• ${c.name}: ${c.explanation}`).join('\n');

    return [
      `Screening Overview for "${docName}" (${docType}):`,
      `This document received a screening risk score of ${riskScore}/100 (${riskLevel}). Detected holder: ${fields.name || 'Not parsed'}, ID reference: ${maskedId}.`,
      findings
        ? `Key Indicators Requiring Attention:\n${findings}`
        : `All 6 automated screening modules completed without flagging quality, consistency, missing-field, or duplicate anomalies.`,
      `Recommended Next Step: ${
        riskLevel === 'Low Risk'
          ? 'Automated screening found low technical risk. Proceed with standard human visual confirmation.'
          : 'Route this submission for manual reviewer inspection and request a clearer re-upload or issuer verification before making any trust decision.'
      }`
    ].join('\n\n');
  }

  async function generateAiExplanation(resultObj) {
    const settings = getUserSettings();
    const redactedPayload = {
      documentType: resultObj.docType,
      riskScore: resultObj.riskScore,
      riskLevel: resultObj.riskLevel,
      checks: resultObj.checks.map((c) => ({ name: c.name, status: c.status, explanation: c.explanation }))
    };

    if (settings.aiProxyUrl) {
      try {
        const resp = await fetch(settings.aiProxyUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(redactedPayload)
        });
        if (resp.ok) {
          const data = await resp.json();
          if (data.summary) {
            return { summary: data.summary, engine: 'Gemini API (Secure Proxy)' };
          }
        }
      } catch (e) {
        console.warn('AI proxy unreachable, using local explainer:', e);
      }
    }

    if (state.sessionGeminiKey) {
      try {
        const promptText =
          `You are an educational cybersecurity assistant. Summarize these redacted identity document screening indicators in 3 short, objective paragraphs without claiming fraud:\n` +
          JSON.stringify(redactedPayload);
        const resp = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(state.sessionGeminiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contents: [{ parts: [{ text: promptText }] }] })
          }
        );
        if (resp.ok) {
          const json = await resp.json();
          const text = json?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (text) return { summary: text, engine: 'Google Gemini API (Redacted Session Mode)' };
        }
      } catch (e) {
        console.warn('Gemini direct call failed, using local fallback:', e);
      }
    }

    return {
      summary: buildLocalAiSummary({
        docName: resultObj.docName,
        docType: resultObj.docType,
        riskScore: resultObj.riskScore,
        riskLevel: resultObj.riskLevel,
        checks: resultObj.checks,
        fields: resultObj.fields,
        redactPii: settings.redactPii
      }),
      engine: 'Local Transparent Rule Explainer (Offline Fallback)'
    };
  }

  // ==================== FINALIZE SCREENING & SAVE RECORDS ====================
  async function finalizeScreening() {
    if (!state.activeScreening || !state.currentUser) return;

    const btn = document.getElementById('finalize-screening-btn');
    btn.disabled = true;
    btn.innerHTML = '<i data-lucide="loader-2"></i> Analyzing...';
    refreshIcons();

    try {
      const fields = {
        name: document.getElementById('ext-name').value.trim(),
        docId: document.getElementById('ext-doc-id').value.trim(),
        dob: document.getElementById('ext-dob').value.trim(),
        expiry: document.getElementById('ext-expiry').value.trim(),
        other: document.getElementById('ext-other').value.trim()
      };
      const rawText = document.getElementById('ext-raw-text').value;

      const imageMetrics = await analyzeDocumentImage(state.activeScreening.dataUrl);

      const userDocs = readTable(DB_KEYS.RESULTS).filter((r) => r.userId === state.currentUser.id);
      const duplicateMatch = userDocs.find((r) => r.fileHash === state.activeScreening.fileHash) || null;

      const evalRes = evaluateScreeningRules({
        docType: state.activeScreening.docType,
        fields,
        rawText,
        ocrConfidence: state.activeScreening.ocrConfidence,
        imageMetrics,
        duplicateMatch
      });

      const docId = generateId('doc');
      const resId = generateId('res');
      const refId = generateRefId();
      const nowIso = new Date().toISOString();
      const settings = getUserSettings();

      const draftResult = {
        id: resId,
        documentId: docId,
        userId: state.currentUser.id,
        refId,
        docName: state.activeScreening.docName,
        docType: state.activeScreening.docType,
        fileHash: state.activeScreening.fileHash,
        riskScore: evalRes.riskScore,
        riskLevel: evalRes.riskLevel,
        extractedText: rawText,
        fields,
        checks: evalRes.checks,
        formulaBreakdown: evalRes.formulaBreakdown,
        screeningDate: nowIso,
        previewDataUrl: state.activeScreening.retainPreview && !settings.autoPurge ? state.activeScreening.dataUrl : null,
        isDemoSeed: state.activeScreening.isDemo
      };

      const ai = await generateAiExplanation(draftResult);
      draftResult.aiSummary = ai.summary;
      draftResult.aiEngine = ai.engine;

      const docs = readTable(DB_KEYS.DOCS);
      docs.push({
        id: docId,
        userId: state.currentUser.id,
        filename: draftResult.docName,
        documentType: draftResult.docType,
        fileHash: draftResult.fileHash,
        uploadDate: nowIso,
        processingStatus: 'Completed'
      });
      writeTable(DB_KEYS.DOCS, docs);

      const results = readTable(DB_KEYS.RESULTS);
      results.push(draftResult);
      writeTable(DB_KEYS.RESULTS, results);

      const reports = readTable(DB_KEYS.REPORTS);
      reports.push({
        id: generateId('rpt'),
        userId: state.currentUser.id,
        screeningId: resId,
        reportReference: `RPT-${refId}`,
        docName: draftResult.docName,
        docType: draftResult.docType,
        riskLevel: draftResult.riskLevel,
        createdAt: nowIso
      });
      writeTable(DB_KEYS.REPORTS, reports);

      if (settings.notifAlerts && draftResult.riskScore >= 60) {
        pushNotification(`High-Risk indicator (${draftResult.riskScore}/100) on ${draftResult.docName}`);
      } else {
        pushNotification(`Completed screening ${refId} (${draftResult.riskLevel})`);
      }

      state.activeResult = { ...draftResult, sessionPreviewUrl: state.activeScreening.dataUrl };
      state.activeScreening = null;
      clearStagedFile();

      showToast(`Screening complete: ${draftResult.riskLevel} (${draftResult.riskScore}/100)`, 'success');
      navigateToPage('results');
    } catch (err) {
      console.error(err);
      showToast(`Screening error: ${err.message}`, 'error');
    } finally {
      btn.disabled = false;
      btn.innerHTML = '<i data-lucide="check-square"></i> Calculate Risk &amp; View Results';
      refreshIcons();
    }
  }

  // ==================== RESULTS RENDERER ====================
  function renderResultsPage() {
    const guard = document.getElementById('results-empty-guard');
    const content = document.getElementById('results-content');
    const r = state.activeResult;

    if (!r) {
      guard.classList.remove('hidden');
      content.classList.add('hidden');
      return;
    }

    guard.classList.add('hidden');
    content.classList.remove('hidden');

    const imgEl = document.getElementById('res-doc-preview');
    const phEl = document.getElementById('res-doc-placeholder');
    const previewSrc = r.sessionPreviewUrl || r.previewDataUrl;
    if (previewSrc) {
      imgEl.src = previewSrc;
      imgEl.classList.remove('hidden');
      phEl.classList.add('hidden');
    } else {
      imgEl.classList.add('hidden');
      phEl.classList.remove('hidden');
    }

    document.getElementById('res-doc-name').textContent = r.docName;
    document.getElementById('res-doc-type').textContent = r.docType;
    document.getElementById('res-ref-id').textContent = r.refId;
    document.getElementById('res-date').textContent = new Date(r.screeningDate).toLocaleString();

    document.getElementById('res-score-num').textContent = r.riskScore;
    const ring = document.getElementById('res-score-ring');
    const badge = document.getElementById('res-risk-badge');
    ring.className = 'score-ring';
    if (r.riskLevel === 'Medium Risk') {
      ring.classList.add('medium');
      badge.className = 'badge orange';
    } else if (r.riskLevel === 'High Risk') {
      ring.classList.add('high');
      badge.className = 'badge red';
    } else {
      badge.className = 'badge green';
    }
    badge.textContent = r.riskLevel;

    const passed = r.checks.filter((c) => c.level === 'pass').length;
    const review = r.checks.filter((c) => c.level === 'warn').length;
    const flagged = r.checks.filter((c) => c.level === 'danger').length;
    document.getElementById('res-count-pass').textContent = `${passed} Passed`;
    document.getElementById('res-count-review').textContent = `${review} Review`;
    document.getElementById('res-count-flag').textContent = `${flagged} Flagged`;

    const checksGrid = document.getElementById('res-checks-grid');
    checksGrid.innerHTML = r.checks
      .map((c) => {
        const badgeCls = c.level === 'pass' ? 'green' : c.level === 'warn' ? 'orange' : c.level === 'danger' ? 'red' : 'neutral';
        return `
          <article class="check-card ${c.level}">
            <div class="check-card-top">
              <h4>${escapeHtml(c.name)}</h4>
              <span class="badge ${badgeCls}">${escapeHtml(c.status)}</span>
            </div>
            <p class="small-text">${escapeHtml(c.explanation)}</p>
            <div class="check-action-box">
              <strong>Recommended Action:</strong> ${escapeHtml(c.action)}
            </div>
          </article>`;
      })
      .join('');

    document.getElementById('ai-engine-mode').textContent = r.aiEngine || 'Local Transparent Rule Explainer';
    document.getElementById('res-ai-summary').innerHTML = escapeHtml(r.aiSummary || '')
      .split('\n\n')
      .map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`)
      .join('');

    const fBox = document.getElementById('res-formula-breakdown');
    fBox.innerHTML = (r.formulaBreakdown || [])
      .map(
        (f) => `
        <div class="formula-row">
          <span>${escapeHtml(f.label)}</span>
          <strong>+${f.points} / ${f.max} pts</strong>
        </div>`
      )
      .join('');
  }

  // ==================== PDF REPORT GENERATOR (jsPDF) ====================
  function downloadPdfReport(r) {
    if (!r) return;
    if (!window.jspdf || !window.jspdf.jsPDF) {
      showToast('PDF generator library unavailable. Using browser print instead.', 'warning');
      window.print();
      return;
    }

    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'pt', format: 'a4' });
    const pageW = doc.internal.pageSize.getWidth();
    let y = 48;

    const addLine = (text, size = 10, bold = false, color = [15, 23, 42]) => {
      doc.setFont('helvetica', bold ? 'bold' : 'normal');
      doc.setFontSize(size);
      doc.setTextColor(...color);
      const lines = doc.splitTextToSize(text, pageW - 88);
      for (const ln of lines) {
        if (y > 760) {
          doc.addPage();
          y = 48;
        }
        doc.text(ln, 44, y);
        y += size * 1.4;
      }
    };

    doc.setFillColor(11, 19, 36);
    doc.rect(0, 0, pageW, 74, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(18);
    doc.setTextColor(255, 255, 255);
    doc.text('ShieldScan AI — Document Screening Verification Report', 44, 38);
    doc.setFontSize(9.5);
    doc.setTextColor(148, 163, 184);
    doc.text('AI-Based Fake Identity & Document Screening System (Educational Demonstration)', 44, 56);

    y = 98;
    addLine(`Reference ID: ${r.refId}`, 11, true);
    addLine(`Screening Date: ${new Date(r.screeningDate).toLocaleString()}`, 10);
    addLine(`Document Name: ${r.docName}`, 10);
    addLine(`Document Type: ${r.docType}`, 10);
    addLine(`SHA-256 Hash: ${r.fileHash || 'N/A'}`, 8.5, false, [100, 116, 139]);
    y += 8;

    const scoreColor = r.riskLevel === 'Low Risk' ? [5, 150, 105] : r.riskLevel === 'Medium Risk' ? [217, 119, 6] : [220, 38, 38];
    addLine(`Overall Risk Score: ${r.riskScore} / 100 — ${r.riskLevel.toUpperCase()}`, 13, true, scoreColor);
    y += 6;

    addLine('1. OCR Extracted Summary', 12, true, [37, 99, 235]);
    const f = r.fields || {};
    addLine(`Holder Name: ${f.name || 'Not detected'} | ID Number: ${f.docId || 'Not detected'}`);
    addLine(`Date of Birth: ${f.dob || 'Not detected'} | Expiry Date: ${f.expiry || 'Not detected'}`);
    y += 6;

    addLine('2. Individual Screening Checks', 12, true, [37, 99, 235]);
    for (const c of r.checks || []) {
      addLine(`${c.name} [${c.status}]`, 10.5, true);
      addLine(`Finding: ${c.explanation}`, 9.5);
      addLine(`Recommended Review Action: ${c.action}`, 9.5, false, [71, 85, 105]);
      y += 4;
    }

    y += 4;
    addLine('3. AI Screening Summary', 12, true, [37, 99, 235]);
    addLine(r.aiSummary || 'No summary generated.', 9.5);
    y += 10;

    addLine('IMPORTANT DISCLAIMER:', 10, true, [180, 83, 9]);
    addLine(
      'This report is generated for educational demonstration. Screening risk scores and image heuristics indicate potential anomalies only and do not conclusively prove whether an identity document is genuine or fraudulent. Always perform authorized human verification.',
      8.8,
      false,
      [120, 53, 15]
    );

    doc.save(`${r.refId}_Screening_Report.pdf`);
    showToast(`Downloaded ${r.refId}_Screening_Report.pdf`, 'success');
  }

  // ==================== HISTORY & REPORTS TABLES ====================
  function renderHistoryTable() {
    if (!state.currentUser) return;
    const search = document.getElementById('hist-search').value.trim().toLowerCase();
    const riskF = document.getElementById('hist-filter-risk').value;
    const typeF = document.getElementById('hist-filter-type').value;
    const dateF = document.getElementById('hist-filter-date').value;
    const sortF = document.getElementById('hist-sort').value;

    let rows = readTable(DB_KEYS.RESULTS).filter((r) => r.userId === state.currentUser.id);

    if (search) {
      rows = rows.filter(
        (r) =>
          r.docName.toLowerCase().includes(search) ||
          r.refId.toLowerCase().includes(search)
      );
    }
    if (riskF !== 'all') rows = rows.filter((r) => r.riskLevel === riskF);
    if (typeF !== 'all') rows = rows.filter((r) => r.docType === typeF);
    if (dateF) rows = rows.filter((r) => r.screeningDate.slice(0, 10) === dateF);

    if (sortF === 'newest') rows.sort((a, b) => new Date(b.screeningDate) - new Date(a.screeningDate));
    if (sortF === 'oldest') rows.sort((a, b) => new Date(a.screeningDate) - new Date(b.screeningDate));
    if (sortF === 'highest') rows.sort((a, b) => b.riskScore - a.riskScore);

    const tbody = document.getElementById('history-tbody');
    const empty = document.getElementById('history-empty');
    if (!rows.length) {
      tbody.innerHTML = '';
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');
    tbody.innerHTML = rows
      .map((r) => {
        const badgeCls = r.riskLevel === 'Low Risk' ? 'green' : r.riskLevel === 'Medium Risk' ? 'orange' : 'red';
        return `
          <tr>
            <td class="mono">${escapeHtml(r.refId)}</td>
            <td><strong>${escapeHtml(r.docName)}</strong></td>
            <td>${escapeHtml(r.docType)}</td>
            <td>${new Date(r.screeningDate).toLocaleDateString()}</td>
            <td><strong>${r.riskScore}</strong> / 100</td>
            <td><span class="badge ${badgeCls}">${escapeHtml(r.riskLevel)}</span></td>
            <td><span class="badge blue">Completed</span></td>
            <td>
              <div class="quick-actions">
                <button class="btn btn-secondary btn-sm" data-view-result="${r.id}">Details</button>
                <button class="btn btn-secondary btn-sm" data-pdf-result="${r.id}">PDF</button>
                <button class="btn btn-danger btn-sm" data-delete-result="${r.id}">Delete</button>
              </div>
            </td>
          </tr>`;
      })
      .join('');
  }

  function renderReportsTable() {
    if (!state.currentUser) return;
    const reports = readTable(DB_KEYS.REPORTS)
      .filter((rp) => rp.userId === state.currentUser.id)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    const tbody = document.getElementById('reports-tbody');
    const empty = document.getElementById('reports-empty');
    if (!reports.length) {
      tbody.innerHTML = '';
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');
    tbody.innerHTML = reports
      .map((rp) => {
        const badgeCls = rp.riskLevel === 'Low Risk' ? 'green' : rp.riskLevel === 'Medium Risk' ? 'orange' : 'red';
        return `
          <tr>
            <td class="mono">${escapeHtml(rp.reportReference)}</td>
            <td><strong>${escapeHtml(rp.docName)}</strong></td>
            <td>${escapeHtml(rp.docType)}</td>
            <td>${new Date(rp.createdAt).toLocaleString()}</td>
            <td><span class="badge ${badgeCls}">${escapeHtml(rp.riskLevel)}</span></td>
            <td>
              <div class="quick-actions">
                <button class="btn btn-secondary btn-sm" data-view-result="${rp.screeningId}">View</button>
                <button class="btn btn-primary btn-sm" data-pdf-result="${rp.screeningId}">Download PDF</button>
              </div>
            </td>
          </tr>`;
      })
      .join('');
  }

  async function deleteScreeningRecord(resultId) {
    const ok = await openConfirm(
      'Delete Screening Record',
      'This will permanently remove the selected screening record and its verification report entry.'
    );
    if (!ok) return;

    const results = readTable(DB_KEYS.RESULTS);
    const target = results.find((r) => r.id === resultId && r.userId === state.currentUser.id);
    if (!target) return;

    writeTable(DB_KEYS.RESULTS, results.filter((r) => r.id !== resultId));
    writeTable(DB_KEYS.DOCS, readTable(DB_KEYS.DOCS).filter((d) => d.id !== target.documentId));
    writeTable(DB_KEYS.REPORTS, readTable(DB_KEYS.REPORTS).filter((rp) => rp.screeningId !== resultId));

    if (state.activeResult?.id === resultId) state.activeResult = null;
    showToast('Screening record deleted.', 'info');
    renderHistoryTable();
  }

  // ==================== PROFILE & SETTINGS ====================
  function renderProfilePage() {
    if (!state.currentUser) return;
    const u = state.currentUser;
    const count = readTable(DB_KEYS.RESULTS).filter((r) => r.userId === u.id).length;
    const initials = u.fullName.split(' ').map((p) => p[0]).join('').slice(0, 2).toUpperCase();

    document.getElementById('profile-avatar-lg').textContent = initials || 'U';
    document.getElementById('profile-display-name').textContent = u.fullName;
    document.getElementById('profile-display-email').textContent = u.email;
    document.getElementById('profile-created-at').textContent = new Date(u.createdAt).toLocaleDateString();
    document.getElementById('profile-total-docs').textContent = count;
    document.getElementById('profile-name-input').value = u.fullName;
    document.getElementById('profile-email-input').value = u.email;
  }

  function renderSettingsPage() {
    const s = getUserSettings();
    document.getElementById('set-notif-alerts').checked = s.notifAlerts;
    document.getElementById('set-auto-purge').checked = s.autoPurge;
    document.getElementById('set-redact-pii').checked = s.redactPii;
    document.getElementById('set-ai-proxy').value = s.aiProxyUrl || '';
    document.getElementById('set-ai-key').value = state.sessionGeminiKey || '';
  }

  // ==================== EVENT LISTENERS ====================
  function bindEvents() {
    document.getElementById('landing-menu-btn').addEventListener('click', () => {
      document.getElementById('landing-nav').classList.toggle('open');
    });

    document.querySelectorAll('[data-open-auth]').forEach((btn) => {
      btn.addEventListener('click', () => {
        showRootView('auth');
        const mode = btn.dataset.openAuth;
        document.getElementById('tab-login').classList.toggle('active', mode === 'login');
        document.getElementById('tab-register').classList.toggle('active', mode === 'register');
        document.getElementById('login-form').classList.toggle('hidden', mode !== 'login');
        document.getElementById('register-form').classList.toggle('hidden', mode !== 'register');
      });
    });

    document.getElementById('auth-back-btn').addEventListener('click', () => showRootView('landing'));

    document.getElementById('tab-login').addEventListener('click', () => {
      document.getElementById('tab-login').classList.add('active');
      document.getElementById('tab-register').classList.remove('active');
      document.getElementById('login-form').classList.remove('hidden');
      document.getElementById('register-form').classList.add('hidden');
    });

    document.getElementById('tab-register').addEventListener('click', () => {
      document.getElementById('tab-register').classList.add('active');
      document.getElementById('tab-login').classList.remove('active');
      document.getElementById('register-form').classList.remove('hidden');
      document.getElementById('login-form').classList.add('hidden');
    });

    document.querySelectorAll('.toggle-pass-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const inp = document.getElementById(btn.dataset.target);
        inp.type = inp.type === 'password' ? 'text' : 'password';
      });
    });

    // Registration
    document.getElementById('register-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fullName = document.getElementById('reg-name').value.trim();
      const email = document.getElementById('reg-email').value.trim().toLowerCase();
      const pass = document.getElementById('reg-password').value;
      const confirm = document.getElementById('reg-confirm').value;

      if (pass !== confirm) {
        showToast('Passwords do not match.', 'error');
        return;
      }
      const users = readTable(DB_KEYS.USERS);
      if (users.some((u) => u.email === email)) {
        showToast('An account with this email already exists.', 'error');
        return;
      }

      const newUser = {
        id: generateId('usr'),
        fullName,
        email,
        passwordHash: await sha256Text(pass),
        createdAt: new Date().toISOString()
      };
      users.push(newUser);
      writeTable(DB_KEYS.USERS, users);
      showToast('Account created successfully!', 'success');
      loginUser(newUser, true);
    });

    // Login
    document.getElementById('login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('login-email').value.trim().toLowerCase();
      const pass = document.getElementById('login-password').value;
      const remember = document.getElementById('login-remember').checked;

      const users = readTable(DB_KEYS.USERS);
      const user = users.find((u) => u.email === email);
      const hash = await sha256Text(pass);

      if (!user || user.passwordHash !== hash) {
        showToast('Invalid email or password.', 'error');
        return;
      }
      showToast(`Welcome back, ${user.fullName}!`, 'success');
      loginUser(user, remember);
    });

    // Instant Demo Account Login
    const handleDemoLogin = async () => {
      const demoUser = await ensureDemoAccountAndSeed();
      loginUser(demoUser, true);
      const existing = readTable(DB_KEYS.RESULTS).filter((r) => r.userId === demoUser.id);
      if (!existing.length) {
        await seedDemonstrationRecords(demoUser.id);
      }
    };
    document.getElementById('landing-demo-btn').addEventListener('click', handleDemoLogin);
    document.getElementById('auth-demo-login-btn').addEventListener('click', handleDemoLogin);

    // Forgot Password Modal
    document.getElementById('open-forgot-btn').addEventListener('click', () => {
      document.getElementById('forgot-modal').classList.remove('hidden');
    });
    document.getElementById('forgot-close-btn').addEventListener('click', () => {
      document.getElementById('forgot-modal').classList.add('hidden');
    });
    document.getElementById('forgot-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('forgot-email').value.trim().toLowerCase();
      const newPass = document.getElementById('forgot-new-pass').value;
      const users = readTable(DB_KEYS.USERS);
      const idx = users.findIndex((u) => u.email === email);
      if (idx === -1) {
        showToast('No registered account found with that email.', 'error');
        return;
      }
      users[idx].passwordHash = await sha256Text(newPass);
      writeTable(DB_KEYS.USERS, users);
      document.getElementById('forgot-modal').classList.add('hidden');
      showToast('Password updated! You can now log in.', 'success');
    });

    // Delegated clicks for navigation & dynamic table actions
    document.addEventListener('click', (e) => {
      // Close notification dropdown when clicking outside
      const notifWrap = e.target.closest('.notif-wrap');
      if (!notifWrap) {
        document.getElementById('notif-dropdown').classList.add('hidden');
      }

      const navBtn = e.target.closest('[data-nav]');
      if (navBtn && !document.getElementById('view-app').classList.contains('hidden')) {
        e.preventDefault();
        navigateToPage(navBtn.dataset.nav);
      }

      const viewResBtn = e.target.closest('[data-view-result]');
      if (viewResBtn) {
        const res = readTable(DB_KEYS.RESULTS).find(
          (r) => r.id === viewResBtn.dataset.viewResult && r.userId === state.currentUser?.id
        );
        if (res) {
          state.activeResult = res;
          navigateToPage('results');
        }
      }

      const pdfBtn = e.target.closest('[data-pdf-result]');
      if (pdfBtn) {
        const res = readTable(DB_KEYS.RESULTS).find(
          (r) => r.id === pdfBtn.dataset.pdfResult && r.userId === state.currentUser?.id
        );
        if (res) downloadPdfReport(res);
      }

      const delBtn = e.target.closest('[data-delete-result]');
      if (delBtn) {
        deleteScreeningRecord(delBtn.dataset.deleteResult);
      }
    });

    // Sidebar Mobile Drawer & Logout
    document.getElementById('mobile-sidebar-btn').addEventListener('click', () => {
      document.getElementById('app-sidebar').classList.add('open');
      document.getElementById('sidebar-backdrop').classList.remove('hidden');
    });
    document.getElementById('sidebar-close-btn').addEventListener('click', () => {
      document.getElementById('app-sidebar').classList.remove('open');
      document.getElementById('sidebar-backdrop').classList.add('hidden');
    });
    document.getElementById('sidebar-backdrop').addEventListener('click', () => {
      document.getElementById('app-sidebar').classList.remove('open');
      document.getElementById('sidebar-backdrop').classList.add('hidden');
    });

    document.getElementById('sidebar-logout-btn').addEventListener('click', logoutUser);
    document.getElementById('settings-logout-btn').addEventListener('click', logoutUser);

    // Topbar Quick Search
    document.getElementById('topbar-quick-search').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        document.getElementById('hist-search').value = e.target.value;
        navigateToPage('history');
      }
    });

    // Notifications Dropdown
    document.getElementById('notif-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      document.getElementById('notif-dropdown').classList.toggle('hidden');
    });
    document.getElementById('notif-clear-btn').addEventListener('click', () => {
      const notifs = readTable(DB_KEYS.NOTIFS).map((n) =>
        n.userId === state.currentUser?.id ? { ...n, read: true } : n
      );
      writeTable(DB_KEYS.NOTIFS, notifs);
      renderNotifications();
    });

    // Dashboard Demo Seed Button
    document.getElementById('dash-load-demo-btn').addEventListener('click', () => {
      if (state.currentUser) seedDemonstrationRecords(state.currentUser.id);
    });

    // Upload Dropzone & File Input
    const dropzone = document.getElementById('dropzone');
    const fileInput = document.getElementById('file-input');

    document.getElementById('browse-files-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      fileInput.click();
    });
    dropzone.addEventListener('click', () => fileInput.click());
    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      if (e.dataTransfer.files[0]) processIncomingFile(e.dataTransfer.files[0]);
    });
    fileInput.addEventListener('change', () => {
      if (fileInput.files[0]) processIncomingFile(fileInput.files[0]);
    });

    document.getElementById('remove-file-btn').addEventListener('click', clearStagedFile);
    document.getElementById('replace-file-btn').addEventListener('click', () => fileInput.click());
    document.getElementById('upload-consent-check').addEventListener('change', updateStartButtonState);

    // Demo Synthetic Generators
    document.querySelectorAll('[data-demo-type]').forEach((btn) => {
      btn.addEventListener('click', () => generateSyntheticDemoDocument(btn.dataset.demoType));
    });

    // Start Screening
    document.getElementById('start-screening-btn').addEventListener('click', () => {
      if (!state.stagedFile) return;
      state.activeScreening = {
        docName: state.stagedFile.name,
        docType: document.getElementById('doc-type-select').value,
        fileHash: state.stagedFile.fileHash,
        dataUrl: state.stagedFile.dataUrl,
        retainPreview: document.getElementById('upload-retain-check').checked,
        isDemo: state.stagedFile.isDemo,
        ocrText: '',
        ocrConfidence: 0,
        fields: { name: '', docId: '', dob: '', expiry: '', other: '' }
      };
      navigateToPage('screening');
      runOcrPipeline();
    });

    // Screening Workspace Actions
    document.getElementById('reextract-ocr-btn').addEventListener('click', runOcrPipeline);
    document.getElementById('finalize-screening-btn').addEventListener('click', finalizeScreening);

    // Results Page Actions
    document.getElementById('res-download-pdf-btn').addEventListener('click', () => downloadPdfReport(state.activeResult));
    document.getElementById('res-print-btn').addEventListener('click', () => window.print());
    document.getElementById('ai-regenerate-btn').addEventListener('click', async () => {
      if (!state.activeResult) return;
      const ai = await generateAiExplanation(state.activeResult);
      state.activeResult.aiSummary = ai.summary;
      state.activeResult.aiEngine = ai.engine;
      renderResultsPage();
      showToast('AI summary refreshed.', 'info');
    });

    // History Filters
    ['hist-search', 'hist-filter-risk', 'hist-filter-type', 'hist-filter-date', 'hist-sort'].forEach((id) => {
      document.getElementById(id).addEventListener('input', renderHistoryTable);
      document.getElementById(id).addEventListener('change', renderHistoryTable);
    });

    // Profile Edit
    document.getElementById('profile-edit-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const newName = document.getElementById('profile-name-input').value.trim();
      const users = readTable(DB_KEYS.USERS);
      const idx = users.findIndex((u) => u.id === state.currentUser.id);
      if (idx !== -1) {
        users[idx].fullName = newName;
        writeTable(DB_KEYS.USERS, users);
        state.currentUser.fullName = newName;
        updateTopbarUser();
        renderProfilePage();
        showToast('Profile updated!', 'success');
      }
    });

    // Settings: Password Change
    document.getElementById('change-password-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const curr = document.getElementById('set-curr-pass').value;
      const next = document.getElementById('set-new-pass').value;
      const currHash = await sha256Text(curr);
      if (currHash !== state.currentUser.passwordHash) {
        showToast('Current password is incorrect.', 'error');
        return;
      }
      const nextHash = await sha256Text(next);
      const users = readTable(DB_KEYS.USERS);
      const idx = users.findIndex((u) => u.id === state.currentUser.id);
      if (idx !== -1) {
        users[idx].passwordHash = nextHash;
        writeTable(DB_KEYS.USERS, users);
        state.currentUser.passwordHash = nextHash;
        e.target.reset();
        showToast('Password updated successfully.', 'success');
      }
    });

    // Settings: Privacy Switches
    ['set-notif-alerts', 'set-auto-purge', 'set-redact-pii'].forEach((id) => {
      document.getElementById(id).addEventListener('change', () => {
        saveUserSettings({
          notifAlerts: document.getElementById('set-notif-alerts').checked,
          autoPurge: document.getElementById('set-auto-purge').checked,
          redactPii: document.getElementById('set-redact-pii').checked
        });
        showToast('Privacy preferences saved.', 'info');
      });
    });

    // Settings: AI Proxy / Session Key
    document.getElementById('save-ai-settings-btn').addEventListener('click', () => {
      saveUserSettings({ aiProxyUrl: document.getElementById('set-ai-proxy').value.trim() });
      state.sessionGeminiKey = document.getElementById('set-ai-key').value.trim();
      showToast('AI explanation settings updated.', 'success');
    });

    // Clear User History
    document.getElementById('clear-history-btn').addEventListener('click', async () => {
      const ok = await openConfirm(
        'Clear All Screening History',
        'Are you sure you want to delete all screening records and reports for your account?'
      );
      if (!ok) return;
      const uid = state.currentUser.id;
      writeTable(DB_KEYS.DOCS, readTable(DB_KEYS.DOCS).filter((d) => d.userId !== uid));
      writeTable(DB_KEYS.RESULTS, readTable(DB_KEYS.RESULTS).filter((r) => r.userId !== uid));
      writeTable(DB_KEYS.REPORTS, readTable(DB_KEYS.REPORTS).filter((rp) => rp.userId !== uid));
      state.activeResult = null;
      showToast('All screening history cleared.', 'info');
    });
  }

  // ==================== BOOTSTRAP ====================
  async function init() {
    bindEvents();
    await ensureDemoAccountAndSeed();

    const savedSession =
      JSON.parse(localStorage.getItem(DB_KEYS.SESSION) || 'null') ||
      JSON.parse(sessionStorage.getItem(DB_KEYS.SESSION) || 'null');

    if (savedSession && savedSession.userId) {
      const user = readTable(DB_KEYS.USERS).find((u) => u.id === savedSession.userId);
      if (user) {
        loginUser(user, true);
        return;
      }
    }
    showRootView('landing');
    refreshIcons();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
