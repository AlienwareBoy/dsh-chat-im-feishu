"""Unix-socket repository reader. Run as a separate unprivileged service account."""
import argparse
import hmac
import json
import os
import re
import socketserver
import stat
from pathlib import Path

import time
from cache import Denied, query, reject, sync, upstream


def check_principal(config, req, grant, settings):
    if not grant or not all(isinstance(req.get(k),str) for k in ('token','app','agent','name')):
        reject()
    expected=os.environ.get(grant['tokenEnv'],'')
    principals=list(config['bots'].values())+([config['supervisor']] if config.get('supervisor') else [])
    if (not re.fullmatch('[a-f0-9]{64}',expected) or
            sum(os.environ.get(g['tokenEnv'])==expected for g in principals)!=1 or
            not hmac.compare_digest(expected,req['token']) or grant['appId']!=req['app'] or grant['agent']!=req['agent']):
        reject()
    actor=req.get('actor')
    if settings:
        if actor is not None: reject()
    elif (not isinstance(actor,str) or not re.fullmatch(r'ou_[a-zA-Z0-9_-]+',actor) or
          not isinstance(grant.get('actors'),list) or actor not in grant['actors']):
        reject()


def source_for(config, grant, slug):
    if not isinstance(slug,str) or slug not in grant['repositories'] or slug not in config['repositories']:
        reject()
    credential=grant['repositories'][slug]
    secret=os.environ.get(credential['tokenEnv'])
    if not secret: reject('REPO_CREDENTIAL_MISSING')
    return {**config['repositories'][slug],'username':credential['username']},secret


def dispatch(config, req, *, synchronize=sync):
    name=req['name']; args=req.get('args',{})
    admin=name in ('repo-admin-list','repo-admin-read','repo-admin-search')
    settings=name in ('settings-list','settings-probe')
    if 'target' in args and not admin: reject()
    grant=config.get('supervisor') if admin else config['bots'].get(req.get('bot'))
    if admin and (not grant or grant.get('botId')!=req.get('bot') or grant.get('agent')!='control'):
        reject()
    check_principal(config,req,grant,settings)
    if admin and name=='repo-admin-list':
        return {'bots':[{'bot':bot,'agent':g['agent'],'app':g['appId'],
                'repositories':[{'repository':s,'branch':config['repositories'][s]['branch']}
                                 for s in sorted(g['repositories']) if s in config['repositories']]}
                for bot,g in config['bots'].items()]}
    if not admin and ('target' in args or 'targetApp' in req or 'targetAgent' in req):
        reject()
    if name in ('repo-list','settings-list'):
        registered=req.get('projects')
        if not isinstance(registered,list) or len(registered)>128:
            reject()
        rows=[]; unchecked=0; end=time.monotonic()+16
        for slug in sorted(grant['repositories']):
            if slug not in registered: continue
            try:
                if time.monotonic()>=end: reject('REPO_TIMEOUT')
                spec,secret=source_for(config,grant,slug)
                upstream(spec,secret,timeout=min(4,max(.05,end-time.monotonic())))
                rows.append({'repository':slug,'branch':spec['branch']})
            except Denied:
                unchecked+=1
        return {'repositories':rows,'unchecked':unchecked}
    if name not in ('repo-read','repo-search','repo-sync','repo-probe','settings-probe','repo-admin-read','repo-admin-search'):
        reject()
    slug=args.get('repository')
    if admin:
        target=config['bots'].get(args.get('target'))
        if not target or target['appId']!=req.get('targetApp') or target['agent']!=req.get('targetAgent') or slug not in target['repositories']:
            reject()
        # A misconfigured control grant must not alias a child bot's upstream credential.
        ctl_ref=grant.get('repositories',{}).get(slug,{}).get('tokenEnv')
        ctl_secret=os.environ.get(ctl_ref) if ctl_ref else None
        if not ctl_secret: reject('REPO_CREDENTIAL_MISSING')
        if any(os.environ.get(child['tokenEnv'])==ctl_secret
               for bot in config['bots'].values() for child in bot['repositories'].values()):
            reject()
        # The supervisor has independent Git credentials. No fallback to the target account.
        name=name.replace('repo-admin-','repo-')
    spec,secret=source_for(config,grant,slug)
    choice = req.get('choice')
    if choice is not None:
        from urllib.parse import urlsplit
        u = urlsplit(spec['url'])
        if (admin or not isinstance(choice,dict) or u.hostname != choice.get('host') or
                u.path.lstrip('/').removesuffix('.git') != slug or u.port not in (None,443)):
            reject()
        branch = choice.get('branch')
        if branch not in [spec['branch'], *grant['repositories'][slug].get('branches',[])]:
            reject('REPO_BRANCH_NOT_GRANTED')
        spec={**spec,'branch':branch}
    if name in ('settings-probe','repo-probe'):
        return {'repository':slug,'branch':spec['branch'],'commit':upstream(spec,secret)[3]}
    bare,commit=synchronize(Path(config['cacheRoot']),spec,secret)
    return {'repository':slug,'branch':spec['branch'],'commit':commit,
            **({'host':choice['host']} if choice is not None else {}),**query(bare,commit,name,args)}


def load_config(path):
    st=path.lstat()
    if not stat.S_ISREG(st.st_mode) or st.st_uid not in (0,os.getuid()) or st.st_mode & 0o022:
        reject('REPO_CONFIG_INVALID')
    return json.loads(path.read_text())


def private_root(initial):
    os.umask(0o077)
    root=Path(initial['cacheRoot'])
    if os.getuid()==0 or os.getuid()==initial['hostUid'] or not root.is_absolute() or root.resolve()!=root:
        reject('REPO_ISOLATION_REQUIRED')
    root.mkdir(mode=0o700,exist_ok=True)
    if root.stat().st_uid != os.getuid() or root.stat().st_mode & 0o077:
        reject('REPO_ISOLATION_REQUIRED')
    return root


def serve(path):
    initial=load_config(path)
    private_root(initial)
    address=Path(initial['socket'])
    root=Path(initial['cacheRoot'])
    if not address.is_absolute() or address.parent.resolve()!=address.parent or address.parent.stat().st_uid!=os.getuid() or address.parent.stat().st_mode & 0o022:
        reject('REPO_ISOLATION_REQUIRED')

    class Handler(socketserver.StreamRequestHandler):
        def handle(self):
            self.request.settimeout(5)
            try:
                raw=self.rfile.readline(32769)
                if len(raw)>32768 or not raw.endswith(b'\n'):
                    reject()
                cfg=load_config(path)
                if cfg['cacheRoot']!=str(root) or cfg['hostUid']!=initial['hostUid']:
                    reject('REPO_CONFIG_INVALID')
                req=json.loads(raw)
                result=dispatch(cfg,req)
                # If operations rotated or withdrew this grant in flight, discard the result.
                latest=load_config(path)
                if latest!=cfg:
                    reject('REPO_POLICY_CHANGED')
                out={'ok':True,'data':result}
            except Denied as e:
                out={'ok':False,'error':str(e)}
            except Exception:
                out={'ok':False,'error':'REPO_READER_UNAVAILABLE'}
            self.wfile.write(json.dumps(out,ensure_ascii=False).encode()+b'\n')

    # Never unlink an unknown/live socket on startup.
    with socketserver.UnixStreamServer(str(address),Handler) as server:
        os.chmod(address,0o660)
        try:
            server.serve_forever()
        finally:
            address.unlink(missing_ok=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('config',type=Path)
    parser.add_argument('--preload',nargs=2,metavar=('BOT_ID','REPOSITORY'))
    opts=parser.parse_args()
    if opts.preload:
        cfg=load_config(opts.config);root=private_root(cfg)
        bot,slug=opts.preload
        grant=cfg['bots'][bot]['repositories'][slug]
        spec={**cfg['repositories'][slug],'username':grant['username']}
        _,commit=sync(root,spec,os.environ[grant['tokenEnv']]);print(slug,commit)
    else:
        serve(opts.config)
