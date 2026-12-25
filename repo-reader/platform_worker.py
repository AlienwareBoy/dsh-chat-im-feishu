"""Execute one authenticated action using only the pinned agent workspace credential."""
import importlib.util
import json
import sys
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, build_opener, ProxyHandler

ROOT = Path(__file__).resolve().parent
def sibling(name, filename):
    spec = importlib.util.spec_from_file_location(name, ROOT / filename)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

detect = sibling('detection', 'check-access.py')
ops = sibling('platform_ops', 'platform_ops.py')


def execute(job):
    gitee = job['provider'] == 'Gitee'
    ops.require(gitee or job['provider']=='GitLab')
    origin, filename = (('https://gitee.com', 'gitee.token' if job['primary'] else 'gitee-sub.token')
                        if gitee else detect.gitlab_source(job['origin']))
    ops.require(job['host']==origin.split('//')[1], 'REPO_ACCOUNT_CHANGED')
    try:
        token = detect.workspace_token(job['workspace'],filename)
    except (OSError, ValueError):
        raise ops.Rejected('REPO_CREDENTIAL_MISSING')
    auth = {'Authorization':'Bearer '+token} if gitee else {'PRIVATE-TOKEN':token}
    base = origin + ('/api/v5' if gitee else '/api/v4')
    opener = build_opener(ProxyHandler({}), detect.NoRedirect)
    end = time.monotonic()+19
    def call(method,path,body):
        remaining = end-time.monotonic()
        ops.require(remaining>0,'REPO_PLATFORM_UNAVAILABLE')
        req = Request(base+path, method=method, headers={**auth,'Accept':'application/json','Content-Type':'application/json'},
                      data=None if body is None else json.dumps(body).encode())
        try:
            with opener.open(req, timeout=remaining) as r:
                data = r.read(2*1024*1024+1)
                ops.require(len(data)<=2*1024*1024,'REPO_RESPONSE_TOO_LARGE')
                return json.loads(data) if data.strip() else {}
        except HTTPError as e:
            code={400:'REPO_INVALID_REQUEST',401:'REPO_UNAUTHORIZED',403:'REPO_FORBIDDEN',404:'REPO_NOT_FOUND',
                  405:'REPO_OPERATION_UNAVAILABLE',409:'REPO_CONFLICT',422:'REPO_REJECTED',429:'REPO_RATE_LIMITED'}.get(e.code)
            raise ops.Rejected(code or ('REPO_WRITE_OUTCOME_UNKNOWN' if method!='GET' else 'REPO_PLATFORM_UNAVAILABLE'))
        except (URLError,OSError,ValueError):
            raise ops.Rejected('REPO_WRITE_OUTCOME_UNKNOWN' if method!='GET' else 'REPO_PLATFORM_UNAVAILABLE')
    identity = call('GET','/user',None)
    who = identity.get('login' if gitee else 'username')
    ops.require(type(identity.get('id')) is int and str(identity['id'])==job['accountId'] and who,'REPO_ACCOUNT_CHANGED')
    platform = ops.Platform(job['provider'],job['args']['repository'],who,call)
    return {'provider':job['provider'],'host':job['host'],'account':who,'accountId':job['accountId'],
            'repository':platform.repo,'result':ops.dispatch(platform,job['name'],job['args'])}


if __name__=='__main__':
    try:
        job=json.loads(sys.stdin.buffer.read(12*1024*1024+1))
        out={'ok':True,'data':execute(job)}
    except ops.Rejected as err:
        out={'ok':False,'error':str(err)}
    except Exception:
        out={'ok':False,'error':'REPO_INVALID_RESPONSE'}
    print(json.dumps(out,ensure_ascii=False))
