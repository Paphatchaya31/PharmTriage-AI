# SKILL Knowledge Base — PharmTriage AI

โฟลเดอร์นี้ทำหน้าที่เป็น **Single Source of Truth สำหรับระบบ RAG** ของ PharmTriage AI โดยสกัดและเรียบเรียงข้อมูลจาก:
- `../Pharmacy_Guide.pdf` (หน้า 1–6)
- `../คู่มือเภสัชกรชุมชนในการดูแลอาการเจ็บป่วยเล็กน้อยในร้านยา.pdf`

## รายการไฟล์ในโฟลเดอร์ SKILL
1. `01_scholar_mac_protocol.md` — แนวทางซักประวัติ SCHOLAR-MAC และข้อมูลพื้นฐานผู้ป่วย
2. `02_red_flags_16_groups.md` — เกณฑ์อาการธงแดง (Red Flag Symptoms) ของ 16 กลุ่มอาการเจ็บป่วยเล็กน้อย
3. `03_safety_contraindications.md` — ข้อห้ามใช้ ข้อควรระวัง และปฏิกิริยาระหว่างยา
4. `04_common_illnesses_guidelines.md` — แนวทางเลือกใช้ยา ขนาดยา และคำแนะนำดูแลตนเองที่ไม่ใช้ยา
5. `knowledge_base.json` — โครงสร้างข้อมูลสำหรับ RAG Retrieval และการตรวจสอบความปลอดภัยแบบมีโครงสร้าง
