"""Integration contract: trusted workspace token -> identity -> platform CRUD and MR requests."""
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from urllib.error import HTTPError
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'repo-reader'))
import platform_worker as worker


class BoundPlatform(unittest.TestCase):
    def setUp(self):
        root=tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.workspace=Path(root.name)
        secrets=self.workspace/'.secrets'
        secrets.mkdir(mode=0o700)
        for filename in ('gitee-sub.token','gitlab.com.token'):
            path=secrets/filename
            path.write_text('local-fixture')
            path.chmod(0o600)

    def perform(self,provider,name,args,responses,account='7'):
        self.calls=[]
        host='gitee.com' if provider=='Gitee' else 'gitlab.com'
        data=[{'id':7,'login':'team','username':'team'},*responses]
        calls=self.calls
        class LocalPlatform:
            def open(self,req,timeout):
                calls.append((req.method,req.full_url,json.loads(req.data) if req.data else None))
                assert req.full_url.startswith('https://'+host+'/api/')
                assert 'fixture' not in req.full_url
                value=data.pop(0)
                if isinstance(value,int):
                    raise HTTPError(req.full_url,value,'',{},None)
                return io.BytesIO(json.dumps(value).encode())
        job={'provider':provider,'origin':'https://gitlab.com','primary':False,'host':host,'accountId':account,
             'workspace':self.workspace,'name':name,'args':{'repository':'team/repo',**args}}
        with patch.object(worker,'build_opener',return_value=LocalPlatform()):
            return worker.execute(job)['result']

    def test_crud_and_mr_both_providers(self):
        for provider in ('GitLab','Gitee'):
            gl=provider=='GitLab'
            project={'id':10,'name':'Existing display name','default_branch':'main','path_with_namespace':'team/repo'}
            self.assertEqual(self.perform(provider,'repo-create',{},[project])['id'],10)
            self.assertEqual(self.calls[-1][0],'POST')
            permissions={'project_access':{'access_level':30}} if gl else {'pull':True,'push':True,'admin':False}
            meta=self.perform(provider,'repo-get',{},[{**project,'permissions':permissions}])
            self.assertEqual(meta['id'],10)
            self.assertEqual(meta['permissions'],permissions)
            self.perform(provider,'repo-update',{'description':'new'},[project] if gl else [project,project])
            self.assertEqual(self.calls[-1][2], {'description':'new'} if gl else {'description':'new','name':project['name']})
            a={'branch':'feat/work','path':'src/a b.txt','message':'change','content':'','revision':'f'*40}
            self.perform(provider,'repo-file-create',a,[{}])
            self.assertIn('%20',self.calls[-1][1])
            row=self.perform(provider,'repo-read',a,[{'content':'YQ==','encoding':'base64','sha':'a'*40,'last_commit_id':'b'*40}])
            self.assertEqual(row['text'],'a')
            self.assertEqual(row['revision'], ('b' if gl else 'a')*40)
            self.perform(provider,'repo-file-update',a,[{}])
            self.assertEqual(self.calls[-1][2]['last_commit_id' if gl else 'sha'],'f'*40)
            self.perform(provider,'repo-file-delete',a,[{}])
            self.assertEqual(self.calls[-1][0],'DELETE')
            self.perform(provider,'repo-branch-create',{'from':'main','branch':'feat/work'},[{'name':'feat/work'}])
            self.assertEqual(self.calls[-1][2]['branch' if gl else 'branch_name'],'feat/work')
            self.assertEqual(self.perform(provider,'repo-branch-list',{},[[{'name':'main','protected':True}]]),
                             [{'name':'main','protected':True}])
            if gl:
                self.perform(provider,'repo-branch-delete',{'branch':'feat/old','confirm':'feat/old'},[{}])
                self.assertTrue(self.calls[-1][1].endswith('feat%2Fold'))
            self.perform(provider,'repo-mr-create',{'source':'feat/work','target-branch':'main','title':'change'},[{'number':12}])
            self.assertEqual(self.calls[-1][2]['target_branch' if gl else 'base'],'main')
            ident='iid' if gl else 'number'
            self.assertEqual(self.perform(provider,'repo-mr-list',{},[[{ident:12}]]),[{ident:12}])
            self.assertEqual(self.perform(provider,'repo-mr-get',{'number':'12'},[{ident:12}]),{ident:12})
            self.assertEqual(self.perform(provider,'repo-mr-comment',{'number':'12','text':'review ok'},[{'id':9}]),{'id':9})
            self.perform(provider,'repo-mr-close',{'number':'12'},[{'state':'closed'}])
            self.assertEqual(self.calls[-1][2],{'state_event':'close'} if gl else {'state':'closed'})
            self.perform(provider,'repo-mr-merge',{'number':'12'},[{'state':'merged'}])
            self.assertFalse(next(iter(self.calls[-1][2].values())))
            self.perform(provider,'repo-delete',{'confirm':'team/repo'},[{}])
            self.assertEqual(self.calls[-1][0],'DELETE')

    def test_rejections_and_no_retry(self):
        with self.assertRaisesRegex(worker.ops.Rejected,'ACCOUNT_CHANGED'):
            self.perform('Gitee','repo-get',{},[],account='8')
        self.assertEqual(len(self.calls),1)
        with self.assertRaisesRegex(worker.ops.Rejected,'FORBIDDEN'):
            self.perform('GitLab','repo-mr-merge',{'number':'3'},[403])
        self.assertEqual(len(self.calls),2)
        with self.assertRaisesRegex(worker.ops.Rejected,'WRITE_OUTCOME_UNKNOWN'):
            self.perform('Gitee','repo-mr-create',{'source':'dev','target-branch':'main','title':'x'},[502])
        self.assertEqual(len(self.calls),2)
        for name,args in [('repo-delete',{'confirm':'another/repo'}),('repo-read',{'path':'../x','branch':'main'}),
                          ('repo-branch-delete',{'branch':'feat','confirm':'feat'})]:
            with self.assertRaises(worker.ops.Rejected):self.perform('Gitee',name,args,[])
            self.assertEqual(len(self.calls),1)


if __name__=='__main__':
    unittest.main()
