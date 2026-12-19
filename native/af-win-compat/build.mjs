import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('af-win-compat requires 64-bit Windows');
}
const destination = process.argv[2];
if (!destination || !path.isAbsolute(destination) || !existsSync(destination) || !statSync(destination).isDirectory()) {
  throw new Error('usage: node native/af-win-compat/build.mjs <existing ABSOLUTE approved output folder>');
}
const source = path.join(path.dirname(fileURLToPath(import.meta.url)), 'Program.cs');
const out = path.join(destination, 'af.exe');
if (existsSync(out)) throw new Error('Refusing to overwrite an existing executable: ' + out);
const csc = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
if (!existsSync(csc)) throw new Error('No Windows .NET Framework 4.x x64 C# compiler found');
const proc = spawn(csc, ['/nologo', '/optimize+', '/platform:x64', '/r:System.Drawing.dll', `/out:${out}`, source],
  { windowsHide: true, shell: false });
let capture = '';
proc.stdout.on('data', chunk => capture += chunk.toString('utf8'));
proc.stderr.on('data', chunk => capture += chunk.toString('utf8'));
const exit = await new Promise((resolve, reject) => {
  proc.on('error', reject);
  proc.on('close', resolve);
});
if (exit !== 0 || !existsSync(out)) throw new Error(`C# compiler failed (${exit}): ${capture}`);
const hash = createHash('sha256');
for await (const chunk of createReadStream(out)) hash.update(chunk);
console.log(`Built independent Windows .NET renderer: ${out}\nSHA256=${hash.digest('hex')}\nNOT an upstream AndrewFrames binary`);
