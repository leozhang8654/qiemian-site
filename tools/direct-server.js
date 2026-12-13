// Dev-server half of Direct mode. It writes what the panel sends into files
// that Claude reads: direction/notes.json, direction/shots/*.jpg and public/tune.json.
// It only runs under `vite` (apply: 'serve'), never in the published build.
import fs from 'node:fs/promises';
import path from 'node:path';

const readBody = (req) => new Promise((resolve, reject) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(e); } });
  req.on('error', reject);
});

export function directServer() {
  let root, notesFile, shotsDir, tuneFile;
  const readNotes = async () => { try { return JSON.parse(await fs.readFile(notesFile, 'utf8')); } catch { return []; } };
  // Finished notes clear themselves: anything marked done is dropped, with its screenshot,
  // the next time the list is read. Open notes and Claude's questions stay.
  const loadNotes = async () => {
    const all = await readNotes(), kept = all.filter((n) => n.status !== 'done');
    if (kept.length !== all.length) {
      for (const n of all) if (n.status === 'done' && n.shot) await fs.rm(path.join(root, n.shot), { force: true });
      await fs.writeFile(notesFile, JSON.stringify(kept, null, 2) + '\n');
    }
    return kept;
  };
  const saveNotes = (notes) => fs.writeFile(notesFile, JSON.stringify(notes, null, 2) + '\n');
  const send = (res, code, data) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(data)); };

  return {
    name: 'direct-server',
    apply: 'serve',
    configResolved(config) {
      root = config.root;
      notesFile = path.join(root, 'direction', 'notes.json');
      shotsDir = path.join(root, 'direction', 'shots');
      tuneFile = path.join(root, 'public', 'tune.json');
    },
    // Saving the sliders must not reload the page you are tuning.
    handleHotUpdate({ file }) { if (file === tuneFile) return []; },
    configureServer(server) {
      server.middlewares.use('/__direct', async (req, res) => {
        try {
          const route = req.url.split('?')[0];
          if (req.method === 'GET' && route === '/notes') return send(res, 200, await loadNotes());
          if (req.method !== 'POST') return send(res, 405, { error: 'method' });
          const body = await readBody(req);
          if (route === '/note') {
            const notes = await loadNotes();
            const id = notes.reduce((m, n) => Math.max(m, n.id), 0) + 1;
            const note = { id, ...body.note, no: id, status: 'open' };
            if (body.shot) {
              await fs.mkdir(shotsDir, { recursive: true });
              const name = `${String(id).padStart(3, '0')}.jpg`;
              await fs.writeFile(path.join(shotsDir, name), Buffer.from(body.shot.split(',')[1], 'base64'));
              note.shot = `direction/shots/${name}`;
            }
            notes.push(note);
            await saveNotes(notes);
            return send(res, 200, note);
          }
          if (route === '/note-delete') {
            const notes = await loadNotes();
            const gone = notes.find((n) => n.id === body.id);
            if (gone?.shot) await fs.rm(path.join(root, gone.shot), { force: true });
            await saveNotes(notes.filter((n) => n.id !== body.id));
            return send(res, 200, { ok: true });
          }
          // Full-size stills of the 3D layer (for docs/ and the no-WebGL fallback): direction/captures/<name>.jpg
          if (route === '/capture') {
            const dir = path.join(root, 'direction', 'captures');
            await fs.mkdir(dir, { recursive: true });
            const name = String(body.name || 'shot').replace(/[^\w.-]/g, '_');
            await fs.writeFile(path.join(dir, `${name}.jpg`), Buffer.from(body.data.split(',')[1], 'base64'));
            return send(res, 200, { ok: true, file: `direction/captures/${name}.jpg` });
          }
          if (route === '/tune') {
            await fs.writeFile(tuneFile, JSON.stringify(body, null, 2) + '\n');
            return send(res, 200, { ok: true });
          }
          send(res, 404, { error: 'route' });
        } catch (error) {
          send(res, 500, { error: String(error) });
        }
      });
    },
  };
}
