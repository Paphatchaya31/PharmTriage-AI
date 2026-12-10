import { SkillRagEngine } from '/rag-engine.js';
import { PharmTriageWorkflow, clampTemperature } from '/workflow-engine.js';

const STORAGE_KEY = 'pharmtriage_settings_v1';

const defaultSettings = {
  mode: 'local', // 'local' | 'gemini' | 'openai'
  apiKey: '',
  model: 'gemini-2.5-flash',
  openaiEndpoint: 'https://api.openai.com/v1/chat/completions',
  temperature: 0.15
};

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...defaultSettings };
    const parsed = JSON.parse(raw);
    return {
      ...defaultSettings,
      ...parsed,
      temperature: clampTemperature(parsed.temperature)
    };
  } catch {
    return { ...defaultSettings };
  }
}

function saveSettings(s) {
  const safe = { ...s, temperature: clampTemperature(s.temperature) };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(safe));
  return safe;
}

let settings = loadSettings();
const rag = new SkillRagEngine();
const workflow = new PharmTriageWorkflow(rag, () => settings);

// DOM Elements
const chatMessagesEl = document.getElementById('chatMessages');
const chatFormEl = document.getElementById('chatForm');
const chatInputEl = document.getElementById('chatInput');
const btnSendEl = document.getElementById('btnSend');
const btnNewCaseEl = document.getElementById('btnNewCase');
const caseIdLabelEl = document.getElementById('caseIdLabel');
const modeBadgeEl = document.getElementById('modeBadge');
const pillTempEl = document.getElementById('pillTemp');
const pillRagEl = document.getElementById('pillRag');
const profileViewEl = document.getElementById('profileView');
const ragViewEl = document.getElementById('ragView');
const diagramViewEl = document.getElementById('diagramView');

// Settings Modal Elements
const settingsModalEl = document.getElementById('settingsModal');
const aiModeEl = document.getElementById('aiMode');
const apiFieldsEl = document.getElementById('apiFields');
const apiKeyEl = document.getElementById('apiKey');
const modelNameEl = document.getElementById('modelName');
const endpointGroupEl = document.getElementById('endpointGroup');
const openaiEndpointEl = document.getElementById('openaiEndpoint');
const tempSliderEl = document.getElementById('tempSlider');
const tempValueLabelEl = document.getElementById('tempValueLabel');

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function renderMarkdown(text) {
  const lines = escapeHtml(text).split('\n');
  let html = '';
  let inList = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '---') {
      if (inList) { html += '</ul>'; inList = false; }
      html += '<hr />';
      continue;
    }
    if (trimmed.startsWith('### ')) {
      if (inList) { html += '</ul>'; inList = false; }
      html += `<h3>${formatInline(trimmed.slice(4))}</h3>`;
      continue;
    }
    if (trimmed.startsWith('> ')) {
      if (inList) { html += '</ul>'; inList = false; }
      html += `<blockquote>${formatInline(trimmed.slice(2))}</blockquote>`;
      continue;
    }
    if (/^[-•]\s+/.test(trimmed)) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += `<li>${formatInline(trimmed.replace(/^[-•]\s+/, ''))}</li>`;
      continue;
    }
    if (/^\d+\.\s+/.test(trimmed)) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += `<li>${formatInline(trimmed)}</li>`;
      continue;
    }

    if (inList) { html += '</ul>'; inList = false; }
    if (trimmed === '') {
      html += '<div style="height:6px"></div>';
    } else {
      html += `<p>${formatInline(trimmed)}</p>`;
    }
  }
  if (inList) html += '</ul>';
  return html;
}

function formatInline(s) {
  return s
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>');
}

function appendMessage(role, content, variant = '') {
  const wrap = document.createElement('div');
  wrap.className = `msg msg-${role} ${variant}`.trim();

  const meta = document.createElement('div');
  meta.className = 'msg-meta';
  meta.textContent = role === 'user' ? 'ผู้ป่วย / ผู้รับบริการ' : 'PharmTriage AI (ผู้ช่วยเภสัชกร)';

  const body = document.createElement('div');
  body.className = 'msg-body';
  body.innerHTML = role === 'user' ? escapeHtml(content).replace(/\n/g, '<br />') : renderMarkdown(content);

  wrap.appendChild(meta);
  wrap.appendChild(body);
  chatMessagesEl.appendChild(wrap);
  chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
}

function updateTopBar() {
  pillTempEl.textContent = `Temp: ${settings.temperature.toFixed(2)} (Locked 0.1–0.2)`;
  const modeLabels = {
    local: 'โหมด: Local SKILL RAG Engine',
    gemini: `โหมด: Gemini (${settings.model || 'gemini-2.5-flash'})`,
    openai: `โหมด: OpenAI (${settings.model || 'gpt-4o-mini'})`
  };
  modeBadgeEl.textContent = modeLabels[settings.mode] || modeLabels.local;
  caseIdLabelEl.textContent = `Case: ${workflow.state.caseId}`;
}

function updateWorkflowStepper() {
  const st = workflow.state;
  const s1El = document.getElementById('wfStep1');
  const s2El = document.getElementById('wfStep2');
  const s3El = document.getElementById('wfStep3');
  const s4El = document.getElementById('wfStep4');
  const rAEl = document.getElementById('wfRouteA');
  const rBEl = document.getElementById('wfRouteB');

  [s1El, s2El, s3El, s4El].forEach(el => el.classList.remove('active', 'done', 'danger'));
  rAEl.classList.remove('active-a');
  rBEl.classList.remove('active-b');

  if (st.currentStep === 'STEP_1') {
    s1El.classList.add('active');
  } else if (st.currentStep === 'STEP_2') {
    s1El.classList.add('done');
    s2El.classList.add('active');
  } else if (st.currentStep === 'END_A_REFERRAL') {
    s1El.classList.add('done');
    s2El.classList.add('danger');
    rAEl.classList.add('active-a');
  } else if (st.currentStep === 'STEP_3') {
    s1El.classList.add('done');
    s2El.classList.add('done');
    rBEl.classList.add('active-b');
    s3El.classList.add('active');
  } else if (st.currentStep === 'STEP_4' || st.currentStep === 'END_B_HANDOFF') {
    s1El.classList.add('done');
    s2El.classList.add('done');
    rBEl.classList.add('active-b');
    s3El.classList.add('done');
    s4El.classList.add(st.pharmacistApproval.status === 'APPROVED' ? 'done' : 'active');
  }
}

function renderProfileInspector() {
  const st = workflow.state;
  const s1 = st.step1;
  const s2 = st.step2;
  const s3 = st.step3;
  const s4 = st.step4;

  const kv = (label, val) => `
    <div class="kv-key">${label}</div>
    <div class="kv-val ${val ? '' : 'empty'}">${val ? escapeHtml(val) : 'รอซักประวัติ...'}</div>
  `;

  let html = `
    <div class="card">
      <div class="card-title">
        <span>1️⃣ Step 1: ข้อมูลผู้ป่วย & SCHOLAR</span>
        <span class="tag">${s1.matched_groups.map(id => rag.getGroupById(id)?.name_th || id).join(', ') || 'รอระบุกลุ่มอาการ'}</span>
      </div>
      <div class="kv-grid">
        ${kv('อายุ', s1.age)}
        ${kv('น้ำหนัก', s1.weight)}
        ${kv('ตั้งครรภ์/ให้นม', s1.pregnancy_breastfeeding)}
        ${kv('S - อาการสำคัญ', s1.S)}
        ${kv('C - ลักษณะ', s1.C)}
        ${kv('H - ประวัติเดิม', s1.H)}
        ${kv('O - ระยะเวลา', s1.O)}
        ${kv('L - ตำแหน่ง', s1.L)}
        ${kv('A - ปัจจัยกระตุ้น', s1.A)}
        ${kv('R - ปัจจัยบรรเทา', s1.R)}
      </div>
    </div>
  `;

  // Step 2 Decision Gate Card
  const gateClass = s2.status === 'RED_FLAG_DETECTED' ? 'card-danger' : s2.status === 'NO_RED_FLAG' ? 'card-safe' : '';
  const gateTag = s2.status === 'RED_FLAG_DETECTED'
    ? '<span class="tag tag-danger">RED_FLAG_DETECTED (Route A)</span>'
    : s2.status === 'NO_RED_FLAG'
      ? '<span class="tag tag-safe">NO_RED_FLAG (Route B)</span>'
      : '<span class="tag">รอประเมิน Step 2</span>';

  html += `
    <div class="card ${gateClass}">
      <div class="card-title">
        <span>2️⃣ Step 2: Red Flag Decision Gate</span>
        ${gateTag}
      </div>
      <p style="font-size:13px; margin:4px 0;">${escapeHtml(s2.clinical_reasoning || 'ระบบจะเทียบอาการกับเกณฑ์ 16 กลุ่มอาการจาก SKILL อัตโนมัติหลังซักประวัติ Step 1 ครบถ้วน')}</p>
      ${s2.detected_red_flags.length > 0 ? `
        <ul style="font-size:13px; margin:6px 0; padding-left:18px; color:#991b1b;">
          ${s2.detected_red_flags.map(r => `<li><strong>${escapeHtml(r.criterion)}</strong> (${escapeHtml(r.source)})</li>`).join('')}
        </ul>
      ` : ''}
      ${st.currentStep === 'END_A_REFERRAL' ? `
        <div style="margin-top:10px; display:flex; gap:8px;">
          <button class="btn btn-danger" id="btnPrintSummary" type="button">🖨️ พิมพ์ใบส่งต่อแพทย์</button>
        </div>
      ` : ''}
    </div>
  `;

  // Step 3 Card
  if (st.route === 'ROUTE_B_SAFE_TO_PROCEED' || s3.A_allergies || s3.C_conditions || s3.M_medications) {
    html += `
      <div class="card">
        <div class="card-title"><span>3️⃣ Step 3: ประวัติแพ้ยา โรคประจำตัว & ข้อห้ามใช้ (MAC)</span></div>
        <div class="kv-grid">
          ${kv('A - แพ้ยา/อาหาร', s3.A_allergies)}
          ${kv('C - โรคประจำตัว', s3.C_conditions)}
          ${kv('M - ยา/สมุนไพรประจำ', s3.M_medications)}
        </div>
        ${s3.safety_constraints.length > 0 ? `
          <div style="margin-top:8px;">
            <strong style="font-size:12.5px;">ข้อจำกัดความปลอดภัยที่ตรวจพบ:</strong>
            <div class="tag-list" style="margin-top:5px;">
              ${s3.safety_constraints.map(c => `<span class="tag tag-danger">⛔ ${escapeHtml(c.drugOrGroup)}: ${escapeHtml(c.reason)}</span>`).join('')}
            </div>
          </div>
        ` : ''}
      </div>
    `;
  }

  // Step 4 & Pharmacist Human-in-the-Loop Card
  if (st.currentStep === 'END_B_HANDOFF' && s4.pharmacist_summary) {
    const appr = st.pharmacistApproval;
    const hitlClass = appr.status === 'APPROVED' ? 'card-safe' : 'card-warn';
    html += `
      <div class="card ${hitlClass}">
        <div class="card-title">
          <span>4️⃣ ใบสรุปสำหรับเภสัชกร (Human-in-the-Loop)</span>
          <span class="tag ${appr.status === 'APPROVED' ? 'tag-safe' : ''}">
            ${appr.status === 'APPROVED' ? '✅ เภสัชกรยืนยันแล้ว' : '⏳ รอเภสัชกรตรวจสอบ'}
          </span>
        </div>
        <div style="font-size:13px;">
          <strong>ตัวเลือกยาที่ปลอดภัยจาก SKILL:</strong>
          <ul style="margin:6px 0; padding-left:18px;">
            ${s4.recommended_meds.map(m => `<li><strong>${escapeHtml(m.name)}</strong> — ${escapeHtml(m.dosage)}<br /><span style="color:#556b75;">ข้อควรระวัง: ${escapeHtml(m.caution)}</span></li>`).join('') || '<li>ไม่มีตัวเลือกยาอัตโนมัติ — ให้เภสัชกรประเมิน</li>'}
          </ul>
        </div>
        ${appr.status === 'PENDING' ? `
          <div class="hitl-form">
            <input type="text" id="pharmacistNameInput" placeholder="ชื่อ-สกุล เภสัชกรผู้ตรวจสอบ (เช่น ภก./ภญ. ...)" />
            <textarea id="pharmacistNotesInput" rows="2" placeholder="บันทึกการตัดสินใจจ่ายยา / คำแนะนำเพิ่มเติมของเภสัชกร..."></textarea>
            <div class="hitl-actions">
              <button class="btn btn-primary" id="btnApproveRx" type="button">✅ ยืนยันการตรวจสอบโดยเภสัชกร</button>
              <button class="btn btn-danger" id="btnOverrideReferral" type="button">🏥 ส่งต่อแพทย์ (Override)</button>
              <button class="btn btn-secondary" id="btnPrintSummary" type="button">🖨️ พิมพ์ใบสรุป</button>
            </div>
          </div>
        ` : `
          <div style="font-size:13px; margin-top:8px; padding-top:8px; border-top:1px solid var(--border);">
            <strong>ผู้ตรวจสอบ:</strong> ${escapeHtml(appr.pharmacistName)} (${escapeHtml(appr.timestamp)})<br />
            <strong>บันทึกเภสัชกร:</strong> ${escapeHtml(appr.notes || '-')}
            <div style="margin-top:8px;">
              <button class="btn btn-secondary" id="btnPrintSummary" type="button">🖨️ พิมพ์ใบสรุป</button>
            </div>
          </div>
        `}
      </div>
    `;
  }

  profileViewEl.innerHTML = html;

  // Bind dynamic buttons
  const printBtn = document.getElementById('btnPrintSummary');
  if (printBtn) printBtn.addEventListener('click', () => window.print());

  const approveBtn = document.getElementById('btnApproveRx');
  if (approveBtn) {
    approveBtn.addEventListener('click', () => {
      const name = document.getElementById('pharmacistNameInput')?.value.trim();
      const notes = document.getElementById('pharmacistNotesInput')?.value.trim();
      const res = workflow.approveByPharmacist(name, notes);
      appendMessage('assistant', `✅ **เภสัชกรยืนยันผลการตรวจสอบแล้ว (${res.pharmacistName})**\nเวลา: ${res.timestamp}\nบันทึกเพิ่มเติม: ${res.notes || 'ยืนยันจ่ายยาตามแนวทาง SKILL'}`, 'msg-success');
      renderAll();
    });
  }

  const overrideBtn = document.getElementById('btnOverrideReferral');
  if (overrideBtn) {
    overrideBtn.addEventListener('click', () => {
      const name = document.getElementById('pharmacistNameInput')?.value.trim();
      const notes = document.getElementById('pharmacistNotesInput')?.value.trim();
      const res = workflow.overrideToReferralByPharmacist(name, notes);
      appendMessage('assistant', `🏥 **เภสัชกรพิจารณาเปลี่ยนเส้นทางเป็นส่งต่อพบแพทย์ (${res.pharmacistName})**\nเหตุผล: ${res.notes}`, 'msg-danger');
      renderAll();
    });
  }
}

function renderRagInspector() {
  const logs = workflow.state.ragLogs;
  let html = `
    <div class="card">
      <div class="card-title"><span>📚 แหล่งข้อมูล RAG ในโฟลเดอร์ SKILL</span><span class="tag">${rag.getAllGroups().length} กลุ่มอาการ</span></div>
      <p style="font-size:12.5px; color:var(--text-muted); margin:0;">
        ระบบดึงข้อมูลเฉพาะจากไฟล์ใน <code>SKILL/</code> (<code>01_scholar_mac_protocol.md</code>, <code>02_red_flags_16_groups.md</code>, <code>03_safety_contraindications.md</code>, <code>04_common_illnesses_guidelines.md</code>, <code>knowledge_base.json</code>) เพื่อป้องกัน Hallucination
      </p>
    </div>
  `;

  if (logs.length === 0) {
    html += '<p style="font-size:13px; color:var(--text-muted);">ยังไม่มีบันทึกการค้นคืนข้อมูล — เริ่มสนทนาเพื่อดูเอกสารอ้างอิงที่ถูกดึงในแต่ละ Step</p>';
  } else {
    for (const log of [...logs].reverse()) {
      html += `
        <div class="card">
          <div class="card-title">
            <span>🔍 ${escapeHtml(log.step)}</span>
            <span style="font-size:11.5px; color:var(--text-muted);">${escapeHtml(log.timestamp)}</span>
          </div>
          <div style="font-size:12px; margin-bottom:6px; color:var(--text-muted);">Query: ${escapeHtml(log.query)}</div>
          ${log.chunks.map(c => `
            <div class="rag-chunk">
              <div class="rag-source">📄 ${escapeHtml(c.source)} — ${escapeHtml(c.title)}</div>
              <div class="rag-excerpt">${escapeHtml(c.excerpt)}</div>
            </div>
          `).join('')}
        </div>
      `;
    }
  }

  ragViewEl.innerHTML = html;
}

function renderDiagramView() {
  const st = workflow.state;
  diagramViewEl.innerHTML = `
    <div class="card">
      <div class="card-title"><span>🔀 สถานะการทำงานของ Agentic Workflow ปัจจุบัน: <strong>${escapeHtml(st.currentStep)}</strong></span></div>
      <div class="flow-diagram">[ ผู้ป่วยแจ้งอาการเริ่มต้น (Start / User Input) ]
                       │
                       ▼
┌──────────────────────────────────────────────────────────┐
│  Step 1: Symptom & Patient Profiling (Prompt Chaining)   │ ${st.currentStep === 'STEP_1' ? '◀── กำลังทำงาน' : ''}
│  • ซักประวัติตามหลัก SCHOLAR-MAC & ข้อมูลพื้นฐานผู้ป่วย     │
└──────────────────────────────────────────────────────────┘
                       │
                       ▼
┌──────────────────────────────────────────────────────────┐
│  Step 2: Red Flag Screening (Routing / Decision Gate)    │ ${st.currentStep === 'STEP_2' ? '◀── กำลังทำงาน' : ''}
│  • เทียบอาการกับเกณฑ์ Red Flag (SKILL Knowledge Base)    │
└──────────────────────────────────────────────────────────┘
           │                                   │
  [พบ Red Flag >= 1 ข้อ]              [ไม่พบ Red Flag]
     (Route A: ฉุกเฉิน)               (Route B: ปลอดภัย)
           │                                   │
           ▼                                   ▼
┌─────────────────────────┐   ┌──────────────────────────────────────────┐
│  [End A: ส่งต่อแพทย์]     │   │ Step 3: Safety & Allergy Check           │ ${st.currentStep === 'STEP_3' ? '◀── กำลังทำงาน' : ''}
│  • ยุติการแนะนำยา        │   │ (Prompt Chaining)                        │
│  • แจ้งเตือนความเสี่ยง    │   │ • ซักประวัติแพ้ยา / โรคประจำตัว / ยาประจำ │
│  • ออกใบส่งต่อพบแพทย์    │   │ • ระบุข้อห้ามใช้และยาที่ต้องหลีกเลี่ยง      │
│  ${st.currentStep === 'END_A_REFERRAL' ? '◀── สิ้นสุดที่ Route A' : '                      '} │   └──────────────────────────────────────────┘
└─────────────────────────┘                      │
                                               ▼
                              ┌──────────────────────────────────────────┐
                              │ Step 4: Drug Selection & Handoff         │ ${st.currentStep === 'STEP_4' ? '◀── กำลังทำงาน' : ''}
                              │ (Prompt Chaining + Knowledge Retrieval)  │
                              │ • เทียบแนวทางรักษา Common Illnesses       │
                              │ • คัดเลือกยาที่ปลอดภัย + คำนวณขนาดยา       │
                              └──────────────────────────────────────────┘
                                               │
                                               ▼
                              ┌──────────────────────────────────────────┐
                              │ [End B: Pharmacist Triage Summary]       │ ${st.currentStep === 'END_B_HANDOFF' ? '◀── รอเภสัชกรตรวจสอบ' : ''}
                              │ • สร้างใบสรุปเคสและตัวเลือกยาให้เภสัชกร    │
                              │ • เภสัชกรตรวจสอบและจ่ายยา (Human-in-Loop) │
                              └──────────────────────────────────────────┘</div>
    </div>
  `;
}

function renderAll() {
  updateTopBar();
  updateWorkflowStepper();
  renderProfileInspector();
  renderRagInspector();
  renderDiagramView();
}

function startNewCase() {
  workflow.reset();
  chatMessagesEl.innerHTML = '';
  appendMessage(
    'assistant',
    'สวัสดีครับ ผมคือ **PharmTriage AI** ผู้ช่วยเภสัชกรร้านยาชุมชน ยินดีให้บริการครับ\n\nระบบจะดูแลคุณตามขั้นตอนมาตรฐาน 4 ขั้นตอน (ซักประวัติ SCHOLAR-MAC → คัดกรองสัญญาณอันตราย Red Flag → ตรวจสอบประวัติแพ้ยา/โรคประจำตัว → จัดทำใบสรุปให้เภสัชกรตรวจสอบ)\n\nวันนี้มีอาการผิดปกติอย่างไรบ้างครับ เล่าให้ฟังได้เลยนะครับ หรือกดเลือกเคสตัวอย่างด้านบนเพื่อทดสอบระบบครับ'
  );
  renderAll();
  chatInputEl.focus();
}

async function handleSend(text) {
  const clean = text.trim();
  if (!clean) return;

  appendMessage('user', clean);
  chatInputEl.value = '';
  btnSendEl.disabled = true;

  try {
    const res = await workflow.processUserMessage(clean);
    if (res && res.message) {
      const variant = workflow.state.currentStep === 'END_A_REFERRAL'
        ? 'msg-danger'
        : workflow.state.currentStep === 'END_B_HANDOFF'
          ? 'msg-success'
          : '';
      appendMessage('assistant', res.message, variant);
    }
  } finally {
    btnSendEl.disabled = false;
    renderAll();
    chatInputEl.focus();
  }
}

// Event Listeners
chatFormEl.addEventListener('submit', e => {
  e.preventDefault();
  handleSend(chatInputEl.value);
});

chatInputEl.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    handleSend(chatInputEl.value);
  }
});

btnNewCaseEl.addEventListener('click', startNewCase);

document.querySelectorAll('[data-sample]').forEach(btn => {
  btn.addEventListener('click', () => {
    startNewCase();
    handleSend(btn.getAttribute('data-sample'));
  });
});

// Tabs
document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
  });
});

// Settings Modal
function syncSettingsModal() {
  aiModeEl.value = settings.mode;
  apiKeyEl.value = settings.apiKey || '';
  modelNameEl.value = settings.model || (settings.mode === 'openai' ? 'gpt-4o-mini' : 'gemini-2.5-flash');
  openaiEndpointEl.value = settings.openaiEndpoint || 'https://api.openai.com/v1/chat/completions';
  tempSliderEl.value = settings.temperature.toFixed(2);
  tempValueLabelEl.textContent = settings.temperature.toFixed(2);
  apiFieldsEl.classList.toggle('hidden', aiModeEl.value === 'local');
  endpointGroupEl.classList.toggle('hidden', aiModeEl.value !== 'openai');
}

document.getElementById('btnSettings').addEventListener('click', () => {
  syncSettingsModal();
  settingsModalEl.classList.remove('hidden');
});

document.getElementById('btnCloseSettings').addEventListener('click', () => settingsModalEl.classList.add('hidden'));
document.getElementById('btnCancelSettings').addEventListener('click', () => settingsModalEl.classList.add('hidden'));

aiModeEl.addEventListener('change', () => {
  apiFieldsEl.classList.toggle('hidden', aiModeEl.value === 'local');
  endpointGroupEl.classList.toggle('hidden', aiModeEl.value !== 'openai');
  if (aiModeEl.value === 'gemini' && !modelNameEl.value.includes('gemini')) {
    modelNameEl.value = 'gemini-2.5-flash';
  }
  if (aiModeEl.value === 'openai' && modelNameEl.value.includes('gemini')) {
    modelNameEl.value = 'gpt-4o-mini';
  }
});

tempSliderEl.addEventListener('input', () => {
  const clamped = clampTemperature(tempSliderEl.value);
  tempValueLabelEl.textContent = clamped.toFixed(2);
});

document.getElementById('btnSaveSettings').addEventListener('click', () => {
  settings = saveSettings({
    mode: aiModeEl.value,
    apiKey: apiKeyEl.value.trim(),
    model: modelNameEl.value.trim(),
    openaiEndpoint: openaiEndpointEl.value.trim(),
    temperature: clampTemperature(tempSliderEl.value)
  });
  settingsModalEl.classList.add('hidden');
  renderAll();
});

// Boot
(async function initApp() {
  try {
    const info = await rag.init();
    pillRagEl.textContent = `RAG: SKILL (${info.groupsCount} กลุ่ม / ${info.docsCount} เอกสาร)`;
    startNewCase();
  } catch (err) {
    pillRagEl.textContent = 'RAG: โหลด SKILL ไม่สำเร็จ';
    appendMessage('assistant', `⚠️ **เกิดข้อผิดพลาดในการโหลดฐานความรู้จากโฟลเดอร์ SKILL:** ${err.message}\n\nกรุณาเปิดแอปผ่าน \`start.bat\` หรือ \`server.ps1\` ที่ \`http://localhost:8080/\``, 'msg-danger');
  }
})();
