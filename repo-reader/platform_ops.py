"""Fixed Gitee/GitLab API strategies. No caller-supplied origin, HTTP method or route."""
import base64
import re
from urllib.parse import quote, urlencode


class Rejected(Exception):
    pass


def require(ok, code='REPO_INVALID_ARGUMENT'):
    if not ok:
        raise Rejected(code)


def branch_name(value):
    require(isinstance(value, str) and re.fullmatch(r'[\w./-]{1,220}', value)
            and all(p and not p.startswith(('.', '-')) and not p.endswith(('.', '.lock')) for p in value.split('/'))
            and '..' not in value and '@{' not in value)
    return value


def file_path(value):
    require(isinstance(value, str) and 0 < len(value) <= 1024 and
            all(p and p.lower() not in ('.', '..', '.git') for p in value.split('/'))
            and not any(ord(c) < 32 or c == '\\' for c in value))
    return value


def shape(obj, *fields):
    return {k: obj[k] for k in fields if k in obj and isinstance(obj[k], (str, int, bool))}


class Platform:
    def __init__(self, provider, slug, account, call):
        self.gitee = provider == 'Gitee'
        parts = slug.split('/')
        require(len(parts) >= 2 and len(parts) <= (2 if self.gitee else 20) and
                all(re.fullmatch(r'[\w-][\w.-]{0,99}', p) for p in parts))
        self.repo = slug
        self.root = ('/repos/' + quote(slug, safe='/') if self.gitee else '/projects/' + quote(slug, safe=''))
        self.call = call
        self.account = account

    def project(self, name, a):
        field = 'description'
        if name == 'repo-create':
            namespace, _, project = self.repo.rpartition('/')
            data = {'name': project, field: a.get(field, '')}
            if self.gitee:
                path = '/user/repos' if namespace == self.account else '/orgs/' + quote(namespace, safe='') + '/repos'
                data.update(path=project, private=True, auto_init=True)
            else:
                path = '/projects'
                data.update(path=project, visibility='private', initialize_with_readme=True)
                if namespace != self.account:
                    ns = self.call('GET', '/namespaces/' + quote(namespace, safe=''), None)
                    require(ns.get('full_path') == namespace and type(ns.get('id')) is int, 'REPO_NAMESPACE_UNAVAILABLE')
                    data['namespace_id'] = ns['id']
            obj = self.call('POST', path, data)
        elif name == 'repo-update':
            data = {field:a[field]}
            if self.gitee:
                current = self.call('GET',self.root,None)
                require(isinstance(current.get('name'),str) and current['name'],'REPO_INVALID_RESPONSE')
                data['name'] = current['name']
            obj = self.call('PATCH' if self.gitee else 'PUT', self.root, data)
        elif name == 'repo-delete':
            require(a.get('confirm') == self.repo)
            self.call('DELETE', self.root, None)
            return {'repository':self.repo, 'deletionRequested':True}
        else:
            obj = self.call('GET', self.root, None)
        out = shape(obj, 'id','full_name','path_with_namespace','description','default_branch','web_url','html_url','visibility','private')
        if name == 'repo-get' and isinstance(obj.get('permissions'),dict):
            p = obj['permissions']
            out['permissions'] = ({k:p[k] for k in ('pull','push','admin') if type(p.get(k)) is bool}
                                  if self.gitee else
                                  {k:{'access_level':p[k]['access_level']} for k in ('project_access','group_access')
                                   if isinstance(p.get(k),dict) and type(p[k].get('access_level')) is int})
        return out

    def files(self, name, a):
        path = file_path(a['path'])
        branch = branch_name(a['branch'])
        endpoint = self.root + ('/contents/' + quote(path, safe='/') if self.gitee else '/repository/files/' + quote(path, safe=''))
        if name == 'repo-read':
            obj = self.call('GET', endpoint + '?' + urlencode({'ref':branch}), None)
            require(obj.get('encoding') == 'base64' and isinstance(obj.get('content'),str),'REPO_NOT_TEXT')
            raw = base64.b64decode(''.join(obj['content'].split()), validate=True)
            require(len(raw)<=512*1024,'REPO_FILE_TOO_LARGE')
            try:
                text = raw.decode('utf-8')
            except UnicodeDecodeError:
                raise Rejected('REPO_NOT_TEXT')
            return {'path':path,'text':text,'branch':branch,'revision':obj.get('sha' if self.gitee else 'last_commit_id')}
        message = a['message']
        data = {'branch':branch,'message' if self.gitee else 'commit_message':message}
        if 'content' in a:
            raw = a['content'].encode()
            require(len(raw)<=512*1024,'REPO_FILE_TOO_LARGE')
            data['content'] = base64.b64encode(raw).decode() if self.gitee else a['content']
        if name != 'repo-file-create':
            require(re.fullmatch(r'[0-9a-fA-F]{40}|[0-9a-fA-F]{64}', a.get('revision','')))
            data['sha' if self.gitee else 'last_commit_id'] = a['revision']
        method = {'repo-file-create':'POST','repo-file-update':'PUT','repo-file-delete':'DELETE'}[name]
        obj = self.call(method, endpoint, data)
        return {'path':path,'branch':branch,**shape(obj.get('commit') or {},'sha','id')}

    def branches(self, name, a):
        root = self.root + ('/branches' if self.gitee else '/repository/branches')
        if name == 'repo-branch-list':
            rows = self.call('GET',root + '?' + pagination(a),None)
            return [shape(b, 'name','protected','can_push') for b in rows]
        branch = branch_name(a['branch'])
        if name == 'repo-branch-create':
            self.call('POST',root,{'branch_name' if self.gitee else 'branch':branch,
                                    'refs' if self.gitee else 'ref':branch_name(a['from'])})
        else:
            require(a.get('confirm') == branch)
            require(not self.gitee,'REPO_OPERATION_UNAVAILABLE')
            self.call('DELETE',root + '/' + quote(branch,safe=''),None)
        return {'branch':branch}

    def merge_requests(self, name, a):
        root = self.root + ('/pulls' if self.gitee else '/merge_requests')
        state = 'open' if self.gitee else 'opened'
        if name == 'repo-mr-list':
            rows = self.call('GET',root + '?state=' + state + '&' + pagination(a),None)
            return [mr_info(o) for o in rows]
        if name == 'repo-mr-create':
            source, target = branch_name(a['source']), branch_name(a['target-branch'])
            require(source != target)
            fields = ({'head':source,'base':target,'body':a.get('description','')} if self.gitee else
                      {'source_branch':source,'target_branch':target,'description':a.get('description','')})
            return mr_info(self.call('POST',root,{'title':a['title'],**fields}))
        require(re.fullmatch('[1-9][0-9]{0,12}', a['number']))
        path = root + '/' + a['number']
        if name == 'repo-mr-comment':
            obj = self.call('POST',path + ('/comments' if self.gitee else '/notes'),{'body':a['text']})
            return shape(obj,'id','html_url','web_url')
        if name == 'repo-mr-close':
            obj = self.call('PATCH' if self.gitee else 'PUT',path,{'state':'closed'} if self.gitee else {'state_event':'close'})
        elif name == 'repo-mr-merge':
            obj = self.call('PUT',path + '/merge',{'prune_source_branch':False} if self.gitee else {'should_remove_source_branch':False})
        else:
            obj = self.call('GET',path,None)
        return mr_info(obj)


def pagination(a):
    page = a.get('page','1')
    require(isinstance(page,str) and re.fullmatch(r'[1-9][0-9]{0,3}',page))
    return urlencode({'page':page,'per_page':30})


def mr_info(obj):
    return shape(obj,'number','iid','id','title','state','merged','html_url','web_url','sha','message')


def dispatch(platform, name, args):
    if name in ('repo-get','repo-create','repo-update','repo-delete'):
        return platform.project(name,args)
    if name == 'repo-read' or name in ('repo-file-create','repo-file-update','repo-file-delete'):
        return platform.files(name,args)
    if name in ('repo-branch-list','repo-branch-create','repo-branch-delete'):
        return platform.branches(name,args)
    if name in ('repo-mr-list','repo-mr-create','repo-mr-get','repo-mr-comment','repo-mr-close','repo-mr-merge'):
        return platform.merge_requests(name,args)
    raise Rejected('REPO_INVALID_OPERATION')
