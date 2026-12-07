import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
const MAX_INPUT = 20 * 1024 * 1024;
const MAX_OUTPUT = 16 * 1024 * 1024;
const CACHE_BYTES = 32 * 1024 * 1024;
const cache = new Map<string, Buffer>();
const preparing = new Map<string, Promise<Buffer>>();
let cachedBytes = 0;
let activeConversions = 0;
const waiting: Array<() => void> = [];

async function withConversionSlot(url: string): Promise<Buffer> {
  if (activeConversions >= 2) await new Promise<void>((ready) => waiting.push(ready));
  else activeConversions++;
  try {
    return await convert(url);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else activeConversions--;
  }
}

// All inputs are immutable bucket objects (timestamped path, upsert disabled).
async function convert(url: string): Promise<Buffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok || !response.body) throw new Error("Falha ao baixar áudio do Salesbot");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_INPUT) {
        await reader.cancel();
        throw new Error("Áudio do Salesbot excede 20 MB");
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  if (!size) throw new Error("Arquivo de áudio vazio");

  const requireFromApp = createRequire(join(process.cwd(), "package.json"));
  const ffmpeg: string = requireFromApp("@ffmpeg-installer/ffmpeg").path;
  const dir = await mkdtemp(join(tmpdir(), "slim-voice-"));
  try {
    // M4A files may store their index at the end and require a seekable input.
    const input = join(dir, "source");
    await writeFile(input, Buffer.concat(chunks, size));
    const { stdout } = await execute(ffmpeg, [
      "-hide_banner", "-loglevel", "error", "-nostdin", "-xerror",
      "-protocol_whitelist", "file,pipe", "-format_whitelist", "mov,mp3,ogg,wav,flac,aac,matroska,webm,asf,amr",
      "-i", input, "-map", "0:a:0", "-vn", "-map_metadata", "-1",
      "-c:a", "libopus", "-ac", "1", "-ar", "48000", "-b:a", "32k",
      "-application", "voip", "-f", "ogg", "pipe:1",
    ], { encoding: "buffer", maxBuffer: MAX_OUTPUT, timeout: 90_000, killSignal: "SIGKILL" })
      .catch(() => { throw new Error("Não foi possível converter o áudio para voz OGG/Opus"); });
    validateVoice(stdout);
    return stdout;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Require a mono Opus header, complete page boundaries and a final positive sample count.
export function validateVoice(bytes: Buffer): void {
  const invalid = () => new Error("Conversão de voz incompleta ou sem duração");
  let offset = 0;
  let ended = false;
  while (offset < bytes.length) {
    if (ended || offset + 27 > bytes.length || bytes.toString("ascii", offset, offset + 4) !== "OggS") throw invalid();
    const segments = bytes[offset + 26];
    const body = offset + 27 + segments;
    if (body > bytes.length) throw invalid();
    let end = body;
    for (let i = offset + 27; i < body; i++) end += bytes[i];
    if (end > bytes.length) throw invalid();
    if (offset === 0 && (end - body < 19 || bytes.toString("ascii", body, body + 8) !== "OpusHead" || bytes[body + 9] !== 1)) throw invalid();
    ended = Boolean(bytes[offset + 5] & 4);
    if (ended && bytes.readBigInt64LE(offset + 6) <= 0n) throw invalid();
    offset = end;
  }
  if (!ended) throw invalid();
}

export async function prepareSalesbotVoice(workspaceId: string, path: string, url: string): Promise<Buffer> {
  const key = JSON.stringify([workspaceId, path]);
  const cached = cache.get(key);
  if (cached) {
    cache.delete(key);
    cache.set(key, cached);
    return cached;
  }
  const pending = preparing.get(key);
  if (pending) return pending;
  const result = withConversionSlot(url).then((bytes) => {
    while (cache.size >= 128 || cachedBytes + bytes.length > CACHE_BYTES) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cachedBytes -= cache.get(oldest)!.length;
      cache.delete(oldest);
    }
    cache.set(key, bytes);
    cachedBytes += bytes.length;
    return bytes;
  }).finally(() => preparing.delete(key));
  preparing.set(key, result);
  return result;
}
