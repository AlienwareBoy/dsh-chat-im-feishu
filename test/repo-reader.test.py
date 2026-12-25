import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'repo-reader'))
import cache
import reader


class ReaderTest(unittest.TestCase):
    def setUp(self):
        t=tempfile.TemporaryDirectory();self.addCleanup(t.cleanup)
        self.root=Path(t.name).resolve(); self.pool=self.root/'cache';self.pool.mkdir()
        self.up=self.root/'git';self.up.mkdir()
        def g(*args):
            return subprocess.check_output(['git','-C',str(self.up),*args],stderr=subprocess.DEVNULL)
        g('init','-b','main');(self.up/'guide.md').write_text('needle\n')
        (self.up/'outside').symlink_to('/some/private/file')
        g('add','.');g('-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','-m','fixture')
        self.g=g;self.calls=[]
        self.cfg={'cacheRoot':str(self.pool),'repositories':{'group/repo':{'url':'https://test.invalid/group/repo.git','branch':'main'}},'bots':{}}
        for x in ('a','b'):
            self.cfg['bots'][x]={'appId':'app'+x,'agent':x,'tokenEnv':x,'actors':['ou_'+x],
                                 'repositories':{'group/repo':{'username':x,'tokenEnv':'git'+x}}}
        env=patch.dict(os.environ,{'a':'a'*64,'b':'b'*64,'gita':'OK','gitb':'DENY'});env.start();self.addCleanup(env.stop)
        real=cache.git
        def transport(args,**kw):
            if kw.get('auth'):
                self.calls.append(args.copy())
                if kw['auth'] not in {cache.base64.b64encode(x).decode() for x in (b'a:OK',b'b:OK',b'control:OWN')}:
                    cache.reject('REPO_UPSTREAM_OR_CONTENT_UNAVAILABLE')
                if args[0]=='ls-remote':
                    return self.g('ls-remote','--refs',str(self.up),args[-1])
                return subprocess.check_output(['git',*(str(self.up) if x==self.cfg['repositories']['group/repo']['url'] else x for x in args)],stderr=subprocess.DEVNULL)
            return real(args,**kw)
        net=patch.object(cache,'git',transport);net.start();self.addCleanup(net.stop)
    def ask(self,op='repo-read',bot='a',**kwargs):
        return reader.dispatch(self.cfg,{'token':bot*64,'app':'app'+bot,'bot':bot,'agent':bot,'actor':'ou_'+bot,
            'name':op,'projects':['group/repo'],'args':{'repository':'group/repo','path':'guide.md','query':'needle',**kwargs}})
    def test_preload_read_search_hit_and_refresh(self):
        sync=self.ask('repo-sync');self.assertEqual(self.ask()['text'],'needle\n')
        self.assertEqual(self.ask('repo-search')['matches'],['guide.md:1:needle'])
        self.assertEqual(sum('fetch' in x for x in self.calls),1)
        self.assertEqual(sum('ls-remote' in x for x in self.calls),3)
        (self.up/'guide.md').write_text('updated');self.g('-c','user.name=t','-c','user.email=t@test.invalid','commit','-am','next')
        self.assertNotEqual(self.ask()['commit'],sync['commit'])
    def test_warm_cache_never_grants_another_principal(self):
        self.ask('repo-sync')
        with self.assertRaises(cache.Denied):self.ask(bot='b')
        with patch.dict(os.environ,{'gitb':'OK'}):
            self.assertEqual(self.ask(bot='b')['text'],'needle\n')
        with self.assertRaises(cache.Denied):self.ask(bot='b')
        self.assertEqual(sum('fetch' in x for x in self.calls),1)
        self.cfg['bots']['a']['repositories']={}
        with self.assertRaises(cache.Denied):self.ask()
    def test_only_registered_listing_readonly_files(self):
        self.assertEqual(self.ask('repo-list')['repositories'],[{'repository':'group/repo','branch':'main'}])
        for p in ['outside','../file','/file','.git/config','missing']:
            with self.subTest(p=p),self.assertRaises(cache.Denied):self.ask(path=p)
        with self.assertRaises(cache.Denied):self.ask('repo-push')
    def test_options_are_probed_and_settings_have_no_read_privilege(self):
        self.assertEqual(self.ask('repo-list',bot='b'),{'repositories':[],'unchecked':1})
        payload={'name':'settings-list','bot':'a','app':'appa','agent':'a','actor':None,
                 'token':'a'*64,'args':{},'projects':['group/repo']}
        self.assertEqual(len(reader.dispatch(self.cfg,payload)['repositories']),1)
        with self.assertRaises(cache.Denied):reader.dispatch(self.cfg,{**payload,'name':'repo-read'})
        with self.assertRaises(cache.Denied):self.ask('repo-read',target='b')

    def test_supervisor_never_borrows_target_git_credentials(self):
        self.cfg['supervisor']={'botId':'ctl','appId':'cli_ctl','agent':'control','actors':['ou_owner'],
                                'tokenEnv':'ctl','repositories':{'group/repo':{'username':'control','tokenEnv':'ctl_up'}}}
        req={'bot':'ctl','app':'cli_ctl','agent':'control','actor':'ou_owner','name':'repo-admin-read',
             'args':{'target':'a','repository':'group/repo','path':'guide.md'},'targetApp':'appa','targetAgent':'a','token':'c'*64}
        with patch.dict(os.environ,{'ctl':'c'*64,'ctl_up':'REVOKED'}):
            with self.assertRaises(cache.Denied):reader.dispatch(self.cfg,req)
            with patch.dict(os.environ,{'ctl_up':'OK'}):
                previous=len(self.calls)
                with self.assertRaisesRegex(cache.Denied,'REPO_ACCESS_DENIED'):reader.dispatch(self.cfg,req)
                self.assertEqual(len(self.calls),previous)
            with patch.dict(os.environ,{'ctl_up':'OWN'}):
                self.assertEqual(reader.dispatch(self.cfg,req)['text'],'needle\n')
                for overrides in [{'actor':'ou_wrong'},{'bot':'a'},{'token':'a'*64},{'name':'repo-select'},{'targetApp':'other'}]:
                    with self.assertRaises(cache.Denied):reader.dispatch(self.cfg,{**req,**overrides})
            with patch.dict(os.environ,{'ctl':'a'*64}):
                with self.assertRaises(cache.Denied):reader.dispatch(self.cfg,{**req,'token':'a'*64})

    def test_wrong_actor_denied_pre_network(self):
        self.cfg['bots']['a']['actors']=['ou_other']
        with self.assertRaises(cache.Denied):self.ask()
        self.assertEqual(self.calls,[])

    def test_selected_branch_must_match_signed_origin_and_allowlist(self):
        self.g('branch','release')
        req={'token':'a'*64,'app':'appa','agent':'a','bot':'a','actor':'ou_a','name':'repo-read',
             'args':{'repository':'group/repo','path':'guide.md'},'choice':{'host':'test.invalid','branch':'release'}}
        with self.assertRaisesRegex(cache.Denied,'REPO_BRANCH_NOT_GRANTED'):reader.dispatch(self.cfg,req)
        self.cfg['bots']['a']['repositories']['group/repo']['branches']=['release']
        self.assertEqual(reader.dispatch(self.cfg,req)['branch'],'release')
        req['choice']['host']='other.invalid'
        with self.assertRaises(cache.Denied):reader.dispatch(self.cfg,req)

if __name__=='__main__':unittest.main()
