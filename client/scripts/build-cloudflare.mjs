import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const clientRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outputDir = resolve(clientRoot, 'dist');
const expectedOutputDir = join(clientRoot, 'dist');

if (outputDir !== expectedOutputDir || relative(clientRoot, outputDir).split(sep)[0] !== 'dist') {
  throw new Error('Refusing to build outside client/dist.');
}

const excludedDirectories = new Set(['dist', 'functions', 'netlify', 'node_modules', 'scripts']);
const shouldCopy = (sourcePath) => {
  const pathFromRoot = relative(clientRoot, sourcePath);
  if (!pathFromRoot) return true;

  const segments = pathFromRoot.split(sep);
  const name = basename(sourcePath);
  if (segments.some((segment) => excludedDirectories.has(segment))) return false;
  if (name === 'README.md' || name === '.gitignore') return false;
  if (name === 'config.local.js' || name.endsWith('.secret.js')) return false;
  if (name === '.env' || name.startsWith('.env.')) return false;
  return true;
};

rmSync(outputDir, { recursive: true, force: true });
mkdirSync(outputDir, { recursive: true });

for (const entry of readdirSync(clientRoot)) {
  const sourcePath = join(clientRoot, entry);
  if (!shouldCopy(sourcePath)) continue;
  cpSync(sourcePath, join(outputDir, entry), { recursive: true, filter: shouldCopy });
}

console.log(`Cloudflare Pages assets built in ${outputDir}`);
