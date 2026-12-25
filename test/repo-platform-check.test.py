import importlib.util
import os
import tempfile
import unittest
from pathlib import Path
from urllib.error import HTTPError

spec = importlib.util.spec_from_file_location('detection',Path(__file__).resolve().parents[1]/'repo-reader/check-access.py')
d = importlib.util.module_from_spec(spec)
spec.loader.exec_module(d)

class PlatformCheck(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root=Path(temp.name).resolve()
        self.folder=self.root/'.secrets'
        self.folder.mkdir(mode=0o700)
        self.secret=self.folder/'gitee-sub.token'
        self.secret.write_text('fixture')
        self.secret.chmod(0o600)

    def gitee(self,fetch):
        return d.inspect_provider(self.root,'Gitee','https://gitee.com',self.secret.name,fetch)

    def test_pages_levels_and_no_secret_output(self):
        calls=[]
        def page(url,headers,timeout):
            calls.append(url); self.assertEqual(headers,{'Authorization':'Bearer fixture'})
            self.assertNotIn('fixture',url)
            if url.endswith('/user'):return {'login':'agent','id':1}
            return [{'full_name':'x/repo'+str(i)} for i in range(100)] if len(calls)==2 else [{'full_name':'x/last','default_branch':'trunk'}]
        result=self.gitee(page)
        self.assertEqual(len(calls),3);self.assertEqual(len(result['repositories']),101)
        self.assertEqual(result['repositories'][0],{'repository':'x/last','branch':'trunk'})
        self.assertEqual(result['account'],'agent')
        self.assertNotIn('fixture',repr(result))

    def test_missing_refused_empty_and_no_shared_fallback(self):
        self.assertEqual(self.gitee(lambda u,*a:{'login':'agent','id':1} if u.endswith('/user') else [])['status'],'ok')
        def denied(*a):raise HTTPError('https://gitee.com',403,'forbidden',{},None)
        self.assertEqual(self.gitee(denied)['status'],'forbidden')
        self.secret.rename(self.folder/'gitee.token')
        self.assertEqual(self.gitee(lambda *a:self.fail())['status'],'not_configured')
        self.secret.symlink_to(self.folder/'gitee.token')
        self.assertEqual(self.gitee(lambda *a:self.fail())['status'],'credential_invalid')

    def test_desktop_requests_one_platform_page_only(self):
        urls=[]
        def fetch(url,*_):
            urls.append(url)
            if url.endswith('/user'):return {'id':42,'login':'repo-user'}
            return [{'full_name':'org/r'+str(i)} for i in range(10)]
        result=d.inspect_provider(self.root,'Gitee','https://gitee.com',self.secret.name,fetch,page_number=3)
        self.assertEqual(len(urls),2);self.assertIn('page=3&per_page=10',urls[-1])
        self.assertTrue(result['hasMore']);self.assertEqual(len(result['repositories']),10)

    def test_gitlab_origin_pinned_to_token_and_no_redirects(self):
        origin,filename=d.gitlab_source('https://gitlab.corp.example')
        self.assertEqual(filename,'gitlab.gitlab.corp.example.token')
        self.secret.rename(self.folder/filename)
        def fetch(url,headers,timeout):
            if url.endswith('/user'):return {'username':'agent','id':9}
            self.assertTrue(url.startswith(origin+'/api/v4/projects?membership=true&'))
            self.assertEqual(headers,{'PRIVATE-TOKEN':'fixture'})
            return [{'path_with_namespace':'a/b/c','permissions':{'group_access':{'access_level':30}}}]
        self.assertEqual(d.inspect_provider(self.root,'GitLab',origin,filename,fetch)['repositories'],
                         [{'repository':'a/b/c','branch':''}])
        def branches(url,*_):
            if url.endswith('/user'):return {'username':'agent','id':9}
            self.assertIn('/projects/a%2Fb%2Fc/repository/branches?',url)
            return [{'name':'release/v1'}]
        params=dict(repository='a/b/c',account_id='9')
        self.assertEqual(d.inspect_provider(self.root,'GitLab',origin,filename,branches,**params)['branches'],['release/v1'])
        params['account_id']='10'
        self.assertEqual(d.inspect_provider(self.root,'GitLab',origin,filename,branches,**params)['status'],'unavailable')
        self.assertIsNone(d.NoRedirect().redirect_request(None,None,None,None,None,None))
        for invalid in ('http://gitlab.com','https://gitlab.com@other.tld','https://gitlab.com/foo'):
            with self.assertRaises(ValueError):d.gitlab_source(invalid)

if __name__=='__main__':unittest.main()
