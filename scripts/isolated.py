#!/usr/bin/env python3
"""One local entry for the build, package audit and isolated DSH checks (macOS/Linux)."""
import argparse
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess as sp
import sys
import tarfile
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
MODULES = ROOT / 'node_modules'
MIB = 1024 * 1024
CACHE = Path(os.environ.get('CM_TEST_CACHE', ROOT / '.context-isolated')).expanduser().resolve()
PACKAGE = 'package.json'
INPUTS = ['src', 'rust/src', 'rust/Cargo.toml', 'rust/Cargo.lock', 'scripts/build.mjs',
          'scripts/write-artifact.mjs', 'tsconfig.json', 'tsconfig.client.json', PACKAGE,
          'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'README.md', 'README.en.md', 'LICENSE',
          'THIRD_PARTY_NOTICES.md', 'docs/images', 'COMPATIBILITY.json', 'cordis.patch.yml']
CASES = {'self': 1, 'native': 65, 'types': 8, 'smoke': 16, 'sdk': 16, 'host': 32, 'asar': 16,
         'clock': 50, 'web': 85, 'unit': 135, 'enhanced': 24}
WEB = {'web', 'host', 'clock'}


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def read(path):
    return json.loads(path.read_bytes())


def key(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def digest(path):
    with path.open('rb') as stream:
        h = hashlib.sha256()
        for piece in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(piece)
        return h.hexdigest()


def save(path, value):
    with path.open('x', encoding='utf8') as out:
        json.dump(value, out, ensure_ascii=False, indent=2)
        out.write('\n')


def tree(root):
    root = root.resolve(strict=True)
    if root.is_file():
        return digest(root)
    names = {}
    for base, dirs, files in os.walk(root):
        dirs.sort()
        for name in dirs + files:
            p = Path(base) / name
            leaf = str(p.relative_to(root))
            if p.is_symlink():
                raise RuntimeError(f'Unexpected nested symlink in {root}: {leaf}')
            if p.is_file():
                names[leaf] = digest(p)
    return key(names)


def recipe():
    pkg = read(ROOT / PACKAGE)
    check(pkg['name'] == '@missher/dsh-context-manager', 'Wrong package')
    deps = {}
    for name, version in {**pkg['dependencies'], **pkg['devDependencies']}.items():
        path = (MODULES / name).resolve(strict=True)
        check(read(path / PACKAGE)['version'] == version, f'Dependency version mismatch: {name}')
        deps[name] = tree(path)
    tools = {}
    for cmd in ('node', 'npm', 'rustc', 'cargo'):
        exe = Path(shutil.which(cmd) or cmd).resolve(strict=True)
        tools[cmd] = [digest(exe), sp.check_output([cmd, '--version'], text=True).strip()]
    return dict(schema=1, version=pkg['version'], machine=[sys.platform, platform.machine(), platform.release()],
                tools=tools, deps=deps, inputs={f: tree(ROOT / f) for f in INPUTS})


def host_inputs(cases):
    data = {}
    if WEB.intersection(cases) or {'unit', 'sdk'}.intersection(cases):
        sdk = external('CM_SDK')
        data['sdk'] = {name: tree(sdk / 'node_modules/@deepseek-ai' / name)
                       for name in ('dsh', 'dsh-app-boot', 'dsh-agent-loop', 'dsh-api-session-controller',
                                    'dsh-official-bundles', 'dsh-agent', 'dsh-compaction')}
        data['lock'] = {f: digest(sdk / f) for f in ('pnpm-lock.yaml', 'package-lock.json') if (sdk / f).is_file()}
        if WEB.intersection(cases):
            data['client'] = {name: digest(sdk / 'node_modules/@deepseek-ai' / name / 'lib/client.js')
                              for name in ('dsh-client-ui-primitives', 'dsh-client-ui-conversation')}
    if 'unit' in cases:
        data['prior'] = tree(external('DSH_CONTEXT_PREVIOUS_SOURCE').parent)
    if 'asar' in cases:
        data['asar'] = digest(external('CM_ELECTRON_ASAR'))
        data['electron'] = digest(external('CM_ELECTRON'))
    if {'web','clock'}.intersection(cases):
        data['browser'] = digest(external('CM_CHROME'))
        data['playwright'] = tree(external('CM_PLAYWRIGHT').parent)
    if 'enhanced' in cases:
        sdk = external('DSH_ENHANCED_SDK')
        deps=sdk/'node_modules/.pnpm/node_modules/@deepseek-ai'
        data['extensions']={n:tree(deps/n/'lib') for n in ('dsh-agent-loop','dsh-compaction-basic',
            'dsh-compaction-tool-result-pruner','dsh-agent-preset-registry','dsh-app-boot','dsh-typert-registry')}
        data['enhanced'] = [tree(sdk / 'apps/cli/lib'), digest(sdk / 'pnpm-lock.yaml'),
                            sp.check_output(['git','-C',sdk,'rev-parse','HEAD'],text=True).strip()]
    return data


def external(name):
    check(bool(os.environ.get(name)), f'Set {name} before running this suite')
    return Path(os.environ[name]).expanduser().resolve(strict=True)


def verify(archive, folder):
    # Never unpack an arbitrary archive or follow its paths. Compare each
    # regular member to the exact staging tree and reject unexpected content.
    found = {}
    with tarfile.open(archive, 'r:gz') as tar:
        for member in tar:
            name = member.name
            check(member.isfile() and name.startswith('package/') and '..' not in name.split('/')
                  and name[8:] not in found and not name[8:].startswith('/'), f'Invalid package member {name}')
            found[name[8:]] = hashlib.sha256(tar.extractfile(member).read()).hexdigest()
    expected = {str(x.relative_to(folder)): digest(x) for x in folder.rglob('*') if x.is_file()}
    check(found == expected and all(not f.is_symlink() for f in folder.rglob('*')), 'Package content mismatch')
    return found


def reusable(folder, fingerprint):
    for receipt in sorted(folder.glob('*/build.json'), reverse=True):
        stamp = read(receipt)
        root = receipt.parent
        if stamp['input'] != fingerprint:
            continue
        pack = root / stamp['archive']
        check(pack.parent == root and not pack.is_symlink() and digest(pack) == stamp['sha256'],
              f'Archive failed verification: {pack}. Keep it for inspection.')
        check(read(root/'boundary.json')['sha256']==stamp['sha256'], 'Package audit missing or changed')
        check(verify(pack, root / 'package') == stamp['files'], 'Changed build output')
        return root
    return None


def prepare_dir(path):
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    return Path(tempfile.mkdtemp(dir=path, prefix=time.strftime('%Y%m%d-%H%M%S-')))


@contextlib.contextmanager
def lock(path, plan=False):
    if plan and not path.exists():
        yield
        return
    if not plan:
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with path.open('rb' if plan else 'a+b') as fd:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError('An isolated build or test already owns this workspace') from None
        yield


def environment(path, target):
    # Whitelist instead of copying user credentials, NODE_OPTIONS or live profiles.
    env = {k:os.environ[k] for k in ('PATH','LANG','LC_ALL','RUSTUP_HOME','RUSTUP_TOOLCHAIN','CARGO_HOME') if k in os.environ}
    for name, part in [('HOME','home'), ('DSH_HOME','dsh'), ('DSH_AGENTS_HOME','agents'),
                       ('TMPDIR','tmp'), ('XDG_CACHE_HOME','home/cache'), ('XDG_CONFIG_HOME','home/config')]:
        child=path/part
        child.mkdir(parents=True, mode=0o700)
        env[name]=str(child)
    env.setdefault('CARGO_HOME',str(Path.home()/'.cargo'))
    env.setdefault('RUSTUP_HOME',str(Path.home()/'.rustup'))
    env.update(TZ='Asia/Shanghai', DSH_TELEMETRY_DISABLED='1', CARGO_NET_OFFLINE='true',
               DSH_CONTEXT_CARGO_TARGET=str(target), CARGO_TARGET_DIR=str(target),
               CARGO_BUILD_JOBS='1', npm_config_update_notifier='false', TEST_ROOT=str(path))
    return env


def invoke(argv, env, cwd, log):
    with log.open('xb') as f:
        rc=sp.run(argv, cwd=cwd, env=env, stdout=f, stderr=sp.STDOUT).returncode
    check(rc==0, f'{argv[0]} exited {rc}. Inspect {log}')


def build(cache, recipe_data, target):
    base = prepare_dir(cache)
    print('Building',base,flush=True)
    env = environment(base,target)
    stage = base/'package'
    pkg = read(ROOT / PACKAGE)
    for f in [PACKAGE,*pkg['files']]:
        if f=='lib':
            continue
        dst=stage/f
        dst.parent.mkdir(parents=True, exist_ok=True)
        if (ROOT/f).is_dir():
            shutil.copytree(ROOT/f,dst)
        else:
            shutil.copyfile(ROOT/f,dst)
    env.update(DSH_CONTEXT_BUILD_OUT=str(stage/'lib'), CM_BUILD_REPORT=str(base/'client-build.json'))
    invoke(['node','scripts/build.mjs'],env,ROOT,base/'compile.log')
    invoke(['npm','pack','--ignore-scripts','--pack-destination',base,'--silent'],env,stage,base/'pack.log')
    pack,=base.glob('*.tgz')
    files=verify(pack,stage)
    env['CM_BOUNDARY_REPORT']=str(base/'boundary.json')
    invoke(['node','scripts/verify-package-boundary.mjs',pack],env,ROOT,base/'boundary.log')
    check(read(base/'boundary.json')['sha256']==digest(pack),'Unexpected boundary digest')
    check(recipe()==recipe_data, 'Source or toolchain changed during build')
    save(base/'build.json',dict(input=recipe_data,archive=pack.name,sha256=digest(pack),files=files))
    return base


def cases_for(args):
    requested=set(args.cases)
    if requested=={'all'}:
        requested=set(CASES)-{'smoke','sdk'}
    check(requested.issubset(CASES),'Unknown case')
    if 'enhanced' in requested:
        requested.add('unit')
    return [name for name in CASES if name in requested]


def current_size(path):
    return sum((Path(d)/n).lstat().st_size for d,_,names in os.walk(path) for n in names if (Path(d)/n).exists())



def copy_private(src, dest):
    # APFS gives a distinct inode/tree for each mutable profile. Never hardlink it.
    if sys.platform == 'darwin':
        import ctypes
        clone = ctypes.CDLL(None, use_errno=True).clonefile
        if clone(os.fsencode(src), os.fsencode(dest), 1) == 0:
            return
        check(not dest.exists(), f'Partial clone at {dest}')
    shutil.copytree(src, dest)


def shared_zod(spec):
    src=(MODULES/'zod').resolve(strict=True)
    expected=spec['deps']['zod']
    final=CACHE/'readonly'/expected/'zod'
    if not final.exists():
        final.parent.mkdir(parents=True, exist_ok=True)
        copy_private(src,final)
        for path in final.rglob('*'):
            path.chmod(0o555 if path.is_dir() else 0o444)
        final.chmod(0o555)
    check(tree(final)==expected and all(not p.stat().st_mode & 0o222 for p in [final,*final.rglob('*')]),
          'Invalid shared dependency. Retain it for inspection.')
    return final


def workspace(case, artifact, target):
    env=environment(case,target)
    repo=case/'source'
    repo.mkdir()
    (repo/'verification').mkdir()
    for name in ('src','tests','scripts'):
        copy_private(ROOT/name,repo/name)
    for item in (artifact/'package').iterdir():
        if item.is_dir():
            copy_private(item,repo/item.name)
        else:
            shutil.copyfile(item,repo/item.name)
    (repo/'node_modules').symlink_to(MODULES.resolve(),target_is_directory=True)
    return repo,env


def run_one(mode, case, artifact, target, batch):
    stamp=read(artifact/'build.json')
    package=artifact/stamp['archive']
    env=environment(case,target) if mode in WEB or mode in ('native','types','enhanced','self') else None
    log=case/'run.log'
    if mode in WEB:
        shared=shared_zod(stamp['input'])
        folder=case/'dsh/profiles/web/node_modules'
        destination=folder/read(ROOT/PACKAGE)['name']
        destination.parent.mkdir(parents=True)
        copy_private(artifact/'package',destination)
        check(verify(package,destination)==stamp['files'],'Profile differs from original')
        (folder/'zod').symlink_to(shared, target_is_directory=True)
        (case/'work').mkdir()
        env.update(SDK=str(external('CM_SDK')), CM_PACKAGE=str(package), LOCAL_MOCK_ONLY='local-only')
        if mode!='host':
            env.update(CM_CHROME=str(external('CM_CHROME')),CM_PLAYWRIGHT=str(external('CM_PLAYWRIGHT')))
        invoke(['node','web.mjs',mode],env,ROOT/'scripts/isolated',log)
        stop=read(case/'shutdown.json')
        check(stop['code']==0 and stop['hostStopped'] and stop['modelStopped'] and stop['browserClosed']
              and stop['exit']==0 and not stop['signal'], 'Incomplete DSH shutdown')
        check(verify(package,destination)==stamp['files'] and tree(shared)==stamp['input']['deps']['zod'],
              'Case modified its inputs')
    elif mode=='self':
        invoke([sys.executable,'-B','scripts/isolated/check.py'],env,ROOT,log)
    elif mode=='native':
        manifest=['--manifest-path','rust/Cargo.toml']
        invoke(['cargo','fmt',*manifest,'--','--check'],env,ROOT,case/'format.log')
        invoke(['cargo','clippy','--offline','--locked',*manifest,'--all-targets','--','-D','warnings'],env,ROOT,case/'clippy.log')
        invoke(['cargo','test','--offline','--locked',*manifest],env,ROOT,log)
    elif mode=='types':
        for f,out in [('tsconfig.json',case/'server.log'),('tsconfig.client.json',log)]:
            invoke(['node','node_modules/typescript/bin/tsc','--noEmit','-p',f],env,ROOT,out)
    elif mode=='enhanced':
        env.update(DSH_ENHANCED_SDK=str(external('DSH_ENHANCED_SDK')), CM_PACKAGE=str(package),
                   CM_UNIT_LOG=str(batch/'unit/run.log'))
        invoke(['node','scripts/isolated/enhanced.mjs'],env,ROOT,log)
    else:
        repo,env=workspace(case,artifact,target)
        cmd=['node','--experimental-import-meta-resolve','--test','--test-concurrency=2']
        if mode=='unit':
            env.update(NODE_OPTIONS='--experimental-import-meta-resolve',
                       DSH_CONTEXT_PREVIOUS_SOURCE=str(external('DSH_CONTEXT_PREVIOUS_SOURCE')),
                       DSH_CONTEXT_030_HOST=str(external('CM_SDK')/'node_modules/@deepseek-ai/dsh'),
                       DSH_CONTEXT_HOST_INTEGRATION='1', DSH_CONTEXT_HOST_REQUIRE_RC4='1',
                       DSH_CONTEXT_HOST_SOURCE='node_modules/@deepseek-ai/dsh-app-boot')
            cmd.extend(sorted(str(f.relative_to(repo)) for f in (repo/'tests').glob('*.test.mjs')))
        elif mode=='sdk':
            env['DSH_CONTEXT_030_HOST'] = str(external('CM_SDK') / 'node_modules/@deepseek-ai/dsh')
            cmd.append('tests/host-030.test.mjs')
        elif mode=='smoke':
            cmd.extend('tests/'+v+'.test.mjs' for v in ('context-v3','working-set-wasm','session-cost'))
        elif mode=='asar':
            cmd=[external('CM_ELECTRON'),'--test','tests/startup-guard.test.mjs']
            env.update(ELECTRON_RUN_AS_NODE='1',DSH_CONTEXT_ASAR_ANCHOR=str(external('CM_ELECTRON_ASAR')/'package.json'))
        invoke(cmd,env,repo,log)


def results(batch,cases):
    # An SDK capability skip is still a skip until a matching *named* test
    # passes in its compatible runtime, using the very same package.
    passed=set()
    skipped=set()
    totals={}
    for name in ['unit','smoke','sdk','enhanced','asar']:
        if name not in cases:
            continue
        text=(batch/name/('enhanced.log' if name=='enhanced' else 'run.log')).read_text()
        counts={k:int(v) for k,v in re.findall(r'^ℹ (tests|pass|fail|skipped|cancelled|todo) (\d+)$',text,re.M)}
        check(counts.get('pass',0)>0 and counts['tests']==counts['pass']+counts['skipped']
              and all(counts[k]==0 for k in ('fail','cancelled','todo')),f'Incomplete {name} report')
        check(name=='unit' or counts['skipped']==0, f'Unexpected skip in {name}')
        for line in text.splitlines():
            if line.startswith(('✔ ','﹣ ')):
                title=re.sub(r' \([0-9.]+ms\)(?: # .*)?$', '',line[2:])
                (skipped if line.startswith('﹣ ') else passed).add(title)
        totals[name]=counts
    pending=sorted(skipped-passed)
    if 'unit' in cases:
        check(len(skipped)==totals['unit']['skipped'],'Unrecognized skip records')
        if {'enhanced','asar'}.issubset(cases):
            check(not pending, f'Missing coverage: {pending}')
    if pending:
        print('Remaining skips:',len(pending), '(use all for full coverage)')
    return dict(totals=totals,remaining=pending)


def run_cases(cases,suite,artifact,target,retest):
    stamp=read(artifact/'build.json')
    suite.update(sha256=stamp['sha256'],build=key(stamp['input']))
    location=CACHE/'runs'/key(suite)
    if not retest:
        for old in location.glob('*/passed.json'):
            record=read(old)
            if record.get('input')==suite and record.get('coverage')==results(old.parent,cases) and all((old.parent/n/'run.log').is_file() and
                    digest(old.parent/n/'run.log')==record.get('logs',{}).get(n) for n in cases):
                print('No new tests executed. Identical successful suite:',old,'Use --retest for fresh evidence.')
                return
    batch=prepare_dir(location)
    save(batch/'intent.json',suite)
    print('Fresh isolated run',batch,flush=True)
    for name in cases:
        print('Running',name,flush=True)
        case=batch/name
        case.mkdir()
        run_one(name,case,artifact,target,batch)
    coverage=results(batch,cases)
    check(tree(ROOT/'tests')==suite['tests'] and tree(ROOT/'scripts')==suite['runner']
          and recipe()==stamp['input'] and host_inputs(cases)==suite['host'], 'Inputs changed during run')
    check(digest(artifact/stamp['archive'])==stamp['sha256'], 'Archive changed during run')
    save(batch/'passed.json',dict(input=suite,coverage=coverage,logs={n:digest(batch/n/'run.log') for n in cases}))
    print('New tests passed:',','.join(cases))


def main():
    arg=argparse.ArgumentParser()
    arg.add_argument('cases',nargs='*',metavar='CASE',help='all, '+', '.join(CASES))
    arg.add_argument('--run',action='store_true',help='Execute. Without this flag print a read-only plan.')
    arg.add_argument('--retest',action='store_true',help='Explicit fresh run even for identical successful inputs')
    arg.add_argument('--budget-mib',type=int,default=1024,help='Upper limit on projected workspace size')
    args=arg.parse_args()
    cases=cases_for(args)
    with lock(CACHE/'active.lock',not args.run):
        spec=recipe()
        target=CACHE/'incremental'/key([spec['tools'],spec['machine']])
        build_root=CACHE/'builds'/key(spec)
        artifact=reusable(build_root,spec)
        context=host_inputs(cases)
        suite=dict(cases=cases,host=context,tests=tree(ROOT/'tests'),runner=tree(ROOT/'scripts'),
                   python=platform.python_version(),toolchain=spec['tools'],parameters={'concurrency':2,'tz':'Asia/Shanghai'})
        estimated=(0 if artifact else 50)+sum(CASES[c] for c in cases)
        used=current_size(CACHE) if CACHE.exists() else 0
        print('Build key',key(spec),'estimated additional MiB',estimated,'used MiB',round(used/MIB,1),flush=True)
        print('Verified artifact' if artifact else 'New build needed',artifact or '', 'cases:', ','.join(cases),flush=True)
        if not args.run:
            return
        check(used+estimated*MIB<=args.budget_mib*MIB and shutil.disk_usage(CACHE).free>estimated*MIB,
              'Projected usage exceeds the workspace limit or free space. Inspect previous runs first.')
        if not artifact:
            artifact=build(build_root,spec,target)
        if cases:
            run_cases(cases,suite,artifact,target,args.retest)
        print('Package',artifact/read(artifact/'build.json')['archive'])


if __name__=='__main__':
    os.umask(0o077)
    main()
