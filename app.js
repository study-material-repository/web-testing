(() => {
  'use strict';

  const state = {
    token: localStorage.getItem('smr_testing:' + 'smr_session_token_v1') || '',
    memberId: localStorage.getItem('smr_testing:' + 'smr_member_id_v1') || '',
    member: null,
    snapshot: null,
    query: '',
    schoolChallengeId: '',
    loginChallengeId: '',
    contributionTargetId: '',
    expandedNodeIds: new Set(),
    collapsedNodeIds: new Set(),
    expansionStateKey: '',
    contextNodeId: '',
    contextDepth: 0,
  };
  const tree = document.querySelector('#catalogue-tree');
  const search = document.querySelector('#catalogue-search');
  const emptyState = document.querySelector('#empty-state');
  const syncStatus = document.querySelector('#sync-status');
  const accountButton = document.querySelector('#account-button');
  const dialog = document.querySelector('#account-dialog');
  const formMessage = document.querySelector('#form-message');
  const forms = [...document.querySelectorAll('#account-dialog .auth-form')];
  const toast = document.querySelector('#toast');
  const requestDialog = document.querySelector('#request-dialog');
  const requestSummary = document.querySelector('#request-summary');
  const requestDetail = document.querySelector('#request-detail');
  const requestProgress = document.querySelector('#request-progress');
  const requestProgressMessage = document.querySelector('#request-progress-message');
  const requestCancel = document.querySelector('#cancel-request');
  const requestConfirm = document.querySelector('#confirm-request');
  const contributionDialog = document.querySelector('#contribution-dialog');
  const contributionForm = document.querySelector('#contribution-form');
  const contributionTargetPath = document.querySelector('#contribution-target-path');
  const contributionMessage = document.querySelector('#contribution-message');
  const treeMenu = document.querySelector('#tree-menu');
  const treeMenuToggle = document.querySelector('#tree-menu-toggle');
  const treeMenuRequest = document.querySelector('#tree-menu-request');
  const treeMenuOpen = document.querySelector('#tree-menu-open');
  let toastTimer;
  let resolvePendingRequest = null;
  let requestInFlight = false;
  const confirmedAccess = new Set();
  const accessKey = (node) =>
    [
      state.member?.member_id,
      state.member?.delivery_email || state.member?.school_email,
      node.target_drive_item_id || node.id,
    ].join('|');

  function apiUrl() {
    const configured = String(window.SMR_API_BASE_URL || '').replace(/\/+$/, '');
    if (!configured) throw new Error('The SMR connection has not been configured yet.');
    return configured + '/api';
  }

  const viewCache = new Map();
  let cacheEpoch = 0,
    warmingToken = '';
  const cachedReads = new Set([
    'communityTasks',
    'communityReviewQueue',
    'memberRequestHistory',
    'chatSnapshot',
    'communityProfile',
    'getCoinflips',
  ]);
  function invalidateViews() {
    cacheEpoch++;
    viewCache.clear();
    renderedViews.clear();
  }
  async function warmViews() {
    const token = state.token;
    if (!token || warmingToken === token) return;
    warmingToken = token;
    // Refresh only the visible workspace. Other pages load on navigation.
    const reads = [extras.load()];
    if (!document.getElementById('activity').hidden) {
      reads.push(callServer('memberRequestHistory', 0), callServer('communityProfile'));
    }
    if (!document.getElementById('contribute').hidden) {
      reads.push(callServer('communityTasks'), callServer('communityReviewQueue'));
    }
    await Promise.allSettled(reads);
  }
  async function callServer(name, ...args) {
    if (!cachedReads.has(name)) {
      const result = await sendServer(name, ...args);
      if (
        [
          'submitCatalogueContribution',
          'reviewContribution',
          'manageContribution',
          'taskClaim',
          'fundCommunityTask',
          'voteCommunityTask',
          'activateImportedTask',
          'proposeCommunityTask',
          'requestCatalogueAccess',
          'sendCoins',
          'sendChatMessage',
          'createCoinflip',
          'cancelCoinflip',
          'acceptCoinflip',
          'signOut',
        ].includes(name)
      ) {
        invalidateViews();
        warmingToken = '';
        if (name !== 'signOut') queueMicrotask(warmViews);
      }
      return result;
    }
    const token = state.token,
      epoch = cacheEpoch;
    const key = token + ':' + name + ':' + JSON.stringify(args);
    const cached = viewCache.get(key);
    if (cached && (cached.pending || Date.now() - cached.at < 120000)) return cached.promise;
    const entry = { at: Date.now(), pending: true };
    entry.promise = sendServer(name, ...args)
      .then((value) => {
        if (token !== state.token || epoch !== cacheEpoch)
          throw new Error('Account changed. Please reopen this page.');
        entry.pending = false;
        entry.at = Date.now();
        return value;
      })
      .catch((error) => {
        if (viewCache.get(key) === entry) viewCache.delete(key);
        throw error;
      });
    viewCache.set(key, entry);
    return entry.promise;
  }
  const spinnerMarkup = '<span class="spinner" role="status" aria-label="Please wait"></span>';
  function busy(element, label) {
    const labels = {
      'community-status': 'Fetching tasks…',
      'review-status': 'Finding your reviews…',
      'form-message': 'Connecting to your account…',
    };
    element.innerHTML = spinnerMarkup;
    const text = label || labels[element.id];
    if (text) {
      const caption = document.createElement('span');
      caption.className = 'loading-wave';
      caption.textContent = text;
      element.append(caption);
    }
  }
  async function sendServer(name, ...args) {
    const silent =
      ['chatHub', 'chatSend', 'chatMessage'].includes(name) ||
      name === 'websiteData' ||
      cachedReads.has(name);
    if (!silent) window.SMRProgress?.start();
    try {
      return await sendServerRequest(name, ...args);
    } finally {
      if (!silent) window.SMRProgress?.end();
    }
  }
  async function sendServerRequest(name, ...args) {
    const request = window.SmrRequests.build(name, args, state);
    let body = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const response = await fetch(apiUrl(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: request[0], payload: request[1] }),
      });
      body = await response.json().catch(() => null);
      if (!body || body.ok || body.error !== 'SERVICE_BUSY' || attempt === 2) break;
      showToast('Server busy, retrying momentarily…');
      await new Promise((resolve) => setTimeout(resolve, 450 * (attempt + 1)));
    }
    document.querySelectorAll('#account-dialog form[aria-busy="true"]').forEach((form) => {
      form.setAttribute('aria-busy', 'false');
      form.querySelectorAll('.is-loading').forEach((button) => {
        button.disabled = false;
        button.classList.remove('is-loading');
      });
    });
    if (
      body &&
      !body.ok &&
      name !== 'signOut' &&
      /^(Please sign in (again|to refresh your access|before requesting access)|Sign in first)\.?$/.test(
        String(body.error || ''),
      )
    ) {
      queueMicrotask(expireSession);
      throw new Error('Your session has expired. Sign in again to continue.');
    }
    if (!body || !body.ok)
      throw new Error((body && body.error) || 'The SMR service could not complete that request.');
    return body.data;
  }

  // Coins use a Material Symbols icon: the 🪙 emoji is missing from older system fonts.
  function coinIcon() {
    const ns = 'http://www.w3.org/2000/svg',
      icon = document.createElementNS(ns, 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('class', 'coin-icon');
    icon.setAttribute('role', 'img');
    icon.setAttribute('aria-label', 'coins');
    icon.innerHTML =
      '<circle cx="12" cy="12" r="11" fill="#f9ab00"/><circle cx="12" cy="12" r="7.5" fill="#fbbc04" stroke="#e37400" stroke-width="1.5"/><path d="M9 8.5a5 5 0 0 1 4-1.8" fill="none" stroke="#fff3c4" stroke-width="1.5" stroke-linecap="round"/>';
    return icon;
  }
  function setCoinText(element, before, after = '') {
    element.replaceChildren(before, coinIcon(), after);
  }
  function coins(value) {
    return (Math.round(Number(value || 0) * 100) / 100).toString();
  }
  function showToast(message) {
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.hidden = true;
    }, 5000);
  }
  function closeRequestDialog(confirmed) {
    if (requestInFlight) return;
    if (!resolvePendingRequest) return;
    const resolve = resolvePendingRequest;
    resolvePendingRequest = null;
    if (!confirmed) window.SMRMaterial.close(requestDialog);
    resolve(confirmed);
  }
  function setRequestProgress(message, busy) {
    requestProgress.hidden = !busy;
    requestProgressMessage.textContent = message || '';
    requestCancel.disabled = Boolean(busy);
    requestConfirm.disabled = Boolean(busy);
    document.querySelector('#close-request-dialog').disabled = Boolean(busy);
    requestDialog.classList.toggle('request-dialog-busy', Boolean(busy));
  }
  function confirmRequest(node) {
    const checkingOwnedFile = Boolean(node.access.is_owned);
    if (checkingOwnedFile) requestSummary.textContent = node.name + ' — check Drive access';
    else
      setCoinText(
        requestSummary,
        node.name + ' — ' + coins(Number(node.access.price_millis || 0) / 1000) + ' ',
      );
    requestDetail.textContent = checkingOwnedFile
      ? 'We will verify your completed website purchase. No coins are spent for this check.'
      : 'Request access for the price shown.';
    requestConfirm.textContent = checkingOwnedFile ? 'Check access' : 'Request access';
    setRequestProgress('', false);
    if (!requestDialog.open) window.SMRMaterial.open(requestDialog);
    return new Promise((resolve) => {
      resolvePendingRequest = resolve;
    });
  }
  function setMessage(message) {
    if (message && /…$/.test(message)) busy(formMessage);
    else formMessage.textContent = message || '';
  }
  function showForm(id) {
    forms.forEach((form) => {
      form.hidden = form.id !== id;
    });
    document.querySelector('#account-home').hidden = Boolean(id) || Boolean(state.member);
    document.querySelector('#signed-in-panel').hidden =
      !state.member || id === 'password-setup-form';
    setMessage('');
  }
  function updateAccount() {
    document.dispatchEvent(new Event('smr-identity'));
    document.dispatchEvent(
      new CustomEvent('smr-account', { detail: { isAdmin: !!state.member?.is_admin } }),
    );
    const signedIn = Boolean(state.member);
    if (signedIn)
      setCoinText(
        document.querySelector('#activity-balance'),
        coins(state.member.balance_coins) + ' ',
      );
    else document.querySelector('#activity-balance').textContent = '—';
    document.querySelector('#activity-email').textContent = signedIn
      ? state.member.delivery_email || state.member.school_email || ''
      : '';
    const treasury = document.querySelector('#treasury-summary');
    treasury.hidden = !signedIn || !state.member.is_admin;
    if (!treasury.hidden)
      setCoinText(
        document.querySelector('#treasury-balance'),
        coins(state.member.treasury_balance_coins) + ' ',
      );
    document.querySelector('#activity-account').textContent = signedIn
      ? 'Manage account'
      : 'Sign in or create account';
    let refresh = document.querySelector('#admin-refresh-catalogue');
    if (signedIn && state.member.is_admin && !refresh) {
      refresh = document.createElement('button');
      refresh.id = 'admin-refresh-catalogue';
      refresh.className = 'tonal-button';
      refresh.textContent = 'Refresh Drive catalogue';
      document.querySelector('#admin-tools').append(refresh);
      refresh.onclick = async () => {
        refresh.disabled = true;
        refresh.classList.add('is-loading');
        try {
          await callServer('adminRefreshCatalogue');
          showToast('A full Drive reconciliation has started.');
        } catch (error) {
          showToast(error.message);
        } finally {
          refresh.disabled = false;
          refresh.classList.remove('is-loading');
        }
      };
    }
    if (refresh) refresh.hidden = !signedIn || !state.member.is_admin;
  }
  async function loadCommunityProfile() {
    let panel = document.querySelector('#community-profile');
    if (!panel) {
      panel = document.createElement('section');
      panel.id = 'community-profile';
      panel.className = 'contributor-profile';
      document.querySelector('#activity .balance-summary').before(panel);
    }
    if (!state.token) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    busy(panel);
    try {
      const profile = await callServer('communityProfile');
      const next = profile.next_level_points;
      const progress = next ? Math.min(100, Math.round((profile.points / next) * 100)) : 100;
      panel.innerHTML =
        '<div><p class="eyebrow">Community contributor</p><h2></h2><p class="profile-stats"></p></div><div class="level-progress"><span></span></div><p class="profile-next"></p>';
      panel.querySelector('h2').textContent = profile.label + ' · Level ' + profile.level;
      panel.querySelector('.profile-stats').textContent =
        profile.approved_contributions +
        ' contributions · ' +
        profile.reviews +
        ' reviews · ' +
        profile.activated_tasks +
        ' useful tasks';
      panel.querySelector('.level-progress span').style.width = progress + '%';
      panel.querySelector('.profile-next').textContent = next
        ? next - profile.points + ' points to Level ' + (profile.level + 1)
        : profile.points + ' contribution points';
    } catch (error) {
      panel.textContent = error.message;
    }
  }
  function getExpansionStateKey() {
    return (
      'smr_catalogue_expansion_v1:' +
      (state.member && state.member.member_id ? state.member.member_id : state.memberId || 'guest')
    );
  }
  function rememberMember(member) {
    state.member = member || null;
    state.memberId = state.member && state.member.member_id ? String(state.member.member_id) : '';
    if (state.memberId) localStorage.setItem('smr_testing:' + 'smr_member_id_v1', state.memberId);
    else localStorage.removeItem('smr_testing:' + 'smr_member_id_v1');
  }
  function loadExpansionState() {
    const key = getExpansionStateKey();
    if (state.expansionStateKey === key) return;
    state.expansionStateKey = key;
    try {
      const saved = JSON.parse(localStorage.getItem('smr_testing:' + key) || '[]');
      state.expandedNodeIds = new Set(
        Array.isArray(saved) ? saved.map(String) : (saved.open || []).map(String),
      );
      state.collapsedNodeIds = new Set(
        Array.isArray(saved) ? [] : (saved.closed || []).map(String),
      );
    } catch {
      state.expandedNodeIds = new Set();
      state.collapsedNodeIds = new Set();
      localStorage.removeItem('smr_testing:' + key);
    }
  }
  function saveExpansionState() {
    localStorage.setItem('smr_testing:' + 
      state.expansionStateKey || getExpansionStateKey(),
      JSON.stringify({
        open: [...state.expandedNodeIds],
        closed: [...state.collapsedNodeIds],
      }),
    );
  }
  function folderById(id) {
    return [...tree.querySelectorAll('.tree-node-folder')].find(
      (element) => element.dataset.nodeId === String(id),
    );
  }
  const { snapshotNodeById, cataloguePathFor, isCoinRestricted, buildTree } =
    window.SmrCatalogue.create(() => state.snapshot?.nodes);
  function setFolderOpen(folder, open, save, explicit) {
    if (!folder) return;
    folder.dataset.open = String(open);
    folder.setAttribute('aria-expanded', String(open));
    const toggle = folder.querySelector(':scope > .tree-row .tree-toggle');
    if (toggle)
      toggle.setAttribute(
        'aria-label',
        (open ? 'Collapse ' : 'Expand ') + (folder.querySelector('.tree-label') || {}).textContent,
      );
    if (open) {
      state.expandedNodeIds.add(folder.dataset.nodeId);
      if (explicit) state.collapsedNodeIds.delete(folder.dataset.nodeId);
    } else {
      state.expandedNodeIds.delete(folder.dataset.nodeId);
      if (explicit) state.collapsedNodeIds.add(folder.dataset.nodeId);
    }
    if (open && explicit && folder.dataset.unit === 'true') {
      tree.querySelectorAll('.tree-node-folder').forEach((child) => {
        if (
          child.dataset.parentId === folder.dataset.nodeId &&
          child.dataset.archived !== 'true' &&
          !state.collapsedNodeIds.has(child.dataset.nodeId)
        )
          setFolderOpen(child, true, false, false);
      });
    }
    if (open && explicit && snapshotNodeById(folder.dataset.nodeId)?.expand_descendants) {
      folder.querySelectorAll('.tree-node-folder').forEach((child) => {
        if (!child.closest('[data-archived="true"]')) setFolderOpen(child, true, false, false);
      });
    }
    if (save !== false) saveExpansionState();
  }
  function setFoldersAtDepth(depth, open) {
    tree.querySelectorAll('.tree-node-folder').forEach((folder) => {
      if (Number(folder.dataset.depth) === depth) setFolderOpen(folder, open, false);
    });
    saveExpansionState();
  }
  function hideTreeMenu() {
    treeMenu.hidden = true;
    state.contextNodeId = '';
  }
  let menuPoint = { x: 12, y: 12 };
  function positionTreeMenu() {
    if (treeMenu.hidden) return;
    const width = Math.min(window.innerWidth, document.documentElement.clientWidth);
    const nav = document.querySelector('.app-navigation');
    const bottom = width <= 600 && nav ? nav.getBoundingClientRect().top : window.innerHeight;
    treeMenu.style.maxHeight = Math.max(160, bottom - 24) + 'px';
    const rect = treeMenu.getBoundingClientRect();
    treeMenu.style.left = Math.max(12, Math.min(menuPoint.x, width - rect.width - 12)) + 'px';
    treeMenu.style.top = Math.max(12, Math.min(menuPoint.y, bottom - rect.height - 12)) + 'px';
  }
  new ResizeObserver(positionTreeMenu).observe(treeMenu);
  window.addEventListener('resize', positionTreeMenu);
  function showTreeMenu(event, nodeElement) {
    menuPoint = { x: event.clientX, y: event.clientY };
    event.preventDefault();
    state.contextNodeId = nodeElement.dataset.nodeId;
    state.contextDepth = Number(nodeElement.dataset.depth);
    const isFolder =
      nodeElement.classList.contains('tree-node-folder') ||
      nodeElement.classList.contains('classroom-card');
    const node = snapshotNodeById(state.contextNodeId);
    state.selectedNodeId = state.contextNodeId;
    treeMenuOpen.hidden = true;
    treeMenuRequest.hidden = !node || isFolder;
    if (!treeMenuRequest.hidden) {
      treeMenuRequest.querySelector('span:last-child').textContent = 'Open file';
      treeMenuRequest.querySelector('.material-symbols-outlined').textContent = 'open_in_new';
    }
    document.querySelector('#tree-menu-contribute').hidden = !isFolder || node?.external;
    document.querySelector('#tree-menu-task').hidden = !isFolder || node?.external;
    treeMenuToggle.hidden = !isFolder;
    document.querySelector('#tree-menu-collapse-level').hidden = !isFolder;
    document.querySelector('#tree-menu-expand-level').hidden = !isFolder;
    const adminManage = document.querySelector('#tree-menu-admin');
    adminManage.hidden = true;
    treeMenu.querySelectorAll('[data-admin-action]').forEach((button) => {
      button.hidden =
        !state.member?.is_admin ||
        !node ||
        node.external ||
        (button.dataset.adminAction === 'create' && !isFolder) ||
        (button.dataset.adminAction === 'archive' && (isFolder || !archiveUnitFor(node)));
    });
    updateDriveMenu(node);
    if (isFolder) {
      const isOpen = nodeElement.dataset.open === 'true';
      treeMenuToggle.querySelector('span:last-child').textContent = isOpen
        ? 'Collapse this folder'
        : 'Expand this folder';
      treeMenuToggle.querySelector('.material-symbols-outlined').textContent = isOpen
        ? 'expand_less'
        : 'expand_more';
    }
    if (nodeElement.classList.contains('classroom-card')) {
      treeMenuToggle.hidden = true;
      document.querySelector('#tree-menu-collapse-level').hidden = true;
      document.querySelector('#tree-menu-expand-level').hidden = true;
    }
    treeMenu.hidden = false;
    positionTreeMenu();
    requestAnimationFrame(positionTreeMenu);
    (isFolder ? treeMenuToggle : treeMenuRequest.hidden ? treeMenuOpen : treeMenuRequest).focus();
  }
  function openAccount() {
    if (state.member)
      document.querySelector('#signed-in-email').textContent = state.member.delivery_email;
    showForm('');
    window.SMRMaterial.open(dialog);
  }
  function openContribution(targetId) {
    if (!state.member) {
      openAccount();
      setMessage('Sign in first, then contribute material.');
      return;
    }
    const target = targetId ? snapshotNodeById(targetId) : null;
    if (targetId && (!target || target.kind !== 'folder')) return;
    contributionForm.reset();
    autoContributionTitle = '';
    clearContributionFile();
    document.querySelector('#use-upload').click();
    document.querySelector('#contribution-suggest-folder').hidden = true;
    state.contributionTargetId = target ? String(target.id) : '';
    contributionTargetPath.textContent = target ? cataloguePathFor(target) : 'No folder selected';
    document.querySelector('#contribution-clear-folder').hidden =
      !target || !!state.contributionTaskId;
    document.querySelector('#contribution-choose-folder').hidden = !!state.contributionTaskId;
    document.querySelector('#contribution-source-step').hidden = false;
    document.querySelector('#contribution-details-step').hidden = true;
    contributionMessage.textContent = '';
    window.SMRMaterial.open(contributionDialog);
  }
  function matches(node) {
    const ownText = [node.name, ...(node.announcements || []).map((item) => item.message)]
      .join(' ')
      .toLowerCase();
    return !state.query || ownText.includes(state.query) || node.children.some(matches);
  }
  const searchPanel = document.createElement('section');
  searchPanel.className = 'search-results';
  searchPanel.hidden = true;
  searchPanel.setAttribute('aria-label', 'Search results');
  searchPanel.setAttribute('aria-live', 'polite');
  document.querySelector('#top').prepend(searchPanel);
  let searchKind = 'all';
  function renderSearch() {
    const query = search.value.trim();
    searchPanel.hidden = !query;
    document.querySelector('.catalogue-card').hidden = Boolean(query);
    if (!query) return;
    searchPanel.replaceChildren();
    const heading = document.createElement('div');
    heading.className = 'workspace-heading';
    const title = document.createElement('h1');
    title.textContent = 'Search results';
    heading.append(
      title,
      actionButton('Clear', () => {
        search.value = '';
        renderSearch();
        search.focus();
      }),
    );
    searchPanel.append(heading);
    const filters = document.createElement('div');
    filters.className = 'search-filters';
    ['all', 'file', 'folder'].forEach((kind) => {
      const button = actionButton(
        kind === 'all' ? 'All' : kind === 'file' ? 'Files' : 'Folders',
        () => {
          searchKind = kind;
          renderSearch();
        },
      );
      button.setAttribute('aria-pressed', String(searchKind === kind));
      filters.append(button);
    });
    searchPanel.append(filters);
    const nodes = (state.snapshot?.nodes || []).filter(
      (node) =>
        searchKind === 'all' ||
        (searchKind === 'folder' ? node.kind === 'folder' : node.kind !== 'folder'),
    );
    SmrSearch.queries(query)
      .slice(0, 30)
      .forEach((part) => {
        const group = document.createElement('section');
        group.className = 'search-group';
        const subtitle = document.createElement('h2');
        subtitle.textContent = part;
        group.append(subtitle);
        const results = SmrSearch.rank(nodes, part, cataloguePathFor);
        if (!results.length) {
          const empty = document.createElement('p');
          empty.textContent =
            'No matching material. Try the course name or code with a different date.';
          group.append(empty);
        }
        results.forEach(({ node, path }) => {
          const card = document.createElement('article');
          card.className = 'search-result';
          const name = document.createElement('h3');
          name.textContent = node.name;
          const detail = document.createElement('p');
          detail.textContent = path;
          card.append(name, detail);
          card.append(
            actionButton(node.kind === 'folder' ? 'Browse folder' : 'Open file', () => {
              if (node.kind === 'folder') return browseSearchFolder(node);
              return requestAccess(node, true);
            }),
          );
          group.append(card);
        });
        searchPanel.append(group);
      });
  }
  function browseSearchFolder(folder) {
    searchPanel.replaceChildren();
    const heading = document.createElement('div');
    heading.className = 'workspace-heading';
    const title = document.createElement('h2');
    title.textContent = folder.name;
    heading.append(title, actionButton('Back to results', renderSearch));
    searchPanel.append(heading);
    const children = state.snapshot.nodes.filter(
      (node) => String(node.parent_id) === String(folder.id),
    );
    if (!children.length) {
      const empty = document.createElement('p');
      empty.textContent = 'This folder is empty.';
      searchPanel.append(empty);
    }
    children.forEach((node) => {
      const card = document.createElement('article');
      card.className = 'search-result';
      const title = document.createElement('h3');
      title.textContent = node.name;
      card.append(
        title,
        actionButton(node.kind === 'folder' ? 'Browse folder' : 'Open file', () => {
          if (node.kind === 'folder') browseSearchFolder(node);
          else requestAccess(node, true);
        }),
      );
      searchPanel.append(card);
    });
  }
  function openCatalogueFile(node) {
    window.open(
      node.web_url ||
        'https://drive.google.com/open?id=' +
          encodeURIComponent(node.target_drive_item_id || node.id),
      '_blank',
      'noopener',
    );
    extras.opened(node);
  }
  async function requestAccess(node, checkOnly = false) {
    if (
      (!isCoinRestricted(node) || confirmedAccess.has(accessKey(node))) &&
      node.checkToken !== 'force'
    ) {
      openCatalogueFile(node);
      return;
    }
    if (requestInFlight || resolvePendingRequest) return;
    if (!state.member) {
      if (node.access?.mode === 'open' && node.web_url) {
        openCatalogueFile(node);
        return;
      }
      openAccount();
      setMessage('Sign in first, then request this item.');
      return;
    }
    try {
      if (checkOnly) {
        requestSummary.textContent = node.name;
        requestDetail.textContent = state.member.delivery_email || state.member.school_email;
        window.SMRMaterial.open(requestDialog);
      } else if (!(await confirmRequest(node))) return;
      requestInFlight = true;
      setRequestProgress(
        node.checkToken && !checkOnly
          ? 'Processing your request…'
          : 'Checking whether you already have access…',
        true,
      );
      const result = await callServer(
        'requestCatalogueAccess',
        state.token,
        node.id,
        checkOnly,
        node.checkToken,
      );
      delete node.checkToken;
      requestInFlight = false;
      setRequestProgress('', false);
      if (result.status === 'ACCESS_REQUIRED') {
        node.checkToken = result.check_token;
        node.access = {
          ...node.access,
          mode: 'requestable',
          is_owned: false,
          price_millis: result.price_coins * 1000,
          purchase_drive_item_id: node.id,
        };
        renderCatalogue();
        // Only spending coins needs confirmation. The initial check is immediate.
        return requestAccess(node);
      }
      if (result.status === 'COMPLETED') showToast('Access granted. It is now available in Drive.');
      else if (result.status === 'HELD')
        showToast(
          'Drive access is still pending. Your request is saved; retrying will not charge you again.',
        );
      else if (result.status === 'REPAIRED_COMPLETED_PURCHASE')
        showToast(
          'Your completed purchase was delivered to Drive. No additional coins were spent.',
        );
      else if (result.status === 'RECORDED_BUT_NOT_ACCESSIBLE') showToast(result.error);
      else if (result.status === 'ALREADY_OWNED')
        showToast(
          'Drive access confirmed for ' +
            (result.delivery_email || state.member.delivery_email) +
            '. Open Drive with that account.',
        );
      else
        showToast(
          result.error ||
            'The request could not be completed. Check your request history before trying again.',
        );
      if (['COMPLETED', 'ALREADY_OWNED', 'REPAIRED_COMPLETED_PURCHASE'].includes(result.status)) {
        confirmedAccess.add(accessKey(node));
        node.web_url = ownedFileUrl(node);
        requestSummary.textContent = node.name;
        requestDetail.textContent =
          'Access confirmed for ' + (result.delivery_email || state.member.delivery_email) + '.';
        requestConfirm.textContent = 'Open file';
        requestCancel.textContent = 'Close';
        if (!requestDialog.open) window.SMRMaterial.open(requestDialog);
        const open = await new Promise((resolve) => {
          resolvePendingRequest = resolve;
        });
        window.SMRMaterial.close(requestDialog);
        requestCancel.textContent = 'Cancel';
        if (open) openCatalogueFile(node);
      } else {
        window.SMRMaterial.close(requestDialog);
      }
      refreshMemberCatalogueState().catch(() => {});
    } catch (error) {
      requestInFlight = false;
      setRequestProgress('', false);
      if (requestDialog.open) window.SMRMaterial.close(requestDialog);
      showToast(error.message);
    }
  }
  function ownedFileUrl(node) {
    const driveId = String(node.target_drive_item_id || node.id || '');
    return driveId ? 'https://drive.google.com/open?id=' + encodeURIComponent(driveId) : '';
  }
  async function refreshMemberCatalogueState(pending) {
    if (!state.token || !state.snapshot) return;
    const result = await (pending || callServer('getMemberCatalogueState', state.token));
    rememberMember(result.member || null);
    (result.verified_access_ids || []).forEach((id) => confirmedAccess.add(accessKey({ id })));
    const owned = new Set((result.owned_item_ids || []).map(String));
    state.snapshot.nodes = (state.snapshot.nodes || []).map((node) => {
      const baseAccess = node.baseAccess || node.access;
      const baseUrl = node.baseUrl === undefined ? node.web_url : node.baseUrl;
      if (!owned.has(String(node.id)))
        return {
          ...node,
          access: baseAccess,
          web_url: baseUrl,
          baseAccess,
          baseUrl,
        };
      return {
        ...node,
        baseAccess,
        baseUrl,
        access: { ...baseAccess, mode: 'open', is_owned: true },
        web_url: ownedFileUrl(node),
      };
    });
    updateAccount();
    renderCatalogue();
    warmViews();
  }
  function createNode(node, depth) {
    if (!matches(node)) return null;
    const isFolder = node.kind === 'folder';
    const wrapper = document.createElement('div');
    wrapper.className = 'tree-node tree-node-' + (isFolder ? 'folder' : 'file');
    wrapper.dataset.nodeId = String(node.id);
    wrapper.dataset.depth = String(depth);
    wrapper.dataset.parentId = String(node.parent_id || '');
    wrapper.dataset.archived = String(isFolder && node.name === 'Archived');
    wrapper.dataset.unit = String(
      isFolder && /\b(?:CSC|SCS|ICT)\s*\d{3}\b/i.test(String(node.name)),
    );
    wrapper.style.setProperty('--depth', depth);
    const shouldOpen = Boolean(state.query) || state.expandedNodeIds.has(String(node.id));
    wrapper.dataset.open = String(shouldOpen);
    wrapper.setAttribute('role', 'treeitem');
    if (isFolder) wrapper.setAttribute('aria-expanded', String(shouldOpen));
    const row = document.createElement('div');
    row.className = 'tree-row';
    if (isFolder) {
      const toggle = document.createElement('button');
      toggle.className = 'tree-toggle';
      toggle.type = 'button';
      toggle.setAttribute('aria-label', (shouldOpen ? 'Collapse ' : 'Expand ') + node.name);
      toggle.innerHTML =
        '<span class="material-symbols-outlined" aria-hidden="true">expand_more</span>';
      toggle.addEventListener('click', () => {
        const open = wrapper.dataset.open === 'true';
        setFolderOpen(wrapper, !open, true, true);
      });
      row.append(toggle);
    } else {
      const spacer = document.createElement('span');
      spacer.className = 'tree-toggle';
      spacer.setAttribute('aria-hidden', 'true');
      row.append(spacer);
    }
    const icon = document.createElement('span');
    icon.className = 'tree-icon material-symbols-outlined';
    icon.textContent = isFolder ? 'folder' : 'description';
    icon.setAttribute('aria-hidden', 'true');
    row.append(icon);
    const requiresAccess = node.access?.mode === 'requestable' && !isFolder;
    const needsConfiguration = node.access?.mode === 'unconfigured';
    const isLockedFolder = node.access?.mode === 'locked_folder';
    const isAction = !isFolder || requiresAccess || needsConfiguration;
    const label = document.createElement(isAction ? 'button' : 'span');
    label.className = 'tree-label' + (isAction ? ' tree-link' : '');
    label.textContent = String(node.name).replace(' 🪙', '');
    if (isAction) {
      label.type = 'button';
      label.title = requiresAccess
        ? 'Request access with coins'
        : needsConfiguration
          ? 'This coin-marked material is not configured for website requests yet'
          : 'Open ' + node.name;
      label.addEventListener('click', () => {
        return requestAccess(node, true);
      });
    }
    row.append(label);
    if (!isFolder) {
      const reveal = document.createElement('button');
      reveal.className = 'file-name-reveal icon-button';
      reveal.type = 'button';
      reveal.setAttribute('aria-label', 'Show full file name');
      reveal.textContent = '…';
      reveal.onclick = () => {
        row.classList.toggle('show-full-name');
        reveal.setAttribute('aria-expanded', String(row.classList.contains('show-full-name')));
      };
      row.append(reveal);
    }
    row.addEventListener('click', () => {
      state.selectedNodeId = String(node.id);
    });
    let holdTimer,
      held = false;
    row.addEventListener('pointerdown', (event) => {
      if (event.pointerType !== 'touch') return;
      held = false;
      holdTimer = setTimeout(() => {
        held = true;
        showTreeMenu(event, wrapper);
      }, 550);
    });
    ['pointerup', 'pointercancel', 'pointermove'].forEach((type) =>
      row.addEventListener(type, () => clearTimeout(holdTimer)),
    );
    row.addEventListener(
      'click',
      (event) => {
        if (held) {
          event.preventDefault();
          event.stopImmediatePropagation();
          held = false;
        }
      },
      true,
    );
    row.addEventListener('keydown', (event) => {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        const rect = row.getBoundingClientRect();
        event.preventDefault();
        showTreeMenu({ preventDefault() {}, clientX: rect.left, clientY: rect.bottom }, wrapper);
      }
    });
    if (node.coin_marked) {
      const coin = document.createElement('span');
      coin.className = 'tree-coin';
      coin.append(coinIcon());
      coin.setAttribute('aria-label', 'Coin-marked item');
      row.append(coin);
    }
    wrapper.append(row);
    (node.announcements || []).forEach((item) => {
      const note = document.createElement('p');
      note.className = 'tree-note';
      note.textContent = item.message;
      wrapper.append(note);
    });
    if (isFolder && node.children.length) {
      const children = document.createElement('div');
      children.className = 'tree-children';
      children.setAttribute('role', 'group');
      node.children.forEach((child) => {
        const childNode = createNode(child, depth + 1);
        if (childNode) children.append(childNode);
      });
      wrapper.append(children);
    }
    return wrapper;
  }
  function renderCatalogue() {
    loadExpansionState();
    tree.replaceChildren();
    const built = buildTree(state.snapshot.nodes || []);
    const roots = built.length === 1 && built[0].kind === 'folder' ? built[0].children : built;
    document.querySelector('#catalogue-mode')?.remove();
    const all = new Map();
    const visit = (nodes, trail = []) =>
      nodes.forEach((node) => {
        all.set(String(node.id), { node, trail });
        visit(node.children || [], [...trail, node]);
      });
    visit(roots);
    const key = 'smr_catalogue_location_v2';
    if (tree.dataset.folder === undefined) {
      try {
        tree.dataset.folder = localStorage.getItem('smr_testing:' + key) || '';
      } catch {
        tree.dataset.folder = '';
      }
    }
    const selected = all.get(tree.dataset.folder);
    const current = selected?.node;
    const trail = selected ? [...selected.trail, current] : [];
    document.querySelector('#top').classList.toggle('inside-year', trail.length > 0);
    const navigate = (id) => {
      tree.dataset.folder = String(id || '');
      try {
        localStorage.setItem('smr_testing:' + key, tree.dataset.folder);
      } catch {}
      if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches)
        document.startViewTransition(() => renderCatalogue());
      else renderCatalogue();
    };
    const navigation = document.createElement('nav');
    navigation.className = 'catalogue-location';
    navigation.setAttribute('aria-label', 'Catalogue location');
    if (current) {
      const back = actionButton('← Back', () => navigate(selected.trail.at(-1)?.id));
      back.className = 'catalogue-back icon-button';
      back.innerHTML =
        '<span class="material-symbols-outlined" aria-hidden="true">arrow_back</span>';
      back.setAttribute('aria-label', 'Back');
      back.title = 'Back';
      navigation.append(back);
      const home = actionButton('Years', () => navigate(''));
      home.className = 'catalogue-crumb';
      navigation.append(home);
      trail.slice(0, -1).forEach((node, index) => {
        const separator = document.createElement('span');
        separator.textContent = ' / ';
        separator.setAttribute('aria-hidden', 'true');
        const crumb = actionButton(node.name, () => navigate(node.id));
        crumb.className = 'catalogue-crumb';
        if (index === trail.length - 1) crumb.setAttribute('aria-current', 'page');
        navigation.append(separator, crumb);
      });
      const trailingSeparator = document.createElement('span');
      trailingSeparator.textContent = ' / ';
      trailingSeparator.setAttribute('aria-hidden', 'true');
      navigation.append(trailingSeparator);
      tree.append(navigation);
    }
    const contents = current ? current.children : roots;
    const inUnit = trail.length >= 3;
    tree.classList.toggle('unit-content', inUnit);
    const heading = document.createElement('h2');
    heading.className = 'catalogue-section-title';
    heading.textContent = current ? current.name : 'Years';
    const stickyNavigation = document.createElement('div');
    stickyNavigation.className = 'catalogue-sticky-navigation';
    if (current) stickyNavigation.append(navigation);
    stickyNavigation.append(heading);
    if (current && state.member?.is_admin && !current.external) {
      const create = actionButton('New folder', () => openDriveAction(current, 'create'));
      create.className = 'tonal-button';
      stickyNavigation.append(create);
    }
    tree.append(stickyNavigation);
    if (inUnit) {
      const expand = (nodes) =>
        nodes.forEach((node) => {
          if (
            node.kind === 'folder' &&
            node.name !== 'Archived' &&
            !state.collapsedNodeIds.has(String(node.id))
          )
            state.expandedNodeIds.add(String(node.id));
          expand(node.children || []);
        });
      expand(contents);
      contents.forEach((node) => {
        const element = createNode(node, 0);
        if (element) tree.append(element);
      });
    } else {
      const grid = document.createElement('div');
      grid.className = 'catalogue-card-grid';
      contents.forEach((node, index) => {
        if (node.kind !== 'folder') {
          const element = createNode(node, 0);
          if (element) grid.append(element);
          return;
        }
        const card = actionButton(node.name, () => navigate(node.id));
        const course =
          trail.length === 2 &&
          String(node.name).match(/^([A-Z]{2,8}\s*\d{3,5})\s*[-–—:]\s*(.+)$/i);
        if (course) {
          card.textContent = course[2];
          const code = document.createElement('small');
          code.className = 'course-code';
          code.textContent = course[1];
          card.append(code);
        }
        card.className = 'classroom-card';
        card.setAttribute('aria-label', node.name);
        card.dataset.tone = String(index % 6);
        card.dataset.nodeId = node.id;
        card.dataset.depth = String(trail.length);
        card.oncontextmenu = (event) => {
          event.stopPropagation();
          showTreeMenu(event, card);
        };
        const caption = document.createElement('span');
        caption.className = 'classroom-card-caption';
        caption.textContent =
          trail.length === 0
            ? 'Explore semesters'
            : trail.length === 1
              ? 'Explore units'
              : 'View materials';
        const arrow = document.createElement('span');
        arrow.className = 'material-symbols-outlined';
        arrow.textContent = 'arrow_forward';
        arrow.setAttribute('aria-hidden', 'true');
        caption.append(arrow);
        card.append(caption);
        grid.append(card);
      });
      tree.append(grid);
    }
    updateExpandControl();
    syncStatus.title = state.snapshot.generated_at
      ? 'Catalogue refreshed ' + new Date(state.snapshot.generated_at).toLocaleString('en-GB')
      : 'Refresh time unavailable for this saved catalogue';
    emptyState.hidden = contents.length !== 0;
    renderSearch();
  }

  // One icon + label per catalogue state; colour is never the only signal.
  const syncStates = {
    refreshing: ['sync', 'Refreshing'],
    synced: ['cloud_done', 'Up to date'],
    cached: ['history', 'Saved copy'],
    saved: ['offline_pin', 'Saved copy'],
    offline: ['cloud_off', 'Offline'],
  };
  function setSyncStatus(kind) {
    const [icon, label] = syncStates[kind];
    syncStatus.dataset.state = kind;
    syncStatus.innerHTML =
      '<span class="material-symbols-outlined sync-icon" aria-hidden="true">' +
      icon +
      '</span><span class="sync-label">' +
      label +
      '</span>';
  }
  function loadCachedCatalogue() {
    try {
      const cached = JSON.parse(localStorage.getItem('smr_testing:' + 'smr_public_catalogue_v1') || 'null');
      if (!cached || !cached.saved_at || !Array.isArray(cached.snapshot?.nodes)) return;
      state.snapshot = cached.snapshot;
      renderCatalogue();
      setSyncStatus('refreshing');
    } catch {
      localStorage.removeItem('smr_testing:' + 'smr_public_catalogue_v1');
    }
  }
  function savePublicCatalogue(snapshot) {
    try {
      localStorage.setItem('smr_testing:' + 
        'smr_public_catalogue_v1',
        JSON.stringify({
          saved_at: Date.now(),
          snapshot: { nodes: snapshot.nodes || [] },
        }),
      );
    } catch {
      /* Browsing still works when browser storage is full or disabled. */
    }
  }
  async function loadCatalogue() {
    busy(syncStatus);
    if (!state.snapshot?.nodes?.length)
      fetch('./catalogue-fallback.json')
        .then((r) => {
          if (!r.ok) throw new Error();
          return r.json();
        })
        .then((saved) => {
          if (!state.snapshot?.nodes?.length && Array.isArray(saved.nodes) && saved.nodes.length) {
            state.snapshot = saved;
            renderCatalogue();
            setSyncStatus('saved');
          }
        })
        .catch(() => {});
    // Account state comes from Apps Script (slow); fetch it alongside the catalogue, not after.
    const memberState = state.token ? callServer('getMemberCatalogueState', state.token) : null;
    memberState?.catch(() => {});
    try {
      state.snapshot = await callServer('getCatalogueSnapshot', '');
      loadExpansionState();
      savePublicCatalogue(state.snapshot);
      renderCatalogue();
      if (state.token) {
        try {
          await refreshMemberCatalogueState(memberState);
        } catch (error) {
          showToast('Account access could not refresh. Please try again.');
        }
      }
      updateAccount();
      renderCatalogue();
      setSyncStatus(state.snapshot.stale ? 'cached' : 'synced');
      syncStatus.title = state.snapshot.generated_at
        ? 'Catalogue refreshed ' +
          new Date(state.snapshot.generated_at).toLocaleString('en-GB') +
          (state.snapshot.stale ? ' (saved copy)' : '')
        : 'Refresh time unavailable';
    } catch (error) {
      if (!state.snapshot?.nodes?.length) {
        try {
          const response = await fetch('./catalogue-fallback.json');
          if (!response.ok) throw new Error('No saved catalogue');
          const saved = await response.json();
          if (!Array.isArray(saved.nodes) || !saved.nodes.length)
            throw new Error('Invalid saved catalogue');
          state.snapshot = saved;
          renderCatalogue();
        } catch {
          tree.innerHTML =
            '<p class="loading-state">Could not reach the catalogue. Please reconnect and refresh.</p>';
        }
      }
      setSyncStatus(state.snapshot?.nodes?.length ? 'saved' : 'offline');
      syncStatus.title =
        'Live refresh is unavailable. Saved listings may be out of date; purchases still require a live check.';
    }
  }

  if (accountButton) accountButton.addEventListener('click', openAccount);
  document.querySelector('#close-dialog').addEventListener('click', () => dialog.close());
  document
    .querySelector('#close-request-dialog')
    .addEventListener('click', () => closeRequestDialog(false));
  document
    .querySelector('#cancel-request')
    .addEventListener('click', () => closeRequestDialog(false));
  document
    .querySelector('#confirm-request')
    .addEventListener('click', () => closeRequestDialog(true));
  requestDialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    closeRequestDialog(false);
  });
  requestDialog.addEventListener('close', () => {
    if (!requestDialog.open && !requestInFlight && resolvePendingRequest) closeRequestDialog(false);
  });
  document
    .querySelectorAll('.back-button')
    .forEach((button) => button.addEventListener('click', () => showForm('')));
  document.querySelector('#show-login').addEventListener('click', () => showForm('login-form'));
  document.querySelector('#show-signup').addEventListener('click', () => showForm('school-form'));
  dialog.addEventListener(
    'submit',
    (event) => {
      const form = event.target;
      const button = form.querySelector('button[type="submit"]');
      if (button) {
        form.setAttribute('aria-busy', 'true');
        button.disabled = true;
        button.classList.add('is-loading');
      }
    },
    true,
  );
  document.querySelector('#contribute-button').addEventListener('click', () => {
    state.contributionTaskId = '';
    openContribution('');
  });
  document
    .querySelector('#close-contribution-dialog')
    .addEventListener('click', () => contributionDialog.close());
  document.querySelector('#sign-out').addEventListener('click', async () => {
    try {
      await callServer('signOut', state.token);
    } catch {
      /* Local sign-out still succeeds. */
    }
    endLocalSession();
    dialog.close();
  });
  function endLocalSession() {
    state.token = '';
    invalidateViews();
    warmingToken = '';
    document.querySelector('#history-list').replaceChildren();
    document.querySelector('#review-list').replaceChildren();
    document.querySelector('#submission-list').replaceChildren();
    document.querySelector('#community-list').replaceChildren();
    rememberMember(null);
    localStorage.removeItem('smr_testing:' + 'smr_session_token_v1');
    updateAccount();
    loadCatalogue();
  }
  // An expired or revoked session cannot succeed on retry: sign in again instead.
  function expireSession() {
    if (!state.token) return;
    endLocalSession();
    openAccount();
    setMessage('Your session has expired. Sign in again to continue.');
  }
  let searchTimer;
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderSearch, 250);
  });
  search.addEventListener('paste', (event) => {
    const text = event.clipboardData?.getData('text');
    if (text && /[\n\r\uFFFC]/.test(text)) {
      event.preventDefault();
      search.value = text.replace(/[\n\r\uFFFC]+/g, '; ');
      renderSearch();
    }
  });
  function updateExpandControl() {
    const button = document.querySelector('#expand-all');
    const folders = [...tree.querySelectorAll('.tree-node-folder')];
    button.hidden = !tree.classList.contains('unit-content') || !folders.length;
    const allOpen = folders.every((node) => node.dataset.open === 'true');
    button.dataset.collapse = String(allOpen);
    button.title = allOpen ? 'Collapse all folders' : 'Expand all folders';
    button.setAttribute('aria-label', button.title);
    button.querySelector('span').textContent = allOpen ? 'unfold_less' : 'unfold_more';
  }
  document.querySelector('#expand-all').addEventListener('click', () => {
    const open = document.querySelector('#expand-all').dataset.collapse !== 'true';
    tree
      .querySelectorAll('.tree-node-folder')
      .forEach((node) => setFolderOpen(node, open, false, true));
    saveExpansionState();
    updateExpandControl();
  });
  new MutationObserver(updateExpandControl).observe(tree, {
    subtree: true,
    attributes: true,
    attributeFilter: ['data-open'],
  });
  tree.addEventListener('contextmenu', (event) => {
    const row = event.target.closest('.tree-row');
    const nodeElement = row && row.parentElement;
    if (nodeElement) showTreeMenu(event, nodeElement);
  });
  treeMenuRequest.addEventListener('click', () => {
    const node = snapshotNodeById(state.contextNodeId);
    hideTreeMenu();
    if (node) requestAccess(node, true);
  });
  treeMenuOpen.addEventListener('click', () => {
    const node = snapshotNodeById(state.contextNodeId);
    hideTreeMenu();
    if (node?.kind === 'file') requestAccess(node, true);
    else if (node && node.web_url) openCatalogueFile(node);
  });
  treeMenuToggle.addEventListener('click', () => {
    const folder = folderById(state.contextNodeId);
    if (folder) setFolderOpen(folder, folder.dataset.open !== 'true');
    hideTreeMenu();
  });
  document.querySelector('#tree-menu-contribute').addEventListener('click', () => {
    state.contributionTaskId = '';
    const targetId = state.contextNodeId;
    hideTreeMenu();
    openContribution(targetId);
  });
  document.querySelector('#tree-menu-collapse-level').addEventListener('click', () => {
    setFoldersAtDepth(state.contextDepth, false);
    hideTreeMenu();
  });
  document.querySelector('#tree-menu-expand-level').addEventListener('click', () => {
    setFoldersAtDepth(state.contextDepth, true);
    hideTreeMenu();
  });
  const adminDriveDialog = document.querySelector('#admin-drive-dialog');
  const directAdminActions = {
    rename: 'Rename',
    create: 'New folder',
    archive: 'Archive material',
    grant: 'Share',
    revoke: 'Remove access',
    permissions: 'Who has access',
    trash: 'Move to trash',
  };
  Object.entries(directAdminActions).forEach(([action, title]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'menuitem');
    button.textContent = title;
    button.dataset.adminAction = action;
    treeMenu.append(button);
    button.onclick = () => {
      const node = snapshotNodeById(state.contextNodeId);
      if (!node || !state.member?.is_admin) return;
      openDriveAction(node, action);
    };
  });
  function archiveUnitFor(node) {
    const path = [];
    const seen = new Set();
    let id = node.parent_id;
    while (id && !seen.has(id)) {
      seen.add(id);
      const parent = snapshotNodeById(id);
      if (!parent) return null;
      path.unshift(parent);
      id = parent.parent_id;
    }
    return /^Year\s+\d+$/i.test(String(path[1]?.name).trim()) &&
      /^\d+\.\d+$/.test(String(path[2]?.name).trim())
      ? path[3]
      : null;
  }
  function openDriveAction(node, action) {
    hideTreeMenu();
    adminDriveDialog.dataset.nodeId = node.id;
    document.querySelector('#admin-drive-node').textContent =
      action === 'archive'
        ? 'Move ' + node.name + ' to ' + archiveUnitFor(node).name + ' / Archived.'
        : cataloguePathFor(node);
    document.querySelector('#admin-drive-status').textContent = '';
    const title = directAdminActions[action];
    adminDriveDialog.querySelector('h2').textContent = title;
    const name = document.querySelector('#admin-drive-name');
    name.value = action === 'create' ? '' : node.name;
    document.querySelector('#admin-drive-name-label').textContent =
      action === 'create' ? 'New folder name' : 'Name';
    name.closest('label').hidden = !['rename', 'create'].includes(action);
    document.querySelector('#admin-drive-email').closest('label').hidden = ![
      'grant',
      'revoke',
    ].includes(action);
    document.querySelector('#admin-drive-role').closest('label').hidden = action !== 'grant';
    Object.keys(directAdminActions).forEach(
      (key) => (document.querySelector('#admin-drive-' + key).hidden = key !== action),
    );
    window.SMRMaterial.open(adminDriveDialog);
    if (action === 'create' || action === 'rename') name.focus();
    if (action === 'permissions') adminDriveRun('permissions');
  }
  let driveClipboard = null,
    pasting = false;
  const copyName = actionButton('Copy name', async () => {
    const node = snapshotNodeById(state.contextNodeId);
    hideTreeMenu();
    if (node)
      try {
        await navigator.clipboard.writeText(node.name);
        showToast('Name copied.');
      } catch {
        showToast('Could not copy the name.');
      }
  });
  copyName.setAttribute('role', 'menuitem');
  copyName.dataset.icon = 'content_copy';
  treeMenu.append(copyName);
  const recheck = actionButton('Recheck Drive access', () => {
    const node = snapshotNodeById(state.contextNodeId);
    hideTreeMenu();
    if (node?.kind === 'file') {
      confirmedAccess.delete(accessKey(node));
      node.checkToken = 'force';
      requestAccess(node, true);
    }
  });
  recheck.setAttribute('role', 'menuitem');
  recheck.dataset.icon = 'refresh';
  treeMenu.append(recheck);
  ['copy', 'cut', 'paste', 'cascade'].forEach((action) => {
    const button = document.createElement('button');
    button.id = 'tree-' + action;
    button.type = 'button';
    button.setAttribute('role', 'menuitem');
    button.textContent = {
      copy: 'Copy',
      cut: 'Cut',
      paste: 'Paste',
      cascade: 'Expand all subfolders for everyone',
    }[action];
    treeMenu.append(button);
    button.onclick = () => {
      const node = snapshotNodeById(state.contextNodeId);
      hideTreeMenu();
      if (!node) return;
      if (action === 'copy' || action === 'cut') setDriveClipboard(node, action);
      else if (action === 'paste') pasteDrive(node);
      else setCascade(node);
    };
  });
  function updateDriveMenu(node) {
    recheck.hidden = node?.kind !== 'file';
    const admin = Boolean(state.member?.is_admin);
    ['copy', 'cut', 'paste', 'cascade'].forEach((action) => {
      const button = document.querySelector('#tree-' + action);
      if (!button) return;
      button.hidden =
        !admin || !node || (['paste', 'cascade'].includes(action) && node.kind !== 'folder');
      button.disabled =
        (action === 'copy' && node?.kind === 'folder') ||
        (action === 'paste' && (!driveClipboard || pasting));
    });
    const button = document.querySelector('#tree-cascade');
    if (button)
      button.textContent = node?.expand_descendants
        ? 'Stop automatic subfolder expansion'
        : 'Expand all subfolders for everyone';
  }
  function setDriveClipboard(node, mode) {
    if (!state.member?.is_admin) return;
    if (mode === 'copy' && node.kind === 'folder')
      return showToast('Folders can be cut and moved; select a file to copy.');
    driveClipboard = {
      id: node.id,
      name: node.name,
      mode,
      member: state.member.member_id,
    };
    tree.querySelectorAll('.is-cut').forEach((el) => el.classList.remove('is-cut'));
    if (mode === 'cut') folderOrFile(node.id)?.classList.add('is-cut');
    showToast(
      node.name +
        ' ' +
        (mode === 'cut' ? 'ready to move.' : 'copied.') +
        ' Choose a folder and paste.',
    );
  }
  function folderOrFile(id) {
    return [...tree.querySelectorAll('.tree-node')].find((el) => el.dataset.nodeId === String(id));
  }
  async function pasteDrive(node) {
    if (!state.member?.is_admin || !driveClipboard || pasting) return;
    if (node.kind !== 'folder') return showToast('Select a destination folder first.');
    if (driveClipboard.member !== state.member.member_id) {
      driveClipboard = null;
      return;
    }
    pasting = true;
    showToast('Saving to Drive…');
    try {
      await callServer('adminPaste', node.id, driveClipboard.id, driveClipboard.mode);
      if (driveClipboard.mode === 'cut') driveClipboard = null;
      await loadCatalogue();
      showToast('Saved to ' + node.name + '.');
    } catch (error) {
      showToast(error.message);
    } finally {
      pasting = false;
    }
  }
  async function setCascade(node) {
    try {
      await callServer('adminCascade', node.id, !node.expand_descendants);
      node.expand_descendants = !node.expand_descendants;
      localStorage.removeItem('smr_testing:' + 'smr_public_catalogue_v1');
      showToast(
        node.expand_descendants
          ? 'Opening this folder will expand all subfolders for everyone.'
          : 'Automatic expansion removed.',
      );
    } catch (error) {
      showToast(error.message);
    }
  }
  document.addEventListener('keydown', (event) => {
    if (
      !state.member?.is_admin ||
      !(event.ctrlKey || event.metaKey) ||
      event.target.closest('input,textarea,[contenteditable="true"]') ||
      document.querySelector('dialog[open]')
    )
      return;
    const node = snapshotNodeById(state.selectedNodeId);
    if (!node || document.querySelector('#top').hidden) return;
    const key = event.key.toLowerCase();
    if (['c', 'x', 'v'].includes(key)) {
      event.preventDefault();
      if (key === 'v') pasteDrive(node);
      else setDriveClipboard(node, key === 'c' ? 'copy' : 'cut');
    }
  });
  document.querySelector('#tree-menu-admin').addEventListener('click', () => {
    const node = snapshotNodeById(state.contextNodeId);
    hideTreeMenu();
    if (!node) return;
    document.querySelector('#admin-drive-node').textContent = cataloguePathFor(node);
    document.querySelector('#admin-drive-name').value = node.name;
    document.querySelector('#admin-drive-actions').hidden = false;
    document.querySelector('#admin-drive-create').hidden = node.kind !== 'folder';
    document.querySelector('#admin-drive-copy').hidden = node.kind !== 'folder';
    document.querySelector('#admin-drive-status').textContent = '';
    adminDriveDialog.dataset.nodeId = node.id;
    adminDriveDialog.dataset.nodeKind = node.kind;
    window.SMRMaterial.open(adminDriveDialog);
  });
  document.querySelector('#close-admin-drive').onclick = () => adminDriveDialog.close();
  async function adminDriveRun(action) {
    const id = adminDriveDialog.dataset.nodeId,
      status = document.querySelector('#admin-drive-status');
    const button = document.querySelector(
      '#admin-drive-' + (action === 'create_folder' ? 'create' : action),
    );
    if (button.disabled) return;
    const nameInput = document.querySelector('#admin-drive-name');
    if (['create_folder', 'rename'].includes(action) && !nameInput.reportValidity()) return;
    button.disabled = true;
    busy(status);
    try {
      const name = document.querySelector('#admin-drive-name').value,
        email = document.querySelector('#admin-drive-email').value,
        role = document.querySelector('#admin-drive-role').value,
        source = document.querySelector('#admin-drive-source').value;
      const result = await callServer('adminDriveAction', action, id, name, email, role, source);
      if (action === 'create_folder' || action === 'archive') {
        const folderId = result.archive_id || result.created_id;
        const folderName = result.archive_id ? 'Archived' : result.name;
        const parentId = result.unit_id || id;
        if (!snapshotNodeById(folderId))
          state.snapshot.nodes = [
            ...state.snapshot.nodes,
            {
              id: folderId,
              parent_id: parentId,
              name: folderName,
              kind: 'folder',
              access: {},
              announcements: [],
            },
          ];
        if (result.archive_id) {
          state.snapshot.nodes = state.snapshot.nodes.map((node) =>
            String(node.id) === String(id) ? { ...node, parent_id: folderId } : node,
          );
          state.collapsedNodeIds.add(String(folderId));
          state.expandedNodeIds.delete(String(folderId));
          saveExpansionState();
        }
        renderCatalogue();
        window.SMRMaterial.close(adminDriveDialog);
        showToast(result.archive_id ? 'Moved to Archived.' : 'Folder ready: ' + folderName);
        return;
      }
      status.textContent =
        action === 'permissions'
          ? result.people.map((p) => p.email + ' · ' + p.role).join('\n') ||
            'No direct viewers or editors.'
          : action === 'trash'
            ? 'Moved to Drive trash.'
            : 'Saved to Drive.';
      await loadCatalogue();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }
  document.querySelector('#admin-drive-rename').onclick = () => adminDriveRun('rename');
  document.querySelector('#admin-drive-create').onclick = () => adminDriveRun('create_folder');
  document.querySelector('#admin-drive-archive').onclick = () => adminDriveRun('archive');
  document.querySelector('#admin-drive-copy').style.display = 'none';
  document.querySelector('#admin-drive-shortcut').style.display = 'none';
  document.querySelector('#admin-drive-grant').onclick = () => adminDriveRun('grant');
  document.querySelector('#admin-drive-revoke').onclick = () => adminDriveRun('revoke');
  document.querySelector('#admin-drive-permissions').onclick = () => adminDriveRun('permissions');
  document.querySelector('#admin-drive-trash').onclick = () => {
    if (confirm('Move this item to Drive trash? It can be restored from Drive.'))
      adminDriveRun('trash');
  };
  document.addEventListener('pointerdown', (event) => {
    if (!treeMenu.hidden && !treeMenu.contains(event.target)) hideTreeMenu();
  });
  window.addEventListener('resize', hideTreeMenu);
  window.addEventListener('scroll', hideTreeMenu, true);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !treeMenu.hidden) hideTreeMenu();
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      search.focus();
    }
  });

  function confirmSubmission(title, description, confirmLabel = 'Confirm submission') {
    return new Promise((resolve) => {
      const dialog = document.createElement('dialog');
      dialog.className = 'account-dialog delete-dialog';
      const heading = document.createElement('h2');
      heading.textContent = title;
      const body = document.createElement('p');
      body.textContent = description;
      const actions = document.createElement('div');
      actions.className = 'portrait-actions';
      let accepted = false;
      const cancel = document.createElement('button');
      cancel.className = 'text-button';
      cancel.textContent = 'Review';
      const submit = document.createElement('button');
      submit.className = 'tonal-button';
      submit.textContent = confirmLabel;
      cancel.onclick = () => dialog.close();
      submit.onclick = () => {
        accepted = true;
        dialog.close();
      };
      actions.append(cancel, submit);
      dialog.append(heading, body, actions);
      document.body.append(dialog);
      dialog.onclose = () => {
        dialog.remove();
        resolve(accepted);
      };
      window.SMRMaterial.open(dialog);
      cancel.focus();
    });
  }
  let contributionFile = null,
    stagedUpload = null,
    useFileUpload = true,
    autoContributionTitle = '';
  const fileInput = document.querySelector('#contribution-file');
  const dropzone = document.querySelector('#choose-contribution-file');
  function selectContributionFile(file) {
    if (!file) return;
    if (!/\.(pdf|png|jpe?g)$/i.test(file.name) || file.size > 20 * 1024 * 1024 || !file.size) {
      clearContributionFile();
      contributionMessage.textContent = 'Choose a PDF, PNG or JPEG file up to 20 MB.';
      return;
    }
    contributionFile = file;
    stagedUpload = null;
    const size =
      file.size < 1024 * 1024
        ? Math.max(1, Math.round(file.size / 1024)) + ' KB'
        : (file.size / 1024 / 1024).toFixed(1) + ' MB';
    document.querySelector('#upload-file-label').textContent = file.name + ' · ' + size;
    document.querySelector('#remove-contribution-file').hidden = false;
    const title = document.querySelector('#contribution-title-input');
    if (!title.value || title.value === autoContributionTitle) {
      autoContributionTitle = file.name.slice(0, 180);
      title.value = autoContributionTitle;
    }
    suggestContributionFolder(file.name);
    contributionMessage.textContent = '';
  }
  dropzone.onclick = () => fileInput.click();
  fileInput.onchange = () => selectContributionFile(fileInput.files[0]);
  for (const type of ['dragenter', 'dragover'])
    dropzone.addEventListener(type, (event) => {
      event.preventDefault();
      dropzone.classList.add('drag-over');
    });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag-over'));
  dropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    dropzone.classList.remove('drag-over');
    if (event.dataTransfer.files.length !== 1) {
      clearContributionFile();
      contributionMessage.textContent = 'Choose one file per submission.';
      return;
    }
    selectContributionFile(event.dataTransfer.files[0]);
  });
  function clearContributionFile() {
    contributionFile = null;
    stagedUpload = null;
    fileInput.value = '';
    document.querySelector('#upload-file-label').textContent = 'Drop a file here or choose a file';
    document.querySelector('#remove-contribution-file').hidden = true;
    document.querySelector('#contribution-suggest-folder').hidden = true;
  }
  document.querySelector('#remove-contribution-file').onclick = clearContributionFile;
  function setContributionFolder(id) {
    const node = id ? snapshotNodeById(id) : null;
    state.contributionTargetId = node ? String(node.id) : '';
    contributionTargetPath.textContent = node ? cataloguePathFor(node) : 'No folder selected';
    document.querySelector('#contribution-clear-folder').hidden =
      !node || !!state.contributionTaskId;
  }
  function suggestContributionFolder(name) {
    const button = document.querySelector('#contribution-suggest-folder');
    button.hidden = true;
    if (state.contributionTargetId || state.contributionTaskId) return;
    const code = String(name).match(/\b([a-z]{2,5})[\s._-]*(\d{3,4})\b/i);
    if (!code) return;
    const normalized = (code[1] + code[2]).toLowerCase();
    const matches = (state.snapshot?.nodes || []).filter(
      (node) =>
        node.kind === 'folder' &&
        String(node.name)
          .toLowerCase()
          .replace(/[^a-z0-9]/g, '')
          .includes(normalized),
    );
    if (matches.length !== 1) return;
    const node = matches[0];
    button.textContent = 'Suggested: ' + cataloguePathFor(node);
    button.onclick = () => {
      setContributionFolder(node.id);
      button.hidden = true;
    };
    button.hidden = false;
  }
  document.querySelector('#contribution-choose-folder').onclick = () =>
    chooseFolder(setContributionFolder);
  document.querySelector('#contribution-clear-folder').onclick = () => setContributionFolder('');
  document.querySelector('#contribution-next').onclick = () => {
    if (useFileUpload && !contributionFile) {
      contributionMessage.textContent = 'Choose a file first.';
      dropzone.focus();
      return;
    }
    if (!useFileUpload && !document.querySelector('#contribution-url').reportValidity()) return;
    contributionMessage.textContent = '';
    document.querySelector('#contribution-source-step').hidden = true;
    document.querySelector('#contribution-details-step').hidden = false;
    document.querySelector('#contribution-title-input').focus();
  };
  document.querySelector('#contribution-back').onclick = () => {
    document.querySelector('#contribution-details-step').hidden = true;
    document.querySelector('#contribution-source-step').hidden = false;
    document.querySelector('#contribution-next').focus();
  };
  for (const [id, file] of [
    ['use-upload', true],
    ['use-link', false],
  ])
    document.querySelector('#' + id).onclick = () => {
      useFileUpload = file;
      document.querySelector('#upload-fields').hidden = !file;
      document.querySelector('#contribution-link-field').hidden = file;
      document.querySelector('#contribution-url').required = !file;
      document.querySelector('#use-upload').setAttribute('aria-pressed', String(file));
      document.querySelector('#use-link').setAttribute('aria-pressed', String(!file));
      document.querySelector('#contribution-source-help').textContent = file
        ? 'Reviewers can choose a folder if you skip this.'
        : 'For Drive material, share access with thestudymaterialrepository@gmail.com. Review PDFs and images privately here; use video links for videos.';
    };
  async function uploadContribution() {
    if (stagedUpload) return stagedUpload;
    window.SMRProgress?.start();
    contributionMessage.textContent = 'Uploading your file…';
    try {
      const response = await fetch(apiUrl() + '/upload', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + state.token,
          'Content-Type': 'application/octet-stream',
          'X-File-Name': encodeURIComponent(contributionFile.name),
        },
        body: contributionFile,
      });
      const result = await response.json();
      if (!response.ok || !result.ok)
        throw Error(result.error || 'Upload failed. Please try again.');
      stagedUpload = result.data.id;
      return stagedUpload;
    } finally {
      window.SMRProgress?.end();
    }
  }
  async function openReviewPreview(item) {
    const dialog = document.createElement('dialog');
    dialog.className = 'account-dialog review-preview';
    dialog.setAttribute('aria-label', 'Review ' + item.title);
    const heading = document.createElement('h2');
    heading.textContent = item.title;
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    status.textContent = 'Preparing private preview…';
    const content = document.createElement('div');
    content.className = 'review-preview-content';
    const controls = document.createElement('div');
    controls.className = 'task-actions';
    const close = actionButton('Close', () => dialog.close());
    dialog.append(heading, status, content, controls, close);
    document.body.append(dialog);
    let objectUrl,
      page = 1;
    const abort = new AbortController();
    dialog.onclose = () => {
      abort.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      dialog.remove();
    };
    window.SMRMaterial.open(dialog);
    try {
      const result = await callServer('reviewContribution', item.id, 'open');
      if (!dialog.open) return;
      if (!result.preview) {
        const link = document.createElement('a');
        link.href = result.url;
        link.target = '_blank';
        link.rel = 'noopener';
        link.textContent = 'Open linked material';
        content.append(link);
        status.textContent = 'This material opens on its original site.';
        return;
      }
      const image = document.createElement('img');
      image.alt = 'Page of submitted material';
      image.draggable = false;
      content.append(image);
      const previous = document.createElement('button'),
        next = document.createElement('button');
      previous.type = next.type = 'button';
      previous.textContent = 'Previous page';
      next.textContent = 'Next page';
      previous.onclick = () => load(page - 1);
      next.onclick = () => load(page + 1);
      controls.append(previous, next);
      async function load(number) {
        previous.disabled = next.disabled = true;
        window.SMRProgress?.start();
        status.textContent = 'Loading page ' + number + '…';
        try {
          const response = await fetch(apiUrl() + '/review-page', {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + state.token, 'Content-Type': 'application/json' },
            body: JSON.stringify({ grant: result.preview.grant, page: number }),
            signal: abort.signal,
          });
          if (!response.ok) {
            const error = await response.json();
            throw Error(error.error || 'Preview unavailable.');
          }
          const blob = await response.blob();
          if (!dialog.open) return;
          if (objectUrl) URL.revokeObjectURL(objectUrl);
          objectUrl = URL.createObjectURL(blob);
          image.src = objectUrl;
          page = number;
          status.textContent = 'Page ' + page + ' of ' + result.preview.pages;
        } catch (error) {
          if (error.name !== 'AbortError') status.textContent = error.message;
        } finally {
          previous.disabled = page <= 1;
          next.disabled = page >= result.preview.pages;
          window.SMRProgress?.end();
        }
      }
      await load(1);
    } catch (error) {
      status.textContent = error.message;
    }
  }
  contributionForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = contributionForm.querySelector('button[type=submit]');
    if (button.disabled) return;
    if (useFileUpload && !contributionFile) {
      contributionMessage.textContent = 'Choose a file first.';
      dropzone.focus();
      return;
    }
    button.disabled = true;
    button.classList.add('is-loading');
    contributionMessage.textContent = '';
    try {
      const result = await callServer(
        'submitCatalogueContribution',
        state.token,
        state.contributionTargetId,
        document.querySelector('#contribution-title-input').value,
        document.querySelector('#contribution-url').value,
        document.querySelector('#contribution-note').value,
        state.contributionTaskId || '',
        useFileUpload ? await uploadContribution() : '',
      );
      contributionDialog.close();
      contributionForm.reset();
      clearContributionFile();
      loadReviews();
      showToast(
        result.duplicate
          ? 'That contribution is already waiting for review.'
          : 'Submitted for community review.',
      );
    } catch (error) {
      contributionMessage.textContent = error.message;
    } finally {
      button.disabled = false;
      button.classList.remove('is-loading');
    }
  });

  document.querySelector('#login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    form.setAttribute('aria-busy', 'true');
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    button.classList.add('is-loading');
    busy(formMessage, 'Signing you in…');
    try {
      const result = await callServer(
        'passwordLogin',
        document.querySelector('#login-email').value,
        document.querySelector('#login-password').value,
      );
      state.token = result.session_token;
      rememberMember(result.member);
      localStorage.setItem('smr_testing:' + 'smr_session_token_v1', state.token);
      dialog.close();
      updateAccount();
      warmViews();
      showToast('Signed in.');
      refreshMemberCatalogueState().catch((error) => showToast(error.message));
    } catch (error) {
      setMessage(error.message);
    } finally {
      form.setAttribute('aria-busy', 'false');
      button.disabled = false;
      button.classList.remove('is-loading');
      button.textContent = 'Sign in';
    }
  });
  document.querySelector('#use-login-code').addEventListener('click', async () => {
    const button = document.querySelector('#use-login-code');
    button.disabled = true;
    button.classList.add('is-loading');
    setMessage('');
    try {
      const result = await callServer(
        'requestLoginCode',
        document.querySelector('#login-email').value,
      );
      state.loginChallengeId = result.challenge_id || '';
      showForm('login-code-form');
      setMessage('Your code is on the way.');
    } catch (error) {
      setMessage(error.message);
    } finally {
      button.disabled = false;
      button.classList.remove('is-loading');
    }
  });
  document.querySelector('#login-code-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    setMessage('');
    try {
      const result = await callServer(
        'completeLogin',
        state.loginChallengeId,
        document.querySelector('#login-code').value,
      );
      state.token = result.session_token;
      rememberMember(result.member);
      localStorage.setItem('smr_testing:' + 'smr_session_token_v1', state.token);
      updateAccount();
      showForm('password-setup-form');
      setMessage('Create a password to finish signing in.');
    } catch (error) {
      setMessage(error.message);
    }
  });
  document.querySelector('#school-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    setMessage('');
    try {
      const result = await callServer(
        'requestSchoolSignupCode',
        document.querySelector('#school-email').value,
      );
      state.schoolChallengeId = result.challenge_id;
      showForm('school-code-form');
      setMessage('A school verification code was sent.');
    } catch (error) {
      setMessage(error.message);
    }
  });
  document.querySelector('#school-code-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    setMessage('');
    try {
      const result = await callServer(
        'verifySchoolSignupCode',
        state.schoolChallengeId,
        document.querySelector('#school-code').value,
      );
      state.token = result.session_token;
      rememberMember(result.member);
      localStorage.setItem('smr_testing:' + 'smr_session_token_v1', state.token);
      updateAccount();
      showForm('password-setup-form');
      setMessage('Create a password for future sign-ins.');
    } catch (error) {
      setMessage(error.message);
    }
  });
  document.querySelector('#password-setup-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const password = document.querySelector('#password-setup').value;
    if (password !== document.querySelector('#password-confirm').value)
      return setMessage('Those passwords do not match.');
    setMessage('');
    try {
      const result = await callServer('setPassword', state.token, password);
      rememberMember(result.member || state.member);
      updateAccount();
      dialog.close();
      document.querySelector('#password-setup-form').reset();
      showToast('Password saved. You can now sign in without a code.');
      refreshMemberCatalogueState().catch((error) => showToast(error.message));
    } catch (error) {
      setMessage(error.message);
    }
  });

  const taskDialog = document.querySelector('#task-dialog');
  let taskTargetId = '';
  let taskFilter = 'open',
    taskQuery = '';
  const taskTools = document.createElement('div');
  taskTools.className = 'task-tools';
  taskTools.innerHTML =
    '<div class="task-tabs" role="group" aria-label="Task status"><button type="button" data-task-filter="open" aria-pressed="true">Open</button><button type="button" data-task-filter="completed" aria-pressed="false">Completed</button></div><label class="task-search"><span class="material-symbols-outlined" aria-hidden="true">search</span><input type="search" placeholder="Search tasks" aria-label="Search tasks"></label><p class="task-count" role="status"></p>';
  document.querySelector('#community-list').before(taskTools);
  const tagFilters = document.createElement('div');
  tagFilters.className = 'task-tag-filters';
  tagFilters.innerHTML =
    '<label>Filter by tag<select id="task-tag"><option value="">All tags</option></select></label><details><summary>Advanced filters</summary><label>Minimum reward<input id="task-min-reward" type="number" min="0" value="0"></label><label>Maximum reward<input id="task-max-reward" type="number" min="0" placeholder="Any amount"></label><label><input id="task-my-year" type="checkbox" checked>My academic year and general tasks</label></details><button type="button" id="save-task-filters">Save my filters</button>';
  taskTools.after(tagFilters);
  const tagSelect = tagFilters.querySelector('select');
  let savedTaskFilters = {};
  try {
    savedTaskFilters = JSON.parse(localStorage.getItem('smr_testing:' + 'smr-task-filters') || '{}');
  } catch (_) {}
  const minimumReward = tagFilters.querySelector('#task-min-reward');
  const maximumReward = tagFilters.querySelector('#task-max-reward');
  const myYearOnly = tagFilters.querySelector('#task-my-year');
  minimumReward.value = savedTaskFilters.minimum || 0;
  maximumReward.value = savedTaskFilters.maximum || '';
  myYearOnly.checked = savedTaskFilters.myYear !== false;
  const selectedTaskTags = new Set(
    savedTaskFilters.tags || (savedTaskFilters.tag ? [savedTaskFilters.tag] : []),
  );
  const selectedTagsBar = document.createElement('div');
  selectedTagsBar.className = 'task-tags';
  selectedTagsBar.setAttribute('aria-label', 'Selected task filters');
  tagFilters.after(selectedTagsBar);
  function renderSelectedTags() {
    selectedTagsBar.replaceChildren();
    selectedTagsBar.hidden = !selectedTaskTags.size;
    for (const tag of selectedTaskTags) {
      const chip = actionButton('#' + tag + ' ×', () => {
        selectedTaskTags.delete(tag);
        renderSelectedTags();
        filterTasks();
      });
      chip.setAttribute('aria-label', 'Remove filter ' + tag);
      selectedTagsBar.append(chip);
    }
  }
  renderSelectedTags();
  tagSelect.onchange = () => {
    if (tagSelect.value) selectedTaskTags.add(tagSelect.value);
    else selectedTaskTags.clear();
    tagSelect.value = '';
    renderSelectedTags();
    filterTasks();
  };
  tagFilters
    .querySelectorAll('input')
    .forEach((input) => input.addEventListener('input', filterTasks));
  tagFilters.querySelector('button').onclick = () => {
    localStorage.setItem('smr_testing:' + 
      'smr-task-filters',
      JSON.stringify({
        tags: [...selectedTaskTags],
        minimum: minimumReward.value,
        maximum: maximumReward.value,
        myYear: myYearOnly.checked,
      }),
    );
    showToast('Task filters saved on this device.');
  };
  const advancedSearch = document.createElement('dialog');
  advancedSearch.className = 'account-dialog task-advanced-search';
  advancedSearch.setAttribute('aria-label', 'Advanced task search');
  const advancedHeader = document.createElement('div');
  advancedHeader.className = 'dialog-header';
  const advancedTitle = document.createElement('h2');
  advancedTitle.textContent = 'Advanced search';
  const closeAdvanced = actionButton('', () => advancedSearch.close());
  closeAdvanced.className = 'icon-button';
  closeAdvanced.setAttribute('aria-label', 'Close advanced search');
  closeAdvanced.innerHTML =
    '<span class="material-symbols-outlined" aria-hidden="true">close</span>';
  advancedHeader.append(advancedTitle, closeAdvanced);
  const advancedSource = tagFilters.querySelector('details');
  const advancedFields = document.createElement('div');
  advancedFields.className = 'task-advanced-fields';
  advancedFields.append(
    ...[...advancedSource.children].filter((child) => child.tagName !== 'SUMMARY'),
  );
  advancedSource.remove();
  const applyAdvanced = actionButton('Show tasks', () => {
    filterTasks();
    advancedSearch.close();
  });
  const advancedActions = document.createElement('div');
  advancedActions.className = 'task-actions';
  advancedActions.append(tagFilters.querySelector('#save-task-filters'), applyAdvanced);
  advancedSearch.append(advancedHeader, advancedFields, advancedActions);
  document.body.append(advancedSearch);
  const advancedToggle = actionButton('', () => window.SMRMaterial.open(advancedSearch));
  advancedToggle.className = 'icon-button task-search-options';
  advancedToggle.setAttribute('aria-label', 'Advanced task search');
  advancedToggle.innerHTML =
    '<span class="material-symbols-outlined" aria-hidden="true">tune</span>';
  taskTools.querySelector('.task-search').append(advancedToggle);
  function matchesAcademicYear(tags) {
    const year = Number(state.member?.academic_year);
    if (!myYearOnly.checked || !year || selectedTaskTags.size) return true;
    const academic = tags.filter((tag) => /^(?:year-[1-6]|[1-6]\.[12])$/.test(tag));
    return (
      !academic.length ||
      tags.includes('general') ||
      academic.some((tag) => tag === 'year-' + year || tag.startsWith(year + '.'))
    );
  }
  let customTaskTags = [];
  function manageTaskTags() {
    const modal = document.createElement('dialog');
    modal.className = 'account-dialog';
    modal.setAttribute('aria-label', 'Manage task tags');
    const form = document.createElement('form');
    const heading = document.createElement('h2');
    heading.textContent = 'Manage task tags';
    const label = document.createElement('label');
    label.textContent = 'Available tags (comma separated)';
    const input = document.createElement('textarea');
    input.value = customTaskTags.join(', ');
    input.placeholder = 'year-2, 2.1, csc201, proofreading';
    label.append(input);
    const hint = document.createElement('p');
    hint.textContent =
      'These become available in filters. Changing this list does not change tags on existing tasks.';
    const message = document.createElement('p');
    message.setAttribute('role', 'status');
    const actions = document.createElement('div');
    actions.className = 'task-actions';
    const cancel = actionButton('Cancel', () => modal.close());
    const save = document.createElement('button');
    save.type = 'submit';
    save.textContent = 'Save tags';
    actions.append(cancel, save);
    form.append(heading, label, hint, actions, message);
    form.onsubmit = async (event) => {
      event.preventDefault();
      save.disabled = true;
      try {
        await callServer('adminEditTask', {
          operation: 'tag_catalog',
          tags: input.value
            .split(',')
            .map((tag) => tag.trim())
            .filter(Boolean),
        });
        await loadCommunityTasks();
        modal.close();
      } catch (error) {
        message.textContent = error.message;
      } finally {
        save.disabled = false;
      }
    };
    modal.append(form);
    document.body.append(modal);
    modal.onclose = () => modal.remove();
    window.SMRMaterial.open(modal);
  }
  function taskTags(task) {
    return Array.isArray(task.tags) ? task.tags : [];
  }
  function filterTasks() {
    let count = 0;
    document.querySelectorAll('#community-list > .community-task').forEach((card) => {
      card.hidden =
        (card.dataset.status === 'completed') !== (taskFilter === 'completed') ||
        !card.dataset.search.includes(taskQuery) ||
        !matchesAcademicYear(JSON.parse(card.dataset.tags || '[]')) ||
        (selectedTaskTags.size > 0 &&
          !JSON.parse(card.dataset.tags || '[]').some((tag) => selectedTaskTags.has(tag))) ||
        Number(card.dataset.reward || 0) < Number(minimumReward.value || 0) ||
        (maximumReward.value !== '' &&
          Number(card.dataset.reward || 0) > Number(maximumReward.value));
      if (!card.hidden) count++;
    });
    taskTools.querySelector('.task-count').textContent = count + (count === 1 ? ' task' : ' tasks');
    taskTools
      .querySelectorAll('[data-task-filter]')
      .forEach((button) =>
        button.setAttribute('aria-pressed', String(button.dataset.taskFilter === taskFilter)),
      );
  }
  taskTools.querySelectorAll('[data-task-filter]').forEach(
    (button) =>
      (button.onclick = () => {
        taskFilter = button.dataset.taskFilter;
        filterTasks();
        if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
          document.querySelector('#community-list').animate(
            [
              { opacity: 0, transform: 'translateY(5px)' },
              { opacity: 1, transform: 'translateY(0)' },
            ],
            { duration: 180, easing: 'ease-out' },
          );
      }),
  );
  taskTools.querySelector('input').addEventListener('input', (event) => {
    taskQuery = event.target.value.trim().toLowerCase();
    filterTasks();
  });
  setInterval(() => {
    document.querySelectorAll('.task-age[data-created]').forEach((age) => {
      const days = Math.max(0, Math.floor((Date.now() - new Date(age.dataset.created)) / 86400000));
      age.textContent = days
        ? 'Created ' + days + ' day' + (days === 1 ? '' : 's') + ' ago'
        : 'Created today';
    });
  }, 60000);
  function taskNote(text) {
    const paragraph = document.createElement('p');
    paragraph.className = 'task-description';
    String(text || '')
      .split(/(https:\/\/[^\s"'<>]+)/g)
      .forEach((part) => {
        if (part.startsWith('https://')) {
          const link = document.createElement('a');
          link.href = part;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.textContent = part;
          paragraph.append(link);
        } else paragraph.append(document.createTextNode(part));
      });
    return paragraph;
  }
  let taskGeneration = 0;
  async function loadCommunityTasks() {
    const generation = ++taskGeneration;
    const expanded = new Set(
      [...document.querySelectorAll('#community-list details[open]')].map(
        (el) => el.dataset.taskId,
      ),
    );
    const status = document.querySelector('#community-status');
    const list = document.querySelector('#community-list');
    busy(status);
    list.replaceChildren();
    try {
      if (state.token && !state.member) {
        const account = await callServer('getMemberCatalogueState', state.token);
        rememberMember(account.member || null);
      }
      const result = await callServer('communityTasks');
      if (generation !== taskGeneration) return;
      list.replaceChildren();
      if (state.member?.is_admin && !document.querySelector('#admin-create-task')) {
        const create = actionButton('Create task', () =>
          editTask({ title: '', note: '', status: 'open', tags: [], priority: 5 }),
        );
        create.id = 'admin-create-task';
        taskTools.prepend(create);
        const manageTags = actionButton('Manage tags', manageTaskTags);
        tagFilters.append(manageTags);
      }
      status.textContent = result.tasks.length
        ? ''
        : 'No tasks yet. Propose something useful for the class.';
      const proposalTypes = document.querySelector('#task-type');
      for (const type of new Set(result.tasks.map((task) => task.task_type).filter(Boolean))) {
        if (![...proposalTypes.options].some((option) => option.value === type))
          proposalTypes.add(new Option(type.replace(/[_-]/g, ' '), type));
      }
      customTaskTags = result.tags || [];
      const availableTags = [
        ...new Set([...customTaskTags, ...result.tasks.flatMap(taskTags)]),
      ].sort();

      tagSelect.replaceChildren(
        new Option('All tags', ''),
        ...availableTags.map((tag) => new Option('#' + tag, tag)),
      );
      tagSelect.value = '';
      for (const task of result.tasks.sort((a, b) => (b.priority || 0) - (a.priority || 0))) {
        const card = document.createElement('details');
        card.className = 'community-task task-row';
        card.dataset.taskId = task.id;
        card.open = expanded.has(String(task.id));
        card.dataset.status = task.status;
        card.dataset.tags = JSON.stringify(taskTags(task));
        card.dataset.reward = task.reward_coins || 0;
        card.dataset.search = [task.title, task.note, task.target_path].join(' ').toLowerCase();
        const summary = document.createElement('summary');
        const marker = document.createElement('span');
        marker.className = 'material-symbols-outlined task-marker';
        marker.setAttribute('aria-hidden', 'true');
        marker.textContent =
          task.status === 'completed' ? 'check_circle' : 'radio_button_unchecked';
        const title = document.createElement('h3');
        title.textContent = task.title;
        const path = document.createElement('p');
        path.className = 'dialog-copy';
        path.textContent = task.target_path;
        const note = taskNote(task.note);
        const vote = document.createElement('button');
        vote.type = 'button';
        vote.className = 'tonal-button';
        vote.textContent = (task.supported ? 'Supported' : 'Support') + ' · ' + task.votes;
        vote.setAttribute('aria-pressed', String(task.supported));
        vote.addEventListener('click', async () => {
          vote.disabled = true;
          try {
            await callServer('voteCommunityTask', task.id, !task.supported);
            await loadCommunityTasks();
          } catch (error) {
            status.textContent = error.message;
            vote.disabled = false;
          }
        });
        const badge = document.createElement('span');
        badge.className = 'task-row-status';
        badge.textContent =
          task.status === 'completed'
            ? 'Completed'
            : task.status === 'proposed'
              ? task.source_label
                ? coins(task.historical_reward_coins) + ' coins · Awaiting activation'
                : 'Proposal'
              : coins(task.reward_coins) + ' coins funded';
        if (task.claim)
          badge.textContent =
            (task.claim.mine ? 'Claimed by you' : 'Claimed by another contributor') +
            (task.claim.submitted ? ' · In review' : '') +
            ' · ' +
            badge.textContent;
        summary.append(marker, title, badge);
        if (task.created_at) {
          const age = document.createElement('small');
          age.className = 'task-age';
          age.dataset.created = task.created_at;
          const days = Math.max(0, Math.floor((Date.now() - new Date(task.created_at)) / 86400000));
          age.textContent = days
            ? 'Created ' + days + ' day' + (days === 1 ? '' : 's') + ' ago'
            : 'Created today';
          summary.append(age);
        }
        card.append(summary);
        const contents = document.createElement('div');
        contents.className = 'task-row-details';
        const tags = document.createElement('div');
        tags.className = 'task-tags';
        for (const tag of taskTags(task)) {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.textContent = '#' + tag;
          chip.onclick = () => {
            selectedTaskTags.add(tag);
            renderSelectedTags();
            filterTasks();
          };
          tags.append(chip);
        }
        contents.append(tags, path, note);
        card.append(contents);
        if (state.member?.is_admin) {
          contents.append(actionButton('Edit task', () => editTask(task)));
          if (task.status !== 'completed')
            contents.append(
              actionButton('Mark complete', () => changeTaskStatus(task, 'completed')),
            );
          contents.append(actionButton('Delete task', () => changeTaskStatus(task, 'deleted')));
        }
        if (task.status === 'proposed' && task.source_label) {
          if (state.member?.is_admin) {
            const activate = actionButton('Activate with treasury funds', async () => {
              activate.disabled = true;
              busy(status);
              try {
                await callServer('activateImportedTask', task.id);
                await refreshMemberCatalogueState();
                await loadCommunityTasks();
              } catch (error) {
                status.textContent = error.message;
                activate.disabled = false;
              }
            });
            contents.append(activate);
          }
        } else if (task.status === 'proposed') contents.append(vote);
        else {
          const reward = document.createElement('p');
          reward.textContent =
            (task.status === 'completed' ? 'Website reward · ' : 'Funded reward · ') +
            coins(task.reward_coins) +
            ' coins';
          if (!task.source_label || task.status !== 'completed' || task.reward_coins > 0)
            contents.append(reward);
          if (task.status === 'open') {
            const claimStatus = document.createElement('p');
            claimStatus.className = 'dialog-copy';
            claimStatus.textContent = task.claim
              ? (task.claim.mine ? 'Claimed by you' : 'Claimed by another contributor') +
                (task.claim.submitted
                  ? ' · In review'
                  : ' · until ' + new Date(task.claim.expires).toLocaleDateString('en-GB'))
              : 'Available to claim';
            contents.append(claimStatus);
            const claimAction = async (operation) => {
              try {
                await callServer('taskClaim', { task_id: task.id, operation });
                showToast(
                  operation === 'claim'
                    ? 'Task claimed for seven days. You can hold up to two claims.'
                    : 'Claim released.',
                );
                await loadCommunityTasks();
              } catch (error) {
                showToast(error.message);
              }
            };
            if (!task.claim)
              contents.append(actionButton('Claim task', () => claimAction('claim')));
            else if ((task.claim.mine && !task.claim.submitted) || state.member?.is_admin)
              contents.append(actionButton('Release claim', () => claimAction('release')));

            contents.append(actionButton('Add to reward', () => openFunding(task)));
            if (task.my_funding_coins > 0) {
              const requestId = crypto.randomUUID();
              contents.append(
                actionButton('Withdraw my ' + coins(task.my_funding_coins) + ' coins', async () => {
                  await callServer('fundCommunityTask', task.id, 0, requestId, true);
                  await refreshMemberCatalogueState();
                  await loadCommunityTasks();
                }),
              );
            }
            if (task.claim?.mine)
              contents.append(
                actionButton('Submit work', () => {
                  state.contributionTaskId = task.id;
                  if (task.target_drive_item_id) openContribution(task.target_drive_item_id);
                  else chooseFolder((id) => openContribution(id));
                }),
              );
          }
        }
        const actions = document.createElement('div');
        actions.className = 'task-actions';
        for (const button of [...contents.children].filter((el) => el.tagName === 'BUTTON'))
          actions.append(button);
        if (actions.childNodes.length) contents.append(actions);
        if (!tags.childNodes.length) tags.hidden = true;
        list.append(card);
      }
      filterTasks();
    } catch (error) {
      status.textContent = error.message;
    }
  }
  document.querySelector('#propose-task').addEventListener('click', () => {
    if (!state.member) return openAccount();
    taskTargetId = '';
    document.querySelector('#task-form').reset();
    document.querySelector('#task-status').textContent = '';
    document.querySelector('#task-destination').textContent = 'Community-wide task';
    window.SMRMaterial.open(taskDialog);
  });
  document.querySelector('#close-task').addEventListener('click', () => taskDialog.close());
  document.querySelector('#tree-menu-task').addEventListener('click', () => {
    const node = snapshotNodeById(state.contextNodeId);
    hideTreeMenu();
    if (!state.member) return openAccount();
    if (!node || node.kind !== 'folder') return;
    taskTargetId = node.id;
    document.querySelector('#task-form').reset();
    document.querySelector('#task-status').textContent = '';
    document.querySelector('#task-destination').textContent = cataloguePathFor(node);
    window.SMRMaterial.open(taskDialog);
  });
  document.querySelector('#task-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.target.querySelector('button[type=submit]');
    const status = document.querySelector('#task-status');
    if (button.disabled) return;
    button.disabled = true;
    if (
      !(await confirmSubmission(
        'Propose this task?',
        document.querySelector('#task-name').value +
          ' — ' +
          document.querySelector('#task-note').value,
      ))
    ) {
      button.disabled = false;
      return;
    }
    busy(status);
    try {
      await callServer(
        'proposeCommunityTask',
        taskTargetId,
        document.querySelector('#task-name').value,
        document.querySelector('#task-note').value,
        document.querySelector('#task-type').value,
        [
          document.querySelector('#task-semester').value,
          ...document
            .querySelector('#task-proposal-tags')
            .value.split(',')
            .map((tag) => tag.trim())
            .filter(Boolean),
        ],
      );
      taskDialog.close();
      showView('contribute');
      await loadCommunityTasks();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });

  function actionButton(label, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tonal-button';
    button.textContent = label;
    button.addEventListener('click', async () => {
      if (button.disabled) return;
      button.disabled = true;
      button.classList.add('is-loading');
      try {
        await action();
      } catch (error) {
        showToast(error.message);
      } finally {
        button.disabled = false;
        button.classList.remove('is-loading');
      }
    });
    return button;
  }
  const renderedViews = new Map();
  let navigationVersion = 0;
  async function showView(view) {
    if (view === 'tasks') view = 'contribute';
    if (!['top', 'contribute', 'chat', 'activity', 'dashboard'].includes(view)) view = 'top';
    const version = ++navigationVersion,
      token = state.token;
    for (const id of ['top', 'contribute', 'lending', 'chat', 'activity', 'dashboard'])
      document.getElementById(id).hidden = id !== view;
    document.getElementById('tasks').hidden = view !== 'contribute';
    document.querySelectorAll('[data-view]').forEach((button) => {
      if (button.dataset.view === view) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    search.closest('label').style.visibility = view === 'dashboard' ? 'hidden' : '';
    if (view === 'dashboard') document.getElementById('dashboard-title').focus();
    document.dispatchEvent(new CustomEvent('smr-view', { detail: { view } }));
    if (location.hash !== '#' + view) history.replaceState(null, '', '#' + view);
    if (renderedViews.get(view) !== token) {
      window.SMRProgress?.start();
      try {
        if (view === 'contribute') await Promise.all([loadReviews(), loadCommunityTasks()]);
        if (view === 'activity') {
          historyCursor = 0;
          await Promise.all([loadHistory(), loadCommunityProfile()]);
        }
        if (view === 'chat') await chatUi.load();
        if (version === navigationVersion && token === state.token) renderedViews.set(view, token);
      } finally {
        window.SMRProgress?.end();
      }
    }
  }
  async function changeTaskStatus(task, status) {
    if (
      !(await confirmSubmission(
        status === 'deleted' ? 'Delete this task?' : 'Mark this task complete?',
        task.title + ' — unused reward funds will be returned.',
      ))
    )
      return;
    try {
      await callServer('adminEditTask', {
        task_id: task.id,
        title: task.title,
        note: task.note || '',
        reward_coins: task.historical_reward_coins || task.reward_coins || 0,
        status,
        request_id: crypto.randomUUID(),
      });
      invalidateViews();
      await loadCommunityTasks();
    } catch (error) {
      showToast(error.message);
    }
  }
  function editTask(task) {
    const modal = document.createElement('dialog');
    modal.className = 'account-dialog task-admin-dialog';
    const heading = document.createElement('h2');
    heading.textContent = task.id ? 'Edit task' : 'Create treasury-funded task';
    modal.setAttribute('aria-label', heading.textContent);
    const header = document.createElement('div');
    header.className = 'dialog-header';
    const close = actionButton('', () => modal.close());
    close.className = 'icon-button';
    close.setAttribute('aria-label', 'Close');
    close.innerHTML = '<span class="material-symbols-outlined" aria-hidden="true">close</span>';
    header.append(heading, close);
    modal.append(header);
    const form = document.createElement('form');
    const title = document.createElement('input'),
      note = document.createElement('textarea'),
      reward = document.createElement('input'),
      status = document.createElement('select');
    title.value = task.title;
    title.required = true;
    note.value = task.note || '';
    reward.type = 'number';
    reward.min = '0';
    reward.step = '0.001';
    reward.value = task.historical_reward_coins || task.reward_coins || 0;
    for (const value of ['proposed', 'open', 'completed', 'deleted']) {
      const option = new Option(value, value);
      status.append(option);
    }
    status.value = task.status;
    const taskType = document.createElement('select');
    const types = new Map(
      [...document.querySelectorAll('#task-type option')].map((o) => [o.value, o.textContent]),
    );
    if (!types.has('other')) types.set('other', 'Other');
    if (task.task_type && !types.has(task.task_type))
      types.set(task.task_type, task.task_type.replaceAll('_', ' '));
    for (const [value, label] of types) taskType.add(new Option(label.replace(/ —.*$/, ''), value));
    taskType.add(new Option('Custom workflow…', '__custom'));
    taskType.value = task.task_type || 'other';
    const customType = document.createElement('input');
    customType.placeholder = 'e.g. create-study-guide';
    customType.pattern = '[a-z][a-z0-9_-]{0,39}';
    const customTypeField = document.createElement('label');
    customTypeField.textContent = 'Custom workflow name';
    customTypeField.append(customType);
    customTypeField.hidden = true;
    taskType.addEventListener('change', () => {
      customTypeField.hidden = taskType.value !== '__custom';
      customType.required = !customTypeField.hidden;
    });
    const tags = document.createElement('input');
    tags.value = (task.tags || []).join(', ');
    tags.placeholder = 'e.g. year-2, 2.1, csc201';
    const priority = document.createElement('input');
    priority.type = 'number';
    priority.min = '0';
    priority.max = '10';
    priority.step = '1';
    priority.value = task.priority || 0;
    for (const [label, input] of [
      ['Title', title],
      ['Description', note],
      ['Treasury reward', reward],
      ['Status', status],
      ['Task type', taskType],
      ['Priority (0–10)', priority],
      ['Tags (comma separated)', tags],
    ]) {
      const field = document.createElement('label');
      field.textContent = label;
      field.append(input);
      form.append(field);
    }
    form.append(customTypeField);
    const typeHelp = document.createElement('p');
    typeHelp.className = 'dialog-copy';
    typeHelp.textContent =
      'Task type describes the work. Tags group tasks by unit, semester, year or topic.';
    form.append(typeHelp);
    const hint = document.createElement('p');
    hint.textContent =
      'Marking complete here releases unused reward funds. Reviewed submissions receive their reward through review.';
    form.append(hint);
    const save = document.createElement('button');
    save.type = 'submit';
    save.textContent = 'Save';
    save.className = 'tonal-button';
    const cancel = actionButton('Cancel', () => modal.close());
    cancel.type = 'button';
    const actions = document.createElement('div');
    actions.className = 'task-actions';
    actions.append(cancel, save);
    form.append(actions);
    const message = document.createElement('p');
    form.append(message);
    const request_id = crypto.randomUUID();
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (save.disabled) return;
      save.disabled = true;
      if (
        ['deleted', 'completed'].includes(status.value) &&
        !(await confirmSubmission(
          status.value === 'deleted' ? 'Delete this task?' : 'Mark this task complete?',
          title.value + ' — unused reward funds will be returned.',
        ))
      ) {
        save.disabled = false;
        return;
      }
      busy(message);
      try {
        await callServer('adminEditTask', {
          task_id: task.id,
          title: title.value,
          note: note.value,
          reward_coins: reward.value,
          status: status.value,
          task_type: taskType.value === '__custom' ? customType.value.trim() : taskType.value,
          tags: tags.value
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean),
          priority: Number(priority.value),
          request_id,
        });
        invalidateViews();
        await loadCommunityTasks();
        modal.close();
      } catch (error) {
        message.textContent = error.message;
      } finally {
        save.disabled = false;
      }
    };
    modal.append(form);
    document.body.append(modal);
    modal.onclose = () => modal.remove();
    window.SMRMaterial.open(modal);
  }
  document
    .querySelectorAll('[data-view]')
    .forEach((button) => button.addEventListener('click', () => showView(button.dataset.view)));
  document.querySelector('.brand').addEventListener('click', () => showView('top'));
  window.addEventListener('hashchange', () => showView(location.hash.slice(1)));
  const picker = document.querySelector('#folder-picker');
  let pickerId = '',
    pickCallback;
  function chooseFolder(callback) {
    if (!state.member) return openAccount();
    pickCallback = callback;
    pickerId = '';
    renderPicker();
    window.SMRMaterial.open(picker);
  }
  function renderPicker() {
    let filter = document.querySelector('#picker-search');
    if (!filter) {
      filter = document.createElement('input');
      filter.id = 'picker-search';
      filter.type = 'search';
      filter.placeholder = 'Find a unit or folder';
      filter.setAttribute('aria-label', 'Find a destination folder');
      document.querySelector('#picker-path').before(filter);
      filter.addEventListener('input', () => {
        clearTimeout(filter.searchTimer);
        filter.searchTimer = setTimeout(renderPicker, 200);
      });
    }
    const folders = (state.snapshot?.nodes || []).filter((node) => node.kind === 'folder');
    const folderIds = new Set(folders.map((node) => String(node.id)));
    const current = snapshotNodeById(pickerId);
    document.querySelector('#picker-path').textContent = current
      ? cataloguePathFor(current)
      : 'Browse folders';
    document.querySelector('#picker-use').disabled = !current;
    document.querySelector('#picker-back').disabled = !current;
    const list = document.querySelector('#picker-folders');
    list.replaceChildren();
    const query = filter.value.trim().toLowerCase();
    const children = query
      ? folders
          .filter((node) =>
            query.split(/\s+/).every((term) => cataloguePathFor(node).toLowerCase().includes(term)),
          )
          .slice(0, 60)
      : folders.filter((node) =>
          pickerId
            ? String(node.parent_id) === String(pickerId)
            : !folderIds.has(String(node.parent_id)),
        );
    children.forEach((node) =>
      list.append(
        actionButton((query ? cataloguePathFor(node) : node.name) + ' ›', () => {
          pickerId = node.id;
          filter.value = '';
          renderPicker();
        }),
      ),
    );
    if (query && !children.length) list.textContent = 'No matching folders.';
  }
  document.querySelector('#picker-back').onclick = () => {
    pickerId = snapshotNodeById(pickerId)?.parent_id || '';
    renderPicker();
  };
  document.querySelector('#picker-use').onclick = () => {
    picker.close();
    pickCallback(pickerId);
  };
  document.querySelector('#close-picker').onclick = () => picker.close();
  const fundDialog = document.querySelector('#fund-dialog');
  let fundingTask, fundingRequest;
  function openFunding(task) {
    fundingTask = task;
    fundingRequest = null;
    document.querySelector('#fund-form').reset();
    document.querySelector('#fund-amount').disabled = false;
    document.querySelector('#fund-task').textContent = task.title;
    document.querySelector('#fund-status').textContent = '';
    let presets = document.querySelector('#fund-presets');
    if (!presets) {
      presets = document.createElement('div');
      presets.id = 'fund-presets';
      presets.className = 'dialog-actions';
      for (const amount of [1, 2, 5, 'Custom']) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'tonal-button';
        button.textContent = amount === 'Custom' ? amount : '+' + amount;
        button.onclick = () => {
          const input = document.querySelector('#fund-amount');
          if (input.disabled) return;
          input.value = amount === 'Custom' ? '' : String(amount);
          input.focus();
        };
        presets.append(button);
      }
      document.querySelector('#fund-form').prepend(presets);
    }
    window.SMRMaterial.open(fundDialog);
  }
  document.querySelector('#close-fund').onclick = () => fundDialog.close();
  document.querySelector('#fund-form').onsubmit = async (event) => {
    event.preventDefault();
    const button = event.target.querySelector('button[type="submit"]');
    if (button.disabled) return;
    const input = document.querySelector('#fund-amount');
    // Keep the exact same request reference and amount after an uncertain response.
    fundingRequest ||= { id: crypto.randomUUID(), coins: input.value };
    input.disabled = true;
    button.disabled = true;
    const status = document.querySelector('#fund-status');
    busy(status);
    try {
      await callServer(
        'fundCommunityTask',
        fundingTask.id,
        fundingRequest.coins,
        fundingRequest.id,
        false,
      );
      fundDialog.close();
      await refreshMemberCatalogueState();
      await loadCommunityTasks();
    } catch (error) {
      status.textContent = error.message + ' You can retry this same contribution safely.';
    } finally {
      button.disabled = false;
    }
  };
  let reviewGeneration = 0;
  let savedReviewYear = null;
  let reviewAccount = '';
  const reviewFilter = document.querySelector('#review-filter');
  const reviewFilterLabel = document.querySelector('#review-filter-label');
  function filterReviewCards() {
    const cards = [...document.querySelectorAll('#review-list .review-card')];
    for (const card of cards)
      card.hidden =
        !reviewFilterLabel.hidden &&
        !!reviewFilter.value &&
        card.dataset.year !== reviewFilter.value;
    document.querySelector('#review-filter-empty').hidden =
      !cards.length || cards.some((card) => !card.hidden);
  }
  reviewFilter.onchange = filterReviewCards;
  async function loadReviews() {
    const generation = ++reviewGeneration;
    const status = document.querySelector('#review-status');
    const list = document.querySelector('#review-list');
    const mine = document.querySelector('#submission-list');
    if (reviewAccount !== state.token) {
      reviewAccount = state.token;
      savedReviewYear = null;
      reviewFilter.value = '';
    }
    reviewFilterLabel.hidden = true;
    document.querySelector('#review-filter-empty').hidden = true;
    list.replaceChildren();
    mine.replaceChildren();
    if (!state.token) {
      status.textContent = 'Sign in to submit material and review contributions.';
      return;
    }
    busy(status);
    try {
      const data = await callServer('communityReviewQueue');
      if (generation !== reviewGeneration) return;
      list.replaceChildren();
      mine.replaceChildren();
      document.querySelector('#year-form').hidden = false;
      savedReviewYear = String(data.academic_year || '');
      document.querySelector('#review-year').value = savedReviewYear;
      reviewFilterLabel.hidden = !data.is_admin;
      status.textContent = data.is_admin
        ? 'Administrator review · one approval publishes.'
        : data.academic_year
          ? 'Year ' + data.academic_year + ' · Two independent approvals are required.'
          : 'Set your year to see matching review tasks.';
      if (!data.items.length && data.next_review_at)
        status.textContent =
          'Your next community review becomes available ' +
          new Date(data.next_review_at).toLocaleDateString('en-GB') +
          '.';
      if (!data.items.length) list.textContent = 'No matching submissions to review right now.';
      data.items.forEach((item) => {
        const card = document.createElement('article');
        card.className = 'community-task';
        const title = document.createElement('h3');
        title.textContent = item.title;
        const publishedName = document.createElement('input');
        publishedName.value = item.title;
        publishedName.maxLength = 180;
        publishedName.setAttribute('aria-label', 'Published file name');
        publishedName.className = 'review-name';
        const detail = document.createElement('p');
        detail.textContent = item.path + (item.note ? ' — ' + item.note : '');
        if (item.task) detail.textContent += '\nTask: ' + item.task.title + ' — ' + item.task.note;
        if (item.my_decision)
          detail.textContent +=
            '\nYour review: ' +
            item.my_decision +
            '. Waiting for the community; retry your recorded decision if publication was interrupted.';
        const explanation = document.createElement('textarea');
        explanation.placeholder = 'Describe the changes the contributor should make…';
        explanation.addEventListener('input', () => explanation.setCustomValidity(''));
        const nameLabel = document.createElement('label');
        nameLabel.textContent = 'File name after approval';
        nameLabel.append(publishedName);
        const noteLabel = document.createElement('label');
        noteLabel.textContent = 'Changes needed (required when requesting changes)';
        noteLabel.append(explanation);
        explanation.maxLength = 1000;
        explanation.setAttribute('aria-label', 'Review note');
        let proposedTarget = item.target_id || '';
        const destination = document.createElement('div');
        destination.className = 'review-destination';
        const destinationText = document.createElement('p');
        destinationText.textContent = 'Destination: ' + item.path;
        destination.append(destinationText);
        if (!item.my_decision)
          destination.append(
            actionButton('Change destination', () =>
              chooseFolder((id) => {
                proposedTarget = id;
                destinationText.textContent =
                  'Destination: ' + cataloguePathFor(snapshotNodeById(id));
              }),
            ),
          );
        card.classList.add('review-card');
        card.dataset.year = String(
          item.academic_year ?? item.path?.match(/\bYear\s*([1-4])\b/i)?.[1] ?? '',
        );
        card.append(
          title,
          detail,
          nameLabel,
          destination,
          actionButton('Open material', () => openReviewPreview(item)),
          noteLabel,
        );
        for (const decision of item.my_decision ? [item.my_decision] : ['approve', 'reject'])
          card.append(
            actionButton(
              item.my_decision
                ? 'Check completion'
                : decision === 'approve'
                  ? 'Approve'
                  : 'Request changes',
              async () => {
                if (decision === 'reject' && explanation.value.trim().length < 5) {
                  explanation.setCustomValidity(
                    'Describe what needs changing (at least five characters).',
                  );
                  explanation.reportValidity();
                  explanation.focus();
                  return;
                }
                const result = await callServer(
                  'reviewContribution',
                  item.id,
                  decision,
                  explanation.value,
                  publishedName.value,
                  proposedTarget,
                );
                showToast(
                  result.status === 'pending'
                    ? 'Review recorded. Waiting for another independent reviewer.'
                    : 'Submission ' + result.status + '.',
                );
                await loadReviews();
              },
            ),
          );
        const actions = document.createElement('div');
        actions.className = 'task-actions';
        for (const button of [...card.children].filter((el) => el.tagName === 'BUTTON'))
          actions.append(button);
        if (actions.childNodes.length) card.append(actions);
        list.append(card);
      });
      filterReviewCards();
      data.mine.forEach((item) => {
        const row = document.createElement('article');
        row.className = 'submission-row';
        const title = document.createElement('h3');
        title.textContent = item.title;
        const badge = document.createElement('span');
        badge.className = 'status-chip';
        badge.textContent = item.status;
        row.append(title, badge);
        if (
          item.source_kind !== 'vps_upload' &&
          item.source_url &&
          /^https:\/\//i.test(item.source_url)
        ) {
          const link = document.createElement('a');
          link.href = item.source_url;
          link.target = '_blank';
          link.rel = 'noopener';
          link.textContent = 'View submitted material';
          row.append(link);
        }
        if (item.needs_preparation)
          row.append(
            actionButton('Prepare for review', async () => {
              await callServer(
                'submitCatalogueContribution',
                state.token,
                item.target_id,
                item.title,
                item.source_url,
                item.note,
                '',
              );
              await loadReviews();
            }),
          );
        const controls = document.createElement('div');
        controls.className = 'task-actions';
        if (item.can_edit)
          controls.append(actionButton('Edit submission', () => editSubmission(item)));
        if (item.can_withdraw)
          controls.append(
            actionButton('Withdraw submission', async () => {
              if (
                !(await confirmSubmission(
                  'Withdraw this submission?',
                  'It will leave the review queue. You can submit it again later. Any associated task claim will be released.',
                  'Withdraw submission',
                ))
              )
                return;
              await callServer('manageContribution', {
                contribution_id: item.id,
                operation: 'withdraw',
              });
              await Promise.all([loadReviews(), loadCommunityTasks()]);
              showToast('Submission withdrawn.');
            }),
          );
        row.append(controls);
        mine.append(row);
      });
      if (!data.mine.length) mine.textContent = 'Your submissions will appear here.';
    } catch (error) {
      if (generation === reviewGeneration) status.textContent = error.message;
    }
  }
  function editSubmission(item) {
    const dialog = document.createElement('dialog');
    dialog.className = 'account-dialog';
    const heading = document.createElement('h2');
    heading.textContent = 'Edit submission';
    const form = document.createElement('form');
    const fields = {};
    for (const [key, caption, value] of [
      ['title', 'Title', item.title],
      ['source_url', 'Material link', item.source_url],
      ['note', 'Note for reviewers', item.note],
    ]) {
      const label = document.createElement('label');
      label.textContent = caption;
      const input = document.createElement(key === 'note' ? 'textarea' : 'input');
      input.value = value || '';
      input.required = key !== 'note';
      if (key === 'source_url') input.type = 'url';
      input.maxLength = key === 'title' ? 180 : key === 'note' ? 1000 : 2000;
      if (key === 'source_url' && item.source_kind === 'vps_upload') {
        label.hidden = true;
        input.required = false;
      }
      label.append(input);
      form.append(label);
      fields[key] = input;
    }
    let targetId = item.target_id || '';
    const destination = document.createElement('p');
    const updateDestination = () => {
      const node = snapshotNodeById(targetId);
      destination.textContent = node ? cataloguePathFor(node) : 'No folder selected';
    };
    updateDestination();
    const changeDestination = actionButton('Change folder', () =>
      chooseFolder((id) => {
        targetId = id;
        updateDestination();
      }),
    );
    changeDestination.type = 'button';
    form.append(destination, changeDestination);
    const actions = document.createElement('div');
    actions.className = 'task-actions';
    const cancel = actionButton('Cancel', () => dialog.close());
    cancel.type = 'button';
    const save = document.createElement('button');
    save.type = 'submit';
    save.textContent = 'Save changes';
    actions.append(cancel, save);
    form.append(actions);
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (save.disabled) return;
      save.disabled = true;
      try {
        await callServer('manageContribution', {
          contribution_id: item.id,
          operation: 'edit',
          target_drive_item_id: targetId,
          ...Object.fromEntries(Object.entries(fields).map(([key, input]) => [key, input.value])),
        });
        dialog.close();
        await loadReviews();
        showToast('Submission updated.');
      } catch (error) {
        showToast(error.message);
      } finally {
        save.disabled = false;
      }
    };
    dialog.append(heading, form);
    document.body.append(dialog);
    dialog.onclose = () => dialog.remove();
    window.SMRMaterial.open(dialog);
  }
  document.querySelector('#year-form').onsubmit = async (event) => {
    event.preventDefault();
    const button = event.target.querySelector('button[type=submit]');
    const select = document.querySelector('#review-year');
    const year = select.value;
    const token = state.token;
    if (savedReviewYear === year && reviewAccount === token) {
      showToast('Year ' + year + ' is already saved.');
      return;
    }
    button.disabled = true;
    select.disabled = true;
    try {
      await callServer('setCommunityYear', year);
      if (token !== state.token) return;
      savedReviewYear = year;
      if (state.member) state.member.academic_year = Number(year);
      viewCache.delete(token + ':communityReviewQueue:[]');
      showToast('Year ' + year + ' saved.');
      if (reviewFilterLabel.hidden) void loadReviews();
    } catch (error) {
      showToast(error.message);
    } finally {
      button.disabled = false;
      select.disabled = false;
    }
  };

  const coinflipDialog = document.querySelector('#coinflip-dialog');
  async function loadCoinflips() {
    const status = document.querySelector('#coinflip-status'),
      list = document.querySelector('#coinflip-list'),
      recent = document.querySelector('#coinflip-recent');
    list.replaceChildren();
    recent.replaceChildren();
    if (!state.token) {
      status.textContent = 'Sign in to create or accept a coinflip.';
      return;
    }
    busy(status);
    try {
      const data = await callServer('getCoinflips');
      status.textContent = data.open.length ? '' : 'No open coinflips right now.';
      data.open.forEach((flip) => {
        const card = document.createElement('article');
        card.className = 'community-task coinflip-card';
        const title = document.createElement('h3');
        setCoinText(title, coins(flip.stake_coins) + ' ', ' · ' + flip.chosen_side);
        const detail = document.createElement('p');
        detail.textContent = 'Winner receives ' + coins(flip.stake_coins * 2) + ' coins.';
        card.append(
          title,
          detail,
          actionButton('Accept', async () => {
            const result = await callServer('acceptCoinflip', flip.id);
            state.member.balance_coins = result.balance_coins;
            updateAccount();
            showToast(
              (result.winner_id === state.member.member_id ? 'You won ' : 'Coinflip resolved: ') +
                result.side +
                '.',
            );
            await loadCoinflips();
          }),
        );
        const actions = document.createElement('div');
        actions.className = 'task-actions';
        for (const button of [...card.children].filter((el) => el.tagName === 'BUTTON'))
          actions.append(button);
        if (actions.childNodes.length) card.append(actions);
        list.append(card);
      });
      (data.mine_open || []).forEach((flip) => {
        const card = document.createElement('article');
        card.className = 'community-task coinflip-card';
        const title = document.createElement('h3');
        setCoinText(
          title,
          'Your wager · ' + coins(flip.stake_coins) + ' ',
          ' · ' + flip.chosen_side,
        );
        const detail = document.createElement('p');
        detail.textContent =
          'Open for another member. The 2-coin burn fee is not refunded if cancelled.';
        card.append(
          title,
          detail,
          actionButton('Cancel wager', async () => {
            const result = await callServer('cancelCoinflip', flip.id);
            state.member.balance_coins = result.balance_coins;
            updateAccount();
            showToast('Wager cancelled; stake refunded.');
            await loadCoinflips();
          }),
        );
        const actions = document.createElement('div');
        actions.className = 'task-actions';
        for (const button of [...card.children].filter((el) => el.tagName === 'BUTTON'))
          actions.append(button);
        if (actions.childNodes.length) card.append(actions);
        list.append(card);
      });
      data.recent.forEach((flip) => {
        const row = document.createElement('p');
        row.className = 'history-row';
        setCoinText(
          row,
          coins(flip.stake_coins) + ' ',
          ' · ' +
            flip.chosen_side +
            ' · ' +
            (flip.winner_id === state.member.member_id ? 'won' : 'lost'),
        );
        recent.append(row);
      });
      if (!data.recent.length) recent.textContent = 'Your resolved coinflips will appear here.';
    } catch (error) {
      status.textContent = error.message;
    }
  }
  document.querySelector('#create-coinflip').onclick = () => {
    if (!state.token) return openAccount();
    document.querySelector('#coinflip-form').reset();
    document.querySelector('#coinflip-form-status').textContent = '';
    window.SMRMaterial.open(coinflipDialog);
  };
  document.querySelector('#close-coinflip').onclick = () => coinflipDialog.close();
  document.querySelector('#coinflip-form').onsubmit = async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button');
    button.disabled = true;
    button.classList.add('is-loading');
    try {
      const result = await callServer(
        'createCoinflip',
        document.querySelector('#coinflip-stake').value,
        document.querySelector('#coinflip-side').value,
        crypto.randomUUID(),
      );
      state.member.balance_coins = result.balance_coins;
      updateAccount();
      coinflipDialog.close();
      showToast('Coinflip created.');
      await loadCoinflips();
    } catch (error) {
      document.querySelector('#coinflip-form-status').textContent = error.message;
    } finally {
      button.disabled = false;
      button.classList.remove('is-loading');
    }
  };

  const profileDialog = document.querySelector('#profile-dialog');
  function setPrivacySwitches(privacy) {
    ['balance', 'submissions', 'completed_tasks'].forEach((key) => {
      const control = document.querySelector('#privacy-' + key);
      if (control) control.checked = Boolean(privacy && privacy['show_' + key]);
    });
  }
  async function openProfile(address) {
    if (!state.token) return openAccount();
    const content = document.querySelector('#profile-content');
    busy(content);
    window.SMRMaterial.open(profileDialog);
    try {
      const profile = await callServer('memberProfileSummary', address);
      content.replaceChildren();
      const monogram = document.createElement('span');
      monogram.className = 'profile-monogram';
      monogram.textContent = profile.initials;
      const title = document.createElement('h3');
      title.textContent = profile.handle;
      content.append(monogram, title);
      [
        ['Coin balance', profile.balance_coins == null ? null : coins(profile.balance_coins)],
        ['Submissions', profile.submissions],
        ['Completed tasks', profile.completed_tasks],
      ].forEach(([label, value]) => {
        if (value !== null) {
          const stat = document.createElement('p');
          if (label === 'Coin balance') setCoinText(stat, label + ': ' + value + ' ');
          else stat.textContent = label + ': ' + value;
          content.append(stat);
        }
      });
      if (profile.privacy) {
        document.querySelector('#privacy-settings').hidden = false;
        setPrivacySwitches(profile.privacy);
      } else document.querySelector('#privacy-settings').hidden = true;
    } catch (error) {
      content.textContent = error.message;
      document.querySelector('#privacy-settings').hidden = true;
    }
  }
  document.querySelector('#close-profile').onclick = () => profileDialog.close();
  document.querySelector('#privacy-settings').onsubmit = async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button');
    button.disabled = true;
    button.classList.add('is-loading');
    try {
      await callServer('updateMemberPrivacy', {
        show_balance: document.querySelector('#privacy-balance').checked,
        show_submissions: document.querySelector('#privacy-submissions').checked,
        show_completed_tasks: document.querySelector('#privacy-completed_tasks').checked,
      });
      showToast('Profile privacy updated.');
    } catch (error) {
      showToast(error.message);
    } finally {
      button.disabled = false;
      button.classList.remove('is-loading');
    }
  };

  let historyCursor = 0,
    historyRender = 0;
  async function loadHistory() {
    const status = document.querySelector('#history-status');
    const more = document.querySelector('#history-more');
    const list = document.querySelector('#history-list');
    const render = ++historyRender,
      cursor = historyCursor;
    if (!state.token) {
      status.textContent = 'Sign in to see your balance and requests.';
      list.replaceChildren();
      more.hidden = true;
      document.querySelector('#activity-balance').textContent = '—';
      document.querySelector('#activity-email').textContent = '';
      return;
    }
    if (state.member)
      setCoinText(
        document.querySelector('#activity-balance'),
        coins(state.member.balance_coins) + ' ',
      );
    else document.querySelector('#activity-balance').textContent = '—';
    document.querySelector('#activity-email').textContent = state.member?.delivery_email || '';
    more.disabled = true;
    busy(status);
    try {
      const result = await callServer('memberRequestHistory', cursor);
      if (render !== historyRender) return;
      if (!cursor) list.replaceChildren();
      result.items.forEach((item) => {
        const card = document.createElement('article');
        card.className = 'history-row';
        const title = document.createElement('h3');
        if (item.file_id && /^[a-zA-Z0-9_-]+$/.test(item.file_id)) {
          const link = document.createElement('a');
          link.textContent = item.file;
          link.href = 'https://drive.google.com/open?id=' + encodeURIComponent(item.file_id);
          link.target = '_blank';
          link.rel = 'noopener';
          title.append(link);
        } else title.textContent = item.file;
        const detail = document.createElement('p');
        const date = new Date(item.date);
        const when = Number.isNaN(date.valueOf()) ? '' : date.toLocaleString('en-GB');
        detail.textContent =
          (item.source === 'legacy' ? 'Imported record' : 'Website request') +
          ' · ' +
          String(item.status).toLowerCase() +
          (when ? ' · ' + when : '');
        const amount = document.createElement('span');
        amount.className = 'history-amount';
        if (item.coins == null) amount.textContent = '—';
        else setCoinText(amount, coins(item.coins) + ' ');
        card.append(title, detail, amount);
        const actions = document.createElement('div');
        actions.className = 'task-actions';
        for (const button of [...card.children].filter((el) => el.tagName === 'BUTTON'))
          actions.append(button);
        if (actions.childNodes.length) card.append(actions);
        list.append(card);
      });
      status.textContent = list.children.length ? '' : 'No file requests recorded yet.';
      historyCursor = result.next_cursor;
      more.hidden = historyCursor === null;
    } catch (error) {
      status.textContent = error.message;
    } finally {
      more.disabled = false;
    }
  }
  document.querySelector('#show-history').onclick = () => {
    dialog.close();
    showView('activity');
  };
  document.querySelector('#history-more').onclick = loadHistory;
  document.querySelector('#activity-account').onclick = openAccount;
  document.querySelector('#send-coins-form').onsubmit = async (event) => {
    event.preventDefault();
    if (!state.token) return openAccount();
    const form = event.currentTarget,
      button = form.querySelector('button');
    button.disabled = true;
    button.classList.add('is-loading');
    try {
      const result = await callServer(
        'sendCoins',
        document.querySelector('#coin-recipient').value,
        document.querySelector('#coin-amount').value,
        crypto.randomUUID(),
      );
      state.member.balance_coins = result.balance_coins;
      updateAccount();
      form.reset();
      showToast('Coins sent to ' + result.recipient + '.');
    } catch (error) {
      showToast(error.message);
    } finally {
      button.disabled = false;
      button.classList.remove('is-loading');
    }
  };

  let chatPeer = '';
  async function loadChat(peer) {
    const contacts = document.querySelector('#chat-contacts'),
      messages = document.querySelector('#chat-messages'),
      form = document.querySelector('#chat-form');
    if (!state.token) {
      contacts.textContent = 'Sign in to use chat.';
      messages.replaceChildren();
      form.hidden = true;
      return;
    }
    if (peer !== undefined) chatPeer = peer;
    busy(messages);
    try {
      const data = await callServer('chatSnapshot', chatPeer);
      contacts.replaceChildren();
      data.contacts.forEach((contact) => {
        const row = document.createElement('div');
        row.className = 'chat-contact';
        row.append(
          actionButton(contact.label, () => {
            chatPeer = contact.id;
            invalidateViews();
            return loadChat();
          }),
          actionButton('Profile', () => openProfile(contact.label)),
        );
        contacts.append(row);
      });
      messages.replaceChildren();
      if (!data.peer) {
        messages.textContent = 'Choose or open a conversation.';
        form.hidden = true;
        return;
      }
      chatPeer = data.peer.id;
      form.hidden = false;
      form.dataset.peerLabel = data.peer.label;
      data.messages.forEach((message) => {
        const row = document.createElement('p');
        row.className = 'chat-message ' + (message.sent_by_me ? 'mine' : 'theirs');
        row.textContent = message.body;
        messages.append(row);
      });
      if (!data.messages.length) messages.textContent = 'No messages yet.';
    } catch (error) {
      messages.textContent = error.message;
      form.hidden = true;
    }
  }
  document.querySelector('#chat-peer-form').onsubmit = async (event) => {
    event.preventDefault();
    invalidateViews();
    await loadChat(document.querySelector('#chat-peer').value);
  };
  document.querySelector('#chat-form').onsubmit = async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button');
    button.disabled = true;
    button.classList.add('is-loading');
    try {
      await callServer('sendChatMessage', chatPeer, document.querySelector('#chat-body').value);
      document.querySelector('#chat-body').value = '';
      invalidateViews();
      await loadChat();
    } catch (error) {
      showToast(error.message);
    } finally {
      button.disabled = false;
      button.classList.remove('is-loading');
    }
  };
  document.querySelectorAll('.school-input input').forEach((input) =>
    input.addEventListener('input', () => {
      const suffix = input
        .closest('.school-input')
        ?.querySelector(':scope > span:not(.m3e-text-field)');
      if (suffix) suffix.hidden = input.value.includes('@');
    }),
  );
  // Scroll inside the rounded surface, never along its outer edge.
  document.querySelectorAll('dialog.account-dialog').forEach((modal) => {
    // The Material container already provides the rounded, scrollable upload surface.
    if (modal === contributionDialog && modal.querySelector(':scope > .m3e-dialog__container'))
      return;
    const body = document.createElement('div');
    body.className = 'dialog-scroll';
    while (modal.firstChild) body.append(modal.firstChild);
    modal.append(body);
  });

  const chatUi = window.setupSmrChat({
    state,
    callServer,
    showToast,
    openAccount,
  });
  const extras = window.setupWebsiteExtras({ state, callServer, requestAccess });
  loadCachedCatalogue();
  busy(syncStatus);
  if (!state.snapshot) busy(tree);
  warmViews();
  setInterval(() => {
    if (state.token && document.visibilityState === 'visible') {
      warmingToken = '';
      warmViews();
    }
  }, 120000);
  loadCatalogue();
  showView(location.hash.slice(1));
  window.SMRApp = { callServer, isAdmin: () => !!state.member?.is_admin };
})();

const preset = document.querySelector('#coin-preset'),
  amount = document.querySelector('#coin-amount');
function selectAmount() {
  const custom = preset.value === 'custom';
  document.querySelector('#custom-coins').hidden = !custom;
  amount.value = custom ? '' : preset.value;
  if (custom) amount.focus();
}
preset.onchange = selectAmount;
document
  .querySelector('#send-coins-form')
  .addEventListener('reset', () => queueMicrotask(selectAmount));
const backToTop = document.createElement('button');
backToTop.className = 'icon-button back-to-top';
backToTop.hidden = true;
backToTop.title = 'Back to top';
backToTop.setAttribute('aria-label', 'Back to top');
backToTop.innerHTML =
  '<span class="material-symbols-outlined" aria-hidden="true">arrow_upward</span>';
document.body.append(backToTop);
backToTop.onclick = () => {
  window.scrollTo({
    top: 0,
    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
  });
};

let topUpdatePending = false;
function updateBackToTop() {
  const navigation = document.querySelector('.catalogue-sticky-navigation');
  backToTop.hidden =
    document.querySelector('#top').hidden ||
    !navigation ||
    navigation.getBoundingClientRect().bottom >= 0;
}
function scheduleTopUpdate() {
  if (topUpdatePending) return;
  topUpdatePending = true;
  requestAnimationFrame(() => {
    topUpdatePending = false;
    updateBackToTop();
  });
}
window.addEventListener('scroll', scheduleTopUpdate, { passive: true });
window.addEventListener('resize', scheduleTopUpdate);
new MutationObserver(scheduleTopUpdate).observe(document.querySelector('#top'), {
  attributes: true,
  attributeFilter: ['hidden'],
  childList: true,
  subtree: true,
});
scheduleTopUpdate();
