"""List repository metadata for the platform credentials in one Harness workspace."""
import argparse
import json
import os
import re
import stat
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def workspace_token(workspace, filename):
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    root = os.open(workspace, flags)
    try:
        directory = os.open('.secrets', flags, dir_fd=root)
        try:
            dst = os.fstat(directory)
            if dst.st_uid != os.getuid() or dst.st_mode & 0o022:
                raise ValueError('unsafe credential directory')
            fd = os.open(filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
            with os.fdopen(fd, 'rb') as stream:
                st = os.fstat(fd)
                if (not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid() or
                        st.st_mode & 0o077 or st.st_nlink != 1 or not 0 < st.st_size <= 4096):
                    raise ValueError('unsafe credential')
                token = stream.read(4097).strip()
                if not re.fullmatch(rb'[!-~]{1,4096}', token):
                    raise ValueError('invalid credential')
                return token.decode('ascii')
        finally:
            os.close(directory)
    finally:
        os.close(root)


def request_page(url, headers, timeout):
    req = Request(url, headers={**headers, 'Accept': 'application/json'})
    with build_opener(NoRedirect).open(req, timeout=timeout) as response:
        data = response.read(4 * 1024 * 1024 + 1)
        if len(data) > 4 * 1024 * 1024:
            raise ValueError('response too large')
        return json.loads(data)


def inspect_provider(workspace, provider, origin, token_file, fetch=request_page, *, repository=None, account_id=None,
                     page_number=None, page_size=10, identity_only=False):
    host = urlsplit(origin).hostname
    result = {'provider': provider, 'host': host, 'status': 'ok', 'repositories': []}
    gitee = provider == 'Gitee'
    base = origin + ('/api/v5' if gitee else '/api/v4')
    try:
        token = workspace_token(workspace, token_file)
    except FileNotFoundError:
        return {**result, 'status': 'not_configured'}
    except (OSError, ValueError):
        return {**result, 'status': 'credential_invalid'}
    headers = {'Authorization': 'Bearer ' + token} if gitee else {'PRIVATE-TOKEN': token}
    end = time.monotonic() + 8

    def get(path):
        remaining = end - time.monotonic()
        if remaining <= 0:
            raise TimeoutError()
        return fetch(base + path, headers, remaining)

    try:
        user = get('/user')
        login, uid = user.get('login' if gitee else 'username'), user.get('id')
        if not isinstance(login, str) or not login.strip() or type(uid) != int or uid <= 0:
            raise ValueError('invalid account')
        result.update(account=login, accountId=str(uid))
        if identity_only:
            return result
        if repository:
            if str(uid) != account_id or not valid_slug(repository):
                raise ValueError('repository identity changed')
            encoded = quote(repository, safe='/' if gitee else '')
            path = '/repos/' + encoded + '/branches' if gitee else '/projects/' + encoded + '/repository/branches'
            params = {}
        else:
            path = '/user/repos' if gitee else '/projects'
            params = {'sort': 'full_name'} if gitee else {'membership': 'true', 'order_by': 'id', 'sort': 'asc'}
        rows = {}
        limit = page_size if page_number else 100
        for page in ([page_number] if page_number else range(1, 6)):
            items = get(path + '?' + urlencode({**params, 'page': page, 'per_page': limit}))
            if not isinstance(items, list) or len(items) > limit:
                raise ValueError('unexpected page')
            for item in items:
                if repository:
                    branch = item.get('name')
                    if isinstance(branch, str) and 0 < len(branch) <= 255:
                        rows[branch] = branch
                else:
                    slug = item.get('full_name' if gitee else 'path_with_namespace')
                    if valid_slug(slug):
                        branch = item.get('default_branch')
                        rows[slug] = {'repository': slug, 'branch': branch if isinstance(branch,str) else ''}
            if page_number:
                result['hasMore'] = len(items) == limit
                break
            if len(items) < limit:
                break
        else:
            result['limited'] = True
        result['branches' if repository else 'repositories'] = [rows[k] for k in sorted(rows)]
    except HTTPError as exc:
        result['status'] = {401:'unauthorized', 403:'forbidden', 429:'rate_limited'}.get(exc.code, 'unavailable')
    except (URLError, TimeoutError, OSError, ValueError, TypeError, AttributeError):
        result['status'] = 'unavailable'
    return result


def valid_slug(slug):
    return isinstance(slug, str) and len(slug) <= 512 and bool(re.fullmatch(r'[\w-][\w.-]*(?:/[\w-][\w.-]*){1,19}', slug))


def gitlab_source(origin):
    u = urlsplit(origin)
    if (u.scheme != 'https' or u.username or u.password or u.port not in (None, 443) or
            u.path not in ('', '/') or u.query or u.fragment or not u.hostname or
            not re.fullmatch(r'[a-z0-9-]+(?:\.[a-z0-9-]+)+', u.hostname)):
        raise ValueError('invalid GitLab origin')
    filename = 'gitlab.com.token' if u.hostname == 'gitlab.com' else 'gitlab.' + u.hostname + '.token'
    return 'https://' + u.hostname, filename


def main():
    parser = argparse.ArgumentParser(description='检测当前工作区平台账号的仓库清单，只读，不改变 bot 授权')
    parser.add_argument('--workspace', type=Path, default=Path.cwd())
    parser.add_argument('--gitlab-origin', default='https://gitlab.com')
    parser.add_argument('--primary-gitee', action='store_true')
    parser.add_argument('--provider', choices=['Gitee', 'GitLab'])
    parser.add_argument('--repository')
    parser.add_argument('--account-id')
    parser.add_argument('--page', type=int)
    parser.add_argument('--identity-only', action='store_true')
    args = parser.parse_args()
    try:
        origin, filename = gitlab_source(args.gitlab_origin)
    except ValueError:
        parser.error('GitLab 地址必须是明确的 HTTPS 站点')
    sources = [('Gitee', 'https://gitee.com', 'gitee.token' if args.primary_gitee else 'gitee-sub.token'),
               ('GitLab', origin, filename)]
    if args.page is not None and not 1 <= args.page <= 10000:
        parser.error('invalid page')
    results = [inspect_provider(args.workspace, *source, repository=args.repository, account_id=args.account_id,
                                page_number=args.page, identity_only=args.identity_only)
               for source in sources if not args.provider or source[0] == args.provider]
    print(json.dumps({'providers': results}, ensure_ascii=False))


if __name__ == '__main__':
    main()
