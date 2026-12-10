# PharmTriage AI — Project Agent Instructions

This repository implements **PharmTriage AI**, a community pharmacy clinical triage AI Agent web application grounded strictly in the `SKILL/` knowledge base (derived from `Pharmacy_Guide.pdf` and `คู่มือเภสัชกรชุมชนในการดูแลอาการเจ็บป่วยเล็กน้อยในร้านยา.pdf`).

## Directory Structure

```text
Pharmtriage AI/
├── AGENTS.md                        # Always-on project rules & workflow specification
├── .agents/
│   ├── rules/
│   │   └── pharmtriage-safety.md    # Clinical safety guardrails & coding constraints
│   └── skills/
│       └── pharmtriage-triage/
│           ├── SKILL.md             # Standard Antigravity Skill definition
│           └── references/          # Reference clinical protocols & KB
├── SKILL/                           # Runtime RAG Knowledge Base served by /api/skill
│   ├── 01_scholar_mac_protocol.md
│   ├── 02_red_flags_16_groups.md
│   ├── 03_safety_contraindications.md
│   ├── 04_common_illnesses_guidelines.md
│   └── knowledge_base.json
├── web/                             # Zero-dependency clinical chat frontend
│   ├── index.html
│   ├── styles.css
│   ├── app.js
│   ├── rag-engine.js
│   └── workflow-engine.js
├── server.ps1                       # Local PowerShell TCP HTTP server (/api/health, /api/skill)
├── server.js                        # Zero-dependency Node.js HTTP server for Render.com (/api/health, /api/skill, /api/agents)
├── package.json                     # Node.js package manifest (npm start -> node server.js)
└── start.bat                        # Windows one-click launcher
```

## Mandatory 4-Step Agentic Workflow

All triage conversations MUST strictly execute in order without skipping steps:

1. **Step 1 — Symptom & Patient Profile Gathering (`Prompt Chaining`)**
   - Gather SCHOLAR (`S, C, H, O, L, A, R`) and patient baseline (`Age`, `Weight`, `Pregnancy/Breastfeeding`) by asking **1–2 short polite questions per turn**.
2. **Step 2 — Red Flag Screening & Routing (`Routing / Decision Gate`)**
   - Screen against the 16 minor illness groups' Red Flag criteria in `SKILL/02_red_flags_16_groups.md`.
   - **Route A (`RED_FLAG_DETECTED`)**: Halt all drug suggestions immediately, provide a gentle risk warning, and output an Urgent Referral Summary (`End A`).
   - **Route B (`NO_RED_FLAG`)**: Proceed to Step 3.
3. **Step 3 — Safety & Contraindication Check (`Prompt Chaining`, Route B only)**
   - Gather `M` (Current medications/supplements/herbs), `A` (Allergies & reactions), and `C` (Chronic conditions), then list contraindicated drugs & interactions using `SKILL/03_safety_contraindications.md`.
4. **Step 4 — Medication Selection & Pharmacist Handoff (`Prompt Chaining + RAG`)**
   - Select safe options from `SKILL/04_common_illnesses_guidelines.md` excluding Step 3 contraindications, and output the 5-section **Pharmacist Triage Summary (`End B`)** awaiting pharmacist sign-off.

## Non-Negotiable Safety Guardrails

- **Temperature Lock**: Model temperature MUST stay strictly within `0.10 - 0.20` (`clampTemperature()` in `web/workflow-engine.js`).
- **Strict SKILL RAG Only**: Never invent drug names, dosages, or clinical guidelines outside `SKILL/`.
- **Human-in-the-Loop**: Never prescribe or dispense directly to the patient; always require pharmacist verification.
- **Keep `SKILL/` and `.agents/skills/pharmtriage-triage/references/` synchronized** whenever clinical guidelines are updated.
