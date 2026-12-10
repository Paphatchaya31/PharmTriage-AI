'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || '0.0.0.0';

const ROOT_DIR = __dirname;
const WEB_DIR = path.resolve(ROOT_DIR, 'web');
const SKILL_DIR = path.resolve(ROOT_DIR, 'SKILL');
const AGENTS_DIR = path.resolve(ROOT_DIR, '.agents');
const AGENTS_SKILL_REF_DIR = path.resolve(AGENTS_DIR, 'skills', 'pharmtriage-triage', 'references');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function readFilesRecursive(dirPath, rootLabel) {
  const results = [];
  if (!fs.existsSync(dirPath)) return results;

  const entries = fs.readdirSync(dirPath, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...readFilesRecursive(fullPath, `${rootLabel}/${entry.name}`));
    } else if (entry.isFile() && /\.(md|json)$/i.test(entry.name)) {
      const content = fs.readFileSync(fullPath, 'utf8');
      results.push({
        filename: entry.name,
        path: `${rootLabel}/${entry.name}`,
        content
      });
    }
  }
  return results;
}

function getSkillPayload() {
  const activeSkillDir = fs.existsSync(SKILL_DIR) ? SKILL_DIR : AGENTS_SKILL_REF_DIR;
  if (!fs.existsSync(activeSkillDir)) {
    throw new Error(`SKILL directory not found at ${SKILL_DIR}`);
  }

  const kbPath = path.join(activeSkillDir, 'knowledge_base.json');
  if (!fs.existsSync(kbPath)) {
    throw new Error(`knowledge_base.json not found at ${kbPath}`);
  }

  const kbRaw = fs.readFileSync(kbPath, 'utf8').trim();
  const knowledgeBase = JSON.parse(kbRaw);

  const mdFiles = fs.readdirSync(activeSkillDir, { withFileTypes: true })
    .filter(e => e.isFile() && e.name.toLowerCase().endsWith('.md'))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(e => ({
      filename: e.name,
      path: `SKILL/${e.name}`,
      content: fs.readFileSync(path.join(activeSkillDir, e.name), 'utf8')
    }));

  const agentsDocs = readFilesRecursive(AGENTS_DIR, '.agents');

  return {
    skill_dir: 'SKILL',
    agents_dir: '.agents',
    loaded_at: new Date().toISOString(),
    knowledge_base: knowledgeBase,
    markdown_docs: mdFiles,
    agents_docs: agentsDocs
  };
}

function getAgentsPayload() {
  const agentsDocs = readFilesRecursive(AGENTS_DIR, '.agents');
  const rootAgentsMdPath = path.join(ROOT_DIR, 'AGENTS.md');
  const rootAgentsMd = fs.existsSync(rootAgentsMdPath)
    ? fs.readFileSync(rootAgentsMdPath, 'utf8')
    : null;

  return {
    agents_dir: '.agents',
    loaded_at: new Date().toISOString(),
    agents_md: rootAgentsMd,
    files: agentsDocs
  };
}

function sendResponse(res, statusCode, contentType, bodyBuffer, method) {
  res.writeHead(statusCode, {
    'Content-Type': contentType,
    'Content-Length': bodyBuffer.length,
    'Cache-Control': 'no-store',
    'Connection': 'close'
  });
  if (method === 'HEAD') {
    res.end();
  } else {
    res.end(bodyBuffer);
  }
}

function sendJson(res, statusCode, payload, method) {
  const json = JSON.stringify(payload);
  sendResponse(res, statusCode, 'application/json; charset=utf-8', Buffer.from(json, 'utf8'), method);
}

const server = http.createServer((req, res) => {
  const method = (req.method || 'GET').toUpperCase();
  const rawUrl = req.url || '/';
  const rawPath = rawUrl.split('?')[0];

  try {
    if (rawPath === '/api/health') {
      const skillMdCount = fs.existsSync(SKILL_DIR)
        ? fs.readdirSync(SKILL_DIR).filter(f => f.toLowerCase().endsWith('.md')).length
        : 0;
      const agentsCount = readFilesRecursive(AGENTS_DIR, '.agents').length;

      sendJson(res, 200, {
        status: 'ok',
        app: 'PharmTriage AI',
        runtime: 'node',
        port: PORT,
        temperature_range: { min: 0.1, max: 0.2, default: 0.15 },
        skill_files_count: skillMdCount + (fs.existsSync(path.join(SKILL_DIR, 'knowledge_base.json')) ? 1 : 0),
        agents_files_count: agentsCount,
        human_in_the_loop: true
      }, method);
      return;
    }

    if (rawPath === '/api/skill') {
      const payload = getSkillPayload();
      sendJson(res, 200, payload, method);
      return;
    }

    if (rawPath === '/api/agents') {
      const payload = getAgentsPayload();
      sendJson(res, 200, payload, method);
      return;
    }

    // Serve static files from web/
    let decodedPath;
    try {
      decodedPath = decodeURIComponent(rawPath);
    } catch {
      sendResponse(res, 400, 'text/plain; charset=utf-8', Buffer.from('Bad Request', 'utf8'), method);
      return;
    }
    let relPath = decodedPath.replace(/^\/+/, '');
    if (!relPath) relPath = 'index.html';

    const resolvedWebFile = path.resolve(WEB_DIR, relPath);
    const webPrefix = WEB_DIR.endsWith(path.sep) ? WEB_DIR : WEB_DIR + path.sep;

    if (!resolvedWebFile.startsWith(webPrefix)) {
      sendResponse(res, 403, 'text/plain; charset=utf-8', Buffer.from('Forbidden', 'utf8'), method);
      return;
    }

    if (fs.existsSync(resolvedWebFile) && fs.statSync(resolvedWebFile).isFile()) {
      const ext = path.extname(resolvedWebFile).toLowerCase();
      const mime = MIME_TYPES[ext] || 'application/octet-stream';
      const bytes = fs.readFileSync(resolvedWebFile);
      sendResponse(res, 200, mime, bytes, method);
      return;
    }

    sendResponse(res, 404, 'text/plain; charset=utf-8', Buffer.from('Not Found', 'utf8'), method);
  } catch (err) {
    sendJson(res, 500, { error: err.message }, method);
  }
});

server.listen(PORT, HOST, () => {
  console.log('==========================================');
  console.log('  PharmTriage AI Node.js Server Running');
  console.log(`  URL   : http://localhost:${PORT}/`);
  console.log(`  SKILL : ${SKILL_DIR}`);
  console.log(`  AGENTS: ${AGENTS_DIR}`);
  console.log('==========================================');
});
