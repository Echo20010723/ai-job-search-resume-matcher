"""Local, source-line based checks. Suggestions never replace the source resume."""
import re
from datetime import date

from .occupations import catalog, phrase_in

TITLE = re.compile(
    r'(?:工程师|开发者|会计|出纳|专员|分析师|助理|经理|设计师|顾问|运营|实习生|'
    r'engineer|developer|analyst|designer|specialist|manager|assistant)$', re.I)
INTENT = re.compile(r'求职(?:意向|方向|目标)|目标岗位|职业目标|target role|career objective', re.I)


def primary_role(index, local):
    candidates = []
    for row in index:
        quote = row['quote']
        intent = INTENT.search(quote)
        if intent:
            title = re.split(r'[|｜,，、;；。]', quote[intent.end():].strip(' ：:'))[0].strip()
            priority = 0
        elif row['category'] == '求职方向' and TITLE.search(quote):
            title = quote.strip()
            priority = 0
        elif row['line'] <= 2 and '|' in quote.replace('｜','|'):
            title = re.split('[|｜]', quote)[1].strip()
            priority = 1
        elif row['category'] == '工作' or re.match(r'^(工作经历|工作经验|experience)\s', quote, re.I):
            title = re.split(r'[\s|｜:：]+',quote)[-1]
            priority = 2
        elif row['line'] == 1:
            title = next((word for word in quote.split() if TITLE.search(word)), '')
            priority = 1
        else:
            continue
        if not (2 <= len(title) <= 45 and TITLE.search(title) and re.fullmatch(r'[\w +#.-]+', title)):
            continue
        if re.search(r'负责|协助|参与|对接|希望|合作|团队|工作经历|公司|^\d',title):
            continue
        dates = re.findall(r'(?:19|20)\d{2}', quote)
        recent = '9999' if re.search('至今|present',quote,re.I) else max(dates, default='0')
        candidates.append((priority, -int(recent), row['line'], title, row))
    if not candidates:
        return None
    priority, _, _, title, row = min(candidates)
    aliases = [(len(alias), role['id']) for role in catalog() for alias in role['aliases']
               if phrase_in(alias, title)]
    role_id = max(aliases)[1] if aliases else None
    existing = next((item for item in local if role_id and item['role_id']==role_id), None)
    if existing and existing['kind']=='转行探索':
        return existing
    return {**(existing or {'role_id':role_id,'direction':title,'en_query':None,'needs':[],'references':[]}),
            'term':title,'line':row['line'],'quote':row['quote'],
            'kind':['求职方向','简历抬头','工作经历'][priority]}


MONTH = r'((?:19|20)\d{2})[./年-](1[0-2]|0?[1-9])月?'
PERIOD = re.compile(MONTH + r'\s*(?:[-–—~～]|至|到)\s*(?:' + MONTH + r'|至今|现在|present)(?!\d)',re.I)
VAGUE = re.compile(r'表现优秀|效果很好|很多工作|领导交办|能力强|各种软件|效果显著|表现出色|成绩优异|工作认真')


def diagnose(text):
    lines = text.splitlines()
    issues = []
    periods = []
    work = False
    full_time = False

    def add(kind, reason, example):
        issues.append(dict(line=number, original=line, kind=kind, reason=reason, example=example))

    for number, line in enumerate(lines, 1):
        if re.match(r'^[#\s]*(教育|项目|技能|校园|实习|education|projects?|skills)',line,re.I):
            work = full_time = False
        if re.match(r'^[#\s]*(工作经历|工作经验|职业经历|(?:work )?experience)',line,re.I):
            work = True
            full_time = False
        match = PERIOD.search(line)
        if match:
            start = int(match[1])*12 + int(match[2])
            today = date.today()
            end = int(match[3])*12 + int(match[4]) if match[3] else today.year*12 + today.month
            full_time = bool(re.search(r'全职|full[- ]time',line,re.I))
            if end < start:
                add('日期倒置','结束时间早于开始时间，请核对入离职记录。',line.replace(match[0],'[入职年月] 至 [离职年月]'))
            elif full_time and not re.search('兼职|实习',line):
                for left,right,other in periods:
                    if min(end,right) - max(start,left) >= 1:
                        add('全职经历重叠',f'与第 {other} 行的全职时间重叠，请核实任职性质和日期。',line.replace(match[0],'[核实起止年月及任职性质]'))
                        break
                periods.append((start,end,number))
        vague = VAGUE.search(line)
        if vague:
            add('表述空泛',f'“{vague[0]}”缺少可核实的行动或结果。','使用[具体工具]完成[任务]，交付[可核查的成果]。')
        if (work or full_time) and not match and re.search(r'负责|做账|完成|组织|维护|开发|实现|改进|built|managed',line,re.I) and not re.search(r'\d|[一二三四五六七八九十两]+[个场次份项]',line):
            add('成果缺少量化依据','可补充真实的数量、周期或质量指标，无记录时描述交付物。',line.rstrip('。')+'，涉及[实际业务量]，交付[具体结果]。')
    return {'issues':issues[:40], 'total':len(issues), 'text':text,
            'uncertain':not re.search(r'经历|学历|学位|本科|大学|硕士|项目|技能|实习|求职|教育|工作|experience|skills|education|projects?|university|engineer|developer|intern|python|简历',text,re.I)}
