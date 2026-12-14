import { build } from 'esbuild'
import { mkdir, readFile } from 'node:fs/promises'
import { writeArtifact } from './write-artifact.mjs'
import { execFileSync } from 'node:child_process'
import { isAbsolute, join, resolve } from 'node:path'
// The isolated stage sets DSH_CONTEXT_BUILD_OUT so a regression build can never
// overwrite the canonical root lib. Default stays `lib` for normal packaging.
const outdir = process.env.DSH_CONTEXT_BUILD_OUT ? resolve(process.env.DSH_CONTEXT_BUILD_OUT) : 'lib'
if (process.env.DSH_CONTEXT_BUILD_OUT) {
  const here = resolve(process.cwd())
  if (outdir === join(here, 'lib') || !isAbsolute(outdir)) throw new Error(`DSH_CONTEXT_BUILD_OUT must be an isolated absolute directory, got ${outdir}`)
}
await mkdir(outdir, { recursive: true })
const rustTarget = resolve(outdir, '..', '.working-set-target')
execFileSync('cargo', ['build', '--manifest-path', 'rust/Cargo.toml', '--locked', '--release',
  '--target', 'wasm32-unknown-unknown', '--target-dir', rustTarget], { stdio: 'inherit' })
const wasm = await readFile(join(rustTarget, 'wasm32-unknown-unknown/release/context_working_set.wasm'))
const server = await build({ write: false, entryPoints: ['src/index.ts', 'src/engine.ts', 'src/compatibility.ts', 'src/policy.ts', 'src/diagnostics.ts', 'src/inspector.ts', 'src/inspector-fold.ts', 'src/typert.ts', 'src/chart-data.ts', 'src/working-set.ts', 'src/compaction-cycles.ts', 'src/history-tools.ts', 'src/archive.ts', 'src/reducer.ts', 'src/tool-results.ts', 'src/efficiency.ts'],
  outdir, platform: 'node', format: 'esm', bundle: true, packages: 'external', target: 'es2022', logLevel: 'warning' })
// zod is not a browser platform seed. Bundle our wire codecs; only the host's
// shared React and UI primitives cross the module-loader boundary.
const result = await build({ write: false, entryPoints: ['src/client.tsx'], outfile: join(outdir, 'client.js'), platform: 'browser', format: 'cjs', bundle: true, external: ['react', 'react/*', 'react-dom', 'react-dom/*', '@deepseek-ai/dsh-client-ui-primitives'], jsx: 'automatic', target: 'es2022', metafile: true, loader: { '.css': 'text' },
  banner: { js: 'window.__ModuleLoader__.load({id:"@missher/dsh-context-manager",factory:(require)=>{var module={exports:{}};var exports=module.exports;' }, footer: { js: 'return module.exports;}});' } })
await mkdir('verification', { recursive: true })
// esbuild records output keys relative to its working directory, so an absolute
// DSH_CONTEXT_BUILD_OUT cannot be used as a literal key. Match the client output.
const clientOutput = Object.keys(result.metafile.outputs).find(key => key === join(outdir, 'client.js') || key.endsWith('/client.js') || key === 'client.js')
if (!clientOutput) throw new Error('client bundle output missing from esbuild metafile')
const clientPath = join(outdir, 'client.js')
const clientSource = result.outputFiles[0].text
let normalizedPathComments = 0
const normalizedClient = clientSource.replace(
  /^\/\/ (?:.*?\/)?node_modules\/\.pnpm\/[^/]+\/node_modules\/((?:@[^/\s]+\/)?[^/\s]+)\/([^\r\n]+)$/gm,
  (_line, packagePath, relativePath) => {
    normalizedPathComments += 1
    return `// ${packagePath}/${relativePath}`
  },
)
if (/node_modules\/\.pnpm\/|(?:\.\.\/)+coordinator\/plugin-cooperation-|candidate-plugin-complete/u.test(normalizedClient)) {
  throw new Error('client bundle contains a local dependency-cache path after normalization')
}
for (const file of server.outputFiles) await writeArtifact(file.path, file.contents)
await writeArtifact(join(outdir, 'working-set.wasm'), wasm)
await writeArtifact(clientPath, normalizedClient)
await writeArtifact('verification/client-build.json', JSON.stringify({ outdir, normalizedPathComments, imports: result.metafile.outputs[clientOutput].imports }, null, 2) + '\n')
