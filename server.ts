import express from 'express';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LEADS_ROOT = path.resolve(__dirname, 'leads_rd');

interface ProjectFileEntry {
  path: string;
  name: string;
  folder: string;
  size: number;
  ext: string;
}

function collectProjectFiles(dir: string, relativeBase = ''): ProjectFileEntry[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const results: ProjectFileEntry[] = [];

  for (const entry of entries) {
    if (
      entry.name === '__pycache__' ||
      entry.name === '.venv' ||
      entry.name === '.pytest_cache' ||
      entry.name === '.git'
    ) {
      continue;
    }

    const fullPath = path.join(dir, entry.name);
    const relPath = relativeBase ? `${relativeBase}/${entry.name}` : entry.name;

    if (entry.isDirectory()) {
      results.push(...collectProjectFiles(fullPath, relPath));
    } else if (entry.isFile()) {
      const stats = fs.statSync(fullPath);
      const folder = relativeBase || 'Raíz';
      results.push({
        path: relPath,
        name: entry.name,
        folder,
        size: stats.size,
        ext: path.extname(entry.name).replace('.', '') || 'txt',
      });
    }
  }

  return results.sort((a, b) => {
    if (a.folder === 'Raíz' && b.folder !== 'Raíz') return -1;
    if (a.folder !== 'Raíz' && b.folder === 'Raíz') return 1;
    return a.path.localeCompare(b.path);
  });
}

async function createServer() {
  const app = express();
  app.use(express.json());

  app.get('/api/project/tree', (_req, res) => {
    try {
      const files = collectProjectFiles(LEADS_ROOT);
      res.json({ root: 'leads_rd', files });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : 'Error leyendo archivos' });
    }
  });

  app.get('/api/project/file', (req, res) => {
    const requestedPath = String(req.query.path || '');
    if (!requestedPath) {
      res.status(400).json({ error: 'Parámetro path requerido' });
      return;
    }

    const resolved = path.resolve(LEADS_ROOT, requestedPath);
    if (!resolved.startsWith(LEADS_ROOT + path.sep) && resolved !== LEADS_ROOT) {
      res.status(403).json({ error: 'Ruta no permitida' });
      return;
    }

    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      res.status(404).json({ error: 'Archivo no encontrado' });
      return;
    }

    const content = fs.readFileSync(resolved, 'utf-8');
    const stats = fs.statSync(resolved);
    res.json({ path: requestedPath, content, size: stats.size });
  });

  app.get('/api/leads/latest', async (_req, res) => {
    try {
      const outputDir = path.join(LEADS_ROOT, 'data', 'output');
      const checkpointFile = path.join(LEADS_ROOT, 'data', 'checkpoint_leads_rd.csv');

      let targetFile: string | null = null;
      if (fs.existsSync(outputDir)) {
        const csvFiles = fs
          .readdirSync(outputDir)
          .filter((name) => name.toLowerCase().endsWith('.csv'))
          .map((name) => {
            const full = path.join(outputDir, name);
            return { full, mtime: fs.statSync(full).mtimeMs };
          })
          .sort((a, b) => b.mtime - a.mtime);
        if (csvFiles.length > 0) {
          targetFile = csvFiles[0].full;
        }
      }

      if (!targetFile && fs.existsSync(checkpointFile)) {
        targetFile = checkpointFile;
      }

      if (!targetFile) {
        res.json({ available: false, filename: null, headers: [], rows: [] });
        return;
      }

      const pyParse = `
import csv, json, sys
path = sys.argv[1]
with open(path, 'r', encoding='utf-8-sig', newline='') as fh:
    reader = list(csv.reader(fh))
if not reader:
    print(json.dumps({'headers': [], 'rows': []}))
else:
    print(json.dumps({'headers': reader[0], 'rows': reader[1:]}))
`;
      const { stdout } = await execFileAsync('python3', ['-c', pyParse, targetFile], {
        cwd: __dirname,
        timeout: 10000,
      });
      const parsed = JSON.parse(stdout) as { headers: string[]; rows: string[][] };
      res.json({
        available: parsed.rows.length > 0,
        filename: path.basename(targetFile),
        headers: parsed.headers,
        rows: parsed.rows,
      });
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Error leyendo resultados de leads_rd',
      });
    }
  });

  app.post('/api/project/test', async (_req, res) => {
    const start = Date.now();
    try {
      await execFileAsync('python3', ['-m', 'compileall', '-q', 'leads_rd'], {
        cwd: __dirname,
        timeout: 15000,
      });

      const { stdout, stderr } = await execFileAsync(
        'python3',
        ['-m', 'unittest', 'discover', '-s', 'leads_rd/tests', '-v'],
        {
          cwd: __dirname,
          timeout: 15000,
        }
      );

      res.json({
        ok: true,
        exitCode: 0,
        stdout,
        stderr,
        durationMs: Date.now() - start,
      });
    } catch (err: unknown) {
      const execErr = err as { code?: number; stdout?: string; stderr?: string; message?: string };
      res.status(200).json({
        ok: false,
        exitCode: execErr.code ?? 1,
        stdout: execErr.stdout ?? '',
        stderr: execErr.stderr || execErr.message || 'Error ejecutando pruebas',
        durationMs: Date.now() - start,
      });
    }
  });

  app.get('/api/project/download', async (_req, res) => {
    const tmpZip = path.join(os.tmpdir(), `leads_rd_${Date.now()}.zip`);
    const pythonZipScript = `
import os, zipfile, sys
root = sys.argv[1]
out_zip = sys.argv[2]
skip_dirs = {'__pycache__', '.venv', '.pytest_cache', '.git'}
with zipfile.ZipFile(out_zip, 'w', zipfile.ZIP_DEFLATED) as zf:
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in skip_dirs]
        for fname in filenames:
            full = os.path.join(dirpath, fname)
            arcname = os.path.join('leads_rd', os.path.relpath(full, root))
            zf.write(full, arcname)
`;
    try {
      await execFileAsync('python3', ['-c', pythonZipScript, LEADS_ROOT, tmpZip], {
        cwd: __dirname,
        timeout: 15000,
      });
      res.download(tmpZip, 'leads_rd.zip', () => {
        if (fs.existsSync(tmpZip)) {
          fs.unlinkSync(tmpZip);
        }
      });
    } catch (error) {
      if (fs.existsSync(tmpZip)) {
        fs.unlinkSync(tmpZip);
      }
      res.status(500).json({
        error: error instanceof Error ? error.message : 'No se pudo empaquetar leads_rd.zip',
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const PORT = 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://localhost:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
