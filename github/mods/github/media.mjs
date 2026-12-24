// Run by node, not Herdr. Keeps the images and videos attached to a PR as local files the panel can draw.
//   media.mjs fetch <owner> <repo> <number> <id…>   prints { id: { kind, width, height, seconds, still, file } }, without what isn't media
//   media.mjs clip <id>                             prints { clip }: the video as a looping animation, since Herdr can't play video
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
// Herdr finds images by their path from its own folder.
const FOLDER = 'data/github-media';
const HOME = process.env.GH_MEDIA_HOME ?? join(dirname(fileURLToPath(import.meta.url)), '../..');
const KEEP = 30 * 86_400_000;
const WIDTH = 1200;
const CLIP_WIDTH = 1000;
// Herdr holds every frame decoded, about 2.5 MB each.
const MAX_FRAMES = 90;
const RATES = [10, 6, 4, 2.5, 1.5, 1, 0.5, 0.2];
const ID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/;
const QUERY = `query($owner: String!, $repo: String!, $number: Int!) { repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
  bodyHTML comments(last: 60) { nodes { bodyHTML } } reviews(last: 60) { nodes { bodyHTML } }
  reviewThreads(last: 100) { nodes { comments(first: 50) { nodes { bodyHTML } } } } } } }`;

const at = (name) => join(HOME, FOLDER, name);
const ffmpeg = (...args) => run('ffmpeg', ['-v', 'error', '-y', ...args], { maxBuffer: 1 << 26 });
const explain = (error) => (error.code === 'ENOENT' && /^ff/.test(error.path) ? 'ffmpeg is not installed' : error.message);
const read = (id) => {
  try {
    return JSON.parse(readFileSync(at(`${id}.json`), 'utf8'));
  } catch {
    return null;
  }
};

/** The signed address GitHub gives each attachment when it renders the text; good for a few minutes. */
async function addresses(owner, repo, number) {
  const { stdout } = await run('gh', ['api', 'graphql', '-f', `query=${QUERY}`, '-f', `owner=${owner}`, '-f', `repo=${repo}`, '-F', `number=${number}`], { maxBuffer: 1 << 26 });
  const pr = JSON.parse(stdout).data.repository.pullRequest;
  const nodes = [pr, ...pr.comments.nodes, ...pr.reviews.nodes, ...pr.reviewThreads.nodes.flatMap((thread) => thread.comments.nodes)];
  const found = new Map();
  for (const [, kind, src] of nodes.map((node) => node.bodyHTML).join('\n').matchAll(/<(img|video)\b[^>]*?\ssrc="(https:\/\/private-user-images\.githubusercontent\.com\/[^"]+)"/g)) {
    const url = new URL(src.replaceAll('&amp;', '&'));
    const id = ID.exec(url.pathname)?.[0];
    if (id) found.set(id, { kind: kind === 'img' ? 'image' : 'video', url });
  }
  return found;
}

async function keep(id, { kind, url }) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  const file = `${id}${extname(url.pathname)}`;
  writeFileSync(at(file), Buffer.from(await response.arrayBuffer()));
  const probe = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', at(file)]);
  const { streams, format } = JSON.parse(probe.stdout);
  const { width, height } = streams[0];
  const seconds = kind === 'video' ? Number(format.duration) || 0 : 0;
  const still = `${id}-still.png`;
  // Halfway in, a recording is past its loading screens.
  await ffmpeg(...(seconds ? ['-ss', String(seconds / 2)] : []), '-i', at(file), '-frames:v', '1', '-vf', `scale='min(${WIDTH},iw)':-2`, at(still));
  const media = { kind, width, height, seconds, still: `${FOLDER}/${still}`, file: at(file) };
  writeFileSync(at(`${id}.json`), JSON.stringify(media));
  return media;
}

function forgetOld() {
  for (const name of readdirSync(at(''))) if (Date.now() - statSync(at(name)).mtimeMs > KEEP) rmSync(at(name), { force: true });
}

async function fetchAll(owner, repo, number, ids) {
  mkdirSync(at(''), { recursive: true });
  forgetOld();
  const found = Object.fromEntries(ids.map((id) => [id, read(id)]).filter(([, media]) => media && existsSync(media.file)));
  const missing = ids.filter((id) => !found[id]);
  if (missing.length) {
    const known = await addresses(owner, repo, number);
    await Promise.all(
      missing.filter((id) => known.has(id)).map(async (id) => {
        found[id] = await keep(id, known.get(id)).catch((error) => ({ error: explain(error) }));
      }),
    );
  }
  return found;
}

async function clip(id) {
  const media = read(id);
  const name = `${id}-clip.gif`;
  if (!existsSync(at(name))) {
    const part = at(`${id}-part.gif`);
    // Screen recordings mostly stand still: only frames that differ are kept, at the highest rate that fits.
    for (const rate of RATES) {
      const filter = `fps=${rate},scale='min(${CLIP_WIDTH},iw)':-2:flags=lanczos,mpdecimate,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=none`;
      await ffmpeg('-i', media.file, '-vf', filter, '-fps_mode', 'vfr', '-final_delay', '150', part);
      const { stdout } = await run('ffprobe', ['-v', 'error', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', part]);
      if (parseInt(stdout, 10) <= MAX_FRAMES) break;
    }
    writeFileSync(at(name), readFileSync(part));
    rmSync(part);
  }
  utimesSync(at(name), new Date(), new Date());
  return { clip: `${FOLDER}/${name}` };
}

const [command, ...args] = process.argv.slice(2);
try {
  const ids = command === 'fetch' ? args.slice(3) : args;
  if (!ids.every((id) => ID.exec(id)?.[0] === id)) throw new Error('Not an attachment id');
  console.log(JSON.stringify(command === 'clip' ? await clip(args[0]) : await fetchAll(args[0], args[1], args[2], ids)));
} catch (error) {
  console.error(error.stderr || error.message);
  process.exitCode = 1;
}
