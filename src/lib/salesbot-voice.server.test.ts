import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { prepareSalesbotVoice, validateVoice } from "./salesbot-voice.server";

const execute = promisify(execFile);
const ffmpeg: string = createRequire(join(process.cwd(), "package.json"))("@ffmpeg-installer/ffmpeg").path;
afterEach(() => vi.unstubAllGlobals());

it("converts seekable M4A to a complete playable mono voice note and reuses concurrent conversions", async () => {
  const dir = await mkdtemp(join(tmpdir(), "voice-test-"));
  try {
    const input = join(dir, "recording.m4a");
    await execute(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:a", "aac", input]);
    const file = await readFile(input);
    const fetchInput = vi.fn(async () => new Response(new Uint8Array(file)));
    vi.stubGlobal("fetch", fetchInput);
    const convert = () => prepareSalesbotVoice("ws1", "ws1/recording.m4a", "https://storage.example/recording");
    const [a,b] = await Promise.all([convert(), convert()]);
    expect(a.equals(b)).toBe(true);
    expect(fetchInput).toHaveBeenCalledTimes(1);
    expect(() => validateVoice(a.subarray(0, a.length - 1))).toThrow();
    const ogg = join(dir, "audio.ogg");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(ogg, a);
    const { stdout } = await execute(ffmpeg, ["-v", "error", "-i", ogg, "-ar", "48000", "-ac", "1", "-f", "s16le", "pipe:1"], {encoding: "buffer"});
    expect(stdout.length / 2 / 48000).toBeCloseTo(2, 1);
    vi.stubGlobal("fetch", async () => new Response(new Uint8Array(a)));
    const next = await prepareSalesbotVoice("ws2", "ws2/recording.ogg", "https://storage.example/audio");
    expect(() => validateVoice(next)).not.toThrow();
  } finally {
    await rm(dir, {recursive:true, force:true});
  }
});

it("rejects empty and corrupt originals before submission", async () => {
  vi.stubGlobal("fetch", async () => new Response(""));
  await expect(prepareSalesbotVoice("w", "w/empty", "https://storage.example/file")).rejects.toThrow("vazio");
  vi.stubGlobal("fetch", async () => new Response("invalid"));
  await expect(prepareSalesbotVoice("w", "w/invalid", "https://storage.example/file")).rejects.toThrow("converter");
});
