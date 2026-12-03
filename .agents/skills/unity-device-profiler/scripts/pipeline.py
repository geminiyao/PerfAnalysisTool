"""Local dependency checks, raw conversion, and optional unified PerfProfile build."""
from pathlib import Path
from datetime import datetime
import argparse,json,os,shutil,subprocess

DEFAULT_REPO=Path('K:/AI/PerfAnalysisTool_Codebuddy')
DEFAULT_UNITY=Path('G:/AOEYZ_Trunk/UnityEditorWin/WindowsEditor/Unity.exe')


def required(path):
    path=Path(path).resolve()
    if not path.exists():raise FileNotFoundError(path)
    return path


def doctor(args):
    repo=Path(args.repo).resolve()
    entries={'repo':repo,'converter':repo/'unity-converter','unity':Path(args.unity),
             'tsx':repo/'web/node_modules/tsx/dist/cli.mjs',
             'buildProfile':repo/'.claude/skills/unity-profiler-analysis/scripts/build-profile.ts'}
    result={'paths':{k:{'path':str(p),'exists':p.exists()} for k,p in entries.items()},'node':shutil.which('node')}
    if args.adb:
        adb=required(args.adb)
        result['adbDevices']=subprocess.run([str(adb),'devices','-l'],capture_output=True,text=True,encoding='utf-8',errors='replace',timeout=15,check=True).stdout
    print(json.dumps(result,ensure_ascii=False,indent=2))


def convert(args):
    repo=required(args.repo);unity=required(args.unity);project=required(repo/'unity-converter')
    raws=[required(p) for p in args.input]
    if len(set(raws))!=len(raws):raise ValueError('Duplicate raw inputs')
    for p in raws:
        if p.suffix.lower()!='.raw':raise ValueError(f'Expected raw: {p}')
        if p.with_suffix('.pdata').exists():raise FileExistsError(f'Existing pdata retained; analyze it or use a fresh raw copy: {p.with_suffix(".pdata")}')
        if '\n' in str(p) or '\r' in str(p):raise ValueError('Manifest paths cannot contain newlines')
    if (project/'Temp/UnityLockfile').exists():raise RuntimeError('unity-converter has a UnityLockfile. Check the owning editor; do not close another task automatically.')
    logs=Path(args.out_log_dir).resolve();logs.mkdir(parents=True,exist_ok=True)
    stamp=datetime.now().strftime('%Y%m%d_%H%M%S_%f')
    manifest=logs/f'convert-{stamp}.txt';manifest.write_text('\n'.join(map(str,raws))+'\n',encoding='utf-8')
    log=logs/f'convert-{stamp}.log';ulog=logs/f'unity-{stamp}.log'
    env=os.environ.copy();env['RAW_TO_PDATA_MANIFEST']=str(manifest);env['RAW_TO_PDATA_LOG']=str(log)
    command=[str(unity),'-batchmode','-nographics','-projectPath',str(project),'-executeMethod','AOE.Editor.Performance.RawToPdataBatchmode.ConvertManifest','-quit','-logFile',str(ulog)]
    lock=project/'.codex-profiler-converter.lock'
    fd=os.open(lock,os.O_CREAT|os.O_EXCL|os.O_WRONLY)
    try:
        os.write(fd,str(os.getpid()).encode());os.close(fd)
        with (logs/f'process-{stamp}.log').open('w',encoding='utf-8') as stream:
            result=subprocess.run(command,env=env,stdout=stream,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0)
        missing=[str(p.with_suffix('.pdata')) for p in raws if not p.with_suffix('.pdata').is_file() or p.with_suffix('.pdata').stat().st_size==0]
        report={'returncode':result.returncode,'manifest':str(manifest),'unityLog':str(ulog),'missing':missing}
        print(json.dumps(report,ensure_ascii=False,indent=2))
        if result.returncode or missing:raise RuntimeError('Conversion failed; retain logs and partial outputs for inspection')
    finally:
        lock.unlink(missing_ok=True)


def build(args):
    repo=required(args.repo);input_path=required(args.input);out=Path(args.out).resolve()
    if out.exists() and any(out.iterdir()):raise FileExistsError('Use a fresh analysis directory; existing outputs are retained')
    out.mkdir(parents=True,exist_ok=True)
    node=shutil.which('node')
    if not node:raise RuntimeError('Node.js is unavailable')
    tsx=required(repo/'web/node_modules/tsx/dist/cli.mjs')
    script=required(repo/'.claude/skills/unity-profiler-analysis/scripts/build-profile.ts')
    with (out/'build-profile.log').open('w',encoding='utf-8') as log:
        subprocess.run([node,str(tsx),str(script),'--input',str(input_path),'--target-fps',str(args.target_fps),'--out-dir',str(out)],cwd=repo,stdout=log,stderr=subprocess.STDOUT,check=True)
    print(required(out/'unity-profile-summary.json'))


def main():
    p=argparse.ArgumentParser(description=__doc__);subs=p.add_subparsers(dest='command',required=True)
    for name in ('doctor','convert','build'):
        q=subs.add_parser(name);q.add_argument('--repo',default=str(DEFAULT_REPO))
        if name in ('doctor','convert'):q.add_argument('--unity',default=str(DEFAULT_UNITY))
        if name=='doctor':q.add_argument('--adb')
        if name=='convert':q.add_argument('--input',nargs='+',required=True);q.add_argument('--out-log-dir',required=True)
        if name=='build':q.add_argument('--input',required=True);q.add_argument('--out',required=True);q.add_argument('--target-fps',type=float,required=True)
    a=p.parse_args()
    if a.command=='build' and a.target_fps<=0:p.error('target-fps must be positive')
    {'doctor':doctor,'convert':convert,'build':build}[a.command](a)


if __name__=='__main__':main()
