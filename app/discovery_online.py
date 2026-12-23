"""Read-only adapters for public jobs sources."""
import html
import re
from threading import Lock
from time import monotonic
from dataclasses import dataclass
from html.parser import HTMLParser

import httpx
from pydantic import ValidationError

from .audit import measure
from .discovery_models import JobCandidate
from .errors import AppError
from .occupations import matched_query

HIMALAYAS_URL = 'https://himalayas.app/jobs/api/search'
MAX_PAGES = 10
PLATFORM_NAMES = {'himalayas':'Himalayas', 'v2ex':'V2EX 酷工作'}


@dataclass(frozen=True)
class SearchPage:
    jobs: list[JobCandidate]
    more: bool
    fetched: int
    warning: str | None = None
    query: str | None = None


class TextParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.ignored = 0

    def handle_starttag(self, tag, attrs):
        if tag in {'script','style'}:
            self.ignored += 1
        if tag in {'p','br','li','div','ul','ol','h1','h2','h3','h4'}:
            self.parts.append('\n')

    def handle_endtag(self, tag):
        if tag in {'script','style'}:
            self.ignored = max(0,self.ignored-1)
        if tag in {'p','li','div','ul','ol','h1','h2','h3','h4'}:
            self.parts.append('\n')

    def handle_data(self, data):
        if not self.ignored:
            self.parts.append(data)


def plain(value, limit=18000):
    if not isinstance(value, str):
        return None
    parser = TextParser()
    parser.feed(html.unescape(html.unescape(value)))
    parser.close()
    lines = (' '.join(line.split()) for line in ''.join(parser.parts).splitlines())
    return '\n'.join(line for line in lines if line)[:limit] or None


def identifier(value, limit=180):
    if isinstance(value, (str, int)) and not isinstance(value, bool):
        return str(value).strip()[:limit] or None
    return None


def job(**fields):
    try:
        candidate = JobCandidate(**fields)
    except ValidationError:
        return None
    return candidate if candidate.title and (candidate.source_id or candidate.url) else None


def read_api(url, params, *, timeout=14, **options):
    try:
        response = httpx.get(url, params=params, timeout=timeout, **options)
    except httpx.RequestError:
        raise AppError('ONLINE_SEARCH_NETWORK') from None
    if response.status_code in {401,403}:
        raise AppError('ONLINE_SEARCH_AUTH')
    if response.status_code == 429:
        raise AppError('ONLINE_SEARCH_LIMIT')
    if response.status_code == 404:
        raise AppError('ONLINE_SOURCE_NOT_FOUND')
    if not response.is_success:
        raise AppError('ONLINE_SEARCH_PROVIDER')
    try:
        data = response.json()
    except ValueError:
        raise AppError('ONLINE_SEARCH_PROVIDER') from None
    if not isinstance(data, dict):
        raise AppError('ONLINE_SEARCH_PROVIDER')
    return data


def rows_in(data):
    rows = data.get('jobs')
    if not isinstance(rows, list):
        raise AppError('ONLINE_SEARCH_PROVIDER')
    return rows


def remote_query(term):
    # Preserve the final user-entered keyword as provenance and show the API query separately.
    if not re.search(r'[\u4e00-\u9fff]', term):
        return term.strip()
    text = re.sub(r'实习生?|校招|应届', '', term, flags=re.I)
    legacy = {'Agent 开发':'Agent developer', '大模型应用':'LLM', 'Python 后端':'Python backend'}
    if text != term and text.strip() in legacy:
        return legacy[text.strip()]
    exact = matched_query(text)
    if exact:
        return exact
    for original, translated in (
        ('云平台运维','cloud operations'), ('容器运维','Kubernetes operations'),
        ('自动化运维','DevOps'), ('系统运维','systems operations'), ('运维','operations'),
        ('分析师',' analyst '), ('专员',' specialist '), ('人工智能','AI'), ('智能体','AI agent'), ('大模型应用','LLM'),
        ('大模型','LLM'), ('后端','backend'), ('前端','frontend'),
        ('全栈','full stack'), ('计算机视觉','computer vision'),
        ('机器学习','machine learning'), ('算法','algorithm'),
        ('测试','QA'), ('产品经理','product manager'), ('开发',' developer '),
        ('研发',' engineering '), ('工程师',' engineer '), ('应用',' application '),
    ):
        text = text.replace(original, f' {translated} ')
    return ' '.join(text.split()) or term.strip()


def salary_range(row):
    lo, hi = row.get('minSalary'), row.get('maxSalary')
    numbers = [str(n) for n in (lo,hi) if isinstance(n,(int,float)) and not isinstance(n,bool)]
    if not numbers:
        return None
    return ' '.join(part for part in (
        plain(row.get('currency'),20), '–'.join(dict.fromkeys(numbers)), plain(row.get('salaryPeriod'),20),
    ) if part)


class Himalayas:
    ready = True

    def page(self, term, request, offset, context):
        query = remote_query(term)
        params = {'q':query,'page':offset+1}
        if request.country:
            params['country'] = request.country
        if request.job_type == 'internship':
            params['employment_type'] = 'Intern'
        audit, trace_id = context.get('audit'), context.get('trace_id')
        with measure(audit, 'source_request', trace_id, retry_count=0):
            rows = rows_in(read_api(HIMALAYAS_URL, params, timeout=context.get('timeout', 14)))
        with measure(audit, 'jd_extraction', trace_id):
            candidates = self.extract_candidates(rows, term, request)
        return SearchPage(candidates,bool(rows) and offset+1<MAX_PAGES,len(rows),query=query)

    def extract_candidates(self, rows, term, request):
        candidates = []
        for row in rows:
            if not isinstance(row,dict):
                continue
            restrictions = [plain(v,100) for v in row.get('locationRestrictions') or []] if isinstance(row.get('locationRestrictions'),list) else []
            timezones = row.get('timezoneRestrictions')
            jd = plain(row.get('description'))
            candidate = job(
                source='himalayas', source_id=identifier(row.get('guid')),
                title=plain(row.get('title'),300), company=plain(row.get('companyName'),300),
                url=row.get('guid'), application_url=row.get('applicationLink'),
                salary_raw=salary_range(row), employment_type=plain(row.get('employmentType'),100),
                jd=jd, jd_summary=plain(row.get('excerpt')), search_terms=[term],
                detail_status='detail' if jd else 'list_only', retrieval_source='himalayas_api',
                remote=True, location_restrictions=[x for x in restrictions if x][:100],
                timezone_restrictions=[str(x)[:30] for x in timezones if isinstance(x,(str,int,float))][:100] if isinstance(timezones,list) else [],
            )
            if candidate and (request.job_type != 'internship' or candidate.employment_type == 'Intern'):
                candidates.append(candidate)
        return candidates


class V2EX:
    """Cache only the public node feed, never visitor queries or matching results."""
    ready = True
    _lock = Lock()
    _expires = 0
    _posts = ()

    @classmethod
    def posts(cls):
        with cls._lock:
            if monotonic() < cls._expires:
                return cls._posts
            items = read_api('https://www.v2ex.com/feed/jobs.json', {}).get('items')
            if not isinstance(items, list):
                raise AppError('ONLINE_SEARCH_PROVIDER')
            posts = []
            valid = False
            for item in items[:100]:
                if not isinstance(item, dict):
                    continue
                topic = re.fullmatch(r'https://www\.v2ex\.com/t/([0-9]+)(?:[#?].*)?', str(item.get('url')))
                title = plain(item.get('title'), 300)
                if not topic or not title:
                    continue
                valid = True
                if '申请删除本人发布的招聘主题' in title:
                    continue
                jd = plain(item.get('content_html') or item.get('content_text'))
                candidate = job(
                    source='v2ex', source_id=topic[1], title=title, jd=jd,
                    url='https://www.v2ex.com/t/'+topic[1], source_page_url='https://www.v2ex.com/go/jobs',
                    published_at=identifier(item.get('date_published'), 60),
                    detail_status='detail' if jd else 'list_only', retrieval_source='v2ex_feed',
                )
                if candidate:
                    posts.append(candidate)
            if items and not valid:
                raise AppError('ONLINE_SEARCH_PROVIDER')
            cls._posts = tuple(posts)
            cls._expires = monotonic()+180
            return cls._posts

    def fetch(self, request):
        posts = self.posts()
        if request.job_type == 'internship':
            posts = [post for post in posts if re.search(
                r'实习|(?<![a-z])intern(?:ship)?s?(?![a-z])', post.title+'\n'+(post.jd or ''), re.I)]
        return [post.model_copy(deep=True) for post in posts]
