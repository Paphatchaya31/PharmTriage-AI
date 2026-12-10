/**
 * PharmTriage AI — Strict SKILL RAG Retrieval Engine
 * Loads knowledge strictly from the SKILL/ directory via /api/skill
 * and performs deterministic Thai/English symptom, red-flag, contraindication,
 * and guideline retrieval with full source citations.
 */

export class SkillRagEngine {
  constructor() {
    this.loaded = false;
    this.knowledgeBase = null;
    this.markdownDocs = [];
    this.chunks = [];
    this.loadedAt = null;
  }

  async init() {
    const resp = await fetch('/api/skill', { cache: 'no-store' });
    if (!resp.ok) {
      throw new Error(`ไม่สามารถโหลดฐานความรู้จากโฟลเดอร์ SKILL ได้ (HTTP ${resp.status})`);
    }
    const data = await resp.json();
    this.knowledgeBase = data.knowledge_base;
    this.markdownDocs = data.markdown_docs || [];
    this.loadedAt = data.loaded_at;
    this.chunks = this._buildChunks();
    this.loaded = true;
    return {
      groupsCount: (this.knowledgeBase?.symptom_groups || []).length,
      docsCount: this.markdownDocs.length,
      chunksCount: this.chunks.length,
      loadedAt: this.loadedAt
    };
  }

  _buildChunks() {
    const chunks = [];

    for (const doc of this.markdownDocs) {
      const sections = doc.content.split(/\n(?=##\s+)/);
      sections.forEach((sec, idx) => {
        const clean = sec.trim();
        if (!clean) return;
        const headingMatch = clean.match(/^#{1,3}\s+(.+)/);
        chunks.push({
          id: `${doc.filename}#${idx}`,
          source: doc.path,
          title: headingMatch ? headingMatch[1].trim() : doc.filename,
          text: clean
        });
      });
    }

    const groups = this.knowledgeBase?.symptom_groups || [];
    for (const g of groups) {
      chunks.push({
        id: `kb:${g.id}`,
        source: `SKILL/knowledge_base.json (${g.source_page})`,
        title: `กลุ่มอาการที่ ${g.number}: ${g.name_th} (${g.name_en})`,
        groupId: g.id,
        text: JSON.stringify(g)
      });
    }

    return chunks;
  }

  /**
   * Match symptom groups from patient text using keyword scoring.
   */
  matchSymptomGroups(text) {
    const normalized = (text || '')
      .toLowerCase()
      .replace(/แผลในกระเพาะ(?:อาหาร)?/g, '');
    const groups = this.knowledgeBase?.symptom_groups || [];
    const scored = [];

    for (const g of groups) {
      let score = 0;
      const matchedKeywords = [];
      for (const kw of g.keywords || []) {
        const kwLow = kw.toLowerCase();
        if (normalized.includes(kwLow)) {
          score += kwLow.length >= 4 ? 3 : 2;
          matchedKeywords.push(kw);
        }
      }
      if (score > 0) {
        scored.push({ group: g, score, matchedKeywords });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    return scored;
  }

  /**
   * Retrieve RAG context chunks for a given workflow step.
   */
  retrieveForStep(step, queryText, matchedGroupIds = []) {
    const groups = this.knowledgeBase?.symptom_groups || [];
    const matchedGroups = groups.filter(g => matchedGroupIds.includes(g.id));
    const retrieved = [];

    if (step === 'STEP_1') {
      const doc = this.markdownDocs.find(d => d.filename.startsWith('01_'));
      if (doc) {
        retrieved.push({
          source: doc.path,
          title: 'SCHOLAR-MAC Protocol & Patient Baseline',
          excerpt: doc.content
        });
      }
    }

    if (step === 'STEP_2') {
      for (const g of matchedGroups) {
        retrieved.push({
          source: `SKILL/02_red_flags_16_groups.md & ${g.source_page}`,
          title: `Red Flags: ${g.number}. ${g.name_th} (${g.name_en})`,
          excerpt: g.red_flags.map((rf, i) => `${i + 1}. ${rf.label}`).join('\n')
        });
      }
      if (matchedGroups.length === 0) {
        const doc = this.markdownDocs.find(d => d.filename.startsWith('02_'));
        if (doc) {
          retrieved.push({
            source: doc.path,
            title: 'Red Flag Symptoms (16 Symptom Groups)',
            excerpt: doc.content
          });
        }
      }
    }

    if (step === 'STEP_3') {
      const doc = this.markdownDocs.find(d => d.filename.startsWith('03_'));
      if (doc) {
        retrieved.push({
          source: doc.path,
          title: 'Safety, Contraindications & Drug Interactions',
          excerpt: doc.content
        });
      }
      for (const g of matchedGroups) {
        retrieved.push({
          source: `SKILL/knowledge_base.json (${g.source_page})`,
          title: `ข้อควรระวังเฉพาะกลุ่มอาการ: ${g.name_th}`,
          excerpt: g.medications.map(m => `- ${m.name}: ${m.caution}`).join('\n')
        });
      }
    }

    if (step === 'STEP_4') {
      const doc4 = this.markdownDocs.find(d => d.filename.startsWith('04_'));
      const doc3 = this.markdownDocs.find(d => d.filename.startsWith('03_'));
      for (const g of matchedGroups) {
        retrieved.push({
          source: `SKILL/04_common_illnesses_guidelines.md (${g.source_page})`,
          title: `แนวทางเลือกใช้ยา: ${g.number}. ${g.name_th}`,
          excerpt: [
            'ตัวเลือกยา:',
            ...g.medications.map(m => `- ${m.name} [${m.line}]: ${m.dosage} | ข้อควรระวัง: ${m.caution}`),
            'การดูแลตนเองที่ไม่ใช้ยา:',
            ...g.non_pharm_care.map(c => `- ${c}`)
          ].join('\n')
        });
      }
      if (matchedGroups.length === 0 && doc4) {
        retrieved.push({
          source: doc4.path,
          title: 'Common Illnesses Guidelines',
          excerpt: doc4.content
        });
      }
      if (doc3) {
        retrieved.push({
          source: doc3.path,
          title: 'Safety Constraints Reference',
          excerpt: doc3.content
        });
      }
    }

    return retrieved;
  }

  getGroupById(id) {
    return (this.knowledgeBase?.symptom_groups || []).find(g => g.id === id) || null;
  }

  getAllGroups() {
    return this.knowledgeBase?.symptom_groups || [];
  }
}
