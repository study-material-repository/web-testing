(() => {
  'use strict';
  // Resolve only the selected action. Keep tokens and idempotency keys in the caller's request.
  const builders = {
    siteTips: (args, state) => ['site_tips', {}],
    adminSiteTips: (args, state) => ['admin_site_tips', { ...args[0], session_token: state.token }],
    getCatalogueSnapshot: (args, state) => ['catalogue_snapshot', { session_token: args[0] || '' }],
    getMemberCatalogueState: (args, state) => [
      'member_catalogue_state',
      { session_token: args[0] },
    ],
    memberRequestHistory: (args, state) => [
      'member_request_history',
      { session_token: state.token, cursor: args[0] || 0 },
    ],
    requestSchoolSignupCode: (args, state) => [
      'request_school_signup_code',
      { school_email: args[0] },
    ],
    verifySchoolSignupCode: (args, state) => [
      'verify_school_signup_code',
      { challenge_id: args[0], code: args[1] },
    ],
    requestLoginCode: (args, state) => ['request_login_code', { email: args[0] }],
    completeLogin: (args, state) => ['complete_login', { challenge_id: args[0], code: args[1] }],
    passwordLogin: (args, state) => [
      'password_login',
      { school_email: args[0], password: args[1] },
    ],
    setPassword: (args, state) => ['set_password', { session_token: args[0], password: args[1] }],
    signOut: (args, state) => ['sign_out', { session_token: args[0] || '' }],
    quoteCatalogueAccess: (args, state) => [
      'quote_catalogue_access',
      { session_token: args[0], drive_item_id: args[1] },
    ],
    requestCatalogueAccess: (args, state) => [
      'request_catalogue_access',
      {
        session_token: args[0],
        drive_item_id: args[1],
        check_only: args[2] === true,
        check_token: args[3] || '',
      },
    ],
    communityTasks: (args, state) => ['community_tasks', { session_token: state.token }],
    adminEditTask: (args, state) => ['admin_edit_task', { session_token: state.token, ...args[0] }],
    adminTreasuryTransfer: (args, state) => [
      'admin_treasury_transfer',
      { session_token: state.token, ...args[0] },
    ],
    activateImportedTask: (args, state) => [
      'activate_imported_task',
      { session_token: state.token, task_id: args[0] },
    ],
    proposeCommunityTask: (args, state) => [
      'propose_community_task',
      {
        session_token: state.token,
        target_drive_item_id: args[0],
        title: args[1],
        note: args[2],
        task_type: args[3] || 'other',
        tags: args[4] || [],
      },
    ],
    voteCommunityTask: (args, state) => [
      'vote_community_task',
      { session_token: state.token, task_id: args[0], support: args[1] },
    ],
    fundCommunityTask: (args, state) => [
      'fund_community_task',
      {
        session_token: state.token,
        task_id: args[0],
        coins: args[1],
        request_id: args[2],
        withdraw: args[3] === true,
      },
    ],
    manageContribution: (args, state) => [
      'manage_contribution',
      { session_token: state.token, ...args[0] },
    ],
    communityReviewQueue: (args, state) => [
      'community_review_queue',
      { session_token: state.token },
    ],
    setCommunityYear: (args, state) => [
      'set_community_year',
      { session_token: state.token, year: args[0] },
    ],
    reviewContribution: (args, state) => [
      'review_contribution',
      {
        session_token: state.token,
        contribution_id: args[0],
        decision: args[1],
        note: args[2] || '',
        proposed_title: args[3] || '',
        proposed_target_id: args[4] || '',
      },
    ],
    submitCatalogueContribution: (args, state) => [
      'submit_catalogue_contribution',
      {
        session_token: args[0],
        target_drive_item_id: args[1],
        title: args[2],
        source_url: args[3],
        note: args[4],
        task_id: args.length > 5 ? args[5] : state.contributionTaskId || '',
        upload_id: args[6] || '',
      },
    ],
    sendCoins: (args, state) => [
      'send_coins',
      {
        session_token: state.token,
        recipient: args[0],
        coins: args[1],
        request_id: args[2],
      },
    ],
    chatSnapshot: (args, state) => [
      'chat_snapshot',
      { session_token: state.token, peer: args[0] || '' },
    ],
    sendChatMessage: (args, state) => [
      'send_chat_message',
      { session_token: state.token, recipient: args[0], body: args[1] },
    ],
    communityProfile: (args, state) => ['community_profile', { session_token: state.token }],
    adminRefreshCatalogue: (args, state) => [
      'admin_refresh_catalogue',
      { session_token: state.token },
    ],
    getCoinflips: (args, state) => ['get_coinflips', { session_token: state.token }],
    createCoinflip: (args, state) => [
      'create_coinflip',
      {
        session_token: state.token,
        coins: args[0],
        chosen_side: args[1],
        request_id: args[2],
      },
    ],
    cancelCoinflip: (args, state) => [
      'cancel_coinflip',
      { session_token: state.token, lobby_id: args[0] },
    ],
    acceptCoinflip: (args, state) => [
      'accept_coinflip',
      { session_token: state.token, lobby_id: args[0] },
    ],
    updateMemberPrivacy: (args, state) => [
      'update_member_privacy',
      { session_token: state.token, settings: args[0] || {} },
    ],
    memberProfileSummary: (args, state) => [
      'member_profile_summary',
      { session_token: state.token, address: args[0] },
    ],
    adminDriveAction: (args, state) => [
      'admin_drive_action',
      {
        session_token: state.token,
        action_name: args[0],
        drive_item_id: args[1],
        name: args[2] || '',
        email: args[3] || '',
        role: args[4] || '',
        source_drive_item_id: args[5] || '',
      },
    ],
    adminPaste: (args, state) => [
      'admin_drive_action',
      {
        session_token: state.token,
        action_name: 'paste',
        drive_item_id: args[0],
        source_drive_item_id: args[1],
        mode: args[2],
      },
    ],
    adminCascade: (args, state) => [
      'admin_drive_action',
      {
        session_token: state.token,
        action_name: 'cascade',
        drive_item_id: args[0],
        enabled: args[1],
      },
    ],
    externalResources: (args, state) => [
      'external_resources',
      { ...args[0], session_token: state.token },
    ],
    taskClaim: (args, state) => ['task_claim', { ...args[0], session_token: state.token }],
    websiteData: (args, state) => ['website_data', { ...args[0], session_token: state.token }],
    chatMessage: (args, state) => ['chat_message', { ...args[0], session_token: state.token }],
    chatHub: (args, state) => ['chat_hub', { ...args[0], session_token: state.token }],
    chatSpace: (args, state) => ['chat_space', { ...args[0], session_token: state.token }],
    chatSend: (args, state) => ['chat_send', { ...args[0], session_token: state.token }],
  };
  function build(name, args, state) {
    if (!Object.hasOwn(builders, name)) throw new Error('Unsupported SMR action.');
    return builders[name](args, state);
  }
  window.SmrRequests = Object.freeze({ build });
})();
