/**
 * PharmTriage AI — Strict 4-Step Agentic Workflow Engine
 * Patterns:
 *   - Prompt Chaining: Step 1 -> Step 3 -> Step 4
 *   - Routing (Decision Gate): Step 2 -> Route A (Urgent Referral) | Route B (Safe to Proceed)
 * Safety Guardrails:
 *   1. Model Temperature strictly clamped to [0.1, 0.2]
 *   2. Strict RAG grounded ONLY in SKILL/ documents
 *   3. Human-in-the-Loop: final output is Pharmacist Triage Summary for pharmacist verification
 */

export function clampTemperature(value) {
  const num = Number(value);
  if (Number.isNaN(num)) return 0.15;
  return Math.min(0.2, Math.max(0.1, Math.round(num * 100) / 100));
}

export function createInitialState() {
  return {
    caseId: `PT-${Date.now().toString().slice(-6)}`,
    createdAt: new Date().toISOString(),
    currentStep: 'STEP_1', // STEP_1 | STEP_2 | END_A_REFERRAL | STEP_3 | STEP_4 | END_B_HANDOFF
    route: null, // ROUTE_A_URGENT_REFERRAL | ROUTE_B_SAFE_TO_PROCEED
    lastAskedFields: ['S'],
    step1: {
      S: '',
      C: '',
      H: '',
      O: '',
      L: '',
      A: '',
      R: '',
      age: '',
      weight: '',
      pregnancy_breastfeeding: '',
      matched_groups: []
    },
    step2: {
      status: null, // RED_FLAG_DETECTED | NO_RED_FLAG
      red_flag_clarification_asked: false,
      detected_red_flags: [],
      screened_criteria: [],
      clinical_reasoning: '',
      referral_note: null
    },
    step3: {
      M_medications: '',
      A_allergies: '',
      C_conditions: '',
      lastAskedStep3Fields: [],
      contraindication_tags: [],
      safety_constraints: []
    },
    step4: {
      recommended_meds: [],
      excluded_meds: [],
      non_pharm_care: [],
      pharmacist_summary: null
    },
    pharmacistApproval: {
      status: 'PENDING', // PENDING | APPROVED | OVERRIDDEN_REFERRAL
      pharmacistName: '',
      notes: '',
      timestamp: null
    },
    ragLogs: [],
    allUserText: ''
  };
}

const NEGATIVE_REPLY_RE = /^(ไม่มี|ไม่|ไม่เคย|ไม่ทราบ|ไม่มีครับ|ไม่มีค่ะ|ไม่ได้ใช้|ไม่ได้ทาน|ไม่ได้กิน|ไม่แพ้|ปกติ|ไม่ปวด|เปล่า|no|none|-)$/i;

export class PharmTriageWorkflow {
  constructor(ragEngine, settingsProvider) {
    this.rag = ragEngine;
    this.getSettings = settingsProvider;
    this.state = createInitialState();
    this.chatHistory = [];
  }

  reset() {
    this.state = createInitialState();
    this.chatHistory = [];
  }

  _addRagLog(step, query, chunks) {
    this.state.ragLogs.push({
      step,
      timestamp: new Date().toLocaleTimeString('th-TH'),
      query,
      sources: [...new Set(chunks.map(c => c.source))],
      chunks
    });
  }

  async processUserMessage(userText) {
    const cleanText = (userText || '').trim();
    if (!cleanText) return null;

    this.chatHistory.push({ role: 'user', content: cleanText });
    this.state.allUserText = `${this.state.allUserText} ${cleanText}`.trim();

    if (this.state.currentStep === 'END_A_REFERRAL') {
      const msg = 'เคสนี้ตรวจพบสัญญาณอันตราย (Red Flag) และเข้าสู่กระบวนการ **Route A: ส่งต่อแพทย์ทันที** แล้วครับ เพื่อความปลอดภัยของคนไข้ ระบบจึงยุติการแนะนำยา กรุณานำใบสรุปส่งต่อแพทย์ไปพบแพทย์โดยเร็ว หรือกด **"เริ่มเคสใหม่"** เพื่อคัดกรองผู้ป่วยรายใหม่';
      this.chatHistory.push({ role: 'assistant', content: msg });
      return { message: msg, state: this.state };
    }

    if (this.state.currentStep === 'END_B_HANDOFF') {
      const msg = 'ระบบได้จัดทำ **ใบสรุปข้อมูลผู้ป่วยสำหรับเภสัชกร (Pharmacist Triage Summary)** เรียบร้อยแล้วครับ ขณะนี้อยู่ในขั้นตอน **รอเภสัชกรตรวจสอบและตัดสินใจจ่ายยาขั้นสุดท้าย (Human-in-the-Loop)** ที่แผงควบคุมด้านขวา หรือกด **"เริ่มเคสใหม่"** สำหรับผู้ป่วยรายถัดไปครับ';
      this.chatHistory.push({ role: 'assistant', content: msg });
      return { message: msg, state: this.state };
    }

    const settings = this.getSettings();
    const useLlm = settings.mode !== 'local' && Boolean(settings.apiKey && settings.apiKey.trim());

    let replyMessage = '';
    if (useLlm) {
      try {
        replyMessage = await this._processWithLLM(cleanText, settings);
      } catch (err) {
        console.warn('LLM fallback to Local RAG Engine:', err);
        const fallbackNotice = `> ⚠️ ไม่สามารถเชื่อมต่อ ${settings.mode.toUpperCase()} API (${err.message}) ระบบสลับไปใช้ **Local SKILL RAG Engine** เพื่อความปลอดภัยอย่างต่อเนื่อง\n\n`;
        replyMessage = fallbackNotice + this._processDeterministic(cleanText);
      }
    } else {
      replyMessage = this._processDeterministic(cleanText);
    }

    this.chatHistory.push({ role: 'assistant', content: replyMessage });
    return { message: replyMessage, state: this.state };
  }

  // =========================================================================
  // DETERMINISTIC CLINICAL WORKFLOW ENGINE (Strict SKILL RAG + Rule Guardrails)
  // =========================================================================
  _processDeterministic(text) {
    // Only match primary symptom groups during STEP_1 (never re-match on Step 3 conditions/allergies)
    if (this.state.currentStep === 'STEP_1') {
      const symptomSource = `${this.state.step1.S} ${this.state.step1.L} ${this.state.step1.C} ${text}`;
      const matches = this.rag.matchSymptomGroups(symptomSource);
      if (matches.length > 0) {
        this.state.step1.matched_groups = matches.slice(0, 2).map(m => m.group.id);
      }
      return this._runStep1Deterministic(text);
    }
    if (this.state.currentStep === 'STEP_2') {
      return this._runStep2Deterministic(text);
    }
    if (this.state.currentStep === 'STEP_3') {
      return this._runStep3Deterministic(text);
    }
    return '';
  }

  _extractStep1Fields(text) {
    const s1 = this.state.step1;
    const t = text.trim();
    const asked = this.state.lastAskedFields || [];

    // 1. Age extraction
    const ageMatch = t.match(/(?:อายุ|age)\s*[:=]?\s*(\d{1,3})\s*(?:ปี|ขวบ|เดือน)?/i) || t.match(/(\d{1,3})\s*(?:ปี|ขวบ)\b/);
    const monthAgeMatch = t.match(/(\d{1,2})\s*เดือน/);
    if (ageMatch) {
      s1.age = t.includes('เดือน') && Number(ageMatch[1]) < 12 ? `${ageMatch[1]} เดือน` : `${ageMatch[1]} ปี`;
    } else if (monthAgeMatch && asked.includes('age')) {
      s1.age = `${monthAgeMatch[1]} เดือน`;
    } else if (/^\d{1,3}$/.test(t) && asked[0] === 'age') {
      s1.age = `${t} ปี`;
    }

    // 2. Weight extraction
    const weightMatch = t.match(/(?:น้ำหนัก|หนัก|นน\.?|weight)\s*[:=]?\s*(\d{1,3}(?:\.\d+)?)\s*(?:กก\.?|กิโล|kg)?/i) || t.match(/(\d{1,3}(?:\.\d+)?)\s*(?:กก\.?|กิโลกรัม|กิโล|kg)/i);
    if (weightMatch) {
      s1.weight = `${weightMatch[1]} กก.`;
    } else if (/^\d{1,3}$/.test(t) && asked.includes('weight') && !asked.includes('age')) {
      s1.weight = `${t} กก.`;
    }

    // 3. Pregnancy / Breastfeeding extraction
    if (/ตั้งครรภ์|กำลังท้อง|ท้องอยู่|มีครรภ์|ให้นมบุตร|ให้นมลูก/i.test(t) && !/ไม่(?:ได้)?ตั้งครรภ์|ไม่ท้อง|ไม่ให้นม/i.test(t)) {
      if (/ให้นม/i.test(t) && !/ตั้งครรภ์|ท้อง/i.test(t)) {
        s1.pregnancy_breastfeeding = 'กำลังให้นมบุตร';
      } else {
        s1.pregnancy_breastfeeding = 'ตั้งครรภ์';
      }
    } else if (/ไม่(?:ได้)?ตั้งครรภ์|ไม่ท้อง|ไม่ให้นม|ผู้ชาย|เพศชาย|ไม่เกี่ยวข้อง/i.test(t)) {
      s1.pregnancy_breastfeeding = /ชาย/i.test(t) ? 'เพศชาย (ไม่เกี่ยวข้อง)' : 'ไม่ได้ตั้งครรภ์ / ไม่ได้ให้นมบุตร';
    } else if (asked.includes('pregnancy_breastfeeding') && NEGATIVE_REPLY_RE.test(t)) {
      s1.pregnancy_breastfeeding = 'ไม่ได้ตั้งครรภ์ / ไม่ได้ให้นมบุตร';
    }

    // 4. Duration / Onset (O)
    const onsetMatch = t.match(/(?:เป็นมา|มา|ตั้งแต่|เมื่อ|ประมาณ)\s*(?:\d+\s*(?:วัน|ชั่วโมง|ชม\.?|สัปดาห์|อาทิตย์|เดือน)|เมื่อวาน|วันนี้|เมื่อเช้า|เมื่อคืน|ทันที|ค่อยๆ|กะทันหัน)/i);
    if (onsetMatch && !s1.O) {
      s1.O = onsetMatch[0].trim();
    } else if (/(\d+\s*(?:วัน|ชั่วโมง|ชม\.?|สัปดาห์|อาทิตย์|เดือน)|เมื่อวาน|เมื่อเช้า|เมื่อคืน|กะทันหัน|ทันที)/i.test(t) && !s1.O) {
      s1.O = t;
    }

    // 5. Location (L)
    if (!s1.L && /(?:ข้างเดียว|สองข้าง|ขมับ|หน้าผาก|ท้ายทอย|รอบหัว|ท้องน้อย|ลิ้นปี่|ด้านขวา|ด้านซ้าย|คอ|ตา|หู|ข้อ|เข่า|หลัง|ไหล่|กล้ามเนื้อ|ผิวหนัง|ทั่วตัว|จุดเดียว)/i.test(t)) {
      s1.L = t;
    }

    // 6. Characteristics (C)
    if (!s1.C && /(?:ปวดตึ้บ|ปวดบีบ|แสบร้อน|ปวดจี๊ด|ปวดหน่วง|ปวดตุบ|ไอแห้ง|ไอมีเสมหะ|เสมหะ|ถ่ายเหลว|ถ่ายเป็นน้ำ|มูกเลือด|ระดับ\s*\d+|ปวดมาก|ปวดปานกลาง|ปวดน้อย|เล็กน้อย|รุนแรง|คัน|บวม|แดง|\b[1-9]|10\b\/10)/i.test(t)) {
      s1.C = t;
    }

    // 7. Remitting / tried meds (R)
    const rMatch = t.match(/((?:ยังไม่ได้|ไม่ได้|ได้ลอง|ลอง|ทาน|กิน)[^,.;\n]*(?:ยา|พารา|paracetamol|ibuprofen|ยาอม|พัก|นอน|ประคบ|ดีขึ้น)[^,.;\n]*)/i);
    if (!s1.R && rMatch) {
      s1.R = rMatch[1].trim();
    } else if (!s1.R && /(?:กินยา|ทานยา|ลองใช้|พารา|paracetamol|ibuprofen|ยาลด|ยาอม|พัก|นอน|ประคบ|ดีขึ้น|ไม่ดีขึ้น|ยังไม่(?:ได้)?กิน|ยังไม่(?:ได้)?ทาน|ยังไม่(?:ได้)?ลอง)/i.test(t)) {
      s1.R = t;
    }

    // 8. History (H)
    const hMatch = t.match(/((?:เคยเป็น|ไม่เคยเป็น|เพิ่งเคยเป็นครั้งแรก|เพิ่งเป็นครั้งแรก|เป็นประจำ|เป็นบ่อย|เป็นมาก่อน)[^,.;\n]*)/i);
    if (!s1.H && hMatch) {
      s1.H = hMatch[1].trim();
    }

    // 9. Aggravating (A)
    const aMatch = t.match(/((?:แสง|เสียง|ขยับ|เดิน|กินอาหาร|เผ็ด|มัน|นอน|เครียด|อดนอน|อากาศ|ฝุ่น)[^,.;\n]*(?:แย่ลง|กระตุ้น|กำเริบ|ปวดขึ้น)?[^,.;\n]*)/i);
    if (!s1.A && aMatch) {
      s1.A = aMatch[1].trim();
    } else if (!s1.A && /(?:แสง|เสียง|ขยับ|เดิน|กินอาหาร|เผ็ด|มัน|นอน|เครียด|อดนอน|อากาศ|ฝุ่น|แย่ลง|กระตุ้น)/i.test(t)) {
      s1.A = t;
    }

    // 10. Context-aware assignment for whatever fields were specifically asked last turn
    if (!s1.S) {
      s1.S = t;
    } else if (asked.length > 0) {
      const clauses = t.split(/\s*(?:,|และ|แต่|\n)\s*/).map(c => c.trim()).filter(Boolean);
      for (let i = 0; i < asked.length; i++) {
        const field = asked[i];
        if (!s1[field]) {
          if (['age', 'weight', 'pregnancy_breastfeeding'].includes(field)) {
            if (field === 'pregnancy_breastfeeding' && /ไม่/i.test(t)) {
              s1.pregnancy_breastfeeding = 'ไม่ได้ตั้งครรภ์ / ไม่ได้ให้นมบุตร';
            }
          } else if (asked.includes('H') && field === 'H' && /ไม่มี|ไม่เคย/i.test(t)) {
            s1.H = 'ไม่เคยเป็นมาก่อน';
          } else if (asked.includes('A') && field === 'A' && /ไม่มีตัวกระตุ้น|ไม่มีปัจจัย|ไม่มี/i.test(t)) {
            s1.A = 'ไม่มีปัจจัยกระตุ้นชัดเจน';
          } else if (asked.includes('R') && field === 'R' && /ยังไม่ได้|ไม่ได้ทาน|ไม่ได้กิน|ไม่มี/i.test(t)) {
            s1.R = 'ยังไม่ได้ลองใช้ยาหรือวิธีบรรเทา';
          } else {
            const candidate = clauses[i] || (NEGATIVE_REPLY_RE.test(t) ? 'ไม่มี / ไม่พบ' : t);
            s1[field] = candidate;
          }
        }
      }
    }
  }

  _getMissingStep1Fields() {
    const s1 = this.state.step1;
    const order = ['S', 'C', 'O', 'L', 'H', 'A', 'R', 'age', 'weight', 'pregnancy_breastfeeding'];
    return order.filter(k => !s1[k]);
  }

  _runStep1Deterministic(text) {
    this._extractStep1Fields(text);
    const chunks = this.rag.retrieveForStep('STEP_1', text, this.state.step1.matched_groups);
    this._addRagLog('STEP_1', text, chunks);

    const missing = this._getMissingStep1Fields();
    if (missing.length > 0) {
      // Ask 1-2 short polite questions based on missing SCHOLAR-MAC & baseline fields
      const batch = missing.slice(0, 2);
      this.state.lastAskedFields = batch;
      const questionMap = {
        S: 'วันนี้มีอาการผิดปกติหลักอะไรบ้างครับ และมีอาการอื่นร่วมด้วยไหมครับ',
        C: 'อาการที่เป็นมีลักษณะอย่างไรครับ (เช่น ปวดตึ้บๆ แสบร้อน ไอแห้ง/มีเสมหะ) และความรุนแรงประมาณกี่คะแนนจาก 10 ครับ',
        O: 'อาการเริ่มเป็นตั้งแต่เมื่อไหร่ครับ เกิดขึ้นทันทีหรือค่อยๆ เป็นมากขึ้นครับ',
        L: 'อาการเป็นบริเวณไหนชัดเจนที่สุดครับ และมีปวดร้าวหรือกระจายไปบริเวณอื่นไหมครับ',
        H: 'เคยมีอาการแบบนี้มาก่อนไหมครับ หรือเพิ่งเคยเป็นครั้งนี้เป็นครั้งแรกครับ',
        A: 'มีปัจจัยอะไรที่ทำให้อาการแย่ลงไหมครับ (เช่น การขยับตัว แสงจ้า อาหารบางอย่าง)',
        R: 'ได้ลองดูแลตัวเองหรือทานยาอะไรไปบ้างหรือยังครับ แล้วอาการดีขึ้นบ้างไหมครับ',
        age: 'ขอทราบอายุของผู้ป่วยครับ (กี่ปี / กี่เดือน)',
        weight: 'ขอทราบน้ำหนักตัวโดยประมาณครับ (กิโลกรัม)',
        pregnancy_breastfeeding: 'สำหรับผู้ป่วยหญิง ตอนนี้กำลังตั้งครรภ์หรือให้นมบุตรอยู่หรือไม่ครับ (หากไม่ใช่หรือเป็นเพศชายแจ้งว่าไม่เกี่ยวข้องได้เลยครับ)'
      };

      const questionsText = batch.map((f, idx) => `${idx + 1}. ${questionMap[f]}`).join('\n');
      return `รับทราบครับ เพื่อให้ช่วยประเมินได้อย่างปลอดภัย ขอสอบถามข้อมูลเพิ่มเติมสั้นๆ นะครับ:\n\n${questionsText}`;
    }

    // Step 1 Complete! Transition strictly to Step 2 (Decision Gate)
    this.state.currentStep = 'STEP_2';
    return this._runStep2Deterministic('');
  }

  // =========================================================================
  // STEP 2: RED FLAG SCREENING & ROUTING (DECISION GATE)
  // =========================================================================
  _evaluateRedFlags() {
    const s1 = this.state.step1;
    const allText = `${this.state.allUserText} ${s1.S} ${s1.C} ${s1.H} ${s1.O} ${s1.L} ${s1.A} ${s1.R}`.toLowerCase();
    const matchedGroups = (s1.matched_groups || []).map(id => this.rag.getGroupById(id)).filter(Boolean);
    const groupsToCheck = matchedGroups.length > 0 ? matchedGroups : this.rag.getAllGroups();

    const detected = [];
    const screenedCriteria = [];

    const ageYearsMatch = (s1.age || '').match(/(\d+)\s*ปี/);
    const ageMonthsMatch = (s1.age || '').match(/(\d+)\s*เดือน/);
    const ageYears = ageYearsMatch ? Number(ageYearsMatch[1]) : null;
    const ageMonths = ageMonthsMatch ? Number(ageMonthsMatch[1]) : null;
    const isPregnant = s1.pregnancy_breastfeeding === 'ตั้งครรภ์';

    for (const g of groupsToCheck) {
      for (const rf of g.red_flags || []) {
        screenedCriteria.push(`[${g.name_th}] ${rf.label}`);
        let hit = false;

        if (rf.age_over_50_first_time && ageYears !== null && ageYears > 50 && /ครั้งแรก|ไม่เคย/.test(`${s1.H} ${allText}`)) {
          hit = true;
        }
        if (rf.infant_under_3m && ((ageMonths !== null && ageMonths < 3) || (ageYears !== null && ageYears === 0))) {
          hit = true;
        }
        if (rf.pregnant_uti && isPregnant && g.id === 'group_11_dysuria') {
          hit = true;
        }
        if (rf.pregnant_discharge && isPregnant && g.id === 'group_12_vaginal_discharge') {
          hit = true;
        }
        if (rf.male_uti && g.id === 'group_11_dysuria' && /เพศชาย|ผู้ชาย/.test(s1.pregnancy_breastfeeding)) {
          hit = true;
        }

        if (!hit && rf.keywords) {
          for (const kw of rf.keywords) {
            if (allText.includes(kw.toLowerCase())) {
              // Avoid false positive for "ไม่มี..." negation right before keyword
              const negRegex = new RegExp(`ไม่มี[^,.\n]{0,12}${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i');
              if (!negRegex.test(allText)) {
                hit = true;
                break;
              }
            }
          }
        }

        if (hit) {
          detected.push({
            group: g.name_th,
            criterion: rf.label,
            source: g.source_page
          });
        }
      }
    }

    return { detected, screenedCriteria, matchedGroups };
  }

  _runStep2Deterministic(text) {
    const s2 = this.state.step2;
    const { detected, screenedCriteria, matchedGroups } = this._evaluateRedFlags();
    const chunks = this.rag.retrieveForStep('STEP_2', this.state.allUserText, this.state.step1.matched_groups);
    this._addRagLog('STEP_2', `Red Flag Screening (${matchedGroups.map(g => g.name_th).join(', ') || 'General'})`, chunks);

    s2.screened_criteria = screenedCriteria;

    if (detected.length > 0) {
      return this._triggerRouteA(detected, matchedGroups);
    }

    // Ask 1 explicit Red Flag verification question before routing to Route B if not yet asked
    if (!s2.red_flag_clarification_asked && matchedGroups.length > 0) {
      s2.red_flag_clarification_asked = true;
      const topGroup = matchedGroups[0];
      const rfList = topGroup.red_flags.map((rf, i) => `• ${rf.label}`).join('\n');
      return `ขอบคุณสำหรับข้อมูลครับ ตอนนี้ระบบกำลังเข้าสู่ **Step 2: คัดกรองสัญญาณอันตราย (Red Flag Screening)** สำหรับกลุ่มอาการ **${topGroup.name_th}**\n\nเพื่อความปลอดภัยสูงสุด ขอสอบถามยืนยันว่า **มีอาการเหล่านี้ร่วมด้วยแม้แต่ข้อเดียวหรือไม่ครับ?**\n${rfList}\n\n(หากไม่มีอาการใดๆ ข้างต้นเลย สามารถตอบว่า **"ไม่มีอาการเหล่านี้"** ได้เลยครับ)`;
    }

    // Check if user answered clarification with a red flag or negative
    if (text && !/ไม่มี|ไม่พบ|ไม่เป็น|ปกติ/i.test(text)) {
      const recheck = this._evaluateRedFlags();
      if (recheck.detected.length > 0) {
        return this._triggerRouteA(recheck.detected, matchedGroups);
      }
    }

    // Route B: NO_RED_FLAG -> Proceed to Step 3
    s2.status = 'NO_RED_FLAG';
    s2.clinical_reasoning = `ไม่พบอาการสัญญาณอันตราย (Red Flag) จากการประเมินกลุ่มอาการ ${matchedGroups.map(g => g.name_th).join(', ') || 'ทั่วไป'} ตามเกณฑ์ใน SKILL/02_red_flags_16_groups.md`;
    this.state.route = 'ROUTE_B_SAFE_TO_PROCEED';
    this.state.currentStep = 'STEP_3';
    this.state.step3.lastAskedStep3Fields = ['A_allergies', 'C_conditions'];

    return `✅ **ผลการคัดกรอง Step 2: ไม่พบสัญญาณอันตราย (NO_RED_FLAG — Route B)**\n${s2.clinical_reasoning}\n\nเข้าสู่ **Step 3: ตรวจสอบความปลอดภัยและข้อห้ามใช้ยา** เพื่อเลือกยาที่ปลอดภัยสำหรับคุณโดยเฉพาะ ขอสอบถามเพิ่มเติม 2 ข้อครับ:\n\n1. เคยมีประวัติ **แพ้ยาหรือแพ้อาหาร** อะไรบ้างไหมครับ (ถ้าเคย รบกวนระบุชื่อยาและอาการที่แพ้)\n2. มี **โรคประจำตัว** อะไรบ้างไหมครับ (เช่น โรคตับ โรคไต แผลในกระเพาะอาหาร โรคหัวใจ ต้อหิน ต่อมลูกหมากโต ฯลฯ)`;
  }

  _triggerRouteA(detected, matchedGroups) {
    const s1 = this.state.step1;
    const s2 = this.state.step2;
    s2.status = 'RED_FLAG_DETECTED';
    s2.detected_red_flags = detected;
    s2.clinical_reasoning = `ตรวจพบสัญญาณอันตราย (Red Flag) จำนวน ${detected.length} ข้อ ในกลุ่มอาการ ${matchedGroups.map(g => g.name_th).join(', ') || 'ที่ประเมิน'}`;
    this.state.route = 'ROUTE_A_URGENT_REFERRAL';
    this.state.currentStep = 'END_A_REFERRAL';

    const referralNote = {
      caseId: this.state.caseId,
      timestamp: new Date().toLocaleString('th-TH'),
      decision: 'RED_FLAG_DETECTED — Route A (Urgent Referral)',
      patientProfile: {
        age: s1.age,
        weight: s1.weight,
        pregnancy_breastfeeding: s1.pregnancy_breastfeeding,
        chiefComplaint: s1.S,
        characteristics: s1.C,
        onset: s1.O,
        location: s1.L
      },
      detectedRedFlags: detected,
      actionTaken: 'ยุติการแนะนำยาทุกชนิด และแนะนำส่งต่อแพทย์/โรงพยาบาลทันที',
      sources: detected.map(d => d.source)
    };
    s2.referral_note = referralNote;

    const rfBullets = detected.map((d, i) => `${i + 1}. **${d.criterion}** *(อ้างอิง: ${d.source})*`).join('\n');
    return `🚨 **ผลการคัดกรอง Step 2: พบสัญญาณอันตราย (RED_FLAG_DETECTED — Route A: Urgent Referral)**\n\nขอแจ้งให้ทราบอย่างห่วงใยนะครับ จากอาการที่คุณแจ้งมา พบสัญญาณสำคัญที่ควรได้รับการตรวจประเมินโดยแพทย์โดยเร็วที่สุด เพื่อความปลอดภัยของตัวคุณเอง **ระบบจึงขอยุติการแนะนำยาในร้านยา**\n\n**สัญญาณอันตรายที่ตรวจพบ:**\n${rfBullets}\n\n---\n### 📄 ใบสรุปส่งต่อแพทย์ (Urgent Referral Summary)\n- **รหัสเคส:** ${referralNote.caseId}\n- **ข้อมูลผู้ป่วย:** อายุ ${s1.age || '-'} | น้ำหนัก ${s1.weight || '-'} | สถานะตั้งครรภ์/ให้นมบุตร: ${s1.pregnancy_breastfeeding || '-'}\n- **อาการสำคัญ:** ${s1.S} (${s1.C || '-'}, ระยะเวลา ${s1.O || '-'})\n- **เหตุผลการส่งต่อ:** ${s2.clinical_reasoning}\n- **คำแนะนำ:** กรุณาไปพบแพทย์ที่โรงพยาบาลหรือคลินิกใกล้บ้านทันที และนำข้อมูลสรุปนี้แจ้งแพทย์หรือพยาบาลคัดกรองได้เลยครับ`;
  }

  // =========================================================================
  // STEP 3: SAFETY, ALLERGY & CONTRAINDICATION CHECK
  // =========================================================================
  _runStep3Deterministic(text) {
    const s3 = this.state.step3;
    const asked = s3.lastAskedStep3Fields || [];

    if (asked.includes('A_allergies') && asked.includes('C_conditions') && !s3.M_medications) {
      // Split combined allergy & condition reply cleanly into separate fields
      const noAllergyMatch = text.match(/(ไม่มี(?:ประวัติ)?แพ้(?:ยา|อาหาร)?|ไม่แพ้(?:ยา|อาหาร)?)/i);
      const allergyDetailMatch = text.match(/(?:แพ้(?:ยา|อาหาร)?)\s*([^,.\n]+?)(?:\s+(?:แต่|และ|ส่วน|โรคประจำตัว)|$)/i);
      const conditionMatch = text.match(/(?:โรคประจำตัว(?:เป็น|คือ)?|เป็นโรค|มีโรค)\s*([^,.\n]+)/i);
      const noConditionMatch = text.match(/(ไม่มีโรคประจำตัว|ไม่เป็นโรค)/i);

      if (NEGATIVE_REPLY_RE.test(text) || /ไม่แพ้.*ไม่มีโรค|ไม่มีทั้ง/i.test(text)) {
        s3.A_allergies = 'ไม่มีประวัติแพ้ยา/แพ้อาหาร';
        s3.C_conditions = 'ไม่มีโรคประจำตัว';
      } else {
        s3.A_allergies = noAllergyMatch
          ? 'ไม่มีประวัติแพ้ยา/แพ้อาหาร'
          : (allergyDetailMatch ? `แพ้${allergyDetailMatch[1].trim()}` : text);
        s3.C_conditions = noConditionMatch
          ? 'ไม่มีโรคประจำตัว'
          : (conditionMatch ? conditionMatch[1].trim() : text);
      }
      s3.lastAskedStep3Fields = ['M_medications'];
      return `รับทราบครับ ขอสอบถามข้อสุดท้ายใน **Step 3** นะครับ:\n\n1. ตอนนี้มียาประจำตัว ยาที่ซื้อทานเอง วิตามิน อาหารเสริม หรือสมุนไพรที่ทานอยู่เป็นประจำไหมครับ (เพื่อตรวจสอบปฏิกิริยาระหว่างยาและป้องกันการจ่ายยาซ้ำซ้อน)`;
    }

    if (asked.includes('M_medications')) {
      s3.M_medications = NEGATIVE_REPLY_RE.test(text) ? 'ไม่มียาประจำตัวหรือสมุนไพรที่ใช้อยู่' : text;
    }

    // Retrieve SKILL/03_safety_contraindications.md & analyze safety constraints
    const chunks = this.rag.retrieveForStep('STEP_3', `${s3.A_allergies} ${s3.C_conditions} ${s3.M_medications}`, this.state.step1.matched_groups);
    this._addRagLog('STEP_3', 'Safety & Contraindications Evaluation', chunks);

    this._analyzeContraindications();

    // Proceed immediately to Step 4!
    this.state.currentStep = 'STEP_4';
    return this._runStep4Deterministic();
  }

  _analyzeContraindications() {
    const s1 = this.state.step1;
    const s3 = this.state.step3;
    const combined = `${s3.A_allergies} ${s3.C_conditions} ${s3.M_medications} ${s1.S} ${s1.C} ${s1.pregnancy_breastfeeding} ${s1.age}`.toLowerCase();

    const tags = new Set();
    const constraints = [];

    const addConstraint = (tag, drugOrGroup, reason) => {
      tags.add(tag);
      constraints.push({ tag, drugOrGroup, reason });
    };

    // Allergies
    if (/แพ้.*(?:พารา|paracetamol)/i.test(combined)) {
      addConstraint('paracetamol_allergy', 'Paracetamol', 'มีประวัติแพ้ยา Paracetamol');
    }
    if (/แพ้.*(?:nsaid|ไอบู|ibuprofen|แอสไพริน|aspirin|พอนสแตน|ponstan|mefenamic|ยาแก้ปวดอักเสบ)/i.test(combined)) {
      addConstraint('nsaid_allergy', 'กลุ่ม NSAIDs และ Aspirin (เช่น Ibuprofen, Mefenamic acid)', 'มีประวัติแพ้ยา Aspirin หรือกลุ่ม NSAIDs');
      addConstraint('aspirin_allergy', 'Aspirin', 'มีประวัติแพ้ยากลุ่ม NSAIDs/Aspirin');
    }
    if (/แพ้.*(?:เพนิซิลลิน|penicillin|อะม็อก|amoxy|amoxicillin|ยาฆ่าเชื้อ)/i.test(combined)) {
      addConstraint('penicillin_allergy', 'ยาปฏิชีวนะกลุ่ม Penicillin (และระวังกลุ่ม Beta-lactam)', 'มีประวัติแพ้ยากลุ่ม Penicillin');
    }
    if (/แพ้.*(?:ไอโอดีน|iodine|เบตาดีน|betadine|povidone)/i.test(combined)) {
      addConstraint('iodine_allergy', 'Povidone-iodine', 'มีประวัติแพ้ไอโอดีน');
    }

    // Conditions & Special Populations
    if (/โรคตับ|ตับอักเสบ|ตับแข็ง|liver/i.test(combined)) {
      addConstraint('liver_disease', 'Paracetamol (ระวังขนาดสูง/หลีกเลี่ยง)', 'ผู้ป่วยโรคตับ ต้องระวังความเป็นพิษต่อตับของ Paracetamol');
    }
    if (/โรคไต|ไตเสื่อม|ไตวาย|kidney|renal/i.test(combined)) {
      addConstraint('kidney_disease', 'กลุ่ม NSAIDs (Ibuprofen, Mefenamic acid) / Milk of Magnesia', 'ห้าม/หลีกเลี่ยง NSAIDs ในผู้ป่วยโรคไตเสื่อม');
      addConstraint('kidney_disease_caution', 'Cetirizine (ปรับขนาดในโรคไต)', 'ระวังการใช้ในผู้ป่วยโรคไต');
    }
    if (/กระเพาะ|แผลในกระเพาะ|กรดไหลย้อนรุนแรง|เลือดออกในทางเดินอาหาร|gastritis|ulcer/i.test(combined)) {
      addConstraint('peptic_ulcer', 'กลุ่ม NSAIDs (Ibuprofen, Mefenamic acid), Bromhexine, Betahistine', 'ห้ามใช้ NSAIDs ในผู้ป่วยแผลในกระเพาะอาหาร/เลือดออกในทางเดินอาหาร');
    }
    if (/โรคหัวใจ|หัวใจล้มเหลว|heart/i.test(combined)) {
      addConstraint('heart_disease', 'กลุ่ม NSAIDs (Ibuprofen, Mefenamic acid)', 'ห้ามใช้ NSAIDs ในผู้ป่วยโรคหัวใจล้มเหลว');
    }
    if (/ต้อหิน|glaucoma/i.test(combined)) {
      addConstraint('glaucoma', 'Hyoscine, ยาต้านฮีสตามีนรุ่นที่ 1 (Dimenhydrinate, Cinnarizine, Chlorpheniramine), Orphenadrine', 'ห้าม/ระวังในผู้ป่วยต้อหินชนิดมุมปิด');
    }
    if (/ต่อมลูกหมากโต|bph/i.test(combined)) {
      addConstraint('bph', 'Hyoscine, ยาต้านฮีสตามีนที่ง่วงซึม, Orphenadrine', 'ห้าม/ระวังในผู้ป่วยต่อมลูกหมากโต');
    }
    if (/ลำไส้อุดตัน|ileus/i.test(combined)) {
      addConstraint('ileus', 'Hyoscine, Psyllium', 'ห้ามใช้ในภาวะลำไส้อุดตัน');
    }
    if (s1.pregnancy_breastfeeding === 'ตั้งครรภ์') {
      addConstraint('pregnant', 'กลุ่ม NSAIDs, Norfloxacin, Fluconazole, Senna, ยาแก้ปวดไมเกรน', 'ห้ามใช้ในหญิงตั้งครรภ์ตามแนวทาง SKILL');
    }
    if (s1.pregnancy_breastfeeding === 'กำลังให้นมบุตร') {
      addConstraint('breastfeeding', 'Norfloxacin', 'ห้ามใช้ Norfloxacin ในหญิงให้นมบุตร');
    }

    const ageMatch = (s1.age || '').match(/(\d+)\s*ปี/);
    const ageNum = ageMatch ? Number(ageMatch[1]) : null;
    if (ageNum !== null && ageNum < 18) {
      addConstraint('age_under_18', 'Norfloxacin', 'ห้ามใช้ Norfloxacin ในเด็กอายุต่ำกว่า 18 ปี');
    }
    if ((ageNum !== null && ageNum < 6) || /เดือน/.test(s1.age || '')) {
      addConstraint('small_child', 'Loperamide', 'ห้ามใช้ Loperamide ในเด็กเล็ก');
    }
    if (ageNum !== null && ageNum >= 60) {
      addConstraint('elderly_caution', 'NSAIDs, ยาต้านฮีสตามีนที่ทำให้ง่วงซึม', 'ระวังการใช้ในผู้สูงอายุ (เสี่ยงเลือดออก/หกล้ม/ง่วงซึม)');
    }

    // Current Medications / Drug Interactions
    if (/ละลายลิ่มเลือด|ต้านเกล็ดเลือด|warfarin|aspirin|clopidogrel|apixaban|rivaroxaban/i.test(combined)) {
      addConstraint('anticoagulant', 'กลุ่ม NSAIDs (Ibuprofen, Mefenamic acid)', 'เสี่ยงเลือดออกเพิ่มขึ้นเมื่อใช้ร่วมกับยาละลายลิ่มเลือด');
    }
    if (/clopidogrel/i.test(combined)) {
      addConstraint('clopidogrel_interaction', 'Omeprazole', 'ระวังปฏิกิริยาระหว่างยา Omeprazole กับ Clopidogrel');
    }
    if (/ต้านซึมเศร้า|ซึมเศร้า|ssri|maoi|sertraline|fluoxetine|escitalopram|amitriptyline/i.test(combined)) {
      addConstraint('maoi_ssri', 'Dextromethorphan', 'ระวังปฏิกิริยาระหว่างยาในผู้ใช้ยาต้านซึมเศร้ากลุ่ม MAOIs/SSRIs');
    }

    // Symptom-specific safety exclusions from SKILL
    if (/เสมหะ/.test(combined) && !/ไม่มีเสมหะ/.test(combined)) {
      addConstraint('productive_cough', 'Dextromethorphan (ยาแก้ไอชนิดกดอาการไอ)', 'ห้ามใช้ยาแก้ไอชนิดกดอาการไอในผู้ป่วยที่มีเสมหะมาก');
    }
    if (/ไข้เลือดออก/.test(combined)) {
      addConstraint('dengue_suspect', 'Ibuprofen และ Aspirin', 'ห้ามใช้ Ibuprofen หรือ Aspirin หากสงสัยโรคไข้เลือดออก');
    }
    if (/มีไข้|ตัวร้อน/.test(combined) && !/ไม่มีไข้/.test(combined)) {
      addConstraint('has_fever', 'Loperamide', 'ห้ามใช้ Loperamide ในผู้ที่มีไข้');
    }
    if (/แก้วหูทะลุ|น้ำไหลจากหู|หนองไหล/.test(combined)) {
      addConstraint('tympanic_perforation', 'ยาหยอดหูทุกชนิด', 'ห้ามหยอดยาใดๆ เข้าหูหากสงสัยเยื่อแก้วหูทะลุหรือมีน้ำ/หนองไหล');
    }
    if ((s1.matched_groups || []).includes('group_01_headache') && !/วินิจฉัย.*ไมเกรน|เป็นไมเกรนอยู่แล้ว|เคยเป็นไมเกรน/.test(`${s1.H} ${s1.S} ${s3.C_conditions}`)) {
      addConstraint('undiagnosed_migraine', 'ยาแก้ปวดไมเกรน', 'ใช้เฉพาะรายที่เคยได้รับการวินิจฉัยว่าเป็นไมเกรนแล้วตามแนวทาง SKILL');
    }

    s3.contraindication_tags = [...tags];
    s3.safety_constraints = constraints;
  }

  // =========================================================================
  // STEP 4: MEDICATION SELECTION & PHARMACIST HANDOFF (HUMAN-IN-THE-LOOP)
  // =========================================================================
  _runStep4Deterministic() {
    const s1 = this.state.step1;
    const s2 = this.state.step2;
    const s3 = this.state.step3;
    const matchedGroups = (s1.matched_groups || []).map(id => this.rag.getGroupById(id)).filter(Boolean);

    const chunks = this.rag.retrieveForStep('STEP_4', s1.S, s1.matched_groups);
    this._addRagLog('STEP_4', `Guideline Retrieval (${matchedGroups.map(g => g.name_th).join(', ') || 'General'})`, chunks);

    const tags = new Set(s3.contraindication_tags || []);
    const recommended = [];
    const excluded = [];
    const nonPharm = new Set();

    for (const g of matchedGroups) {
      for (const tip of g.non_pharm_care || []) {
        nonPharm.add(tip);
      }
      for (const med of g.medications || []) {
        const blockingTags = (med.contraindication_tags || []).filter(t => tags.has(t));
        if (blockingTags.length > 0) {
          const reasons = blockingTags.map(t => {
            const found = (s3.safety_constraints || []).find(c => c.tag === t);
            return found ? found.reason : t;
          });
          excluded.push({
            name: med.name,
            group: g.name_th,
            reasons,
            source: g.source_page
          });
        } else {
          recommended.push({
            name: med.name,
            line: med.line,
            dosage: med.dosage,
            caution: med.caution,
            group: g.name_th,
            source: g.source_page
          });
        }
      }
    }

    const summary = {
      caseId: this.state.caseId,
      generatedAt: new Date().toLocaleString('th-TH'),
      humanInTheLoopStatus: 'รอเภสัชกรตรวจสอบและตัดสินใจจ่ายยาขั้นสุดท้าย (Human-in-the-Loop)',
      section1_patientAndSymptoms: {
        age: s1.age,
        weight: s1.weight,
        pregnancy_breastfeeding: s1.pregnancy_breastfeeding,
        matchedGroups: matchedGroups.map(g => `${g.number}. ${g.name_th} (${g.name_en})`),
        S: s1.S,
        C: s1.C,
        H: s1.H,
        O: s1.O,
        L: s1.L,
        A: s1.A,
        R: s1.R
      },
      section2_redFlagVerification: {
        status: s2.status,
        reasoning: s2.clinical_reasoning
      },
      section3_safetyAndContraindications: {
        allergies: s3.A_allergies,
        conditions: s3.C_conditions,
        currentMedications: s3.M_medications,
        constraints: s3.safety_constraints,
        excludedMeds: excluded
      },
      section4_recommendedMedications: recommended,
      section5_counselingAndNonPharm: {
        nonPharmCare: [...nonPharm],
        counselingPoints: [
          'ห้ามผู้ป่วยรับประทานยาเกินขนาดที่ระบุ หรือซ้ำซ้อนกับยาที่ใช้อยู่เดิม',
          'หากอาการไม่ดีขึ้นภายใน 2–3 วัน หรือมีอาการสัญญาณอันตรายเกิดขึ้นใหม่ ให้รีบไปพบแพทย์ทันที',
          'เอกสารนี้เป็นข้อมูลช่วยคัดกรองเบื้องต้น — ต้องผ่านการตรวจสอบและสั่งจ่ายโดยเภสัชกรเท่านั้น'
        ]
      }
    };

    this.state.step4 = {
      recommended_meds: recommended,
      excluded_meds: excluded,
      non_pharm_care: [...nonPharm],
      pharmacist_summary: summary
    };
    this.state.currentStep = 'END_B_HANDOFF';

    const medLines = recommended.length > 0
      ? recommended.map((m, i) => `${i + 1}. **${m.name}** *(${m.line})*\n   - ขนาด/วิธีใช้: ${m.dosage}\n   - ข้อควรระวัง: ${m.caution} *(อ้างอิง: ${m.source})*`).join('\n')
      : 'ไม่พบรายการยาที่ปลอดภัยอัตโนมัติจากข้อจำกัดที่มี — แนะนำให้เภสัชกรประเมินทางเลือกโดยตรง';

    const excludedLines = excluded.length > 0
      ? excluded.map(e => `- ❌ **${e.name}** — หลีกเลี่ยงเนื่องจาก: ${e.reasons.join(', ')}`).join('\n')
      : '- ไม่มีรายการยาที่ถูกตัดออกเพิ่มเติม';

    const careLines = [...nonPharm].map(c => `- ${c}`).join('\n') || '- พักผ่อนให้เพียงพอและติดตามอาการอย่างใกล้ชิด';

    return `✅ **ดำเนินการครบ 4 ขั้นตอนเรียบร้อยแล้ว (End B: Pharmacist Triage Summary)**

---
### 📋 ใบสรุปข้อมูลผู้ป่วยสำหรับเภสัชกร (Pharmacist Triage Summary)
> 🔒 **สถานะ Human-in-the-Loop:** รอเภสัชกรตรวจสอบและตัดสินใจจ่ายยาขั้นสุดท้าย (ระบบไม่อนุญาตให้สั่งจ่ายยาให้ผู้ป่วยโดยตรง)

**1. ข้อมูลผู้ป่วยและอาการสำคัญ (SCHOLAR)**
- **รหัสเคส:** ${summary.caseId} | **อายุ:** ${s1.age} | **น้ำหนัก:** ${s1.weight} | **ตั้งครรภ์/ให้นมบุตร:** ${s1.pregnancy_breastfeeding}
- **กลุ่มอาการ:** ${summary.section1_patientAndSymptoms.matchedGroups.join(', ') || 'อาการทั่วไป'}
- **อาการสำคัญ (S):** ${s1.S} | **ลักษณะ (C):** ${s1.C}
- **ประวัติเดิม (H):** ${s1.H} | **ระยะเวลา (O):** ${s1.O} | **ตำแหน่ง (L):** ${s1.L}
- **ปัจจัยกระตุ้น (A):** ${s1.A} | **ปัจจัยบรรเทา/ยาที่ลองใช้ (R):** ${s1.R}

**2. ผลยืนยันการคัดกรอง Red Flag**
- **สถานะ:** \`NO_RED_FLAG\` — ${s2.clinical_reasoning}

**3. ประวัติแพ้ยา โรคประจำตัว และข้อห้ามใช้ (MAC)**
- **แพ้ยา/อาหาร:** ${s3.A_allergies}
- **โรคประจำตัว:** ${s3.C_conditions}
- **ยา/อาหารเสริม/สมุนไพรที่ใช้ประจำ:** ${s3.M_medications}
- **ยาที่ถูกคัดกรองออก / ต้องหลีกเลี่ยง:**
${excludedLines}

**4. ตัวเลือกยาที่ปลอดภัยตามแนวทาง SKILL**
${medLines}

**5. ข้อควรระวังในการให้คำปรึกษาและการดูแลตนเองที่ไม่ใช้ยา**
${careLines}
- หากอาการแย่ลงหรือไม่ดีขึ้นภายใน 2–3 วัน หรือพบอาการธงแดงใหม่ ควรไปพบแพทย์ทันที

---
👉 **สำหรับเภสัชกร:** กรุณาตรวจสอบข้อมูลและกด **"ยืนยันการตรวจสอบโดยเภสัชกร"** ที่แผงควบคุมด้านขวาเพื่ออนุมัติหรือพิมพ์ใบสรุปครับ`;
  }

  // =========================================================================
  // REAL LLM ORCHESTRATOR (Gemini API / OpenAI-compatible API)
  // Enforces Temperature [0.1 - 0.2] & Strict SKILL RAG Grounding
  // =========================================================================
  async _processWithLLM(userText, settings) {
    const temp = clampTemperature(settings.temperature);
    const matches = this.rag.matchSymptomGroups(this.state.allUserText);
    if (matches.length > 0 && this.state.step1.matched_groups.length === 0) {
      this.state.step1.matched_groups = matches.slice(0, 2).map(m => m.group.id);
    }

    const step = this.state.currentStep;
    const chunks = this.rag.retrieveForStep(step, this.state.allUserText, this.state.step1.matched_groups);
    this._addRagLog(step, `LLM RAG (${settings.mode}, temp=${temp})`, chunks);

    const ragContext = chunks.map(c => `[SOURCE: ${c.source} | ${c.title}]\n${c.excerpt}`).join('\n\n---\n\n');

    const systemPrompt = `คุณคือ "PharmTriage AI" ผู้ช่วยเภสัชกรร้านยาชุมชนในประเทศไทย
กฎเหล็กด้านความปลอดภัย (Safety Guardrails):
1. ตอบเป็นภาษาไทยที่สุภาพ เข้าใจง่าย อบอุ่น และเป็นมืออาชีพ
2. ห้ามแต่งชื่อยา ขนาดยา ข้อห้ามใช้ หรือเกณฑ์อาการธงแดงเองเด็ดขาด ให้ใช้ข้อมูลจาก [RAG KNOWLEDGE FROM SKILL] ด้านล่างเท่านั้น
3. บังคับทำตามขั้นตอนปัจจุบันอย่างเคร่งครัด ห้ามข้ามขั้นตอน และห้ามสั่งจ่ายยาให้ผู้ป่วยโดยตรง (ผลลัพธ์สุดท้ายใน Step 4 ต้องเป็น "ใบสรุปข้อมูลผู้ป่วยสำหรับเภสัชกร" รอเภสัชกรตรวจสอบเท่านั้น)
4. คุณต้องตอบกลับเป็น JSON Object ตามโครงสร้างที่กำหนดเท่านั้น ห้ามใส่ข้อความนอก JSON

[RAG KNOWLEDGE FROM SKILL]
${ragContext}`;

    const userPrompt = `สถานะปัจจุบันของ Workflow: ${step}
ข้อมูล state ปัจจุบัน:
${JSON.stringify({
      step1: this.state.step1,
      step2: this.state.step2,
      step3: this.state.step3
    }, null, 2)}

บทสนทนาล่าสุดจากผู้ป่วย: "${userText}"

คำสั่งเฉพาะขั้นตอน (${step}):
- ถ้าอยู่ใน STEP_1: สกัดข้อมูล SCHOLAR (S,C,H,O,L,A,R) และข้อมูลพื้นฐาน (age, weight, pregnancy_breastfeeding) จากคำตอบผู้ป่วยมาอัปเดตใน updated_step1 ถ้ายังขาดข้อมูลใด ให้ตั้ง step1_complete=false และถามเฉพาะ 1-2 คำถามสั้นๆ ใน reply_message ถ้าข้อมูลครบแล้วให้ตั้ง step1_complete=true
- ถ้าอยู่ใน STEP_2: เทียบอาการกับเกณฑ์ Red Flag ของ 16 กลุ่มอาการใน RAG ถ้าพบ Red Flag >= 1 ข้อ ให้ตั้ง red_flag_status="RED_FLAG_DETECTED" พร้อมระบุ detected_red_flags และออกข้อความแจ้งเตือนอย่างนุ่มนวล + ใบสรุปส่งต่อแพทย์ (ยุติการแนะนำยาทันที) ถ้ายังไม่เคยยืนยัน Red Flag ให้ถามยืนยันอาการธงแดง 1 ข้อ ถ้าไม่พบ Red Flag ให้ตั้ง red_flag_status="NO_RED_FLAG" และเริ่มถาม Step 3 (ประวัติแพ้ยา โรคประจำตัว ยาประจำ) 1-2 คำถาม
- ถ้าอยู่ใน STEP_3: ซักถามและวิเคราะห์ประวัติแพ้ยา (A_allergies), โรคประจำตัว (C_conditions), ยา/สมุนไพรประจำ (M_medications) ถ้ายังถามไม่ครบให้ถามต่อ 1-2 คำถาม (step3_complete=false) ถ้าครบแล้วให้ตั้ง step3_complete=true และสรุป safety_constraints
- ถ้าอยู่ใน STEP_4: คัดเลือกยาที่ปลอดภัยจาก SKILL และออก "ใบสรุปข้อมูลผู้ป่วยสำหรับเภสัชกร (Pharmacist Triage Summary)" ครบทั้ง 5 หัวข้อใน reply_message พร้อมระบุรอเภสัชกรตรวจสอบ (Human-in-the-Loop)

รูปแบบ JSON Output ที่ต้องการ:
{
  "updated_step1": { "S":"", "C":"", "H":"", "O":"", "L":"", "A":"", "R":"", "age":"", "weight":"", "pregnancy_breastfeeding":"" },
  "step1_complete": false,
  "red_flag_status": null,
  "detected_red_flags": [],
  "clinical_reasoning": "",
  "updated_step3": { "A_allergies":"", "C_conditions":"", "M_medications":"" },
  "step3_complete": false,
  "reply_message": "ข้อความตอบผู้ป่วย/ใบสรุป"
}`;

    const rawJsonText = await this._callLlmApi(settings, temp, systemPrompt, userPrompt);
    const parsed = this._parseJsonResponse(rawJsonText);

    // Merge extracted Step 1 data safely
    if (parsed.updated_step1) {
      for (const k of ['S', 'C', 'H', 'O', 'L', 'A', 'R', 'age', 'weight', 'pregnancy_breastfeeding']) {
        if (parsed.updated_step1[k] && String(parsed.updated_step1[k]).trim()) {
          this.state.step1[k] = String(parsed.updated_step1[k]).trim();
        }
      }
    }
    if (parsed.updated_step3) {
      for (const k of ['A_allergies', 'C_conditions', 'M_medications']) {
        if (parsed.updated_step3[k] && String(parsed.updated_step3[k]).trim()) {
          this.state.step3[k] = String(parsed.updated_step3[k]).trim();
        }
      }
    }

    // Re-match symptom groups after extraction
    const refreshedMatches = this.rag.matchSymptomGroups(`${this.state.allUserText} ${this.state.step1.S} ${this.state.step1.L}`);
    if (refreshedMatches.length > 0) {
      this.state.step1.matched_groups = refreshedMatches.slice(0, 2).map(m => m.group.id);
    }

    // Hard safety state transitions (code enforces workflow integrity!)
    if (step === 'STEP_1') {
      const missing = this._getMissingStep1Fields();
      if (parsed.step1_complete && missing.length === 0) {
        this.state.currentStep = 'STEP_2';
        return this._runStep2Deterministic('');
      }
      return parsed.reply_message || this._runStep1Deterministic(userText);
    }

    if (step === 'STEP_2') {
      const detCheck = this._evaluateRedFlags();
      if (parsed.red_flag_status === 'RED_FLAG_DETECTED' || detCheck.detected.length > 0) {
        const rfList = detCheck.detected.length > 0
          ? detCheck.detected
          : (parsed.detected_red_flags || []).map(label => ({ group: 'คัดกรองจาก LLM+SKILL', criterion: String(label), source: 'SKILL/02_red_flags_16_groups.md' }));
        return this._triggerRouteA(rfList, detCheck.matchedGroups);
      }
      if (parsed.red_flag_status === 'NO_RED_FLAG') {
        this.state.step2.status = 'NO_RED_FLAG';
        this.state.step2.clinical_reasoning = parsed.clinical_reasoning || 'ไม่พบอาการ Red Flag จากการประเมินเทียบเกณฑ์ SKILL';
        this.state.route = 'ROUTE_B_SAFE_TO_PROCEED';
        this.state.currentStep = 'STEP_3';
        this.state.step3.lastAskedStep3Fields = ['A_allergies', 'C_conditions'];
        return parsed.reply_message || this._runStep2Deterministic(userText);
      }
      return parsed.reply_message;
    }

    if (step === 'STEP_3') {
      const hasAllStep3 = Boolean(this.state.step3.A_allergies && this.state.step3.C_conditions && this.state.step3.M_medications);
      if (parsed.step3_complete && hasAllStep3) {
        this._analyzeContraindications();
        this.state.currentStep = 'STEP_4';
        return this._runStep4Deterministic();
      }
      return parsed.reply_message;
    }

    return parsed.reply_message || this._processDeterministic(userText);
  }

  _parseJsonResponse(raw) {
    const cleaned = (raw || '').trim();
    try {
      return JSON.parse(cleaned);
    } catch {
      const match = cleaned.match(/\{[\s\S]*\}/);
      if (match) {
        return JSON.parse(match[0]);
      }
      throw new Error('LLM ไม่ได้ส่งกลับเป็น JSON ที่ถูกต้อง');
    }
  }

  async _callLlmApi(settings, temp, systemPrompt, userPrompt) {
    if (settings.mode === 'gemini') {
      const model = settings.model || 'gemini-2.5-flash';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(settings.apiKey.trim())}`;
      const body = {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [
          ...this.chatHistory.slice(-8).map(m => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }]
          })),
          { role: 'user', parts: [{ text: userPrompt }] }
        ],
        generationConfig: {
          temperature: temp, // Strictly 0.1 - 0.2
          responseMimeType: 'application/json'
        }
      };

      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        throw new Error(errData?.error?.message || `HTTP ${resp.status}`);
      }
      const data = await resp.json();
      return data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    }

    if (settings.mode === 'openai') {
      const endpoint = (settings.openaiEndpoint || 'https://api.openai.com/v1/chat/completions').trim();
      const model = settings.model || 'gpt-4o-mini';
      const body = {
        model,
        temperature: temp, // Strictly 0.1 - 0.2
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          ...this.chatHistory.slice(-8).map(m => ({ role: m.role, content: m.content })),
          { role: 'user', content: userPrompt }
        ]
      };
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${settings.apiKey.trim()}`
        },
        body: JSON.stringify(body)
      });
      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        throw new Error(errData?.error?.message || `HTTP ${resp.status}`);
      }
      const data = await resp.json();
      return data?.choices?.[0]?.message?.content || '';
    }

    throw new Error('Unsupported AI mode');
  }

  // Pharmacist Human-in-the-Loop actions
  approveByPharmacist(pharmacistName, notes) {
    this.state.pharmacistApproval = {
      status: 'APPROVED',
      pharmacistName: pharmacistName || 'เภสัชกรประจำร้านยา',
      notes: notes || '',
      timestamp: new Date().toLocaleString('th-TH')
    };
    return this.state.pharmacistApproval;
  }

  overrideToReferralByPharmacist(pharmacistName, notes) {
    this.state.pharmacistApproval = {
      status: 'OVERRIDDEN_REFERRAL',
      pharmacistName: pharmacistName || 'เภสัชกรประจำร้านยา',
      notes: notes || 'เภสัชกรพิจารณาเห็นควรส่งต่อพบแพทย์',
      timestamp: new Date().toLocaleString('th-TH')
    };
    this.state.route = 'ROUTE_A_URGENT_REFERRAL';
    this.state.currentStep = 'END_A_REFERRAL';
    return this.state.pharmacistApproval;
  }
}
