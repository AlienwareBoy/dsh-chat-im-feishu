"""Read committed blobs from an operator-owned, private, bare Git cache."""
import base64
import hashlib
import fcntl
import os
import re
import selectors
import signal
import subprocess
import time
from pathlib import Path
from urllib.parse import urlsplit


class Denied(Exception):
    pass


def reject(code='REPO_ACCESS_DENIED'):
    raise Denied(code)


def git(args, *, auth=None, max_bytes=196608, allow_empty=False, timeout=18):
    env = {'PATH': '/usr/bin:/bin', 'HOME': '/nonexistent', 'LC_ALL': 'C',
           'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': '/dev/null',
           'GIT_TERMINAL_PROMPT': '0', 'GIT_ALLOW_PROTOCOL': 'https',
           'GIT_LITERAL_PATHSPECS': '1', 'GIT_NO_REPLACE_OBJECTS': '1'}
    if auth:
        env.update(GIT_CONFIG_COUNT='1', GIT_CONFIG_KEY_0='http.extraHeader',
                   GIT_CONFIG_VALUE_0='Authorization: Basic ' + auth)
    cmd = ['git', '-c', 'core.hooksPath=/dev/null', '-c', 'http.followRedirects=false',
           '-c', 'http.sslVerify=true', '-c', 'credential.helper=', '-c', 'gc.auto=0', *args]
    with subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, env=env, start_new_session=True) as proc:
        try:
            end = time.monotonic() + timeout
            data = bytearray()
            with selectors.DefaultSelector() as sel:
                sel.register(proc.stdout, selectors.EVENT_READ)
                while True:
                    if not sel.select(max(0, end-time.monotonic())) or time.monotonic() > end:
                        reject('REPO_TIMEOUT')
                    block = os.read(proc.stdout.fileno(), 16384)
                    if not block:
                        break
                    data.extend(block)
                    if len(data) > max_bytes:
                        reject('REPO_RESULT_TOO_LARGE')
            code = proc.wait(timeout=max(.01, end-time.monotonic()))
            if code and not (allow_empty and code == 1 and not data):
                reject('REPO_UPSTREAM_OR_CONTENT_UNAVAILABLE')
            return bytes(data)
        finally:
            if proc.poll() is None:
                os.killpg(proc.pid, signal.SIGKILL)


def upstream(repo, secret, timeout=18):
    url, branch = repo['url'], repo['branch']
    u = urlsplit(url)
    if (u.scheme != 'https' or not u.hostname or u.username or u.password or u.query or u.fragment or
            not re.fullmatch(r'(?:/[a-zA-Z0-9_][\w.-]*){2,8}', u.path, re.ASCII) or
            not re.fullmatch(r'[a-zA-Z0-9_][a-zA-Z0-9_./-]{0,128}', branch) or
            any(p in ('', '.', '..') for p in branch.split('/')) or '..' in branch):
        reject('REPO_CONFIG_INVALID')
    # Always ask the upstream as this grant, including when another bot warmed the same cache.
    source = 'refs/heads/' + branch
    auth = base64.b64encode((repo['username'] + ':' + secret).encode()).decode()
    ref = git(['ls-remote','--exit-code','--refs',url,source],auth=auth,timeout=timeout).decode().split()
    if len(ref) != 2 or ref[1] != source or not re.fullmatch(r'[a-f0-9]{40}|[a-f0-9]{64}',ref[0]):
        reject('REPO_UPSTREAM_OR_CONTENT_UNAVAILABLE')
    return url,source,auth,ref[0]


def sync(root, repo, secret):
    url,source,auth,oid=upstream(repo,secret)
    bare = root / hashlib.sha256(url.encode()).hexdigest()
    with (root / (bare.name+'.lock')).open('a') as lock:
        try:
            fcntl.flock(lock,fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            reject('REPO_SYNC_BUSY')
        return materialize(bare,root,url,source,auth,oid)


def materialize(bare,root,url,source,auth,oid):
    if not bare.exists():
        git(['init','--bare','--template=',str(bare)])
    if bare.is_symlink() or bare.resolve().parent != root:
        reject('REPO_CONFIG_INVALID')
    args = ['--git-dir', str(bare)]
    # Missing objects must come from the authorized remote, never from a working tree.
    have = git([*args,'for-each-ref','--format=%(objectname)',source]).decode().strip()
    if have != oid:
        git([*args,'fetch','--quiet','--depth=1','--no-tags','--no-recurse-submodules',url,'+'+source+':'+source],auth=auth)
        if git([*args,'rev-parse',source]).decode().strip() != oid:
            reject('REPO_BRANCH_CHANGED')
    return bare, oid


def query(bare, commit, name, args):
    cmd = ['--git-dir',str(bare)]
    if name == 'repo-sync':
        return {}
    if name == 'repo-read':
        path = args.get('path')
        if (not isinstance(path,str) or len(path) > 512 or '\\' in path or
                any(ord(c)<32 or ord(c)==127 for c in path) or
                any(p in ('','.','..') or p.lower()=='.git' for p in path.split('/'))):
            reject('REPO_INVALID_PATH')
        entry = git([*cmd,'ls-tree','-z',commit,'--',path])
        info, _, exact = entry.partition(b'\t')
        if exact != path.encode()+b'\0' or not re.fullmatch(rb'100(?:644|755) blob [a-f0-9]{40,64}',info):
            reject('REPO_FILE_UNAVAILABLE')
        oid=info.split()[2].decode()
        if int(git([*cmd,'cat-file','-s',oid])) > 65536:
            reject('REPO_RESULT_TOO_LARGE')
        content=git([*cmd,'cat-file','blob',oid])
        if b'\0' in content:
            reject('REPO_BINARY')
        try:
            return {'path':path,'text':content.decode()}
        except UnicodeDecodeError:
            reject('REPO_BINARY')
    if name == 'repo-search':
        q=args.get('query')
        if not isinstance(q,str) or not q.strip() or len(q)>160 or any(ord(c)<32 for c in q):
            reject('REPO_INVALID_QUERY')
        data=git([*cmd,'grep','--no-textconv','-I','-F','-n','-e',q,commit,'--'],
                 allow_empty=True,max_bytes=131072).decode(errors='replace').splitlines()
        return {'matches':[s.removeprefix(commit+':')[:512] for s in data[:100]],'truncated':len(data)>100 or any(len(s)>len(commit)+513 for s in data[:100])}
    reject()
