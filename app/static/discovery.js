(() => {
  const get = id => document.getElementById(id);
  const api = async (path, options = {}) => {
    const response = await fetch(path, options);
    const data = await response.json();
    if (!response.ok) {
      const missingOfferRoute = response.status === 404 && path.startsWith('/api/discovery/offerdao/search');
      const error = Error(data.error?.message || (missingOfferRoute
        ? '当前运行的后端没有 Offer岛接口，请重新启动工作台。'
        : '操作失败，请检查输入后重试。'));
      error.status = response.status;
      error.code = data.error?.code;
      error.retryAfter = Number(response.headers.get('Retry-After')) || 0;
      throw error;
    }
    return data;
  };
  const post = (path, data) => api(path, {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data),
  });
  const error = message => notice(message, true);
  const key = text => text.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  const modeNames = {online:'在线搜索', demo:'脱敏演示', import:'本地 JSON 导入', paste:'粘贴岗位正文', source_page:'Offer岛本页分析'};
  const platformNames = {himalayas:'Himalayas', offerdao:'Offer岛', greenhouse:'Greenhouse', careerjet:'Careerjet 中国', boss:'旧 BOSS 批次'};
  const evaluationNames = {local_rules:'本地规则', local_fallback:'模型不可用 · 本地规则', model_with_rules:'模型提取 · 规则分档', model:'模型建议'};
  const gradeNames = ['高度匹配', '较为匹配', '部分匹配', '证据不足', '条件不符'];
  // Decorative vector marks stay monochrome across platforms.
  const gradePaths = [
    'M9 1 2.8 9H7l-1 6 7.2-8H9z',
    'M8 1 Q9 7 15 8 Q9 9 8 15 Q7 9 1 8 Q7 7 8 1Z',
    'M8 1.8a6.2 6.2 0 1 0 0 12.4a6.2 6.2 0 1 0 0-12.4M8 1.8a6.2 6.2 0 1 0 0 12.4Z',
    'M5 5a3 3 0 1 1 4.4 2.7Q8 8.3 8 10M8 13v.1',
    'M8 1.8a6.2 6.2 0 1 0 0 12.4a6.2 6.2 0 1 0 0-12.4M3.7 3.7l8.6 8.6',
  ];
  function gradeBadge(tag, rank, text, count) {
    const badge = el(tag, text, 'grade grade-'+rank);
    if (gradePaths[rank]) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
      svg.setAttribute('viewBox','0 0 16 16');
      svg.setAttribute('aria-hidden','true');
      const path = document.createElementNS(svg.namespaceURI,'path');
      path.setAttribute('d',gradePaths[rank]);
      path.setAttribute('fill',rank < 3 ? 'currentColor' : 'none');
      path.setAttribute('fill-rule','evenodd');
      svg.append(path);
      badge.prepend(svg);
    }
    if (count != null) badge.append(' ',el('span',String(count),'grade-count'));
    return badge;
  }
  const stages = {queued:'排队中', fetching:'正在获取岗位', deduplicating:'正在去重', analyzing:'正在分析', complete:'已完成', partial:'部分岗位失败', failed:'任务失败'};
  const desktop = matchMedia('(min-width: 821px)');
  const terminal = stage => ['complete','partial','failed','interrupted'].includes(stage);
  let agentId = null, agentTimer = null, listScroll = 0;
  let reanalysis = null;
  let sourceRevision = 0;
  let resumeLoad = 0, resumeBusy = false, searchBusy = false, resumeVersion = '';
  let resumeId = null, resumeName = '', resumeKind = null, taskId = null, batch = null, selectedJob = null, pollTimer = null;

  let offerPage = null, offerAbort = null, offerRevision = 0, offerRetryAt = 0, offerReady;
  const applicationDrafts = new Map();
  let detailMotion, lastDetailSnapshot;
  let offerPreview = false, offerSupported;
  let manualOfferQuery = false, manualOfferType = false;
  let resumeSearchTerms = [], preferredSearchTerms = [];
  const browsingOffers = () => offerPreview;
  const offerSource = () => get('discovery-mode').value === 'online' && get('discovery-platform').value === 'offerdao';

  const addTerm = (term = '') => {
    if (get('discovery-terms').childElementCount >= 5) return;
    const row = el('div', undefined, 'term-row');
    const input = el('input');
    input.value = term;
    input.maxLength = 48;
    input.setAttribute('aria-label', '职位搜索词');
    const remove = el('button', undefined, 'secondary term-remove');
    const icon = el('span', '×', 'term-remove-icon');
    icon.setAttribute('aria-hidden', 'true');
    remove.append(el('span', '删除', 'term-remove-label'), icon);
    remove.title = '删除';
    remove.type = 'button';
    remove.onclick = () => {row.remove(); get('discovery-add').disabled = false; saveSearchDraft();};
    row.append(input, remove);
    get('discovery-terms').append(row);
    get('discovery-add').disabled = get('discovery-terms').childElementCount === 5;
  };

  const entryMotion = matchMedia('(prefers-reduced-motion: no-preference)');
  let intakeHandoff;

  function stopIntakeHandoff(restoreFocus = false) {
    const handoff = intakeHandoff;
    if (!handoff) return;
    intakeHandoff = null;
    cancelAnimationFrame(handoff.frame);
    for (const animation of handoff.animations) animation.cancel();
    handoff.layer.remove();
    handoff.discovery.classList.remove('intake-preparing');
    if (restoreFocus && !handoff.discovery.querySelector('.discovery-workspace').contains(document.activeElement)) {
      focusWorkspace(handoff.discovery);
    }
  }

  function focusWorkspace(discovery) {
    if (!discovery.classList.contains('active') || !discovery.classList.contains('workspace-open')) return;
    const title = !desktop.matches ? get('mobile-search-toggle') : get('discovery-settings-title');
    title.focus({preventScroll:true});
  }

  function pinIntakeSnapshot(node, rect) {
    Object.assign(node.style,{left:rect.left+'px',top:rect.top+'px',width:rect.width+'px',height:rect.height+'px'});
  }

  function openWorkspace(focus = false, trigger) {
    const discovery = get('discovery');
    if (!focus || !trigger || !discovery.classList.contains('active') || discovery.classList.contains('workspace-open') ||
        !entryMotion.matches || !Element.prototype.animate) {
      showWorkspace(discovery,focus);
      return;
    }
    if (intakeHandoff) return;
    const rect = trigger.getBoundingClientRect();
    if (!rect.width) { showWorkspace(discovery,focus); return; }
    const flight = el('div','简历已就绪','intake-flight');
    pinIntakeSnapshot(flight, rect);
    const layer = el('div',undefined,'intake-overlay');
    layer.inert = true;
    layer.setAttribute('aria-hidden','true');
    const hero = trigger.closest('.landing-copy');
    let copy;
    if (hero) {
      copy = el('div',undefined,'landing-copy intake-copy');
      for (const child of hero.querySelectorAll('h1, .landing-intro')) {
        const clone = child.cloneNode(true);
        clone.removeAttribute('id');
        copy.append(clone);
      }
      pinIntakeSnapshot(copy, hero.getBoundingClientRect());
      layer.append(copy);
    }
    layer.append(flight);
    document.body.append(layer);

    const handoff = {layer,discovery,animations:[],frame:0};
    intakeHandoff = handoff;
    discovery.classList.add('intake-preparing');
    showWorkspace(discovery,false);
    window.scrollTo({top:0,behavior:'instant'});
    const destination = get('workspace-resume');
    const grid = discovery.querySelector('.discovery-workspace-grid');
    const duration = desktop.matches ? 460 : 410;
    const ease = 'cubic-bezier(.32,.02,.24,1)';
    handoff.frame = requestAnimationFrame(() => {
      handoff.frame = requestAnimationFrame(() => {
        if (intakeHandoff !== handoff) return;
        const target = destination.getBoundingClientRect();
        const x = target.left-rect.left;
        const y = target.top-rect.top;
        const sx = target.width/rect.width;
        const sy = target.height/rect.height;
        handoff.animations = [
          flight.animate([
            {transform:'none',opacity:1},
            {transform:'translate('+x*.70+'px,'+y*.70+'px) scale('+(.56+.32*sx)+')',opacity:1,offset:.62},
            {transform:'translate('+x+'px,'+y+'px) scale('+sx+','+sy+')',opacity:.3,offset:.92},
            {transform:'translate('+x+'px,'+y+'px) scale('+sx+','+sy+')',opacity:0},
          ],{duration,easing:ease,fill:'both'}),
          grid.animate([{opacity:0,transform:'translateY(10px)'},{opacity:1,transform:'none'}],
            {delay:Math.round(duration*.32),duration:Math.round(duration*.65),easing:'ease-out',fill:'both'}),
          destination.animate([{opacity:0},{opacity:1}],
            {delay:Math.round(duration*.77),duration:Math.round(duration*.23),fill:'both'}),
        ];
        if (copy) handoff.animations.push(copy.animate(
          [{opacity:1},{opacity:0,transform:'translateY(-24px)'}],
          {duration:Math.round(duration*.58),easing:'ease-out',fill:'both'},
        ));
        discovery.classList.remove('intake-preparing');
        Promise.allSettled(handoff.animations.map(animation=>animation.finished)).then(() => {
          if (intakeHandoff === handoff) stopIntakeHandoff(true);
        });
      });
    });
  }

  function showWorkspace(discovery,focus) {
    discovery.classList.add('workspace-open');
    syncResultVisibility();
    if (focus) {
      focusWorkspace(discovery);
      window.scrollTo({top:0,behavior:'instant'});
    }
  }

  const activeResumeKey = 'discovery-resume-ref';
  const personalResumeKey = 'discovery-personal-resume';
  let verifiedPersonalResume = null;

  function readResumeRef(key) {
    try {
      const ref = JSON.parse(sessionStorage.getItem(key));
      if (typeof ref?.id === 'string' && typeof ref.name === 'string' && ref.id && ref.name) return ref;
    } catch {}
    return null;
  }

  function savedResumeKind(ref) {
    if (Object.hasOwn(ref, 'kind')) return ref.kind;
    // Migrate references saved before the example and personal flows had separate records.
    if (ref.id === 'demo-resume' || ref.name === '脱敏示例.md' || ref.name === '脱敏演示简历') return 'example';
    return ref.id === 'provided-resume' ? null : 'personal';
  }

  function syncLandingActions() {
    get('discovery-return').hidden = !verifiedPersonalResume;
  }

  function syncResultVisibility() {
    get('discovery-result').hidden = !(taskId || agentId || get('discovery').classList.contains('workspace-open'));
  }
  function layoutModeChanged() {
    syncResultVisibility();
    get('discovery-filter-options').open = desktop.matches;
  }
  desktop.addEventListener('change', layoutModeChanged);
  layoutModeChanged();
  const discoveryPanel = get('discovery');
  new MutationObserver(() => {
    if (!discoveryPanel.classList.contains('active')) stopIntakeHandoff();
  }).observe(discoveryPanel,{attributes:true,attributeFilter:['class']});
  entryMotion.addEventListener('change', () => {
    if (!entryMotion.matches) stopIntakeHandoff(true);
  });
  function expandSearch(open) {
    discoveryPanel.classList.toggle('search-collapsed', !open);
    get('mobile-search-toggle').setAttribute('aria-expanded', String(open));
  }
  get('mobile-search-toggle').onclick = () => expandSearch(discoveryPanel.classList.contains('search-collapsed'));
  get('mobile-list-back').onclick = () => {
    if (!get('discovery-resume-panel').hidden) toggleResumePanel(false, false);
    discoveryPanel.classList.remove('mobile-reading');
    const active = get('discovery-list').querySelector('[aria-pressed=true]');
    active?.focus({preventScroll:true});
    requestAnimationFrame(() => window.scrollTo(0, listScroll));
  };
  get('discovery-use-example').onclick = event =>
    loadResume(() => post('/api/discovery/example', {}), {kind:'example', trigger:event.currentTarget});
  function prepareReview(review) {
    const button = get('check-resume');
    button.hidden = !review;
    if (!review) return;
    button.textContent = '检查简历 · '+review.total+' 条提示';
    const body = get('review-body');
    body.replaceChildren(el('p', review.total ? '核对后逐条采纳，方括号内容需替换为真实信息。原简历保留。' : '基础检查未发现明显问题，请自行核实日期与成果。'));
    if (review.total > review.issues.length) body.append(el('p','优先展示前 '+review.issues.length+' 条，请修改后重新检查。'));
    const lines = review.text.split(/\r\n|\r|\n/);
    const preview = el('pre');
    const editors = new Map();
    for (const issue of review.issues) {
      const item = el('section');
      const editor = el('textarea');
      editor.value = issue.example;
      editor.setAttribute('aria-label','第 '+issue.line+' 行修改稿');
      const apply = el('button','采纳修改');
      const undo = el('button','恢复原句','secondary');
      const message = el('p');
      const index = issue.line-1;
      if (!editors.has(index)) editors.set(index,[]);
      editors.get(index).push(message);
      function update(value) {
        lines[index] = value;
        preview.textContent = lines.join('\n');
        for (const note of editors.get(index)) note.textContent = '当前稿 · '+value;
      }
      apply.onclick = () => {
        const value = editor.value.trim();
        if (!value || /\[[^\]]*\]/.test(value)) {
          message.textContent = '请先填写完整的真实内容。';
          return;
        }
        update(value);
      };
      undo.onclick = () => update(issue.original);
      item.append(el('h3','第 '+issue.line+' 行 · '+issue.kind),el('p',issue.reason),
        el('p','原句 · '+issue.original),el('strong','修改示例'),editor,apply,undo,message);
      body.append(item);
    }
    preview.textContent = review.text;
    const save = el('button','下载成稿 TXT');
    save.onclick = () => {
      const link = el('a');
      link.href = URL.createObjectURL(new Blob([preview.textContent],{type:'text/plain;charset=utf-8'}));
      link.download = '简历修改稿.txt';
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),1000);
    };
    const print = el('button','打印 / 保存 PDF','secondary');
    print.onclick = () => {
      const output = get('print-resume');
      output.textContent = preview.textContent;
      document.body.classList.add('printing-resume');
      get('resume-review').close();
      window.print();
      document.body.classList.remove('printing-resume');
      output.textContent = '';
      get('resume-review').showModal();
    };
    body.append(el('h3','成稿预览'),preview,save,print);
    button.onclick = () => get('resume-review').showModal();
  }

  get('paste-direct').onclick = () => {
    document.querySelector('.landing-upload').open = true;
    document.querySelector('.landing-paste').open = true;
    get('discovery-resume-text').focus();
  };
  get('landing-jd').onclick = () => {
    get('match-job').textContent = resumeId ? '使用当前简历匹配' : '选择简历并匹配';
    get('paste-job').showModal();
    get('landing-job').focus();
  };
  get('match-job').onclick = async () => {
    const text = get('landing-job').value.trim();
    if (!text) { get('landing-job').focus(); return; }
    get('paste-job').close();
    if (!resumeId) {
      const picker = document.createElement('input');
      picker.type = 'file';
      picker.accept = '.txt,.md,.pdf';
      picker.onchange = async () => {
        if (picker.files[0] && await loadResume(signal=>uploadResumeFile(picker.files[0],signal),{kind:'personal'})) matchText(text);
      };
      picker.click();
    } else {
      openWorkspace();
      matchText(text);
    }
  };
  function matchText(text) {
    expandSearch(true);
    setMode('paste');
    get('discovery-jd').value = text;
    get('discovery-task-form').requestSubmit(get('discovery-submit'));
  }
  const uploadButton = get('discovery-open-upload');
  const fileInput = get('discovery-resume');
  let pickingFromHero = false;
  uploadButton.onclick = () => {
    if (resumeBusy) return;
    pickingFromHero = true;
    fileInput.value = '';
    fileInput.click();
  };
  fileInput.addEventListener('cancel', () => { pickingFromHero = false; });
  fileInput.addEventListener('change', () => {
    if (!pickingFromHero) return;
    pickingFromHero = false;
    const file = fileInput.files[0];
    if (file) loadResume(signal => uploadResumeFile(file, signal), {kind:'personal', trigger:uploadButton});
  });
  get('discovery-show-example').onclick = event => {
    event.preventDefault();
    const heading = get('sample-title');
    heading.focus({preventScroll:true});
    heading.scrollIntoView({block:'start', behavior:entryMotion.matches ? 'smooth' : 'instant'});
  };
  const dropZone = get('resume-drop-zone');
  dropZone.addEventListener('dragover', event => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = resumeBusy ? 'none' : 'copy';
    if (!resumeBusy) dropZone.classList.add('is-dragover');
  });
  dropZone.addEventListener('dragleave', event => {
    if (!dropZone.contains(event.relatedTarget)) dropZone.classList.remove('is-dragover');
  });
  dropZone.addEventListener('drop', event => {
    event.preventDefault();
    dropZone.classList.remove('is-dragover');
    if (resumeBusy) return;
    if (event.dataTransfer.files.length !== 1) {
      const status = get('manual-resume-profile');
      status.classList.add('error');
      status.textContent = '请一次拖放一份简历。';
      return;
    }
    fileInput.files = event.dataTransfer.files;
    fileInput.focus({preventScroll:true});
  });

  api('/health').then(info => {
    if (info.public) {
      document.body.classList.add('public-workbench');
      get('visitor-note').textContent = ' · 访客数据可能在重启后清空';
      document.body.dataset.publicModel = info.model_mode;
      get('mode-badge').textContent = info.model_mode === 'mock' ? '公开演示' : '公开体验';
    } else {
      get('mode-badge').textContent = info.model_mode === 'mock' ? '本机演示' : '本机工作台';
    }
    const banner = get('deployment-banner');
    banner.hidden = false;
    const onlineOption = get('agent-source').querySelector('option[value="online"]');
    if (info.agent_provider) {
      onlineOption.textContent = info.agent_provider === 'cloudflare' ? 'Himalayas 在线岗位 · Cloudflare Agent' : 'Himalayas 在线岗位 · 模型决策';
      get('agent-source').value = 'online';
    } else {
      onlineOption.textContent = 'Himalayas 在线岗位 · 规则决策';
    }
    banner.hidden = !info.public;
    banner.textContent = info.public ? '公开体验 · 访客数据独立，重启后可能清空。' : '';
  }).catch(() => {});

  get('discovery-back').onclick = () => {
    stopIntakeHandoff();
    discoveryPanel.classList.remove('workspace-open','mobile-reading');
    syncLandingActions();
    syncResultVisibility();
    (verifiedPersonalResume ? get('discovery-return') : get('discovery-open-upload')).focus({preventScroll:true});
    window.scrollTo({top:0,behavior:'instant'});
  };
  document.querySelector('.brand').addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (!discoveryPanel.classList.contains('workspace-open')) return;
    event.preventDefault();
    tab('discovery');
    get('discovery-back').click();
  });
  get('discovery-return').onclick = async event => {
    if (resumeBusy || !verifiedPersonalResume) return;
    const button = event.currentTarget;
    const restored = await loadResume(() => verifiedPersonalResume, {restoring:true, kind:'personal', trigger:button});
    if (restored) openWorkspace(true, button);
    else get('discovery-open-upload').focus({preventScroll:true});
  };
  get('discovery-browse').onclick = () => {
    tab('discovery');
    get('discovery-settings').hidden = false;
    get('discovery-platform').value = 'offerdao';
    setMode('online');
    showOfferSourceState();
    openWorkspace();
    expandSearch(true);
    get('offerdao-query').focus();
  };

  function evidenceItem(item) {
    return el('li', '第 '+item.line+' 行 · '+item.quote);
  }

  async function loadResume(task, {restoring = false, inline = false, kind = null, trigger, statusId} = {}) {
    if (resumeBusy) return false;
    const revision = ++resumeLoad;
    const controller = new AbortController();
    const progress = get('upload-progress');
    const timer = setTimeout(() => controller.abort('timeout'), 30000);
    get('cancel-upload').onclick = () => controller.abort('cancel');
    progress.hidden = restoring;
    resumeBusy = true;
    trigger?.setAttribute('aria-busy','true');
    const profile = get(statusId || (kind === 'example' ? 'example-profile' : 'discovery-profile'));
    profile.classList.remove('error');
    profile.textContent = restoring ? (trigger ? '正在恢复简历…' : '') : '正在解析简历并生成职位词…';
    const buttons = document.querySelectorAll('#upload-form button, #landing-jd, #discovery-resume-form button, #discovery-paste-form button, #discovery-resume-panel button, #discovery-use-example, #discovery-return, #discovery-open-upload');
    let resume;
    const submit = get('discovery-task-form').querySelector('[type=submit]');
    buttons.forEach(button => button.disabled = true);
    submit.disabled = true;
    try {
      resume = await task(controller.signal);
      const result = await api('/api/discovery/resumes/'+encodeURIComponent(resume.id)+'/terms', {signal:controller.signal});
      clearTimeout(timer);
      progress.hidden = true;
      if (result.resume_id !== resume.id || !result.resume_version) throw Error('无法确认简历版本，请重试。');
      if (resume.staged) {
        if (result.review.uncertain && !confirm('未识别出明确的教育、项目或工作经历，请确认这是简历。取消可重新选择。\n\n'+result.review.text.slice(0,220))) {
          profile.textContent = '已取消使用，可重新选择简历。';
          return false;
        }
        if (!inline) await post('/api/resumes/'+encodeURIComponent(resume.id)+'/select',{});
      }
      prepareReview(result.review);
      if (revision !== resumeLoad) return false;
      const keepRanking = inline && Boolean(batch?.resume);
      const crossingExample = !keepRanking && resumeId && resumeId !== resume.id &&
        (resumeKind === 'example') !== (kind === 'example');
      const changed = resumeId !== resume.id || resumeVersion !== result.resume_version;
      resumeId = resume.id;
      resumeVersion = result.resume_version;
      resumeName = resume.name;
      resumeKind = kind;
      const saved = readSearchDraft();
      if (changed) {
        applicationDrafts.clear();
        manualOfferQuery = manualOfferType = false;
        get('offerdao-query').value = '';
        get('offerdao-type').value = '';
        get('offerdao-city').value = '';
      }
      resumeSearchTerms = result.suggestions.map(item=>item.term);
      const primary = result.suggestions[0];
      preferredSearchTerms = ['求职方向','简历抬头','工作经历','转行探索'].includes(primary?.kind)
        ? [primary.term] : result.preferred_terms || [];
      if (crossingExample) {
        invalidateOffers();
        clearTimeout(pollTimer);
        clearTimeout(agentTimer);
        taskId = agentId = null;
        batch = null;
        sessionStorage.removeItem('discovery-task');
        sessionStorage.removeItem('discovery-agent');
        showOfferPanel(false);
        get('agent-trace').hidden = true;
        get('discovery-attribution').hidden = true;
        resetResultPane();
        get('discovery-round').hidden = true;
        get('discovery-status').textContent = '请选择搜索条件后开始搜索。';
      }
      if (changed && !restoring && !keepRanking) {
        const source = get('discovery-platform').value;
        sourceRevision++;
        invalidateOffers();
        clearTimeout(pollTimer);
        clearTimeout(agentTimer);
        taskId = agentId = null;
        sessionStorage.removeItem('discovery-task');
        sessionStorage.removeItem('discovery-agent');
        showOfferPanel(false);
        resetResultPane();
        get('agent-trace').hidden = true;
        get('discovery-round').hidden = true;
        get('discovery-status').textContent = '请选择搜索条件后开始搜索。';
        get('discovery-task-form').reset();
        get('discovery-platform').value = source;
        get('discovery-mode').value = 'online';
      }
      if (changed && keepRanking && offerPage) {
        offerPage = null;
        updateOfferPagination(null);
        get('offerdao-return').hidden = true;
      }
      if (changed || !keepRanking) {
        get('discovery-terms').replaceChildren();
        get('discovery-add').disabled = false;
        const terms = saved?.terms || resumeSearchTerms;
        (terms.length ? terms : ['']).forEach(addTerm);
      }
      if (saved && (restoring || changed)) {
        manualOfferQuery = saved.manualOfferQuery === true;
        manualOfferType = saved.manualOfferType === true;
        for (const [id,value] of Object.entries(saved.fields)) {
          if (draftFields.includes(id)) get(id).value = value;
        }
        if (!manualOfferQuery) get('offerdao-query').value = '';
        if (!manualOfferType) get('offerdao-type').value = '';
        get('discovery-mode').value = ['import','paste'].includes(saved.mode) ? 'online' : saved.mode;
      }
      const roles = get('occupation-directions');
      roles.replaceChildren(...result.suggestions.map(item=>el('li', [item.kind, item.term,
        '第 '+item.line+' 行 · '+item.quote, ...(item.needs || []),
        ...(item.references || []).map(ref=>'模板 '+ref.id+' '+ref.title)].filter(Boolean).join(' · '))));
      get('occupation-suggestions').hidden = !roles.childElementCount;
      get('discovery-settings').hidden = false;
      profile.textContent = '';
      get('discovery-terms-hint').textContent = result.needs_input ? '简历证据不足以生成三个职位词，可编辑或补填。' : '可调整建议，去重后最多五个。';
      const summary = get('discovery-summary');
      summary.replaceChildren();
      const suggestions = el('ul');
      for(const item of result.suggestions) suggestions.append(el('li', item.term+' · 第 '+item.line+' 行 · '+item.quote));
      if(suggestions.childElementCount) summary.append(el('h3','职位词依据'),suggestions);
      for(const [category, items] of Object.entries(result.summary)){
        if (!items.length) continue;
        const list = el('ul');
        list.append(...items.map(evidenceItem));
        summary.append(el('h3', category), list);
      }
      get('discovery-evidence').hidden = !summary.childElementCount;
      const ref = {id:resume.id,name:resume.name,kind};
      sessionStorage.setItem(activeResumeKey, JSON.stringify(ref));
      if (kind === 'personal') {
        verifiedPersonalResume = ref;
        sessionStorage.setItem(personalResumeKey, JSON.stringify(ref));
      }
      setMode(get('discovery-mode').value);
      if (!keepRanking && offerSource() && !taskId && !offerPage) showOfferSourceState();
      if (keepRanking) renderJobs();
      updateResumeStatus();
      if (!restoring && statusId !== 'materials-profile') openWorkspace(!inline, trigger);
      syncLandingActions();
      return true;
    } catch (e) {
      if (revision !== resumeLoad) return false;
      if (controller.signal.aborted) e = Error(controller.signal.reason==='timeout' ? '简历解析超时，请重试或粘贴文本。' : '已取消，可重新上传。');
      profile.textContent = '';
      if (inline) {
        const message = get('discovery-inline-error');
        message.textContent = e.message;
        message.hidden = false;
      } else if (!restoring) {
        profile.classList.add('error');
        profile.textContent = e.message;
      } else {
        const expired = [404, 410, 422].includes(e.status);
        if (expired && readResumeRef(activeResumeKey)?.id === resume?.id) sessionStorage.removeItem(activeResumeKey);
        if (kind === 'personal') {
          verifiedPersonalResume = null;
          if (expired && readResumeRef(personalResumeKey)?.id === resume?.id) sessionStorage.removeItem(personalResumeKey);
          syncLandingActions();
        }
        if (trigger) {
          profile.classList.add('error');
          profile.textContent = expired ? '上次简历已失效，请重新上传。' : '暂时无法恢复简历，可以重新上传或刷新后再试。';
        }
      }
      return false;
    } finally {
      clearTimeout(timer);
      progress.hidden = true;
      trigger?.removeAttribute('aria-busy');
      if (revision === resumeLoad) {
        resumeBusy = false;
        buttons.forEach(button => button.disabled = false);
        submit.disabled = searchBusy;
      }
    }
  }

  get('upload-form').onsubmit = async event => {
    event.preventDefault();
    const file = get('resume-file').files[0];
    if (!file) return;
    const saved = await loadResume(signal => uploadResumeFile(file,signal), {
      kind:'personal', inline:false, statusId:'materials-profile', trigger:event.submitter,
    });
    if (saved) {
      notice('简历已更新，可在岗位发现中检查简历。');
      await refresh();
    }
  };

  get('discovery-resume-form').onsubmit = event => {
    event.preventDefault();
    const file = get('discovery-resume').files[0];
    if (!file) return;
    loadResume(signal => uploadResumeFile(file, signal),{kind:'personal', trigger:event.submitter, statusId:'manual-resume-profile'});
  };
  get('discovery-paste-form').onsubmit = event => {
    event.preventDefault();
    loadResume(signal => uploadResumeFile(new File([get('discovery-resume-text').value],'粘贴的简历.txt'), signal),{kind:'personal', trigger:event.submitter, statusId:'manual-resume-profile'});
  };
  async function uploadResumeFile(file, signal) {
    if (!file.size) throw Error('文件为空，请重新选择简历。');
    if (file.size > 5*1024*1024) throw Error('文件超过 5 MiB，请压缩或粘贴简历文本。');
    if (!/\.(pdf|txt|md)$/i.test(file.name)) throw Error('格式不支持，请转换为文字版 PDF、TXT 或 Markdown。');
    const form = new FormData();
    form.append('file', file);
    return {...await api('/api/discovery/resumes', {method:'POST', body:form, signal}), staged:true};
  }

  function setResumeFilename(details, name) {
    const summary = details.querySelector('summary');
    if (summary.textContent === name) return;
    details.open = false;
    summary.textContent = name;
    summary.title = name;
    details.querySelector('p').textContent = name;
  }

  function updateResumeStatus() {
    const status = get('workspace-resume');
    setResumeFilename(get('workspace-resume-file'), resumeName);
    status.hidden = !resumeName;
    const ranked = batch?.resume;
    const hasRanking = Boolean(ranked);
    const updated = Boolean(resumeId && hasRanking && (ranked.id !== resumeId || ranked.version !== resumeVersion));
    get('discovery-attach-resume').textContent = resumeId ? '更换简历' : '上传简历';
    get('discovery-resume-panel-title').textContent = resumeId ? '更换简历' : '上传简历';
    get('discovery-resume-name').textContent = resumeName ? '当前文件 · '+resumeName : '尚未上传简历';
    get('discovery-reading-tools').hidden = !hasRanking;
    get('discovery-resume-update').hidden = !hasRanking;
    get('discovery-resume-status').textContent = updated ? '简历已更新，当前结果仍基于上一份简历' : '';
    const ranking = get('discovery-ranking-resume');
    ranking.hidden = !hasRanking;
    setResumeFilename(ranking, hasRanking ? '本轮使用 · '+ranked.name : '');
    const reanalyze = get('discovery-reanalyze');
    const running = reanalysis?.id === taskId;
    reanalyze.hidden = !(updated && batch.jobs.length && terminal(batch.stage));
    reanalyze.disabled = running;
    reanalyze.textContent = running ? '正在用新简历分析…' : agentId ? '用新简历重跑 Agent' : '用新简历重新分析';
  }

  function toggleResumePanel(open, returnFocus = true) {
    const panel = get('discovery-resume-panel');
    const trigger = get('discovery-attach-resume');
    panel.hidden = !open;
    get('discovery-result').classList.toggle('resume-panel-open', open);
    trigger.setAttribute('aria-expanded', String(open));
    if (open) {
      if (!desktop.matches) panel.scrollIntoView({block:'nearest'});
      get('discovery-inline-resume').focus({preventScroll:true});
    } else {
      panel.reset();
      get('discovery-inline-error').hidden = true;
      if (returnFocus) trigger.focus();
    }
  }
  get('discovery-attach-resume').onclick = () => toggleResumePanel(get('discovery-resume-panel').hidden);
  get('discovery-close-resume').onclick = () => toggleResumePanel(false);
  get('discovery-resume-panel').onsubmit = async event => {
    event.preventDefault();
    const file = get('discovery-inline-resume').files[0];
    if (!file) return;
    const trigger = get('discovery-attach-resume');
    trigger.disabled = true;
    get('discovery-inline-error').hidden = true;
    try {
      if (await loadResume(signal => uploadResumeFile(file, signal), {inline:true, kind:'personal'})) {
        trigger.disabled = false;
        toggleResumePanel(false);
      }
    } finally { trigger.disabled = false; }
  };
  get('discovery-reanalyze').onclick = async event => {
    if (resumeBusy || searchBusy || reanalysis?.id === taskId) return;
    const button = event.currentTarget;
    if (agentId) { get('agent-form').requestSubmit(); return; }
    const sourceTask = taskId;
    button.disabled = true;
    try {
      const task = await post('/api/discovery/tasks/'+sourceTask+'/reanalyze', {resume_id:resumeId});
      if (taskId === sourceTask) {
        clearTimeout(pollTimer);
        taskId = task.id;
        reanalysis = {id:task.id, previousTask:sourceTask};
        updateResumeStatus();
        get('discovery-status').textContent = '正在用新简历分析，暂时显示上轮结果。';
        poll();
      }
    } catch (e) { error(e.message); }
    finally { button.disabled = reanalysis?.id === taskId; }
  };

  const draftFields = ['discovery-platform','offerdao-query','offerdao-city','offerdao-type','discovery-job-type','discovery-country','discovery-city','discovery-limit',
    'discovery-months','discovery-available','discovery-days','discovery-graduation','discovery-degree'];
  const searchDraftKey = () => resumeKind === 'example' ? 'discovery-example-search-draft' : 'discovery-search-draft';
  const profileSearchDraftKey = () => [searchDraftKey(),resumeId,resumeVersion].join(':');
  function readSearchDraft() {
    try {
      const draft = JSON.parse(sessionStorage.getItem(profileSearchDraftKey()) || sessionStorage.getItem(searchDraftKey()));
      return draft?.id === resumeId && draft.version === resumeVersion ? draft : null;
    } catch { return null; }
  }
  function saveSearchDraft() {
    if (!resumeId || resumeBusy) return;
    sessionStorage.setItem(profileSearchDraftKey(), JSON.stringify({
      id:resumeId, version:resumeVersion, mode:get('discovery-mode').value,
      manualOfferQuery, manualOfferType,
      terms:[...get('discovery-terms').querySelectorAll('input')].map(input=>input.value),
      fields:Object.fromEntries(draftFields.map(id=>[id,get(id).value])),
    }));
  }
  get('discovery-task-form').addEventListener('input', saveSearchDraft);
  get('discovery-add').onclick = () => { addTerm(); saveSearchDraft(); };
  function offerKeyword(term) {
    const broadKeywords = [
      [/\bdevops\b|自动化运维/i,'DevOps'],
      [/\bsre\b|站点可靠性/i,'SRE'],
      [/云平台|Cloud Operations/i,'云平台'],
      [/运维|Linux Systems|系统管理员/i,'运维'],
      [/\bagents?\b|智能体/i,'Agent'],
      [/大模型|\bllms?\b|生成式\s*AI/i,'大模型'],
    ];
    const matching = broadKeywords.find(([pattern])=>pattern.test(term));
    return matching?.[1] || term.trim().replace(/(?:实习生?|\bintern(?:ship)?)$/i,'')
      .replace(/(?:工程师|开发人员|专员|经理|顾问)$/,'').trim();
  }
  function recommendOfferQuery() {
    if (manualOfferQuery) return;
    const preferred = new Set(preferredSearchTerms.map(term=>key(offerKeyword(term))));
    const term = resumeSearchTerms.find(term => preferred.has(key(offerKeyword(term)))) || resumeSearchTerms[0];
    if (!term) return;
    const internship = /(?:实习|\bintern(?:ship)?\b)/i.test(term);
    if (!manualOfferType) get('offerdao-type').value = internship ? '实习' : '';
    get('offerdao-query').value = offerKeyword(term);
  }

  const unavailableOffer = () => offerSupported === false || offerReady === false;
  function offerUnavailableMessage() {
    return offerSupported === false ? '当前运行的后端没有 Offer岛接口，请重新启动工作台。'
      : 'Offer岛来源当前不可用，尚未配置个人 API Key（OFFERDAO_API_KEY）。可切换来源或粘贴 JD。';
  }

  function setMode(mode) {
    if (get('discovery-mode').value !== mode) sourceRevision++;
    const online = mode === 'online';
    get('discovery-mode').value = mode;
    const offer = offerSource();
    if (!offer && (browsingOffers() || offerPage)) {
      invalidateOffers();
      showOfferPanel(false);
      resetResultPane();
      get('discovery-status').textContent = '请选择搜索条件后开始搜索。';
      get('discovery-attribution').hidden = true;
    }
    get('discovery-platform-field').hidden = !online;
    get('discovery-source-static').hidden = online;
    get('offerdao-fields').hidden = !offer;
    get('offerdao-query').required = offer;
    get('discovery-remote-terms').hidden = offer;
    if (offer) recommendOfferQuery();
    get('discovery-file-field').hidden = mode !== 'import';
    get('discovery-job-file').required = mode === 'import';
    get('discovery-jd-field').hidden = mode !== 'paste';
    get('discovery-jd').required = mode === 'paste';
    get('discovery-limit').disabled = mode === 'paste' || offer;
    get('discovery-limit-field').hidden = offer;
    get('discovery-online').hidden = online;
    get('discovery-source-label').textContent = online ? 'Himalayas · 远程' : mode === 'import' ? '本地文件' : mode === 'paste' ? '手动粘贴' : '脱敏演示';
    get('discovery-city-field').hidden = online;
    get('discovery-country-field').hidden = !online || offer;
    get('discovery-type-field').hidden = !online || offer;
    get('discovery-submit').textContent = {
      online:resumeId ? '搜索并排名' : '搜索岗位', import:'导入并排名', paste:'分析岗位正文', demo:'运行脱敏演示',
    }[mode];
    get('discovery-mode-note').textContent = offer
      ? (offerSupported === false ? '当前运行的后端缺少 Offer岛接口，请重启工作台。'
        : offerReady === false ? 'Offer岛尚未配置个人 API Key，可切换来源或粘贴 JD。'
        : resumeId ? '搜索已审核岗位，并自动匹配本页岗位。' : '可先浏览岗位，添加简历后自动匹配本页。')
      : online
      ? '搜索 Himalayas 公开远程岗位。国家/地区用于筛选允许远程工作的范围。'
      : mode === 'import' ? '读取你选择的本地文件，按职位词筛选。'
      : mode === 'paste' ? '使用当前简历和粘贴的正文分析单个岗位。' : '使用内置虚构岗位。';
    for (const id of ['discovery-platform', 'offerdao-type', 'discovery-job-type']) {
      get(id).dispatchEvent(new Event('picker-sync'));
    }
  }
  function showOfferPanel(show) {
    offerPreview = show;
    if (!show) get('offerdao-pagination').hidden = true;
    get('offerdao-return').hidden = show || !offerPage;
    if (show) {
      get('discovery-result').hidden = false;
      discoveryPanel.classList.remove('mobile-reading');
    }
  }

  function renderOfferPage(page, stage, message, failure) {
    showOfferPanel(true);
    get('agent-trace').hidden = true;
    selectedJob = null;
    for (const name of ['filter-grade', 'filter-city', 'filter-term']) get(name).value = '';
    get('filter-unknown').checked = false;
    const jobs = (page?.jobs || []).map(job => ({...job, local_job_id:job.source_id, matched_terms:[]}));
    batch = {
      platform:'offerdao', mode:'online', stage, jobs, terms:[], counts:{}, failure,
      message:message || (jobs.length ? '来源共 '+page.total+' 张卡片 · 本页 '+jobs.length+' 个岗位'
        : '本页无符合条件的岗位。可缩短关键词或放宽条件后重新搜索。'),
    };
    updateOfferPagination(page);
    get('discovery-list').scrollTop = 0;
    update();
  }

  function updateOfferPagination(page) {
    get('offerdao-prev').disabled = !page || page.offset === 0;
    get('offerdao-next').disabled = !page || page.offset + page.limit >= page.total;
    get('offerdao-pagination').hidden = get('offerdao-prev').disabled && get('offerdao-next').disabled;
  }

  function invalidateOffers() {
    offerRevision++;
    offerAbort?.abort();
    offerAbort = null;
    if (offerPreview || offerPage || batch?.platform === 'offerdao') {
      clearTimeout(pollTimer);
      taskId = null;
      sessionStorage.removeItem('discovery-task');
      renderOfferPage(null, 'idle', '请按当前条件重新搜索。');
    }
    offerPage = null;
    get('offerdao-return').hidden = true;
  }

  function offerLink(url, text) {
    if (!url || !/^https?:\/\//i.test(url)) return null;
    const link = el('a', text);
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  }

  function availability() {
    return {
      internship_months:get('discovery-months').valueAsNumber || null,
      available_from:get('discovery-available').value || null,
      weekly_days:get('discovery-days').valueAsNumber || null,
    };
  }

  async function rankOfferPage(page) {
    if (!resumeId || !page.jobs.length) return;
    const revision = offerRevision;
    const currentResume = resumeId;
    get('discovery-status').textContent = batch.message+' · 正在提交本页分析…';
    try {
      const q = get('offerdao-query').value;
      const rankingTerm = q.trim();
      const task = await post('/api/discovery/tasks', {
        resume_id:currentResume, platform:'offerdao', mode:'source_page',
        terms:rankingTerm.length >= 2 && rankingTerm.length <= 48 && !/[。！？；;]/.test(rankingTerm) ? [rankingTerm] : [],
        source_query:q, source_employment_type:get('offerdao-type').value || null,
        jobs:page.jobs.slice(0,100), source_total:page.total, source_offset:page.offset, source_limit:page.limit,
        job_type:get('offerdao-type').value === '实习' ? 'internship' : 'any',
        city:get('offerdao-city').value.trim() || null,
        ...availability(),
        degree:get('discovery-degree').value || null,
        graduation_year:get('discovery-graduation').valueAsNumber || null,
      });
      if (revision === offerRevision && currentResume === resumeId && offerSource()) {
        watch(task.id, false, true, true);
      }
    } catch (problem) {
      if (revision === offerRevision) get('discovery-status').textContent = batch.message+' · '+problem.message;
    }
  }

  async function searchOffers(offset = 0) {
    const q = get('offerdao-query').value;
    if (!q.trim()) return;
    clearTimeout(pollTimer);
    clearTimeout(agentTimer);
    taskId = agentId = null;
    sessionStorage.removeItem('discovery-task');
    sessionStorage.removeItem('discovery-agent');
    if (unavailableOffer()) {
      renderOfferPage(null,'failed',offerUnavailableMessage(),'unavailable');
      return;
    }
    if (Date.now() < offerRetryAt) {
      renderOfferPage(null,'failed','Offer岛查询受限，请在 '+Math.ceil((offerRetryAt-Date.now())/1000)+' 秒后手动重试。','rate');
      return;
    }
    const limit = offset ? offerPage?.limit : 12;
    if (!limit) return;
    offerAbort?.abort();
    const controller = new AbortController();
    offerAbort = controller;
    const revision = ++offerRevision;
    const params = new URLSearchParams({q, limit, offset});
    saveSearchDraft();
    const location = get('offerdao-city').value.trim();
    const employmentType = get('offerdao-type').value;
    if (location) params.set('location', location);
    if (employmentType) params.set('employment_type', employmentType);
    renderOfferPage(null, 'fetching', '正在搜索岗位…');
    try {
      const page = await api('/api/discovery/offerdao/search?'+params, {signal:controller.signal});
      if (revision !== offerRevision) return;
      offerPage = page;
      renderOfferPage(page, 'complete');
      rankOfferPage(page);
      if (!offset && !desktop.matches) {
        expandSearch(false);
        get('discovery-result').scrollIntoView({block:'start'});
      }
    } catch (problem) {
      if (revision !== offerRevision) return;
      offerPage = null;
      if (problem.status === 429) offerRetryAt = Date.now()+1000*problem.retryAfter;
      const failure = ['OFFERDAO_NOT_CONFIGURED','OFFERDAO_AUTH','OFFERDAO_FORBIDDEN'].includes(problem.code)
        ? 'unavailable' : problem.status === 429 ? 'rate' : 'request';
      renderOfferPage(null, 'failed', problem.message+' 可切换来源或粘贴 JD。', failure);
    } finally {
      if (revision === offerRevision) offerAbort = null;
    }
  }

  get('offerdao-prev').onclick = () => { if (offerPage && !offerAbort) searchOffers(Math.max(0,offerPage.offset-offerPage.limit)); };
  get('offerdao-next').onclick = () => { if (offerPage && !offerAbort) searchOffers(offerPage.offset+offerPage.limit); };
  get('offerdao-return').onclick = () => {
    if (!offerPage) return;
    clearTimeout(pollTimer);
    taskId = null;
    renderOfferPage(offerPage, 'complete');
  };
  get('discovery-platform').onchange = () => {
    sourceRevision++;
    invalidateOffers();
    clearTimeout(pollTimer);
    clearTimeout(agentTimer);
    taskId = agentId = null;
    sessionStorage.removeItem('discovery-task');
    sessionStorage.removeItem('discovery-agent');
    resetResultPane();
    get('agent-trace').hidden = true;
    setMode('online');
    if (offerSource()) showOfferSourceState();
    else {
      get('discovery-round').hidden = true;
      get('discovery-status').textContent = '请选择搜索条件后开始搜索。';
    }
    saveSearchDraft();
  };
  get('offerdao-query').addEventListener('input', () => { manualOfferQuery = true; });
  get('offerdao-type').addEventListener('input', () => { manualOfferType = true; });
  for (const id of ['offerdao-query','offerdao-city','offerdao-type','discovery-degree',
    'discovery-months','discovery-available','discovery-days','discovery-graduation']) {
    get(id).addEventListener('input', () => { if (offerSource()) invalidateOffers(); });
  }
  function showOfferSourceState() {
    if (unavailableOffer()) renderOfferPage(null,'failed',offerUnavailableMessage(),'unavailable');
    else renderOfferPage(null,'idle','请按当前条件搜索。');
  }
  api('/api/discovery/sources').then(data => {
    const source = data.sources.find(item=>item.id==='offerdao');
    offerSupported = Boolean(source);
    offerReady = source?.ready;
    if (offerSource()) {
      setMode('online');
      if (unavailableOffer() && !offerPage && !offerAbort) showOfferSourceState();
    }
  }).catch(()=>{});

  get('discovery-import').onclick = () => setMode('import');
  get('discovery-paste-jd').onclick = () => {
    setMode('paste');
    get('discovery-jd').focus();
  };
  get('discovery-demo').onclick = () => {setMode('demo'); get('discovery-task-form').requestSubmit(get('discovery-submit'));};
  get('discovery-online').onclick = () => setMode('online');
  const preferenceIds = ['discovery-city','discovery-country',
    'discovery-job-type','discovery-months','discovery-available','discovery-days','discovery-graduation','discovery-limit'];
  for (const id of preferenceIds) {
    const input = get(id);
    const saved = localStorage.getItem(id);
    if (saved !== null && (input.tagName !== 'SELECT' || [...input.options].some(option=>option.value === saved))) input.value = saved;
    input.addEventListener('change',() => localStorage.setItem(id,input.value));
  }
  setMode('online');

  function replaceOptions(id, items) {
    const select = get(id);
    const current = select.value;
    const keep = select.options[0];
    select.replaceChildren(keep);
    for (const [value, label] of items) {
      const option = el('option', label);
      option.value = value;
      select.append(option);
    }
    if ([...select.options].some(option => option.value === current)) select.value = current;
  }

  function showDetail(job, animate = false) {
    const root = get('discovery-detail');
    root.hidden = false;
    const snapshot = JSON.stringify([resumeId,resumeVersion,taskId,batch?.stage,job]);
    if (snapshot === lastDetailSnapshot) return;
    lastDetailSnapshot = snapshot;
    const detail = el('div',undefined,'detail-evidence');
    const heading = el('div',undefined,'detail-heading');
    heading.append(el('h3',job.title || '未提供岗位名'));
    const analysis = job.analysis;
    const compact = job.source === 'offerdao';
    const origin = platformNames[job.source];
    const metadata = el('div', undefined, 'discovery-job-meta muted');
    const metaValues = [job.company, compact ? null : job.team, job.city, job.employment_type, job.salary_raw,
      !compact && job.published_at && '发布于 '+job.published_at, origin && '来源 · '+origin,
      job.detail_status === 'detail' ? (!compact && '已读取详情') : '仅列表 · 完整 JD 待核对'];
    for (const value of metaValues.filter(Boolean)) {
      metadata.append(el('span', value));
    }
    heading.append(metadata);
    let application;
    if (['offerdao','himalayas'].includes(job.source)) {
      const draftKey = JSON.stringify([resumeId,resumeVersion,job.source,job.source_id || job.url,job.title,job.jd,job.jd_summary,job.contact_emails,job.application_url,job.url,job.original_source_url]);
      if (!applicationDrafts.has(draftKey)) {
        if (applicationDrafts.size >= 12) {
          const unused = [...applicationDrafts].find(([, panel]) =>
            !panel.querySelector('.discovery-mail-editor')?.childElementCount && !panel.dataset.statementOpen && !panel.querySelector('button:disabled'));
          if (unused) applicationDrafts.delete(unused[0]);
        }
        applicationDrafts.set(draftKey,applicationPanel(job));
      }
      application = applicationDrafts.get(draftKey);
    }
    const openJD = root.dataset.jobKey === jobKey(job) && root.querySelector('.job-description')?.open;
    const openAnalysis = root.dataset.jobKey === jobKey(job) ? root.querySelector('.offer-match-details')?.open : undefined;
    root.dataset.jobKey = jobKey(job);
    if (application && application.parentElement === root) {
      for (const child of [...root.children]) if (child !== application) child.remove();
      application.before(heading);
      application.after(detail);
    } else {
      root.replaceChildren(heading,...(application ? [application] : []),detail);
    }
    if (animate && desktop.matches && matchMedia('(prefers-reduced-motion: no-preference)').matches) {
      detailMotion?.cancel();
      detailMotion = root.animate([{opacity:.68,transform:'translateY(3px)'},{opacity:1,transform:'none'}],
        {duration:150,easing:'ease-out'});
    }
    if (job.retrieved_by?.length) detail.append(el('p','来源检索词 · '+job.retrieved_by.join('、'),'muted'));
    if (!compact && job.lexical_matches?.length) detail.append(el('p','标题或 JD 文本命中 · '+job.lexical_matches.join('、'),'muted'));
    if (job.remote) {
      const locations = job.location_restrictions || [];
      const timezones = job.timezone_restrictions || [];
      const restrictions = el('div', undefined, 'discovery-job-meta discovery-remote');
      restrictions.append(el('span',locations.length ? '允许远程工作的地区：'+locations.join('、') : '远程 · 来源未列出国家限制'));
      if (timezones.length) restrictions.append(el('span','时区：'+timezones.join('、')));
      detail.append(restrictions);
    }
    if (!analysis) {
      if (job.source === 'offerdao') {
        detail.append(el('p',job.error || (resumeId ? '待匹配 · 可先浏览原文' : '添加简历后可对本页岗位排名。')));
        if (!resumeId) {
          const add = el('button','添加简历后排名','secondary');
          add.type = 'button';
          add.onclick = () => toggleResumePanel(true);
          detail.append(add);
        }
        appendJobSource(detail, job, openJD);
      } else {
        detail.append(el('p',job.error || '等待分析'));
      }
      return;
    }
    const strip = el('div',undefined,'match-strip');
    strip.append(gradeBadge('span',analysis.rank,'证据匹配 · '+analysis.grade+' · 证据分 '+analysis.match_score+'/100'));
    const unknown = analysis.conditions.filter(item => item.status === '待确认').length;
    const conflicts = analysis.conditions.filter(item => item.status === '冲突').length;
    if (unknown || conflicts) strip.append(el('span',[unknown && '待核对 '+unknown+' 项',
      conflicts && '冲突 '+conflicts+' 项'].filter(Boolean).join(' · '),'condition-count'));
    const mode = {model_with_rules:'模型提取 + 规则评分',local_rules:'本地规则分析',local_fallback:'模型不可用 · 本地规则分析'};
    strip.append(el('small',mode[analysis.evaluation_mode] || '规则评分'));
    detail.append(strip,el('p',analysis.reason));
    if (analysis.score_basis) detail.append(el('p',analysis.score_basis,'muted'));
    const notes = compact ? el('details',undefined,'offer-match-details') : detail;
    if (compact) {
      const highlights = [
        ['条件冲突', analysis.conditions.filter(item=>item.status === '冲突').map(item=>item.name+(item.evidence?' · '+item.evidence:''))],
        ['简历证据', analysis.evidence.slice(0,1).map(item=>'第 '+item.line+' 行 · '+item.quote)],
        ['主要缺口', analysis.gaps.slice(0,3)],
      ];
      for (const [label, items] of highlights) {
        if (items.length) detail.append(el('p',label+' · '+items.join('；')));
      }
      notes.open = openAnalysis ?? true;
      notes.append(el('summary','岗位与匹配明细'));
      detail.append(notes);
    }
    const groups = [
      ['个人条件自查', analysis.conditions.map(item=>item.name+' · '+(item.name==='正式经验' && item.evidence ? '请核对本人年限' : item.status)+(item.evidence?' · '+item.evidence:''))],
      ['最相关简历证据', analysis.evidence.map(item=>'第 '+item.line+' 行 · '+item.quote)],
      ['关键缺口', analysis.gaps],
      ['岗位核心职责', analysis.duties],
      ['必需技能与要求', analysis.required],
      ['加分技能', analysis.bonus],
      ['向 HR 确认', analysis.questions],
    ];
    for(const [title, items] of groups){
      if (compact && !items.length) continue;
      notes.append(el('h4',title));
      if (!items.length) { notes.append(el('p','暂无可核实信息','muted')); continue; }
      const list = el('ul');
      list.append(...items.map(item=>el('li',item)));
      notes.append(list);
    }
    notes.append(el('h4','下一步投递建议'),el('p',analysis.recommendation));
    if (batch?.mode === 'source_page' && terminal(batch.stage) && taskId && batch.resume?.id === resumeId) {
      const rerun = el('button','重跑此岗位','secondary');
      rerun.type = 'button';
      rerun.onclick = async () => {
        const current = taskId;
        const revision = offerRevision;
        rerun.disabled = true;
        try {
          await post('/api/discovery/tasks/'+current+'/retry?job_id='+encodeURIComponent(job.local_job_id),{});
          if (taskId === current && revision === offerRevision) watch(current,false,true,true);
        } catch (problem) { error(problem.message); }
        finally { rerun.disabled = false; }
      };
      notes.append(rerun);
    }
    notes.append(draftPanel(job));
    appendJobSource(detail, job, openJD);
  }

  function appendJobSource(detail, job, open = false) {
    const jd = el('details',undefined,'job-description');
    jd.open = Boolean(open);
    jd.append(el('summary',job.jd?'查看 JD 原文':'查看岗位摘要'),el('pre',job.jd || job.jd_summary || '未提供岗位描述'));
    detail.append(jd);
    if (job.source === 'offerdao') return;
    const url = job.url || job.source_page_url;
    if (url && /^https?:\/\//i.test(url)) {
      const link = el('a',job.url ? '打开岗位原页' : '打开来源列表页');
      link.href=url; link.target='_blank'; link.rel='noopener noreferrer';
      detail.append(link);
    }
    if (job.source !== 'himalayas' && job.application_url && job.application_url !== url && /^https?:\/\//i.test(job.application_url)) {
      const apply = el('a','打开官方申请入口','button-link secondary');
      apply.href = job.application_url; apply.target = '_blank'; apply.rel = 'noopener noreferrer';
      detail.append(' ',apply);
    }
  }

  async function postDraft(data) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      return await api('/api/discovery/drafts', {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data), signal:controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) throw Error('请求等待超时。可保留现有草稿，稍后重新生成。');
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  function renderDraftEvidence(container, evidence) {
    const shownRequirements = new Set();
    const groups = evidence.map(item => {
      const row = el('li');
      const requirement = item.requirement?.trim();
      if (requirement && !shownRequirements.has(requirement)) {
        row.append(el('p',requirement,'draft-requirement'));
        shownRequirements.add(requirement);
      }
      const line = el('p','简历第 '+item.line+' 行 · '+(item.quote || item.topics.join('、')));
      row.append(line);
      return row;
    });
    container.replaceChildren(...groups);
  }

  function draftStatus(draft) {
    if (draft.missing_facts?.length) {
      return draft.mode === '待补充' ? '' : '请补充'+draft.missing_facts.join('、')+'。';
    }
    return draft.fallback_reason && draft.mode !== '待补充' ? '已提供参考草稿，可编辑或重新生成。' : '';
  }

  function applicationAnchor(job) {
    try {
      const target = new URL(job.application_url);
      if (!['https:','http:'].includes(target.protocol) || target.username || target.password) return null;
      const link = offerLink(job.application_url,'前往申请');
      link.className = 'button-link';
      return link;
    } catch { return null; }
  }

  function webApplicationPanel(job) {
    const panel = el('section',undefined,'discovery-application');
    const actions = el('div',undefined,'actions');
    const direct = applicationAnchor(job);
    if (direct) actions.append(direct);
    else {
      const original = offerLink(job.url,'查看原帖');
      if (original) actions.append(original);
    }
    const toggle = el('button','生成申请陈述','secondary');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded','false');
    actions.append(toggle);

    const form = el('form',undefined,'discovery-statement');
    form.hidden = true;
    const language = el('select');
    for (const [value,name] of [['en','English'],['zh','中文']]) {
      const option = el('option',name);
      option.value = value;
      language.append(option);
    }
    const question = el('textarea');
    question.rows = 2;
    question.maxLength = 800;
    question.placeholder = '例如：Why are you a good fit for this role?';
    const limit = el('input');
    limit.type = 'number';
    limit.min = '1';
    limit.max = '500';
    limit.step = '1';
    const label = (name,input) => {
      const wrapper = el('label',name);
      wrapper.append(input);
      return wrapper;
    };
    const limitCaption = el('span');
    const limitLabel = label('',limit);
    limitLabel.prepend(limitCaption);
    const optionsDetails = el('details',undefined,'statement-options');
    optionsDetails.append(el('summary','更多选项'),limitLabel);
    const status = el('p',undefined,'muted');
    status.setAttribute('role','status');
    const output = el('div',undefined,'discovery-mail-editor');
    const body = el('textarea');
    body.rows = 8;
    const stats = el('p',undefined,'muted statement-length');
    const basis = el('details',undefined,'draft-basis');
    const evidenceRows = el('ul');
    basis.append(el('summary','查看撰写依据'),evidenceRows);
    const submit = el('button','生成陈述');
    submit.type = 'submit';
    const copy = el('button','复制陈述','secondary');
    const apply = el('button','采用新草稿','secondary');
    copy.type = apply.type = 'button';
    const editorHeading = el('div',undefined,'statement-editor-heading');
    const caption = el('label','申请陈述');
    body.id = 'statement-'+crypto.randomUUID();
    caption.htmlFor = body.id;
    editorHeading.append(caption,copy);
    output.append(editorHeading,body,stats,apply,basis);
    form.append(label('语言',language),label('招聘方问题（选填）',question),optionsDetails,submit,status,output);
    panel.append(el('h4','投递方式'),actions,form);
    const slots = new Map();
    const inputsByLanguage = new Map();
    let currentLanguage = language.value;

    const options = () => ({
      language:language.value, question:question.value.trim(), limit:limit.valueAsNumber || null,
    });
    const key = () => JSON.stringify(options());
    const count = value => language.value === 'zh' ? Array.from(value.replace(/\s/g,'')).length
      : value.trim() ? value.trim().split(/\s+/).length : 0;
    function render() {
      const slot = slots.get(key());
      const available = Boolean(slot?.draft);
      output.hidden = !available;
      submit.disabled = Boolean(slot?.pending);
      submit.textContent = available && !slot.pending ? '重新生成' : '生成陈述';
      limitCaption.textContent = language.value === 'zh' ? '最多字符数（选填）' : '最多英文词数（选填）';
      status.textContent = slot?.status || '';
      if (!available) return;
      if (body.value !== slot.body) body.value = slot.body;
      const size = count(slot.body);
      const max = options().limit;
      stats.hidden = !max;
      stats.textContent = max ? size+' / '+max+(language.value === 'zh' ? ' 字符' : ' 词')+
        (size > max ? ' · 超过上限' : '') : '';
      const evidence = slot.draft.evidence || [];
      basis.hidden = !evidence.length;
      if (evidenceRows.currentEvidence !== evidence) {
        renderDraftEvidence(evidenceRows,evidence);
        evidenceRows.currentEvidence = evidence;
      }
      apply.hidden = !slot.proposal;
    }
    toggle.onclick = () => {
      form.hidden = !form.hidden;
      if (!form.hidden) panel.dataset.statementOpen = 'true';
      toggle.setAttribute('aria-expanded',String(!form.hidden));
      if (!form.hidden) render();
    };
    language.onchange = () => {
      inputsByLanguage.set(currentLanguage, [question.value,limit.value]);
      currentLanguage = language.value;
      [question.value,limit.value] = inputsByLanguage.get(currentLanguage) || ['',''];
      render();
    };
    question.oninput = limit.oninput = render;
    body.oninput = () => {
      const slot = slots.get(key());
      slot.body = body.value;
      slot.edited = true;
      render();
    };
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(body.value);
        status.textContent = '已复制陈述';
      } catch { status.textContent = '无法访问剪贴板，请选中文本复制。'; }
    };
    function replace(slot,draft) {
      Object.assign(slot,{draft,body:draft.answer,edited:false,proposal:null});
    }
    apply.onclick = () => {
      const slot = slots.get(key());
      if (slot?.proposal) {
        replace(slot,slot.proposal);
        slot.status = '已采用新草稿。';
        render();
      }
    };
    form.onsubmit = async event => {
      event.preventDefault();
      if (!resumeId) { toggleResumePanel(true); return; }
      const chosen = key();
      const slot = slots.get(chosen) || {};
      if (slot.pending) return;
      const selectedResume = resumeId;
      const selectedVersion = resumeVersion;
      const refresh = Boolean(slot.draft);
      const request = {resume_id:selectedResume,application_job:job,statement:options(),...availability()};
      const sameResume = () => resumeId === selectedResume && resumeVersion === selectedVersion;
      const show = () => { if (sameResume() && key() === chosen) render(); };
      slots.set(chosen,slot);
      Object.assign(slot,{pending:true,proposal:null,status:'正在生成…'});
      show();
      try {
        if (!refresh) {
          const preview = await postDraft({...request,preview:true});
          if (!sameResume()) return;
          replace(slot,preview);
        }
        slot.status = '正在生成…';
        show();
        const draft = await postDraft(refresh ?
          {...request,regeneration_id:crypto.randomUUID()} : request);
        if (!sameResume()) return;
        if (!slot.edited) replace(slot,draft);
        else if (!draft.fallback_reason) slot.proposal = draft;
        slot.status = slot.proposal ? '新草稿可采用，当前编辑已保留。' : draftStatus(draft);
      } catch (problem) { slot.status = problem.message; }
      finally { slot.pending = false; show(); }
    };
    render();
    return panel;
  }


  function applicationPanel(job) {
    if (job.source === 'himalayas') return webApplicationPanel(job);
    const panel = el('section', undefined, 'discovery-application');
    panel.append(el('h4','投递方式'));
    const addresses = job.contact_emails || [];
    const actions = el('div', undefined, 'actions');
    const direct = !addresses.length && applicationAnchor(job);
    const original = offerLink(job.url,'查看原帖');
    const source = offerLink(job.original_source_url,'打开发布方来源');
    if (direct) {
      actions.append(...[direct,original,source].filter(Boolean));
      panel.append(actions);
      return panel;
    }
    const status = el('p', undefined, 'muted');
    status.setAttribute('role','status');
    const copy = async (value, label) => {
      try {
        await navigator.clipboard.writeText(value);
        status.textContent = '已复制'+label;
      } catch {
        status.textContent = '无法访问剪贴板，请选中文本复制。';
      }
    };
    const button = (label, action, variant = 'secondary') => {
      const control = el('button',label,variant);
      control.type = 'button';
      control.onclick = action;
      return control;
    };
    const recipient = el(addresses.length > 1 ? 'select' : addresses.length ? 'output' : 'input');
    const recipientLabel = el('label','收件人');
    if (addresses.length > 1) {
      for (const address of addresses) {
        const option = el('option',address);
        option.value = address;
        recipient.append(option);
      }
    } else if (addresses.length) {
      recipient.value = addresses[0];
    } else {
      recipient.type = 'email';
      recipient.maxLength = 254;
      recipient.placeholder = '可从原帖核对后填写';
      const help = job.source === 'offerdao' && document.body.classList.contains('public-workbench')
        ? '如原帖提供招聘邮箱，请在 Offer 岛登录查看并复制，再回这里粘贴。'
        : '岗位未提供可展示的招聘邮箱，可去原帖核对。';
      panel.append(el('p', help, 'muted'));
    }
    recipientLabel.append(recipient);
    const signature = el('input');
    signature.maxLength = 80;
    signature.placeholder = '只使用你在此确认的姓名';
    const signatureLabel = el('label','签名（选填）');
    signatureLabel.append(signature);
    const editor = el('div', undefined, 'discovery-mail-editor');
    let modified = false, active = false, proposal = null;
    const draftDetails = el('details',undefined,'draft-basis');
    const draftRows = el('ul');
    draftDetails.append(el('summary','查看撰写依据'),draftRows);
    const subject = el('input');
    const subjectLabel = el('label','主题');
    subjectLabel.append(subject);
    const body = el('textarea');
    body.rows = 8;
    const bodyLabel = el('label','正文');
    bodyLabel.append(body);
    const guidance = el('div',undefined,'muted');
    const controls = el('div', undefined, 'actions');
    const client = el('a','打开邮件客户端','button-link secondary');
    const validRecipient = address => address.length <= 254 &&
      /^[A-Za-z0-9_+%-]+(?:\.[A-Za-z0-9_+%-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/.test(address);
    const updateLink = () => {
      const address = recipient.value.trim();
      const valid = validRecipient(address);
      if (!valid) client.removeAttribute('href');
      else client.href = 'mailto:'+encodeURIComponent(address).replace('%40','@')+
        '?subject='+encodeURIComponent(subject.value)+'&body='+encodeURIComponent(body.value);
      client.setAttribute('aria-disabled',String(!valid));
    };
    function fill(draft) {
      modified = false;
      subject.value = draft.subject;
      body.value = draft.answer;
      guidance.replaceChildren(el('p','建议附件名 · '+draft.attachment_name),
        el('p','发送前请附上简历，核对收件人和附件要求。'));
      const evidence = draft.evidence || [];
      renderDraftEvidence(draftRows,evidence);
      draftDetails.hidden = !evidence.length;
      for (const hint of draft.guidance) guidance.append(el('p',hint));
      updateLink();
    }
    for (const field of [subject,body]) field.addEventListener('input',() => {
      modified = true;
      updateLink();
    });
    recipient.addEventListener('input',updateLink);
    const apply = button('采用新草稿', () => {
      if (proposal) {
        fill(proposal);
        proposal = null;
        apply.hidden = true;
        status.textContent = '已采用新草稿。';
      }
    });
    apply.hidden = true;
    const regenerate = button('重新生成', () => generate(true));
    controls.append(button('复制主题',() => copy(subject.value,'主题')),
      button('复制正文',() => copy(body.value,'正文')),client,regenerate,apply);
    async function generate(refresh) {
      if (!resumeId) { toggleResumePanel(true); return; }
      if (active) return;
      if (!refresh && editor.childElementCount) { body.focus(); return; }
      if (!addresses.length && !recipient.reportValidity()) return;
      const generationResume = resumeId;
      const generationVersion = resumeVersion;
      const stillCurrent = () => generationResume === resumeId && generationVersion === resumeVersion;
      const inputs = {resume_id:generationResume, application_job:job, ...availability(),
        recipient:recipient.value.trim() || null, signature:signature.value.trim() || null};
      active = true;
      compose.disabled = regenerate.disabled = true;
      proposal = null;
      apply.hidden = true;
      status.textContent = '正在生成…';
      try {
        if (!editor.childElementCount) {
          const preview = await postDraft({...inputs,preview:true});
          if (!stillCurrent()) return;
          fill(preview);
          editor.append(subjectLabel,bodyLabel,controls,guidance,draftDetails);
          signatureLabel.hidden = true;
        }
        const draft = await postDraft(refresh ?
          {...inputs,regeneration_id:crypto.randomUUID()} : inputs);
        if (!stillCurrent()) return;
        if (modified && !draft.fallback_reason) {
          proposal = draft;
          apply.hidden = false;
        } else if (!modified) {
          fill(draft);
        }
        status.textContent = proposal ? '新草稿可采用，当前编辑已保留。' : draftStatus(draft);
      } catch (problem) { if (stillCurrent()) status.textContent = problem.message; }
      finally {
        active = false;
        compose.disabled = regenerate.disabled = false;
      }
    }
    const compose = button('写投递邮件', () => generate(false), addresses.length ? '' : 'secondary');

    actions.append(compose);
    if (addresses.length) {
      actions.append(button('复制邮箱',() => copy(recipient.value,'邮箱')));
      actions.append(...[original,source].filter(Boolean));
      panel.append(recipientLabel,signatureLabel,actions,editor,status);
    } else {
      const links = el('div',undefined,'actions');
      links.append(...[original,source].filter(Boolean));
      const manual = el('details');
      manual.append(el('summary','手动填写邮箱'),recipientLabel,signatureLabel,actions,editor,status);
      if (job.source === 'offerdao') {
        links.append(button('粘贴招聘邮箱', async () => {
          manual.open = true;
          try {
            const address = (await navigator.clipboard.readText()).trim();
            if (!validRecipient(address)) {
              status.textContent = '剪贴板里没有有效的单个邮箱。请从原帖复制邮箱后再试。';
            } else {
              recipient.value = address;
              recipient.dispatchEvent(new Event('input'));
              status.textContent = '已粘贴招聘邮箱，可继续写投递邮件。';
            }
          } catch {
            status.textContent = '无法读取剪贴板，请在收件人栏手动粘贴。';
          }
          recipient.focus();
        }));
      }
      panel.append(links,manual);
    }
    return panel;
  }


  function draftPanel(job) {
    const panel = el('details');
    const question = el('textarea');
    question.rows = 2;
    question.maxLength = 1500;
    question.placeholder = '例如：招聘方问我做过哪些 FastAPI 项目？';
    const label = el('label','招聘方的问题');
    label.append(question);
    const create = el('button','生成回复草稿','secondary');
    create.type = 'button';
    const output = el('div');
    output.setAttribute('aria-live','polite');
    panel.append(el('summary','生成 HR 回复草稿'),label,create,output);
    create.onclick = async () => {
      if (!question.value.trim() || !resumeId) return;
      create.disabled = true;
      output.textContent = '正在检索当前简历…';
      try {
        const draft = await post('/api/discovery/drafts', {resume_id:resumeId, question:question.value.trim(), job_title:job.title || ''});
        output.replaceChildren(el('p',draft.mode,'muted'),el('p',draft.answer));
        for (const evidence of draft.facts) output.append(el('p',evidence.source+' · '+evidence.quote,'muted'));
        for (const example of draft.examples) output.append(el('p','历史问答参考 · '+example.question,'muted'));
        if (!draft.facts.length) output.append(el('p','当前简历没有命中证据。','muted'));
        if (draft.can_approve) {
          const approve = el('button','确认并存为历史问答','secondary');
          approve.type = 'button';
          approve.onclick = async () => {
            try {
              await post('/api/discovery/drafts/'+draft.id+'/approve', {});
              approve.textContent = '已保存';
              approve.disabled = true;
            } catch (e) { error(e.message); }
          };
          output.append(approve);
        }
      } catch (e) { output.textContent = e.message; }
      finally { create.disabled = false; }
    };
    return panel;
  }

  const jobKey = job => job.source === 'offerdao' ? job.source_id : job.local_job_id;

  function offerAdjustments() {
    const current = get('offerdao-query').value.trim();
    const type = get('offerdao-type');
    const employment = type.value || (/(?:实习|\bintern(?:ship)?\b)/i.test(current) ? '实习' : '');
    const actions = el('div',undefined,'actions');
    for (const keyword of [...new Set([offerKeyword(current), ...resumeSearchTerms.map(offerKeyword)])].filter(term=>term.length >= 2).slice(0,3)) {
      if (keyword.toLowerCase() === current.toLowerCase() && employment === type.value) continue;
      const adjust = el('button','试搜「'+keyword+'」'+(employment ? ' · '+employment : ''),'secondary');
      adjust.type = 'button';
      adjust.onclick = () => {
        manualOfferQuery = manualOfferType = true;
        get('offerdao-query').value = keyword;
        type.value = employment;
        invalidateOffers();
        searchOffers();
      };
      actions.append(adjust);
    }
    return actions;
  }

  function waitingRows() {
    return Array.from({length:3},() => {
      const placeholder = el('div',undefined,'result-placeholder');
      placeholder.setAttribute('aria-hidden','true');
      return placeholder;
    });
  }

  const priorityNames = ['优先查看','重点关注','常规浏览','稍后查看','暂缓查看'];
  let preferPriority = true;
  function priorityAvailable() {
    return terminal(batch.stage) && batch.jobs.some(j=>j.analysis?.priority_rank != null);
  }
  function usePriority() {
    return preferPriority && !get('priority-controls').hidden;
  }
  function displayRank(a) {
    return usePriority() ? a?.priority_rank : a?.rank;
  }
  function displayGrade(a) {
    return usePriority() ? priorityNames[a?.priority_rank] : a?.grade;
  }
  get('priority-toggle').onclick = () => {
    preferPriority = !preferPriority;
    get('filter-grade').value = '';
    update();
  };

  function renderJobs() {
    const area = get('discovery-list');
    if (!batch) return;
    const jobs = batch.jobs.filter(job => (
      (!get('filter-grade').value || displayGrade(job.analysis) === get('filter-grade').value) &&
      (!get('filter-city').value || (job.city || (job.remote ? '远程' : '待确认')) === get('filter-city').value) &&
      (!get('filter-term').value || job.matched_terms.includes(get('filter-term').value)) &&
      (!get('filter-unknown').checked || job.analysis?.conditions.some(item => item.status === '待确认'))
    ));
    if (batch.mode !== 'source_page' || terminal(batch.stage)) {
      jobs.sort((a,b)=>usePriority() ? (a.analysis?.review_order ?? Infinity)-(b.analysis?.review_order ?? Infinity) : (a.analysis?.rank ?? 9)-(b.analysis?.rank ?? 9) ||
        (b.analysis?.match_score ?? 0)-(a.analysis?.match_score ?? 0));
    }
    const scroll = area.scrollTop;
    area.replaceChildren();
    if (!jobs.length) {
      get('discovery-detail').hidden = true;
      area.append(el('p',batch.jobs.length ? '没有符合当前筛选条件的岗位。' :
        batch.stage === 'failed' ? (offerPreview ? '查询未完成。可切换来源或通过「更多方式 → 粘贴 JD」继续分析。'
          : '本轮没有可显示的岗位。请查看上方失败原因。') :
        terminal(batch.stage) ? '本轮没有匹配岗位。可调整搜索词或城市。' : batch.stage === 'idle' ? '等待搜索。' : '等待后台获取岗位。','empty'));
      if (offerPreview && batch.platform === 'offerdao' && batch.stage === 'complete' && !batch.jobs.length && offerPage) {
        area.append(offerAdjustments());
      }
      if (['queued','fetching','deduplicating','analyzing'].includes(batch.stage)) area.append(...waitingRows());
      return;
    }
    area.append(el('p','显示 '+jobs.length+' / '+batch.jobs.length+' 条','muted'));
    const active = jobs.find(job => jobKey(job) === selectedJob) || jobs[0];
    selectedJob = jobKey(active);
    const mixedSources = new Set(batch.jobs.map(job=>job.source).filter(Boolean)).size > 1;
    for(const job of jobs) {
      const card = el('button',undefined,'discovery-job');
      card.setAttribute('aria-pressed', String(job === active));
      card.type = 'button';
      const rank = displayRank(job.analysis) ?? 'none';
      card.dataset.rank = rank;
      const label = gradeBadge('span',rank,displayGrade(job.analysis) || (job.error?'分析失败':'待匹配'));
      const heading = el('span',undefined,'discovery-job-heading');
      heading.append(el('strong',job.title || '未提供岗位名'),label);
      card.append(heading,
        el('span',[job.company,job.city || (job.remote ? '远程' : null),mixedSources ? platformNames[job.source] : null].filter(Boolean).join(' · '),'muted'),
        el('span',usePriority() && job.analysis ? job.analysis.grade+' · '+job.analysis.reason : job.analysis?.reason || job.error || (offerPreview && !resumeId ? '添加简历后可匹配' : '等待分析'),'discovery-job-reason'));
      if (job.analysis && !desktop.matches) card.append(el('span','查看证据 →','muted'));
      card.onclick = () => {
        area.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed','false');
        card.setAttribute('aria-pressed','true');
        selectedJob = jobKey(job);
        showDetail(job,true);
        const detail = get('discovery-detail');
        if (desktop.matches) detail.scrollTop = 0;
        else {
          listScroll = window.scrollY;
          discoveryPanel.classList.add('mobile-reading');
          get('mobile-list-back').focus({preventScroll:true});
          get('workspace-resume').closest('.workspace-top').scrollIntoView({block:'start'});
        }
      };
      area.append(card);
    }
    showDetail(active);
    area.scrollTop = scroll;
  }

  function refreshHistory() {
    let history = [];
    try { history = JSON.parse(sessionStorage.getItem('discovery-history')) || []; } catch {}
    if (taskId && batch?.resume && terminal(batch.stage)) {
      const item = {id:taskId, label:batch.resume.name+' · '+(batch.terms[0] || '岗位批次')};
      history = [item, ...history.filter(row=>row.id!==item.id)].slice(0,8);
      sessionStorage.setItem('discovery-history', JSON.stringify(history));
    }
    const select = get('discovery-history');
    const start = el('option','选择批次');
    start.value = '';
    select.replaceChildren(start,...history.map(item=>{
      const option = el('option',item.label);
      option.value = item.id;
      return option;
    }));
    select.value = taskId || '';
    get('discovery-history-field').hidden = history.length < 2 && !(agentId && history.length);
  }
  get('discovery-history').onchange = event => {
    if (event.target.value && event.target.value !== taskId) watch(event.target.value, true);
  };

  function update() {
    const {stage,limit,counts,jobs} = batch;
    const offer = batch.platform === 'offerdao' || jobs.some(job => job.source === 'offerdao');
    const pageProgress = batch.mode === 'source_page' && batch.query_conditions
      ? (batch.query_conditions.source_total == null ? '' : '来源共 '+batch.query_conditions.source_total+' 张卡片 · ')+
        '本页 '+jobs.length+
        ' 个岗位 · 已完成匹配 '+counts.analyzed+'/'+jobs.length+(counts.failed ? ' · 失败 '+counts.failed : '')+' · '
      : '';
    const current = counts.current_term ? ' · '+counts.current_term : '';
    const sourceHint = batch.mode === 'online' && batch.error && !jobs.length
      ? ' · 可在岗位原页复制正文，通过「更多方式 → 粘贴 JD」分析。'
      : '';
    get('discovery-result-title').textContent = offerPreview && stage !== 'complete'
      ? (stage === 'failed' ? (batch.failure === 'unavailable' ? 'Offer岛来源不可用' : 'Offer岛查询未完成') : 'Offer岛岗位')
      : '岗位结果 '+jobs.length;
    get('discovery-round').hidden = offerPreview;
    get('discovery-status').textContent = offerPreview ? batch.message : (agentId ? 'Agent · ' : '')+(batch.reused_candidates ? '使用新简历重评原岗位 · 筛选词来自原搜索 · ' : '')+
      (offer ? 'Offer岛 · '+pageProgress : batch.mode === 'online' ? '' : modeNames[batch.mode]+' · ')+ (stages[stage] || ({running:'正在执行', waiting:'等待回答', interrupted:'本轮中断'}[stage] || stage))+current+(batch.error?' · '+batch.error:'')+sourceHint;
    const parts = [
      ['获取',counts.fetched],['命中',counts.matched],['去重后',counts.unique],
      ['本轮候选',counts.selected],['已分析',counts.analyzed],['失败',counts.failed],
    ];
    get('discovery-overview').textContent = parts.filter(([,count])=>count!==undefined).map(([label,count])=>label+' '+count).join(' · ')+
      (terminal(stage) && (counts.selected ?? 0) < limit ? ' · 候选少于目标 '+limit+' 条'+
        (batch.mode === 'online' && stage === 'complete' ? '（本轮符合条件的岗位不足）' : '') : '');
    const attribution = get('discovery-attribution');
    attribution.textContent = offer ? 'Offer岛' : 'Himalayas';
    attribution.href = offer ? 'https://offerdao.ai/' : 'https://himalayas.app/';
    attribution.setAttribute('aria-label', '岗位来源 '+attribution.textContent);
    attribution.hidden = !offer && !(batch.mode === 'online' && batch.platform === 'himalayas') && !jobs.some(job => job.source === 'himalayas');
    get('discovery-queries').textContent = Object.entries(counts.queries || {})
      .filter(([entered,actual]) => entered !== actual)
      .map(([entered,actual])=>entered+' → '+actual).join(' · ');
    get('discovery-filters').hidden = offerPreview || !jobs.length;
    get('discovery-retry').hidden = offerPreview || Boolean(agentId) || !['partial','failed'].includes(stage);
    const exportLink = get('discovery-export');
    exportLink.hidden = offerPreview || !terminal(stage);
    exportLink.setAttribute('aria-label','导出 JSON（'+jobs.length+' 条岗位）');
    exportLink.href = agentId ? '/api/discovery/agent/'+agentId+'/export' : '/api/discovery/tasks/'+taskId+'/export';
    get('priority-controls').hidden = !priorityAvailable();
    const relative = usePriority();
    const toggle = get('priority-toggle');
    toggle.setAttribute('aria-pressed',String(relative));
    toggle.textContent = relative ? '切换至证据匹配' : '切换至本轮优先级';
    get('priority-note').textContent = relative
      ? '本轮优先级 · 按证据档位、分数、佐证条数和关键词重合度分组，同等时沿用来源顺序。条件不符始终暂缓。'
      : '证据匹配 · 按每个岗位的实际证据分档，人数不限。';
    const distribution = (relative ? priorityNames : gradeNames).map(grade => ({
      grade, count: jobs.filter(job => displayGrade(job.analysis) === grade).length,
    }));
    get('discovery-grade-note').textContent = relative ? '按本轮可比较岗位近似钟形分组，目标比例 7% / 24% / 38% / 24% / 7%。相对顺序不改变证据分。' : '按岗位要求、已确认条件和简历证据分档。可比较岗位不足 10 个时仅展示证据匹配。';
    replaceOptions('filter-grade', distribution.map(({grade,count}) => [grade,grade+'（'+count+'）']));
    const gradeFilter = get('filter-grade');
    const filters = get('discovery-grade-distribution');
    filters.replaceChildren(...[{grade:'', count:jobs.length}, ...distribution].map(({grade,count},index) => {
      const item = el('li');
      const button = gradeBadge('button',index-1,grade || '全部',count);
      button.type = 'button';
      button.value = grade;
      button.onclick = () => {
        gradeFilter.value = gradeFilter.value === grade ? '' : grade;
        updateGradeButtons();
        renderJobs();
      };
      item.append(button);
      return item;
    }));
    updateGradeButtons();
    replaceOptions('filter-city',[...new Set(jobs.map(job=>job.city || (job.remote ? '远程' : '待确认')))].sort().map(city=>[city,city]));
    replaceOptions('filter-term',batch.terms.map(term=>[term,term]));
    renderJobs();
    updateResumeStatus();
    refreshHistory();
  }

  function updateGradeButtons() {
    const value = get('filter-grade').value;
    get('discovery-grade-distribution').querySelectorAll('button').forEach(button =>
      button.setAttribute('aria-pressed', String(button.value === value)));
  }

  function keepPreviousRanking(message) {
    taskId = reanalysis.previousTask;
    reanalysis = null;
    update();
    error(message);
  }

  async function poll() {
    const requestedId = taskId;
    try {
      const result = await api('/api/discovery/tasks/'+requestedId+'?wait_ms=750');
      if (requestedId !== taskId) return;
      if (reanalysis?.id === requestedId) {
        if (!terminal(result.stage)) {
          pollTimer = setTimeout(poll,0);
          return;
        }
        if (!['complete','partial'].includes(result.stage) || !result.counts.analyzed) {
          keepPreviousRanking(result.error || '重新分析未完成，仍然显示上轮结果。');
          return;
        }
        reanalysis = null;
        sessionStorage.setItem('discovery-task',requestedId);
      }
      if (result.mode === 'source_page' && !result.jobs.length && offerPage && !terminal(result.stage)) {
        pollTimer = setTimeout(poll,0);
        return;
      }
      batch = result;
      update();
      if (!terminal(batch.stage)) pollTimer = setTimeout(poll,0);
    } catch (e) {
      if (requestedId !== taskId) return;
      if ([404,422].includes(e.status)) {
        if (reanalysis?.id === requestedId) {
          keepPreviousRanking('重新分析的批次已失效，仍然显示上轮结果。');
          return;
        }
        get('discovery-status').textContent = '该批次已失效，请重新搜索。';
        sessionStorage.removeItem('discovery-task');
        return;
      }
      get('discovery-status').textContent = '暂时无法读取进度，正在重新连接…';
      pollTimer = setTimeout(poll,2500);
    }
  }
  function resetResultPane(waiting = false, keepSelection = false) {
    if (!keepSelection) selectedJob = null;
    batch = null;
    get('discovery-result-title').textContent = '岗位结果 0';
    get('discovery-list').replaceChildren(...(waiting ? waitingRows() : []));
    get('discovery-list').scrollTop = 0;
    get('discovery-detail').hidden = true;
    get('discovery-overview').textContent = '';
    get('discovery-grade-note').textContent = '';
    get('discovery-grade-distribution').replaceChildren(...gradeNames.map((grade,index) => gradeBadge('li',index,grade,0)));
    get('discovery-queries').textContent = '';
    get('discovery-attribution').hidden = true;
    for (const id of ['discovery-filters','discovery-export','discovery-retry']) get(id).hidden = true;
    for(const name of ['filter-grade','filter-city','filter-term']) get(name).value='';
    get('filter-unknown').checked=false;
  }

  function watch(id, reset, keepSelection = false, keepOffer = false) {
    reanalysis = null;
    if (!keepOffer) {
      if (offerAbort) invalidateOffers();
      showOfferPanel(false);
    } else {
      offerPreview = false;
    }
    clearTimeout(agentTimer);
    agentId = null;
    sessionStorage.removeItem('discovery-agent');
    get('agent-trace').hidden = true;
    if (!keepOffer) discoveryPanel.classList.remove('mobile-reading');
    expandSearch(false);
    clearTimeout(pollTimer);
    taskId = id;
    sessionStorage.setItem('discovery-task',id);
    if (reset) resetResultPane(true, keepSelection);
    get('discovery-result').hidden = false;
    get('discovery-round').hidden = false;
    updateResumeStatus();
    if (!keepOffer) get('discovery-status').textContent = '任务已接收，正在排队…';
    poll();
  }

  get('discovery-task-form').onsubmit = async event => {
    event.preventDefault();
    if (resumeBusy || searchBusy) return;
    if (offerSource()) {
      if (!offerAbort) searchOffers();
      return;
    }
    if (!resumeId) { error('请先上传简历或选用示例简历。'); return; }
    const submittedResume = resumeId;
    const submittedRevision = resumeLoad;
    const submittedSource = sourceRevision;
    const submit = event.submitter;
    searchBusy = true;
    submit.disabled = true;
    get('discovery-status').textContent = '正在提交分析…';
    saveSearchDraft();
    try {
      const terms = [...new Map([...get('discovery-terms').querySelectorAll('input')]
        .map(input=>input.value.trim()).filter(Boolean).map(term=>[key(term),term])).values()];
      const mode = get('discovery-mode').value;
      const pasted = mode === 'paste';
      const limit = pasted ? 1 : get('discovery-limit').valueAsNumber;
      if ((!terms.length && !pasted) || terms.length > 5 || terms.some(term=>term.length < 2 || term.length > 48 || /[。！？；;]/.test(term))) throw Error('请输入 1–5 个不同的短职位词，每个 2–48 字。');
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw Error('候选数量必须是 1–100 的整数。');
      const sourceOptions = mode === 'online' ? {
        job_type:get('discovery-job-type').value,
        country:get('discovery-country').value.toUpperCase() || null,
      } : {};
      let jobs = [];
      if (pasted) {
        const jd = get('discovery-jd').value.trim();
        if (!jd) throw Error('请粘贴岗位正文。');
        jobs = [{title:'手动粘贴的岗位', jd}];
      }
      if (mode === 'import') {
        const file = get('discovery-job-file').files[0];
        if (!file || file.size > 5 * 1024 * 1024) throw Error('请选择不超过 5 MB 的岗位 JSON。');
        let data;
        try { data = JSON.parse((await file.text()).replace(/^\uFEFF/,'')); }
        catch { throw Error('文件不是有效的 JSON。'); }
        jobs = Array.isArray(data) ? data : data?.jobs;
        if (!jobs && Array.isArray(data?.records)) {
          jobs = data.records.filter(row => row && typeof row.job_title === 'string' && row.job_title.trim() &&
            typeof row.jd_text === 'string' && row.jd_text.trim());
        }
        if (!Array.isArray(jobs) || !jobs.length || jobs.length > 1000) throw Error('文件须包含 1–1000 条岗位。');
      }
      const task = await post('/api/discovery/tasks',{
        resume_id:submittedResume, platform:'himalayas', mode, limit, terms, jobs, ...sourceOptions,
        city:mode === 'online' ? null : get('discovery-city').value.trim() || null,
        ...availability(),
        degree:get('discovery-degree').value || null,
        graduation_year:get('discovery-graduation').valueAsNumber || null,
      });
      if (submittedRevision !== resumeLoad || submittedResume !== resumeId || submittedSource !== sourceRevision) return;
      watch(task.id,true);
      if (!desktop.matches) get('discovery-result').scrollIntoView({block:'start'});
    } catch (e) {error(e.message);}
    finally { searchBusy=false; submit.disabled=resumeBusy; }
  };
  get('discovery-retry').onclick = async () => {
    if (reanalysis?.id === taskId) return;
    const button = get('discovery-retry');
    button.disabled=true;
    try {const task = await post('/api/discovery/tasks/'+taskId+'/retry',{}); watch(task.id,false,true,Boolean(offerPage));}
    catch (e) {error(e.message);}
    finally {button.disabled=false;}
  };
  for (const id of ['filter-grade','filter-city','filter-term','filter-unknown']) get(id).onchange = () => {
    updateGradeButtons();
    renderJobs();
  };
  function renderAgent(run) {
    const trace = get('agent-trace');
    trace.hidden = false;
    trace.querySelector('summary').textContent = 'Agent 执行记录 · '+run.events.length+' 步';
    if (run.status === 'waiting') trace.open = true;
    else if (terminal(run.status)) trace.open = false;
    get('agent-mode').textContent = {
      demo:'演示模式 · 虚构岗位与可控规则',
      live:run.provider === 'cloudflare' ? 'Cloudflare Workers AI · Himalayas 在线岗位' : '真实模型驱动 · Himalayas 在线岗位',
      rule_fallback:'规则降级 · Himalayas 在线岗位',
    }[run.mode];
    get('agent-latest').textContent = run.stop_reason || run.events.at(-1)?.summary || '正在准备 Agent 任务…';
    get('agent-events').replaceChildren(...run.events.map(event => el('li', event.summary)));
    const eligibility = (run.inspected || []).filter(item => item.degree_quote || item.degree_preferred);
    get('agent-evidence').hidden = !eligibility.length;
    get('agent-eligibility').replaceChildren(...eligibility.map(item =>
      el('li', item.title+' · '+(item.degree_quote || item.degree_preferred))));
    get('agent-answer').hidden = !run.question;
    get('agent-question').textContent = run.question?.text || '';
    const degree = run.question?.field === 'degree';
    get('agent-answer-degree').hidden = !degree;
    get('agent-answer-value').hidden = degree;
    get('agent-question').htmlFor = degree ? 'agent-answer-degree' : 'agent-answer-value';
    batch = {
      stage:run.status, limit:0, counts:{analyzed:run.recommendations.length}, terms:[],
      mode:run.mode === 'demo' ? 'demo' : 'online', platform:run.mode === 'demo' ? 'synthetic' : 'himalayas',
      jobs:run.recommendations.map(job => ({...job, matched_terms:job.search_terms || []})),
      resume:run.resume || {id:run.resume_id, name:run.resume_id === resumeId ? resumeName : '本轮简历'},
    };
    update();
  }

  async function pollAgent() {
    const id = agentId;
    try {
      const run = await api('/api/discovery/agent/'+id+'?wait_ms=650');
      if (id !== agentId) return;
      renderAgent(run);
      if (!terminal(run.status) && run.status !== 'waiting') agentTimer = setTimeout(pollAgent, 0);
    } catch (e) {
      if (id !== agentId) return;
      if (e.status === 404) {
        agentId = null;
        sessionStorage.removeItem('discovery-agent');
        get('agent-trace').hidden = true;
        if (!resumeId) discoveryPanel.classList.remove('workspace-open');
        syncResultVisibility();
        error('本轮 Agent 数据已失效，请重新选择或上传简历。');
      } else {
        get('agent-latest').textContent = e.message;
        agentTimer = setTimeout(pollAgent, 2500);
      }
    }
  }

  function showAgent(id, {restoring = false} = {}) {
    if (offerAbort || offerPage) invalidateOffers();
    showOfferPanel(false);
    clearTimeout(pollTimer);
    clearTimeout(agentTimer);
    taskId = null;
    agentId = id;
    batch = null;
    selectedJob = null;
    sessionStorage.removeItem('discovery-task');
    sessionStorage.setItem('discovery-agent', id);
    if (!restoring) openWorkspace();
    discoveryPanel.classList.remove('mobile-reading');
    expandSearch(false);
    get('agent-trace').hidden = false;
    get('agent-trace').open = true;
    get('agent-latest').textContent = '正在准备 Agent 任务…';
    get('discovery-export').hidden = true;
    get('discovery-list').replaceChildren();
    get('discovery-detail').hidden = true;
    for (const filter of ['filter-grade','filter-city','filter-term']) get(filter).value = '';
    get('filter-unknown').checked = false;
    pollAgent();
  }

  get('agent-form').onsubmit = async event => {
    event.preventDefault();
    const button = event.submitter || get('agent-form').querySelector('button[type=submit]');
    button.disabled = true;
    try {
      const run = await post('/api/discovery/agent', {
        resume_id:resumeId, goal:get('agent-goal').value.trim(), source:get('agent-source').value,
        target:get('agent-target').valueAsNumber, country:get('discovery-country').value.trim().toUpperCase() || null,
        degree:get('agent-degree').value || null, job_type:get('discovery-job-type').value, weekly_days:get('discovery-days').valueAsNumber || null,
        internship_months:get('discovery-months').valueAsNumber || null,
        graduation_year:get('discovery-graduation').valueAsNumber || null,
        available_from:get('discovery-available').value || null,
        terms:[...get('discovery-terms').querySelectorAll('input')].map(input => input.value.trim()).filter(Boolean),
      });
      showAgent(run.run_id);
      if (!desktop.matches) get('discovery-result').scrollIntoView({block:'start'});
    } catch (e) { error(e.message); }
    finally { button.disabled = false; }
  };

  async function continueAgent(answer) {
    try {
      await post('/api/discovery/agent/'+agentId+'/answer', {answer});
      get('agent-answer').hidden = true;
      pollAgent();
    } catch (e) { error(e.message); }
  }
  get('agent-answer').onsubmit = event => {
    event.preventDefault();
    continueAgent(get('agent-answer-degree').hidden ? get('agent-answer-value').value : get('agent-answer-degree').value);
  };
  get('agent-skip-answer').onclick = () => continueAgent('unknown');

  const previousResume = readResumeRef(activeResumeKey);
  const personalResume = readResumeRef(personalResumeKey);
  const initialResume = personalResume || previousResume;
  const initialKind = personalResume ? 'personal' : initialResume && savedResumeKind(initialResume);
  const preferPersonal = personalResume && previousResume && previousResume.id !== personalResume.id;
  const restoringResume = initialResume && loadResume(() => initialResume, {restoring:true, kind:initialKind});
  if (preferPersonal && savedResumeKind(previousResume) === 'example') {
    sessionStorage.removeItem('discovery-task');
    sessionStorage.removeItem('discovery-agent');
  }
  const recentAgent = !preferPersonal && sessionStorage.getItem('discovery-agent');
  if (recentAgent) showAgent(recentAgent,{restoring:true});
  const recent = !preferPersonal && sessionStorage.getItem('discovery-task');
  if (recent) {
    api('/api/discovery/tasks/'+recent).then(async result=>{
      await restoringResume;
      if (taskId || agentId || recent !== sessionStorage.getItem('discovery-task')) return;
      taskId = recent;
      batch = result;
      if (result.mode === 'source_page' && result.query_conditions.source_limit) {
        const options = result.query_conditions;
        offerPage = {jobs:result.jobs, total:options.source_total, offset:options.source_offset, limit:options.source_limit};
        get('discovery-platform').value = 'offerdao';
        if (!readSearchDraft()) {
          get('offerdao-query').value = options.source_query || result.terms[0] || '';
          get('offerdao-city').value = options.city || '';
          get('offerdao-type').value = options.source_employment_type || (options.job_type === 'internship' ? '实习' : '');
          manualOfferQuery = Boolean(get('offerdao-query').value);
          manualOfferType = Boolean(get('offerdao-type').value);
        }
        setMode('online');
        updateOfferPagination(offerPage);
      }
      update();
      if (!resumeId && result.resume && !initialResume) loadResume(() => result.resume, {restoring:true});
      if (!terminal(result.stage)) poll();
    }).catch(()=>sessionStorage.removeItem('discovery-task'));
  }
})();
