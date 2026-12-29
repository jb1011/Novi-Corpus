CREATE TABLE entities (
      idempotency_key TEXT PRIMARY KEY,
      name            TEXT NOT NULL,
      status          TEXT NOT NULL CHECK (status IN ('pending','provisioned','translating','created','bound','funded','failed')),
      manager         TEXT NOT NULL,
      guardian        TEXT NOT NULL,
      operator        TEXT,
      turnkey_sub_org_id TEXT,
      turnkey_wallet_id  TEXT,
      owner_tenant_id    TEXT,
      error              TEXT,
      spec_json          TEXT,
      amendment_delay TEXT NOT NULL,
      ein             TEXT NOT NULL,
      formation_date  INTEGER NOT NULL,
      oa_hash         TEXT,
      metadata_uri    TEXT,
      doc_path        TEXT,
      treasury_config TEXT,             -- JSON (bigints as decimal strings)
      agent_id        TEXT,             -- uint256 as decimal string
      proxy           TEXT,
      treasury        TEXT,
      create_tx_hash  TEXT,
      bind_tx_hash    TEXT,
      fund_tx_hash    TEXT,
      created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      per_tx_cap TEXT,
      trust_policy TEXT,
      root_passkey_id TEXT,
      wallet_provider TEXT,
      circle_wallet_set_id TEXT,
      circle_operator_wallet_id TEXT,
      circle_pocket_wallet_id TEXT,
      pocket_address TEXT,
      previous_operator TEXT,
      operator_rotated_at INTEGER,
      public_id TEXT,
      formation_provider TEXT,
      formation_environment TEXT,
      ein_real TEXT,
      formation_filed_at INTEGER,
      formation_filing_number TEXT,
      oa_manifest_version INTEGER,
      oa_manifest_anchored_hash TEXT,
      oa_manifest_pending_hash TEXT,
      oa_amendment_executable_at INTEGER,
      oa_manifest_pending_version INTEGER,
      hedera_account_id TEXT,
      hedera_agent_public_key TEXT,
      hedera_guardian_public_key TEXT,
      hedera_linked_at INTEGER,
      hedera_agent_id TEXT,
      hedera_register_tx TEXT,
      uaid TEXT,
      scheduled_policy_json TEXT,
      company_id TEXT
    );
CREATE INDEX idx_entities_agent_id ON entities(agent_id);
CREATE INDEX idx_entities_owner_tenant ON entities(owner_tenant_id);
CREATE TABLE documents (
      id         TEXT PRIMARY KEY,
      oa_hash    TEXT,
      path       TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      entity_key TEXT,
      doc_type TEXT,
      sha256 TEXT,
      content_type TEXT,
      size INTEGER,
      provider_doc_id TEXT,
      source TEXT NOT NULL DEFAULT 'provider',
      expires_at INTEGER,
      bytes_deleted_at INTEGER,
      company_id TEXT
    );
CREATE TABLE events (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key TEXT NOT NULL,
      step            TEXT NOT NULL,
      status          TEXT NOT NULL,
      tx_hash         TEXT,
      detail          TEXT,
      created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (idempotency_key) REFERENCES entities(idempotency_key)
    );
CREATE TABLE sqlite_sequence(name,seq);
CREATE TABLE payments_ledger (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_key TEXT,                         -- owning entity's idempotencyKey; scopes runningPending
      payee      TEXT NOT NULL,
      amount     TEXT NOT NULL,                -- bigint as decimal string
      status     TEXT NOT NULL CHECK (status IN ('authorized','settled','failed')),
      batch_ref  TEXT,
      created_at INTEGER NOT NULL,
      settled_at INTEGER
    , network TEXT);
CREATE INDEX idx_payments_ledger_status ON payments_ledger(status);
CREATE INDEX idx_payments_ledger_entity ON payments_ledger(entity_key, status);
CREATE TABLE auth_nonces (
      nonce      TEXT PRIMARY KEY,
      issued_at  INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
CREATE TABLE webauthn_challenges (
      challenge TEXT PRIMARY KEY,
      owner_tenant TEXT NOT NULL,
      issued_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
CREATE TABLE link_codes (
      code TEXT PRIMARY KEY,
      owner_tenant TEXT NOT NULL,
      issued_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    , wallet TEXT);
CREATE TABLE api_keys (
      id           TEXT PRIMARY KEY,
      owner_tenant TEXT NOT NULL,
      hash         TEXT NOT NULL,
      label        TEXT,
      created_at   INTEGER NOT NULL,
      revoked_at   INTEGER
    , entity_id TEXT, capability TEXT, expires_at INTEGER, wallet TEXT);
CREATE INDEX idx_api_keys_hash ON api_keys(hash);
CREATE TABLE passkeys (
      id           TEXT PRIMARY KEY,
      owner_tenant TEXT NOT NULL,
      name         TEXT,
      challenge    TEXT NOT NULL,
      attestation  TEXT NOT NULL,
      created_at   INTEGER NOT NULL,
      revoked_at   INTEGER
    , wallet TEXT);
CREATE INDEX idx_passkeys_tenant ON passkeys(owner_tenant);
CREATE TABLE jobs (
      job_key TEXT PRIMARY KEY,
      job_id TEXT,
      entity_key TEXT NOT NULL,
      owner_tenant_id TEXT,
      status TEXT NOT NULL CHECK (status IN ('pending','created','funded','submitted','completed','reputed','failed')),
      client_address TEXT NOT NULL,
      evaluator_address TEXT NOT NULL,
      provider_address TEXT NOT NULL,
      budget_amount TEXT NOT NULL,
      description TEXT NOT NULL,
      deliverable_hash TEXT, deliverable_path TEXT,
      create_tx_hash TEXT, fund_tx_hash TEXT, submit_tx_hash TEXT, complete_tx_hash TEXT, sweep_tx_hash TEXT, reputation_tx_hash TEXT,
      error TEXT,
      -- Where the escrow of this job ended up, and the transaction that sent it back if we sent
      -- one. 'none' | 'escrowed' | 'refunded' | 'released'; NULL = nobody has read the chain for
      -- this row yet (see the guarded ADD COLUMN below, which is how existing boxes get these).
      refund_tx_hash TEXT, escrow_state TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (entity_key) REFERENCES entities(idempotency_key)
    );
CREATE TABLE job_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_key TEXT NOT NULL,
      step TEXT NOT NULL, status TEXT NOT NULL, tx_hash TEXT, detail TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (job_key) REFERENCES jobs(job_key)
    );
CREATE TABLE agent_runs (
      id          TEXT PRIMARY KEY,
      entity_key  TEXT NOT NULL,
      query       TEXT NOT NULL,
      cost        TEXT NOT NULL,
      revenue     TEXT NOT NULL,
      pnl         TEXT NOT NULL,
      status      TEXT NOT NULL CHECK (status IN ('completed','failed')),
      created_at  INTEGER NOT NULL
    );
CREATE INDEX idx_agent_runs_entity ON agent_runs(entity_key, created_at);
CREATE TABLE run_payments (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id       TEXT NOT NULL,
      direction    TEXT NOT NULL CHECK (direction IN ('buy','sell')),
      counterparty TEXT NOT NULL,
      amount       TEXT NOT NULL,
      transfer_id  TEXT,
      status       TEXT NOT NULL,
      FOREIGN KEY (run_id) REFERENCES agent_runs(id)
    );
CREATE INDEX idx_run_payments_run ON run_payments(run_id);
CREATE TABLE payment_idempotency (
      idem_key     TEXT NOT NULL,
      tenant_id    TEXT NOT NULL,
      entity_key   TEXT NOT NULL,
      receipt_json TEXT,
      created_at   TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (idem_key, tenant_id, entity_key)
    );
CREATE TABLE guardian_verifications (
      nullifier        TEXT NOT NULL,
      action           TEXT NOT NULL,
      tenant_id        TEXT NOT NULL,
      issuer_schema_id INTEGER,
      credential       TEXT,
      environment      TEXT,
      verified_at      INTEGER NOT NULL,
      expires_at_min   INTEGER,
      PRIMARY KEY (nullifier, action)
    );
CREATE INDEX idx_guardian_verifications_tenant
      ON guardian_verifications(tenant_id);
CREATE TABLE guardian_attestations (
      nullifier        TEXT NOT NULL,
      action           TEXT NOT NULL,
      tenant_id        TEXT NOT NULL,
      min_age          INTEGER NOT NULL,   -- threshold proven, never a birthdate
      credential       TEXT,
      issuer_schema_id INTEGER,
      verified_at      INTEGER NOT NULL,
      expires_at_min   INTEGER,
      PRIMARY KEY (nullifier, action)
    );
CREATE INDEX idx_guardian_attestations_tenant
      ON guardian_attestations(tenant_id, action);
CREATE TABLE guardian_waivers (
      code_hash   TEXT PRIMARY KEY,
      note        TEXT NOT NULL,          -- who/why, for the audit trail
      created_at  INTEGER NOT NULL,
      expires_at  INTEGER,                -- NULL = no expiry
      redeemed_by TEXT,                   -- tenant that used it (NULL = still open)
      redeemed_at INTEGER
    );
CREATE TABLE world_requests (
      request_id  TEXT PRIMARY KEY,
      tenant_id   TEXT NOT NULL,
      action      TEXT NOT NULL,
      nonce       TEXT,
      status      TEXT NOT NULL,          -- pending | verified | failed
      detail      TEXT,
      created_at  INTEGER NOT NULL,
      expires_at  INTEGER NOT NULL
    );
CREATE TABLE world_nonces (
      nonce      TEXT PRIMARY KEY,
      used_at    INTEGER,
      created_at INTEGER NOT NULL
    );
CREATE TABLE world_usage (
      human_id      TEXT NOT NULL,
      resource      TEXT NOT NULL,
      used          INTEGER NOT NULL DEFAULT 0,
      paid_attempts INTEGER NOT NULL DEFAULT 0,
      updated_at    INTEGER NOT NULL,
      PRIMARY KEY (human_id, resource)
    );
CREATE TABLE world_human_cache (
      agent_address TEXT PRIMARY KEY,
      human_id      TEXT NOT NULL,
      cached_at     INTEGER NOT NULL
    );
CREATE TABLE agentbook_registrations (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id      TEXT NOT NULL UNIQUE,
      entity_key      TEXT NOT NULL,
      tenant_id       TEXT NOT NULL,
      address         TEXT NOT NULL,
      nonce           TEXT NOT NULL,
      status          TEXT NOT NULL CHECK (status IN
                        ('pending','submitted','confirmed','disputed','failed','expired')),
      nullifier       TEXT,
      raw_tx          TEXT,
      submitter_nonce INTEGER,
      tx_hash         TEXT,
      attempt         INTEGER NOT NULL DEFAULT 0,
      error_code      TEXT,
      expires_at      INTEGER NOT NULL,
      created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
CREATE UNIQUE INDEX idx_agentbook_inflight
      ON agentbook_registrations(entity_key) WHERE status = 'submitted';
CREATE INDEX idx_agentbook_entity
      ON agentbook_registrations(entity_key, id);
CREATE INDEX idx_agentbook_tenant_created
      ON agentbook_registrations(tenant_id, created_at);
CREATE TABLE platform_outflows (
      id     INTEGER PRIMARY KEY AUTOINCREMENT,
      at     INTEGER NOT NULL,
      path   TEXT    NOT NULL,
      amount INTEGER NOT NULL,
      ref    TEXT
    );
CREATE INDEX idx_platform_outflows_at ON platform_outflows(at);
CREATE TABLE turnkey_sigs (
      id   INTEGER PRIMARY KEY AUTOINCREMENT,
      at   INTEGER NOT NULL,
      kind TEXT    NOT NULL
    );
CREATE TABLE bridge_legs (
      bridge_key   TEXT NOT NULL,
      leg          TEXT NOT NULL CHECK (leg IN ('fund_operator','approve','deposit_for')),
      entity_key   TEXT NOT NULL,
      amount       TEXT NOT NULL,
      attempt      INTEGER NOT NULL DEFAULT 0,
      circle_tx_id TEXT,
      tx_hash      TEXT,
      state        TEXT NOT NULL CHECK (state IN ('pending','submitted','confirmed','failed','abandoned')),
      error        TEXT,
      created_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (bridge_key, leg)
    );
CREATE INDEX idx_bridge_legs_entity ON bridge_legs(entity_key, state);
CREATE TABLE job_op_attempts (
      job_key TEXT NOT NULL,
      step    TEXT NOT NULL,
      attempt INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (job_key, step)
    );
CREATE TABLE pilot_cases (
      case_id            TEXT PRIMARY KEY,          -- "pc_" + 12 hex
      label              TEXT NOT NULL,             -- "TEST-1": the evidence names it
      mode               TEXT NOT NULL CHECK (mode IN ('rehearsal','testnet','live')),
      status             TEXT NOT NULL CHECK (status IN (
                           'created','funded','submitted','contested','filing','filed',
                           'ruled','settling','settled','filing_unknown','evidence_unknown','failed')),
      chain_id           INTEGER NOT NULL,
      job_contract       TEXT NOT NULL,
      job_id             TEXT UNIQUE,               -- uint256 as decimal
      buyer_address      TEXT NOT NULL, buyer_agent_id  TEXT NOT NULL,
      seller_address     TEXT NOT NULL, seller_agent_id TEXT NOT NULL,
      referee_address    TEXT NOT NULL,
      budget_atomic      TEXT NOT NULL,
      description        TEXT NOT NULL,
      expired_at         INTEGER NOT NULL,          -- unix seconds, as sent to createJob
      deliverable_path   TEXT, deliverable_hash TEXT, deliverable_extension TEXT,
      create_tx_hash TEXT, fund_tx_hash TEXT, submit_tx_hash TEXT,
      created_block_time INTEGER, funded_block_time INTEGER, submitted_block_time INTEGER,
      contest_reason     TEXT, contest_reply TEXT, contested_at INTEGER,
      buyer_record_path  TEXT, seller_record_path TEXT,   -- the two lookup answers, JSON, as read
      evidence_path      TEXT, evidence_sha256 TEXT, evidence_name TEXT,
      kleros_chain       TEXT CHECK (kleros_chain IN ('arbitrum-sepolia-testnet','arbitrum-one','fake')),
      kleros_court_id    INTEGER, kleros_policy_uri TEXT,   -- the mode's deployment, written at `filing`; every read sends kleros_chain
      attachment_uri     TEXT, attachment_cid TEXT,
      filing_started_at  INTEGER,
      core_dispute_id    TEXT, local_dispute_id TEXT, create_dispute_tx TEXT, filed_at INTEGER,
      evidence_tx        TEXT, evidence_status TEXT,        -- mined | unknown | simulated
      ruling_status      TEXT, ruling_value TEXT, ruling_tied INTEGER, ruling_round_count INTEGER,
      ruling_label       TEXT, ruling_read_at INTEGER, ruling_deadline TEXT,
      settle_action      TEXT CHECK (settle_action IN ('complete','reject','claimRefund','none')),
      settle_reason      TEXT,                     -- the bytes32 sent
      settle_tx_hash     TEXT, settled_at INTEGER, escrow_outcome TEXT,  -- released | refunded
      error              TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
CREATE TABLE pilot_case_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      case_id TEXT NOT NULL REFERENCES pilot_cases(case_id),
      step TEXT NOT NULL, status TEXT NOT NULL, ref TEXT, detail TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
CREATE INDEX idx_pilot_cases_status ON pilot_cases(status);
CREATE TABLE formation_requests (
      company_id   TEXT NOT NULL,
      step         TEXT NOT NULL CHECK (step IN
                   ('create_provider','await_filing','fetch_documents','await_ein')),
      state        TEXT NOT NULL CHECK (state IN
                   ('pending','submitted','confirmed','failed','abandoned')),
      attempt      INTEGER NOT NULL DEFAULT 0,
      provider_ref TEXT,
      detail       TEXT,          -- JSON: filingNumber, ein, doc ids…
      error        TEXT,
      -- Epoch ms the sweeper may next POLL this step. A MIRROR of detail.nextPollAt, and it is a
      -- column for exactly one reason: "which rows are due?" has to be a question the database
      -- answers. Reading every open company's detail blob to find out means the poll cost grows
      -- with the number of formations ever opened rather than with the number actually due.
      next_poll_at INTEGER,
      created_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      facts_updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (company_id, step)
    );
CREATE INDEX idx_formation_state ON formation_requests(state, step);
CREATE INDEX idx_formation_provider ON formation_requests(provider_ref);
CREATE INDEX idx_formation_created ON formation_requests(step, created_at);
CREATE TABLE companies (
      company_id  TEXT PRIMARY KEY,
      tenant_id   TEXT NOT NULL,
      status      TEXT NOT NULL CHECK (status IN ('draft','ready','abandoned')),
      -- The pin, exactly as an entity carried it: a mainnet flip must never route an in-flight
      -- sandbox company at the production host, and an attached entity copies BOTH halves from
      -- this row rather than from config.
      provider    TEXT NOT NULL,
      environment TEXT NOT NULL CHECK (environment IN ('sandbox','production')),
      -- A labeled sandbox fixture rather than a real natural person. Written from the
      -- DEPLOYMENT's own setting, never from caller input.
      synthetic   INTEGER NOT NULL DEFAULT 0,
      -- JSON, ONE canonical shape: [{name, entityTypeEnding, position}] (formation/intake.ts).
      name_options    TEXT NOT NULL,
      business_purpose TEXT NOT NULL,
      -- The doola INDUSTRY LABEL. There is no code column because doola deprecated naicsCode and
      -- nothing would ever write or read one.
      industry_label  TEXT NOT NULL,
      -- Row-level marker for intake that was DERIVED (the migration, the A1 shim) rather than
      -- typed by a human. Deliberately not a key inside name_options, which keeps ONE shape.
      intake_synthesized INTEGER NOT NULL DEFAULT 0,
      -- The name the STATE accepted, and only ever OUR candidate string that doola's reported
      -- name matched (§5) — never doola free text, which the manifest would then hash on-chain.
      legal_name_filed TEXT,
      -- The legal facts, moved here from the entity: unix SECONDS, the state's filing number,
      -- and the real EIN once the IRS issues one.
      filed_at       INTEGER,
      filing_number  TEXT,
      ein            TEXT,
      created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      -- What the company is FOR: 'agent' stands behind agents of the full product, 'legal_body'
      -- behind a legal body and never behind an agent. Written by its creator and never changed.
      -- LAST, because a database created before it gets it from the guarded ALTER in migrate(),
      -- which appends: the fresh and the upgraded table then list the same columns in one order.
      purpose_kind TEXT NOT NULL DEFAULT 'agent' CHECK (purpose_kind IN ('agent', 'legal_body'))
    );
CREATE INDEX idx_companies_tenant_created
      ON companies(tenant_id, created_at DESC);
CREATE TABLE formation_payments (
      payment_id  TEXT PRIMARY KEY,
      company_id  TEXT NOT NULL,
      -- Additive by construction: a yearly maintenance quote is a second product, not a second
      -- table, and the live-rows index below is per product so both can be live at once.
      product     TEXT NOT NULL DEFAULT 'formation'
                  CHECK (product IN ('formation','maintenance_year')),
      status      TEXT NOT NULL CHECK (status IN
                  ('quoted','settling','settled','expired','failed','refunded')),
      -- The STORED quote. Verification compares the signature against THIS, never live config:
      -- a fee change between quote and settle must not re-price a signature already given.
      amount_usdc TEXT NOT NULL,
      -- 32 random bytes, hex. Uniqueness comes from the ROW, never derived from the company id —
      -- a derived nonce is one-shot and would brick the company after any failed attempt.
      nonce       TEXT NOT NULL,
      -- ⚠ TWO DEADLINES (B1 gate A4), and they are not the same promise.
      --
      -- valid_before is what the guardian SIGNED and what the token enforces. ttl_at is when the
      -- QUOTE stops being offered — earlier by FORMATION_SETTLE_GRACE_MS, so that a signature
      -- given at the last second of the quote still has time to be composed, broadcast, mined and
      -- (after a crash) re-composed. One deadline for both meant an authorization expiring while
      -- its own transfer sat in the mempool.
      valid_before INTEGER NOT NULL,
      ttl_at      INTEGER,
      -- The chain head when this quote was issued (B1 gate A3). It is the LOWER BOUND of the log
      -- window that later resolves the payment from the token's own AuthorizationUsed /
      -- AuthorizationCanceled events. NULL is survivable (the reader falls back to a capped
      -- lookback), it is just a wider scan.
      quoted_block INTEGER,
      -- Where the money goes, STORED AT QUOTE TIME (§6.1, B1 gate A1). Never re-read from live
      -- config on verify, settle or cancel: a revenue-address change between quote and settle
      -- would otherwise silently re-target a signature the guardian has already given, and the
      -- token would reject it (or, worse, we would verify against the new address and broadcast
      -- an authorization naming the old one).
      pay_to      TEXT,
      payer_address TEXT,
      -- ⚠ THE DURABLE ARTIFACT (B1 gate A1). The guardian's EIP-3009 SIGNATURE, persisted BEFORE
      -- any broadcast. It is what makes a crash mid-settle recoverable, and it is nonce-free:
      -- the executor transaction is COMPOSED FRESH at every broadcast (current pending nonce,
      -- current fees), because a signed raw transaction commits to an executor nonce that
      -- another transaction can consume while we are down — after which the persisted bytes are
      -- permanently unsendable. The authorization has no such problem; the token's own
      -- authorizationState and its AuthorizationUsed log are the exactly-once.
      signature   TEXT,
      -- DEPRECATED (B1 gate A1). Was the persisted raw transaction back when re-broadcasting the
      -- same bytes was the recovery story. Nothing reads or writes it; the column stays because
      -- dropping one buys nothing and an old SQLite cannot.
      raw_tx      BLOB,
      -- The LAST hash we broadcast, and how many times we have broadcast at all. Neither is an
      -- outcome: the outcome comes from the token's logs (resolveAuthorizationOutcome), which
      -- is what lets a THIRD PARTY's settlement of the same public authorization resolve
      -- as settled rather than as failed.
      tx_hash     TEXT,
      broadcast_count INTEGER NOT NULL DEFAULT 0,
      -- ⚠ THE SUBMITTER NONCE AND FEES OF THAT LAST BROADCAST (2026-09-10 verifier, R1).
      --
      -- Without them a resume takes the next PENDING nonce, which produces a SECOND transaction
      -- rather than a replacement — and nonces are ordered, so the first one mines (the money
      -- moves), the second reverts with authorization-is-used, and a receipt-reader writes the
      -- payment off as failed. With them, a re-broadcast whose predecessor is still pending
      -- REPLACES it at the same nonce with a higher fee, which is what an underpriced
      -- transaction actually needs.
      last_nonce  INTEGER,
      last_max_fee TEXT,
      last_priority_fee TEXT,
      attempt     INTEGER NOT NULL DEFAULT 0,
      refund_tx_hash TEXT,
      created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      quote_payer TEXT
    );
CREATE UNIQUE INDEX idx_formation_payments_one_live
      ON formation_payments(company_id, product) WHERE status IN ('quoted','settling');
CREATE INDEX idx_formation_payments_company
      ON formation_payments(company_id, status);
CREATE INDEX idx_formation_payments_status_window
      ON formation_payments(status, valid_before);
CREATE TABLE company_declarations (
    company_id        TEXT PRIMARY KEY,
    tenant_id         TEXT NOT NULL,
    human_nullifier   TEXT NOT NULL,
    declarant_name    TEXT,
    declarant_title   TEXT,
    statement_text    TEXT,
    statement_hash    TEXT,
    statement_digest  TEXT,
    signature         TEXT,
    company_name      TEXT NOT NULL,
    jurisdiction      TEXT NOT NULL CHECK (jurisdiction = 'WY'),
    filing_number     TEXT NOT NULL,
    filing_key        TEXT NOT NULL,
    wording_version   TEXT NOT NULL,
    chain_id          INTEGER NOT NULL,
    factory           TEXT NOT NULL,
    issued_at         INTEGER NOT NULL,
    synthetic         INTEGER NOT NULL CHECK (synthetic IN (0, 1)),
    pii_erased_at     INTEGER,
    created_at        TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ((pii_erased_at IS NULL) = (declarant_name IS NOT NULL)),
    CHECK ((declarant_name IS NULL) = (declarant_title IS NULL)),
    CHECK ((declarant_name IS NULL) = (statement_text IS NULL)),
    CHECK ((declarant_name IS NULL) = (statement_hash IS NULL)),
    CHECK ((declarant_name IS NULL) = (statement_digest IS NULL)),
    CHECK ((declarant_name IS NULL) = (signature IS NULL))
  );
CREATE UNIQUE INDEX idx_company_declarations_digest
    ON company_declarations(statement_digest) WHERE statement_digest IS NOT NULL;
CREATE INDEX idx_company_declarations_filing_key ON company_declarations(filing_key);
CREATE INDEX idx_company_declarations_tenant ON company_declarations(tenant_id, created_at);
CREATE TRIGGER trg_company_declarations_no_delete
  BEFORE DELETE ON company_declarations
  BEGIN
    SELECT RAISE(ABORT, 'company_declarations rows are never deleted');
  END;
CREATE TRIGGER trg_company_declarations_no_replace
  BEFORE INSERT ON company_declarations FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM company_declarations
                WHERE company_id = NEW.company_id OR statement_digest = NEW.statement_digest
                   OR rowid = NEW.rowid)
  BEGIN
    SELECT RAISE(ABORT, 'company_declarations rows are never replaced');
  END;
CREATE TRIGGER trg_company_declarations_positive_rowid
  AFTER INSERT ON company_declarations FOR EACH ROW
  WHEN NEW.rowid < 1
  BEGIN
    SELECT RAISE(ABORT, 'company_declarations: a rowid is positive');
  END;
CREATE TRIGGER trg_company_declarations_erase_only
  BEFORE UPDATE ON company_declarations FOR EACH ROW
  WHEN NOT (OLD.pii_erased_at IS NULL AND NEW.pii_erased_at IS NOT NULL
    AND NEW.declarant_name IS NULL AND NEW.declarant_title IS NULL
    AND NEW.statement_text IS NULL AND NEW.statement_hash IS NULL
    AND NEW.statement_digest IS NULL AND NEW.signature IS NULL
    AND NEW.rowid IS OLD.rowid
    AND NEW.company_id IS OLD.company_id
    AND NEW.tenant_id IS OLD.tenant_id
    AND NEW.human_nullifier IS OLD.human_nullifier
    AND NEW.company_name IS OLD.company_name
    AND NEW.jurisdiction IS OLD.jurisdiction
    AND NEW.filing_number IS OLD.filing_number
    AND NEW.filing_key IS OLD.filing_key
    AND NEW.wording_version IS OLD.wording_version
    AND NEW.chain_id IS OLD.chain_id
    AND NEW.factory IS OLD.factory
    AND NEW.issued_at IS OLD.issued_at
    AND NEW.synthetic IS OLD.synthetic
    AND NEW.created_at IS OLD.created_at
    AND IFNULL((SELECT status FROM companies WHERE company_id = OLD.company_id) = 'abandoned', 0))
  BEGIN
    SELECT RAISE(ABORT, 'company_declarations: the only update is the erasure of the personal data of an abandoned company');
  END;
CREATE TABLE company_checks (
    check_id                  INTEGER PRIMARY KEY AUTOINCREMENT CHECK (check_id > 0),
    company_id                TEXT NOT NULL,
    result                    TEXT NOT NULL CHECK (result IN ('passed', 'failed', 'revoked', 'reinstated')),
    operator                  TEXT NOT NULL,
    operator_os_user          TEXT NOT NULL,
    checked_at                INTEGER NOT NULL,
    registry_name             TEXT,
    registry_filing_id        TEXT,
    filing_key                TEXT,
    registry_status           TEXT,
    formation_date            TEXT,
    registered_agent          TEXT,
    existence_evidence_sha256 TEXT,
    control_evidence_sha256   TEXT,
    control_evidence_kind     TEXT,
    reason_code               TEXT,
    reason                    TEXT,
    created_at                TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, last_report_period INTEGER CHECK (last_report_period IS NULL OR (typeof(last_report_period) = 'integer' AND last_report_period BETWEEN 1990 AND 2200)), last_report_filed_on TEXT CHECK (last_report_filed_on IS NULL OR (length(last_report_filed_on) = 10 AND last_report_filed_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')),
    CHECK (result != 'passed' OR (registry_name IS NOT NULL AND registry_filing_id IS NOT NULL
      AND filing_key IS NOT NULL AND registry_status IS NOT NULL AND formation_date IS NOT NULL
      AND registered_agent IS NOT NULL AND existence_evidence_sha256 IS NOT NULL
      AND control_evidence_sha256 IS NOT NULL AND control_evidence_kind IS NOT NULL)),
    CHECK (result = 'passed' OR reason IS NOT NULL),
    CHECK (result != 'failed' OR reason_code IS NOT NULL)
  );
CREATE INDEX idx_company_checks_company ON company_checks(company_id, check_id);
CREATE INDEX idx_company_checks_filing_key
    ON company_checks(filing_key) WHERE filing_key IS NOT NULL;
CREATE TRIGGER trg_company_checks_no_update
  BEFORE UPDATE ON company_checks
  BEGIN
    SELECT RAISE(ABORT, 'company_checks is append-only');
  END;
CREATE TRIGGER trg_company_checks_no_delete
  BEFORE DELETE ON company_checks
  BEGIN
    SELECT RAISE(ABORT, 'company_checks is append-only');
  END;
CREATE TRIGGER trg_company_checks_no_replace
  BEFORE INSERT ON company_checks FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM company_checks WHERE check_id = NEW.check_id)
  BEGIN
    SELECT RAISE(ABORT, 'company_checks is append-only');
  END;
CREATE TRIGGER trg_company_checks_next_id
  BEFORE INSERT ON company_checks FOR EACH ROW
  WHEN NEW.check_id > (SELECT IFNULL(MAX(check_id), 0) FROM company_checks) + 1
  BEGIN
    SELECT RAISE(ABORT, 'company_checks: ids are assigned in order');
  END;
CREATE TABLE guardian_identity_checks (
    check_id              INTEGER PRIMARY KEY AUTOINCREMENT CHECK (check_id > 0),
    nullifier             TEXT,
    tenant_id             TEXT NOT NULL,
    provider              TEXT NOT NULL CHECK (provider IN ('stripe', 'persona', 'sumsub', 'sandbox')),
    provider_ref          TEXT NOT NULL,
    subject               TEXT,
    status                TEXT NOT NULL
      CHECK (status IN ('started', 'passed', 'failed', 'needs_review', 'revoked')),
    supersedes_check_id   INTEGER,
    started_at            INTEGER NOT NULL,
    completed_at          INTEGER,
    expires_at            INTEGER,
    name_first_ciphertext BLOB,
    name_first_iv         BLOB,
    name_last_ciphertext  BLOB,
    name_last_iv          BLOB,
    name_full_ciphertext  BLOB,
    name_full_iv          BLOB,
    name_key_id           TEXT,
    name_hmac             TEXT,
    names_erased_at       INTEGER,
    document_country      TEXT CHECK (document_country IS NULL OR length(document_country) = 3),
    document_type         TEXT CHECK (document_type IS NULL
      OR document_type IN ('passport', 'identity_card', 'driving_licence')),
    document_expired      INTEGER CHECK (document_expired IS NULL OR document_expired IN (0, 1)),
    liveness              TEXT CHECK (liveness IS NULL OR liveness IN ('passed', 'failed', 'not_run')),
    watchlist             TEXT CHECK (watchlist IS NULL OR watchlist IN ('clear', 'hit', 'not_run')),
    review_reasons        TEXT CHECK (review_reasons IS NULL OR json_valid(review_reasons)),
    environment           TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
    synthetic             INTEGER NOT NULL CHECK (synthetic IN (0, 1)),
    operator              TEXT,
    operator_os_user      TEXT,
    created_at            TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (status != 'passed' OR (completed_at IS NOT NULL AND expires_at IS NOT NULL
      AND document_country IS NOT NULL AND watchlist IS NOT NULL AND name_hmac IS NOT NULL
      AND (names_erased_at IS NOT NULL OR name_first_ciphertext IS NOT NULL))),
    CHECK (status NOT IN ('failed', 'revoked') OR name_first_ciphertext IS NULL),
    CHECK (status NOT IN ('passed', 'failed', 'needs_review') OR completed_at IS NOT NULL)
  );
CREATE INDEX idx_guardian_identity_checks_tenant
    ON guardian_identity_checks(tenant_id, check_id);
CREATE INDEX idx_guardian_identity_checks_nullifier
    ON guardian_identity_checks(nullifier) WHERE nullifier IS NOT NULL;
CREATE INDEX idx_guardian_identity_checks_hmac
    ON guardian_identity_checks(name_hmac, document_country) WHERE name_hmac IS NOT NULL;
CREATE TRIGGER trg_guardian_identity_checks_erase_only
  BEFORE UPDATE ON guardian_identity_checks FOR EACH ROW
  WHEN NOT (OLD.names_erased_at IS NULL AND NEW.names_erased_at IS NOT NULL
    AND NEW.name_first_ciphertext IS NULL AND NEW.name_last_ciphertext IS NULL
    AND NEW.name_full_ciphertext IS NULL
    AND NEW.check_id IS OLD.check_id
    AND NEW.nullifier IS OLD.nullifier
    AND NEW.tenant_id IS OLD.tenant_id
    AND NEW.provider IS OLD.provider
    AND NEW.provider_ref IS OLD.provider_ref
    AND NEW.subject IS OLD.subject
    AND NEW.status IS OLD.status
    AND NEW.supersedes_check_id IS OLD.supersedes_check_id
    AND NEW.started_at IS OLD.started_at
    AND NEW.completed_at IS OLD.completed_at
    AND NEW.expires_at IS OLD.expires_at
    AND NEW.name_first_iv IS OLD.name_first_iv
    AND NEW.name_last_iv IS OLD.name_last_iv
    AND NEW.name_full_iv IS OLD.name_full_iv
    AND NEW.name_key_id IS OLD.name_key_id
    AND NEW.name_hmac IS OLD.name_hmac
    AND NEW.document_country IS OLD.document_country
    AND NEW.document_type IS OLD.document_type
    AND NEW.document_expired IS OLD.document_expired
    AND NEW.liveness IS OLD.liveness
    AND NEW.watchlist IS OLD.watchlist
    AND NEW.review_reasons IS OLD.review_reasons
    AND NEW.environment IS OLD.environment
    AND NEW.synthetic IS OLD.synthetic
    AND NEW.operator IS OLD.operator
    AND NEW.operator_os_user IS OLD.operator_os_user
    AND NEW.created_at IS OLD.created_at)
  BEGIN
    SELECT RAISE(ABORT, 'guardian_identity_checks: only the erasure of names may update a row');
  END;
CREATE TRIGGER trg_guardian_identity_checks_no_delete
  BEFORE DELETE ON guardian_identity_checks
  BEGIN
    SELECT RAISE(ABORT, 'guardian_identity_checks is append-only');
  END;
CREATE TRIGGER trg_guardian_identity_checks_no_replace
  BEFORE INSERT ON guardian_identity_checks FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM guardian_identity_checks WHERE check_id = NEW.check_id)
  BEGIN
    SELECT RAISE(ABORT, 'guardian_identity_checks is append-only');
  END;
CREATE TRIGGER trg_guardian_identity_checks_next_id
  BEFORE INSERT ON guardian_identity_checks FOR EACH ROW
  WHEN NEW.check_id > (SELECT IFNULL(MAX(check_id), 0) FROM guardian_identity_checks) + 1
  BEGIN
    SELECT RAISE(ABORT, 'guardian_identity_checks: ids are assigned in order');
  END;
CREATE TABLE identity_check_events (
    event_id          INTEGER PRIMARY KEY AUTOINCREMENT CHECK (event_id > 0),
    check_id          INTEGER NOT NULL,
    kind              TEXT NOT NULL CHECK (kind IN ('recorded', 'accepted', 'refused', 'revoked',
                        'name_corrected', 'names_erased')),
    at                INTEGER NOT NULL,
    actor             TEXT NOT NULL,
    actor_os_user     TEXT,
    reason_code       TEXT,
    reason            TEXT,
    provider          TEXT,
    provider_event_id TEXT,
    created_at        TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
CREATE INDEX idx_identity_check_events_check
    ON identity_check_events(check_id, event_id);
CREATE UNIQUE INDEX idx_identity_check_events_provider_event
    ON identity_check_events(provider, provider_event_id) WHERE provider_event_id IS NOT NULL;
CREATE TRIGGER trg_identity_check_events_no_update
  BEFORE UPDATE ON identity_check_events
  BEGIN
    SELECT RAISE(ABORT, 'identity_check_events is append-only');
  END;
CREATE TRIGGER trg_identity_check_events_no_delete
  BEFORE DELETE ON identity_check_events
  BEGIN
    SELECT RAISE(ABORT, 'identity_check_events is append-only');
  END;
CREATE TRIGGER trg_identity_check_events_no_replace
  BEFORE INSERT ON identity_check_events FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM identity_check_events
                WHERE event_id = NEW.event_id
                   OR (provider = NEW.provider AND provider_event_id = NEW.provider_event_id))
  BEGIN
    SELECT RAISE(ABORT, 'identity_check_events is append-only');
  END;
CREATE TRIGGER trg_identity_check_events_next_id
  BEFORE INSERT ON identity_check_events FOR EACH ROW
  WHEN NEW.event_id > (SELECT IFNULL(MAX(event_id), 0) FROM identity_check_events) + 1
  BEGIN
    SELECT RAISE(ABORT, 'identity_check_events: ids are assigned in order');
  END;
CREATE TABLE identity_sessions (
    session_id             TEXT PRIMARY KEY,  -- our id, 32 lower-case hex: the client_reference_id
    tenant_id              TEXT NOT NULL,
    nullifier              TEXT,
    provider               TEXT NOT NULL CHECK (provider IN ('stripe')),
    provider_ref           TEXT NOT NULL UNIQUE,  -- vs_ id
    environment            TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
    livemode               INTEGER NOT NULL CHECK (livemode IN (0, 1)),
    return_path            TEXT NOT NULL,
    created_at             INTEGER NOT NULL,
    started_check_id       INTEGER NOT NULL,  -- the started row of guardian_identity_checks
    completed_check_id     INTEGER,  -- the passed, failed or needs_review row; NULL while open
    closed_at              INTEGER,  -- set with completed_check_id, or on abandon
    last_status            TEXT CHECK (last_status IS NULL
      OR last_status IN ('requires_input', 'processing', 'verified', 'canceled')),
    last_error_code        TEXT,
    last_read_at           INTEGER,
    failed_attempts        INTEGER NOT NULL DEFAULT 0,
    report_id              TEXT,  -- vr_ id: the last read's while open, the close's once closed
    screen_pending_since   INTEGER,  -- a verified session whose screen errored
    dob_unavailable        INTEGER NOT NULL DEFAULT 0,
    typed_first_ciphertext BLOB,
    typed_first_iv         BLOB,
    typed_last_ciphertext  BLOB,
    typed_last_iv          BLOB,
    typed_key_id           TEXT,
    typed_erased_at        INTEGER,
    redact_due_at          INTEGER,
    redaction_requested_at INTEGER,
    redacted_at            INTEGER,
    updated_at             INTEGER NOT NULL
  );
CREATE INDEX idx_identity_sessions_tenant_open
    ON identity_sessions(tenant_id, created_at) WHERE closed_at IS NULL;
CREATE UNIQUE INDEX idx_identity_sessions_one_open
    ON identity_sessions(tenant_id) WHERE closed_at IS NULL;
CREATE INDEX idx_identity_sessions_redact
    ON identity_sessions(redact_due_at) WHERE redact_due_at IS NOT NULL AND redacted_at IS NULL;
CREATE TABLE guardian_residence_declarations (
    declaration_id  INTEGER PRIMARY KEY AUTOINCREMENT CHECK (declaration_id > 0),
    tenant_id       TEXT NOT NULL,                 -- the Guardian Wallet, lower case
    nullifier       TEXT,                          -- of the tenant's World row for the guardian action, at that moment
    country         TEXT NOT NULL CHECK (length(country) = 3 AND country = upper(country)),   -- ISO 3166-1 alpha-3
    region          TEXT CHECK (region IS NULL OR (length(region) = 2 AND region = upper(region))),
    served          INTEGER NOT NULL CHECK (served IN (0, 1)),   -- by the scope of the build that took it
    wording_version TEXT NOT NULL CHECK (length(wording_version) BETWEEN 1 AND 100),
    notice_version  TEXT CHECK (notice_version IS NULL OR length(notice_version) BETWEEN 1 AND 100),
    environment     TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
    declared_at     INTEGER NOT NULL,              -- unix MILLISECONDS, as the identity rows
    created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ((country = 'USA') = (region IS NOT NULL))
  );
CREATE INDEX idx_guardian_residence_tenant
    ON guardian_residence_declarations(tenant_id, declaration_id);
CREATE TRIGGER trg_guardian_residence_declarations_no_update
  BEFORE UPDATE ON guardian_residence_declarations
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_declarations is append-only');
  END;
CREATE TRIGGER trg_guardian_residence_declarations_no_delete
  BEFORE DELETE ON guardian_residence_declarations
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_declarations is append-only');
  END;
CREATE TRIGGER trg_guardian_residence_declarations_no_replace
  BEFORE INSERT ON guardian_residence_declarations FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM guardian_residence_declarations
                WHERE declaration_id = NEW.declaration_id)
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_declarations is append-only');
  END;
CREATE TRIGGER trg_guardian_residence_declarations_next_id
  BEFORE INSERT ON guardian_residence_declarations FOR EACH ROW
  WHEN NEW.declaration_id >
    (SELECT IFNULL(MAX(declaration_id), 0) FROM guardian_residence_declarations) + 1
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_declarations: ids are assigned in order');
  END;
CREATE TABLE guardian_residence_decisions (
    decision_id      INTEGER PRIMARY KEY AUTOINCREMENT CHECK (decision_id > 0),
    tenant_id        TEXT NOT NULL,
    declaration_id   INTEGER NOT NULL,              -- the tenant's latest declaration when the operator decided (--expect-latest)
    decision         TEXT NOT NULL CHECK (decision IN ('accepted', 'refused')),
    reason           TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
    operator         TEXT NOT NULL,
    operator_os_user TEXT,
    decided_at       INTEGER NOT NULL,              -- unix MILLISECONDS
    created_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
CREATE INDEX idx_guardian_residence_decisions_tenant
    ON guardian_residence_decisions(tenant_id, decision_id);
CREATE TRIGGER trg_guardian_residence_decisions_no_update
  BEFORE UPDATE ON guardian_residence_decisions
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_decisions is append-only');
  END;
CREATE TRIGGER trg_guardian_residence_decisions_no_delete
  BEFORE DELETE ON guardian_residence_decisions
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_decisions is append-only');
  END;
CREATE TRIGGER trg_guardian_residence_decisions_no_replace
  BEFORE INSERT ON guardian_residence_decisions FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM guardian_residence_decisions WHERE decision_id = NEW.decision_id)
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_decisions is append-only');
  END;
CREATE TRIGGER trg_guardian_residence_decisions_next_id
  BEFORE INSERT ON guardian_residence_decisions FOR EACH ROW
  WHEN NEW.decision_id >
    (SELECT IFNULL(MAX(decision_id), 0) FROM guardian_residence_decisions) + 1
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_decisions: ids are assigned in order');
  END;
CREATE TABLE guardian_residence_exceptions (
    exception_id     INTEGER PRIMARY KEY AUTOINCREMENT CHECK (exception_id > 0),
    tenant_id        TEXT NOT NULL,                 -- the Guardian Wallet, lower case
    country          TEXT NOT NULL CHECK (length(country) = 3 AND country = upper(country)),   -- ISO 3166-1 alpha-3
    region           TEXT CHECK (region IS NULL OR (length(region) = 2 AND region = upper(region))),
    act              TEXT NOT NULL CHECK (act IN ('granted', 'withdrawn')),
    reason           TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
    operator         TEXT NOT NULL,
    operator_os_user TEXT,
    environment      TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
    decided_at       INTEGER NOT NULL,              -- unix MILLISECONDS
    created_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ((country = 'USA') = (region IS NOT NULL))
  );
CREATE INDEX idx_guardian_residence_exceptions_tenant
    ON guardian_residence_exceptions(tenant_id, exception_id);
CREATE TRIGGER trg_guardian_residence_exceptions_no_update
  BEFORE UPDATE ON guardian_residence_exceptions
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_exceptions is append-only');
  END;
CREATE TRIGGER trg_guardian_residence_exceptions_no_delete
  BEFORE DELETE ON guardian_residence_exceptions
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_exceptions is append-only');
  END;
CREATE TRIGGER trg_guardian_residence_exceptions_no_replace
  BEFORE INSERT ON guardian_residence_exceptions FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM guardian_residence_exceptions WHERE exception_id = NEW.exception_id)
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_exceptions is append-only');
  END;
CREATE TRIGGER trg_guardian_residence_exceptions_next_id
  BEFORE INSERT ON guardian_residence_exceptions FOR EACH ROW
  WHEN NEW.exception_id >
    (SELECT IFNULL(MAX(exception_id), 0) FROM guardian_residence_exceptions) + 1
  BEGIN
    SELECT RAISE(ABORT, 'guardian_residence_exceptions: ids are assigned in order');
  END;
CREATE TABLE scheduled_job_runs (
    name                 TEXT PRIMARY KEY,
    last_run_at          INTEGER NOT NULL,
    last_ok              INTEGER NOT NULL CHECK (last_ok IN (0, 1)),
    consecutive_failures INTEGER NOT NULL CHECK (consecutive_failures >= 0),
    updated_at           INTEGER NOT NULL
  );
CREATE TABLE email_outbox (
    email_id            TEXT PRIMARY KEY,
    kind                TEXT NOT NULL CHECK (kind IN ('filing_landed', 'waitlist_confirm',
                          'invite_code', 'identity_link', 'contact_upsert',
                          'grant_signature_notice', 'grant_change_notice',
                          'legal_body_change_notice')),
    subject_ref         TEXT,
    idempotency_key     TEXT NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 1 AND 256),
    to_address          TEXT CHECK (to_address IS NULL OR to_address != ''),
    subject             TEXT,
    text                TEXT,
    html                TEXT,
    status              TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'failed')),
    attempts            INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_attempt_at     INTEGER,
    provider_message_id TEXT,
    delivery_state      TEXT CHECK (delivery_state IS NULL OR delivery_state IN ('delivered',
                          'delayed', 'bounced', 'complained', 'failed', 'suppressed')),
    delivery_at         INTEGER,
    last_error          TEXT,
    created_at          INTEGER NOT NULL,
    sent_at             INTEGER,
    failed_at           INTEGER,
    CHECK (kind = 'contact_upsert' OR subject IS NOT NULL),
    CHECK (kind != 'contact_upsert' OR (subject IS NULL AND text IS NULL AND html IS NULL)),
    CHECK ((status = 'pending') = (to_address IS NOT NULL)),
    CHECK (status = 'sent' OR kind = 'contact_upsert' OR (text IS NOT NULL AND html IS NOT NULL)),
    CHECK (status != 'sent' OR (to_address IS NULL AND text IS NULL AND html IS NULL)),
    CHECK ((status = 'pending') = (next_attempt_at IS NOT NULL)),
    CHECK ((status = 'sent') = (provider_message_id IS NOT NULL)),
    CHECK ((status = 'sent') = (sent_at IS NOT NULL)),
    CHECK ((status = 'failed') = (failed_at IS NOT NULL)),
    CHECK (delivery_state IS NULL OR status = 'sent'),
    CHECK ((delivery_state IS NULL) = (delivery_at IS NULL))
  );
CREATE INDEX idx_email_outbox_due ON email_outbox(status, next_attempt_at);
CREATE INDEX idx_email_outbox_failed ON email_outbox(failed_at)
    WHERE failed_at IS NOT NULL;
CREATE INDEX idx_email_outbox_provider_message
    ON email_outbox(provider_message_id) WHERE provider_message_id IS NOT NULL;
CREATE TABLE email_delivery_orphans (
    provider_message_id TEXT NOT NULL,
    state               TEXT NOT NULL CHECK (state IN ('delivered', 'delayed', 'bounced',
                          'complained', 'failed', 'suppressed')),
    event_at            INTEGER NOT NULL,
    received_at         INTEGER NOT NULL,
    PRIMARY KEY (provider_message_id, state)
  );
CREATE INDEX idx_email_delivery_orphans_received
    ON email_delivery_orphans(received_at);
CREATE TABLE guardian_emails (
    tenant_id      TEXT PRIMARY KEY,                   -- the Guardian Wallet, lower case
    email          TEXT NOT NULL CHECK (length(email) BETWEEN 3 AND 254),
    version        INTEGER NOT NULL CHECK (version >= 1),   -- 1 at the first recording, plus one at each change
    recorded_at    INTEGER NOT NULL,                   -- unix seconds
    previous_email TEXT,
    previous_until INTEGER,                            -- unix seconds
    CHECK ((previous_email IS NULL) = (previous_until IS NULL))
  ) WITHOUT ROWID;
CREATE TRIGGER trg_guardian_emails_first_recording
  BEFORE INSERT ON guardian_emails FOR EACH ROW
  WHEN NEW.version IS NOT 1 OR NEW.previous_email IS NOT NULL
    OR EXISTS (SELECT 1 FROM guardian_emails WHERE tenant_id = NEW.tenant_id)
  BEGIN
    SELECT RAISE(ABORT, 'guardian_emails: a row is the first recording of a Guardian, version 1 with no previous address');
  END;
CREATE TRIGGER trg_guardian_emails_next_version
  BEFORE UPDATE ON guardian_emails FOR EACH ROW
  WHEN NEW.tenant_id IS NOT OLD.tenant_id
    OR NOT (NEW.version IS OLD.version + 1
      OR (NEW.version IS OLD.version AND NEW.email IS OLD.email
        AND NEW.recorded_at IS OLD.recorded_at AND OLD.previous_email IS NOT NULL
        AND NEW.previous_email IS NULL AND NEW.previous_until IS NULL))
  BEGIN
    SELECT RAISE(ABORT, 'guardian_emails: a change keeps the Guardian and moves the version by one; a clear drops the previous address and changes nothing else');
  END;
CREATE TRIGGER trg_guardian_emails_no_delete
  BEFORE DELETE ON guardian_emails
  BEGIN
    SELECT RAISE(ABORT, 'guardian_emails: a recorded address is replaced, never deleted');
  END;
CREATE TABLE oa_anchors (
      entity_key    TEXT NOT NULL,
      version       INTEGER NOT NULL,
      manifest_hash TEXT NOT NULL,
      state         TEXT NOT NULL CHECK (state IN
                    ('pending','scheduled','executed','vetoed','superseded','failed')),
      schedule_tx   TEXT, execute_tx TEXT,
      executable_at INTEGER,
      attempt       INTEGER NOT NULL DEFAULT 0,
      error         TEXT,
      -- Backoff for a cycle parked WITHOUT burning an attempt (PR 3, the parkFormationStep rule).
      -- A transport failure on a broadcast or a receipt read tells us nothing about whether the
      -- amendment is going through, so it must never count toward abandonment; the interval
      -- itself is then the row's only memory of how many times this has happened. Two scalars
      -- rather than formation_requests' detail blob: there are exactly two numbers, and a JSON
      -- parse per row per tick buys nothing.
      retry_interval_ms INTEGER,
      next_retry_at     INTEGER,
      created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (entity_key, version)
    );
CREATE INDEX idx_oa_anchors_state ON oa_anchors(state, entity_key, version);
CREATE TABLE doola_webhook_events (
      event_id TEXT PRIMARY KEY, event_name TEXT NOT NULL,
      provider_ref TEXT, payload TEXT NOT NULL,
      received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, processed_at TEXT
    );
CREATE INDEX idx_doola_events_pending ON doola_webhook_events(processed_at)
      WHERE processed_at IS NULL;
CREATE TABLE formation_parties (
      party_id   TEXT PRIMARY KEY,
      entity_key TEXT UNIQUE,      -- NULL until the party is bound to an entity at onboard
      tenant_id  TEXT NOT NULL,
      -- The PII columns are NULLABLE, and that is the point: ERASURE (§3, audit H7) sets every
      -- one of them to NULL and stamps deleted_at, keeping only the handle, the owner and the
      -- dates so the erasure itself stays auditable. A NOT NULL here would force the sweeper to
      -- overwrite personal data with a sentinel string instead of removing it — "erased" has to
      -- mean the column holds nothing, not that it holds something else.
      legal_first_name TEXT, legal_last_name TEXT,
      email TEXT, phone TEXT,
      line1 TEXT, line2 TEXT, city TEXT,
      region TEXT,
      postal_code TEXT, country TEXT,   -- ISO-3
      -- A clearly-labeled sandbox fixture rather than a real natural person (§3, audit H7).
      synthetic INTEGER NOT NULL DEFAULT 0,
      -- The COMPANY this identity was spent on (2026-08-26 §2). A party row is SINGLE-USE: once
      -- bound it is never reusable, and a second company needs a second row with its own intake,
      -- its own SSN capture and its own erasure clocks. UNIQUE lives in an index rather than
      -- inline, because ALTER TABLE ADD COLUMN cannot add a UNIQUE constraint and both the fresh
      -- and the upgraded database must end up with the same keys.
      company_id TEXT,
      -- SSN (2026-08-26 §4): AES-256-GCM ciphertext, its 12-byte IV, and the key id so a
      -- PREVIOUS key is SELECTED rather than trial-decrypted. Written by A2; the columns exist
      -- now so the erasure statement below is complete from the day the first one is written.
      ssn_ciphertext BLOB, ssn_iv BLOB, ssn_key_id TEXT, ssn_deleted_at TEXT,
      -- WHEN the SSN was captured, which is what the 7-day clock actually runs from (§4.6a).
      -- NOT the company's created_at: the §4.7 edit-and-retry captures a NEW number onto a
      -- company that may be days old, and a clock keyed to the company would erase it on the
      -- next sweep — deleting, within minutes, a number a caller had just been asked for.
      ssn_captured_at TEXT,
      -- WHY this row holds no SSN: provider_persisted | terminal | ttl | intake_reopened. It is
      -- written by every erase path, and it is read by code rather than only by an operator: a
      -- filing that finds the SSN gone needs to know what took it.
      ssn_erased_reason TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      deleted_at TEXT,
      -- When the guardian consented to marketing email, in unix milliseconds; NULL = no consent.
      -- Written at intake on a production door only, never edited, cleared by the erasure.
      marketing_consent_at INTEGER
    );
CREATE TABLE meta (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
CREATE UNIQUE INDEX idx_entities_public_id ON entities(public_id);
CREATE INDEX idx_formation_parties_tenant ON formation_parties(tenant_id);
CREATE UNIQUE INDEX idx_formation_parties_company
    ON formation_parties(company_id);
CREATE INDEX idx_formation_parties_ssn_held
    ON formation_parties(company_id) WHERE ssn_ciphertext IS NOT NULL;
CREATE UNIQUE INDEX idx_payments_ledger_network_ref ON payments_ledger(network, batch_ref) WHERE network IS NOT NULL;
CREATE INDEX idx_entities_company ON entities(company_id) WHERE company_id IS NOT NULL;
CREATE TRIGGER trg_entities_company_write_once
    BEFORE UPDATE OF company_id ON entities
    FOR EACH ROW WHEN OLD.company_id IS NOT NULL AND NEW.company_id IS NOT OLD.company_id
    BEGIN
      SELECT RAISE(ABORT, 'entities.company_id is WRITE-ONCE: this entity is already attached to a company, and its anchored manifest publishes that company id on chain');
    END;
CREATE INDEX idx_oa_anchors_entity_updated ON oa_anchors(entity_key, updated_at);
CREATE INDEX idx_formation_poll_due ON formation_requests(next_poll_at, company_id);
CREATE UNIQUE INDEX idx_documents_company_provider ON documents(company_id, provider_doc_id);
CREATE INDEX idx_documents_entity ON documents(entity_key);
CREATE INDEX idx_documents_company ON documents(company_id);
CREATE TABLE controller_role_ledger (
      controller   TEXT    NOT NULL,
      chain_id     INTEGER NOT NULL,
      cursor_block INTEGER NOT NULL,
      holders_json TEXT    NOT NULL,
      deploy_tx    TEXT,
      deploy_block INTEGER,
      PRIMARY KEY (controller, chain_id)
    );
CREATE TABLE legal_bodies (
    legal_body_id TEXT PRIMARY KEY NOT NULL CHECK (typeof(legal_body_id) = 'text'
      AND length(CAST(legal_body_id AS BLOB)) = 39 AND length(legal_body_id) = 39
      AND substr(legal_body_id, 1, 3) = 'lb_'),
    public_id TEXT NOT NULL UNIQUE CHECK (typeof(public_id) = 'text'
      AND length(CAST(public_id AS BLOB)) = 36 AND length(public_id) = 36),
    tenant_id TEXT NOT NULL CHECK (typeof(tenant_id) = 'text' AND length(CAST(tenant_id AS BLOB)) = length(tenant_id)
      AND ((length(tenant_id) = 42 AND substr(tenant_id, 1, 2) = '0x'
            AND substr(tenant_id, 3) NOT GLOB '*[^0-9a-fA-F]*')
        OR (length(tenant_id) = 37 AND substr(tenant_id, 1, 5) = 'acct_'
            AND substr(tenant_id, 6) NOT GLOB '*[^0-9a-f]*'))),
    company_id TEXT NOT NULL REFERENCES companies(company_id),
    chain_id INTEGER NOT NULL CHECK (typeof(chain_id) = 'integer' AND chain_id > 0),
    factory TEXT NOT NULL CHECK (typeof(factory) = 'text' AND length(CAST(factory AS BLOB)) = 42 AND length(factory) = 42
      AND substr(factory, 1, 2) = '0x' AND substr(factory, 3) NOT GLOB '*[^0-9a-fA-F]*'),
    guardian TEXT NOT NULL CHECK (typeof(guardian) = 'text' AND length(CAST(guardian AS BLOB)) = 42 AND length(guardian) = 42
      AND substr(guardian, 1, 2) = '0x' AND substr(guardian, 3) NOT GLOB '*[^0-9a-fA-F]*'),
    amendment_delay INTEGER NOT NULL CHECK (typeof(amendment_delay) = 'integer')
      CHECK (amendment_delay BETWEEN 172800 AND 2592000),
    oa_manifest_hash TEXT CHECK (oa_manifest_hash IS NULL OR (typeof(oa_manifest_hash) = 'text' AND length(CAST(oa_manifest_hash AS BLOB)) = 66 AND length(oa_manifest_hash) = 66
      AND substr(oa_manifest_hash, 1, 2) = '0x' AND substr(oa_manifest_hash, 3) NOT GLOB '*[^0-9a-f]*')),
    oa_manifest_version INTEGER CHECK (oa_manifest_version IS NULL
      OR (typeof(oa_manifest_version) = 'integer' AND oa_manifest_version >= 1)),
    agent_id TEXT CHECK (agent_id IS NULL OR (typeof(agent_id) = 'text'
      AND length(CAST(agent_id AS BLOB)) = length(agent_id) AND length(agent_id) BETWEEN 1 AND 78
      AND agent_id NOT GLOB '*[^0-9]*' AND (agent_id = '0' OR substr(agent_id, 1, 1) != '0'))),
    identity_owner TEXT CHECK (identity_owner IS NULL OR (typeof(identity_owner) = 'text' AND length(CAST(identity_owner AS BLOB)) = 42 AND length(identity_owner) = 42
      AND substr(identity_owner, 1, 2) = '0x' AND substr(identity_owner, 3) NOT GLOB '*[^0-9a-fA-F]*')),
    link_digest TEXT CHECK (link_digest IS NULL OR (typeof(link_digest) = 'text' AND length(CAST(link_digest AS BLOB)) = 66 AND length(link_digest) = 66
      AND substr(link_digest, 1, 2) = '0x' AND substr(link_digest, 3) NOT GLOB '*[^0-9a-f]*')),
    link_deadline INTEGER CHECK (link_deadline IS NULL OR (typeof(link_deadline) = 'integer' AND link_deadline BETWEEN 1 AND 99999999999)),
    link_signature TEXT CHECK (link_signature IS NULL OR (typeof(link_signature) = 'text'
      AND length(CAST(link_signature AS BLOB)) = length(link_signature)
      AND length(link_signature) >= 2 AND length(link_signature) % 2 = 0
      AND substr(link_signature, 1, 2) = '0x' AND substr(link_signature, 3) NOT GLOB '*[^0-9a-f]*')),
    body_address TEXT CHECK (body_address IS NULL OR (typeof(body_address) = 'text' AND length(CAST(body_address AS BLOB)) = 42 AND length(body_address) = 42
      AND substr(body_address, 1, 2) = '0x' AND substr(body_address, 3) NOT GLOB '*[^0-9a-fA-F]*')),
    create_tx_hash TEXT CHECK (create_tx_hash IS NULL OR (typeof(create_tx_hash) = 'text' AND length(CAST(create_tx_hash AS BLOB)) = 66 AND length(create_tx_hash) = 66
      AND substr(create_tx_hash, 1, 2) = '0x' AND substr(create_tx_hash, 3) NOT GLOB '*[^0-9a-f]*')),
    deployed_at INTEGER CHECK (deployed_at IS NULL OR (typeof(deployed_at) = 'integer' AND deployed_at BETWEEN 1 AND 99999999999)),
    binding_state TEXT NOT NULL DEFAULT 'draft'
      CHECK (binding_state IN ('draft','reserved','deployed','linked','broken','lapsed','superseded',
                               'abandoned')),
    pointer_seen_at INTEGER CHECK (pointer_seen_at IS NULL OR (typeof(pointer_seen_at) = 'integer' AND pointer_seen_at BETWEEN 1 AND 99999999999)),
    next_binding_check_at INTEGER CHECK (next_binding_check_at IS NULL
      OR (typeof(next_binding_check_at) = 'integer' AND next_binding_check_at >= 0)),
    binding_check_interval_ms INTEGER CHECK (binding_check_interval_ms IS NULL
      OR (typeof(binding_check_interval_ms) = 'integer' AND binding_check_interval_ms > 0)),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (rowid > 0),
    CHECK ((oa_manifest_hash IS NULL) = (oa_manifest_version IS NULL)),
    CHECK ((next_binding_check_at IS NULL) = (binding_check_interval_ms IS NULL)),
    CHECK (body_address IS NULL
      OR (lower(body_address) != '0x0000000000000000000000000000000000000000'
          AND lower(body_address) != lower(factory))),
    CHECK (binding_state NOT IN ('draft','abandoned') OR (agent_id IS NULL AND identity_owner IS NULL
      AND link_digest IS NULL AND link_deadline IS NULL AND link_signature IS NULL
      AND body_address IS NULL)),
    CHECK (binding_state IN ('draft','abandoned') OR (
      agent_id IS NOT NULL AND identity_owner IS NOT NULL AND link_digest IS NOT NULL
      AND link_deadline IS NOT NULL AND link_signature IS NOT NULL AND body_address IS NOT NULL
      AND oa_manifest_hash IS NOT NULL)),
    CHECK (binding_state NOT IN ('deployed','linked','broken','superseded')
      OR (create_tx_hash IS NOT NULL AND deployed_at IS NOT NULL)),
    CHECK (deployed_at IS NULL OR binding_state IN ('deployed','linked','broken','superseded')),
    CHECK (create_tx_hash IS NULL OR binding_state NOT IN ('draft','abandoned')),
    CHECK (binding_state != 'linked' OR pointer_seen_at IS NOT NULL),
    CHECK (pointer_seen_at IS NULL OR binding_state IN ('linked','broken','superseded'))
  );
CREATE UNIQUE INDEX idx_legal_bodies_inflight_agent
    ON legal_bodies(chain_id, factory, agent_id) WHERE binding_state IN ('reserved','deployed');
CREATE UNIQUE INDEX idx_legal_bodies_linked_agent
    ON legal_bodies(chain_id, factory, agent_id) WHERE binding_state = 'linked';
CREATE UNIQUE INDEX idx_legal_bodies_body
    ON legal_bodies(chain_id, lower(body_address)) WHERE body_address IS NOT NULL;
CREATE INDEX idx_legal_bodies_tenant ON legal_bodies(tenant_id, created_at DESC);
CREATE INDEX idx_legal_bodies_company ON legal_bodies(company_id);
CREATE INDEX idx_legal_bodies_binding_due
    ON legal_bodies(next_binding_check_at) WHERE next_binding_check_at IS NOT NULL;
CREATE TRIGGER trg_legal_bodies_write_once
  BEFORE UPDATE ON legal_bodies FOR EACH ROW
  WHEN NEW.rowid IS NOT OLD.rowid
    OR NEW.legal_body_id IS NOT OLD.legal_body_id
    OR NEW.public_id IS NOT OLD.public_id
    OR NEW.tenant_id IS NOT OLD.tenant_id
    OR NEW.company_id IS NOT OLD.company_id
    OR NEW.chain_id IS NOT OLD.chain_id
    OR NEW.factory IS NOT OLD.factory
    OR NEW.guardian IS NOT OLD.guardian
    OR NEW.amendment_delay IS NOT OLD.amendment_delay
    OR NEW.created_at IS NOT OLD.created_at
    OR (OLD.oa_manifest_hash IS NOT NULL AND (NEW.oa_manifest_hash IS NOT OLD.oa_manifest_hash
        OR NEW.oa_manifest_version IS NOT OLD.oa_manifest_version))
    OR (OLD.agent_id IS NOT NULL AND (NEW.agent_id IS NOT OLD.agent_id
        OR NEW.identity_owner IS NOT OLD.identity_owner OR NEW.link_digest IS NOT OLD.link_digest
        OR NEW.link_deadline IS NOT OLD.link_deadline OR NEW.link_signature IS NOT OLD.link_signature
        OR NEW.body_address IS NOT OLD.body_address))
    OR (OLD.deployed_at IS NOT NULL AND (NEW.deployed_at IS NOT OLD.deployed_at
        OR NEW.create_tx_hash IS NOT OLD.create_tx_hash))
  BEGIN
    SELECT RAISE(ABORT, 'legal_bodies: identity, agreement, link and deploy fields are write-once');
  END;
CREATE TRIGGER trg_legal_bodies_transitions
  BEFORE UPDATE OF binding_state ON legal_bodies FOR EACH ROW
  WHEN NEW.binding_state IS NOT OLD.binding_state AND NOT IFNULL((
       (OLD.binding_state = 'draft' AND NEW.binding_state IN ('reserved','abandoned'))
    OR (OLD.binding_state = 'reserved' AND NEW.binding_state IN ('deployed','lapsed'))
    OR (OLD.binding_state = 'deployed' AND NEW.binding_state IN ('linked','superseded'))
    OR (OLD.binding_state = 'linked' AND NEW.binding_state = 'broken')
    OR (OLD.binding_state = 'broken' AND NEW.binding_state IN ('linked','superseded'))
    OR (OLD.binding_state = 'superseded' AND NEW.binding_state = 'linked')), 0)
  BEGIN
    SELECT RAISE(ABORT, 'legal_bodies: illegal binding_state transition');
  END;
CREATE TRIGGER trg_legal_bodies_insert
  BEFORE INSERT ON legal_bodies FOR EACH ROW
  WHEN NEW.binding_state IS NOT 'draft'
    OR EXISTS (SELECT 1 FROM legal_bodies
                WHERE legal_body_id = NEW.legal_body_id OR public_id = NEW.public_id
                   OR rowid = NEW.rowid)
  BEGIN
    SELECT RAISE(ABORT, 'legal_bodies: rows are born draft and never replaced');
  END;
CREATE TRIGGER trg_legal_bodies_company_tenant
  BEFORE INSERT ON legal_bodies FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM companies
                WHERE company_id = NEW.company_id AND tenant_id IS NOT NEW.tenant_id)
  BEGIN
    SELECT RAISE(ABORT, 'legal_bodies: the company belongs to another tenant');
  END;
CREATE TRIGGER trg_legal_bodies_no_delete
  BEFORE DELETE ON legal_bodies
  BEGIN
    SELECT RAISE(ABORT, 'legal_bodies rows are never deleted');
  END;
CREATE TABLE legal_body_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT CHECK (id > 0),
    legal_body_id TEXT NOT NULL REFERENCES legal_bodies(legal_body_id),
    kind TEXT NOT NULL,
    actor TEXT NOT NULL,
    tx_hash TEXT,
    detail TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
CREATE INDEX idx_legal_body_events_body ON legal_body_events(legal_body_id, id);
CREATE TRIGGER trg_legal_body_events_no_update
  BEFORE UPDATE ON legal_body_events
  BEGIN
    SELECT RAISE(ABORT, 'legal_body_events is append-only');
  END;
CREATE TRIGGER trg_legal_body_events_no_delete
  BEFORE DELETE ON legal_body_events
  BEGIN
    SELECT RAISE(ABORT, 'legal_body_events is append-only');
  END;
CREATE TRIGGER trg_legal_body_events_no_replace
  BEFORE INSERT ON legal_body_events FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM legal_body_events WHERE id = NEW.id)
  BEGIN
    SELECT RAISE(ABORT, 'legal_body_events is append-only');
  END;
CREATE TRIGGER trg_legal_body_events_next_id
  BEFORE INSERT ON legal_body_events FOR EACH ROW
  WHEN NEW.id > (SELECT IFNULL(MAX(id), 0) FROM legal_body_events) + 1
  BEGIN
    SELECT RAISE(ABORT, 'legal_body_events: ids are assigned in order');
  END;
CREATE TABLE statement_log (
    id                INTEGER PRIMARY KEY AUTOINCREMENT CHECK (id > 0),
    legal_body_id     TEXT NOT NULL REFERENCES legal_bodies(legal_body_id),
    chain_id          INTEGER NOT NULL CHECK (typeof(chain_id) = 'integer' AND chain_id > 0),
    factory           TEXT NOT NULL CHECK (typeof(factory) = 'text' AND length(CAST(factory AS BLOB)) = 42 AND length(factory) = 42
      AND substr(factory, 1, 2) = '0x' AND substr(factory, 3) NOT GLOB '*[^0-9a-fA-F]*'),
    agent_id          TEXT NOT NULL CHECK (typeof(agent_id) = 'text' AND length(CAST(agent_id AS BLOB)) = length(agent_id)
      AND length(agent_id) BETWEEN 1 AND 78 AND agent_id NOT GLOB '*[^0-9]*'
      AND (agent_id = '0' OR substr(agent_id, 1, 1) != '0')),
    agent_wallet      TEXT NOT NULL CHECK (typeof(agent_wallet) = 'text' AND length(CAST(agent_wallet AS BLOB)) = 42 AND length(agent_wallet) = 42
      AND substr(agent_wallet, 1, 2) = '0x' AND substr(agent_wallet, 3) NOT GLOB '*[^0-9a-fA-F]*'),
    attestor          TEXT NOT NULL CHECK (typeof(attestor) = 'text' AND length(CAST(attestor AS BLOB)) = 42 AND length(attestor) = 42
      AND substr(attestor, 1, 2) = '0x' AND substr(attestor, 3) NOT GLOB '*[^0-9a-fA-F]*'),
    standing          TEXT NOT NULL CHECK (standing IN ('pending','active','unknown','inactive')),
    claims_hash       TEXT NOT NULL CHECK (typeof(claims_hash) = 'text' AND length(CAST(claims_hash AS BLOB)) = 66 AND length(claims_hash) = 66
      AND substr(claims_hash, 1, 2) = '0x' AND substr(claims_hash, 3) NOT GLOB '*[^0-9a-f]*'),
    observed_at_block INTEGER NOT NULL
      CHECK (typeof(observed_at_block) = 'integer' AND observed_at_block > 0),
    issued_at         INTEGER NOT NULL CHECK (typeof(issued_at) = 'integer' AND issued_at BETWEEN 1 AND 99999999999),
    evidence          TEXT NOT NULL CHECK (json_valid(evidence)),
    created_at        TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
CREATE INDEX idx_statement_log_body ON statement_log(legal_body_id, id);
CREATE INDEX idx_statement_log_wallet
    ON statement_log(chain_id, factory, lower(agent_wallet))
    WHERE agent_wallet <> '0x0000000000000000000000000000000000000000';
CREATE TRIGGER trg_statement_log_no_update
  BEFORE UPDATE ON statement_log
  BEGIN
    SELECT RAISE(ABORT, 'statement_log is append-only');
  END;
CREATE TRIGGER trg_statement_log_no_delete
  BEFORE DELETE ON statement_log
  BEGIN
    SELECT RAISE(ABORT, 'statement_log is append-only');
  END;
CREATE TRIGGER trg_statement_log_no_replace
  BEFORE INSERT ON statement_log FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM statement_log WHERE id = NEW.id)
  BEGIN
    SELECT RAISE(ABORT, 'statement_log is append-only');
  END;
CREATE TRIGGER trg_statement_log_next_id
  BEFORE INSERT ON statement_log FOR EACH ROW
  WHEN NEW.id > (SELECT IFNULL(MAX(id), 0) FROM statement_log) + 1
  BEGIN
    SELECT RAISE(ABORT, 'statement_log: ids are assigned in order');
  END;
CREATE TABLE agreement_adoptions (
    legal_body_id TEXT PRIMARY KEY NOT NULL REFERENCES legal_bodies(legal_body_id),
    manifest_hash TEXT NOT NULL CHECK (typeof(manifest_hash) = 'text' AND length(CAST(manifest_hash AS BLOB)) = 66 AND length(manifest_hash) = 66
      AND substr(manifest_hash, 1, 2) = '0x' AND substr(manifest_hash, 3) NOT GLOB '*[^0-9a-f]*'),
    text_id       TEXT NOT NULL CHECK (typeof(text_id) = 'text' AND length(text_id) > 0),
    text_version  TEXT NOT NULL CHECK (typeof(text_version) = 'text' AND length(text_version) > 0),
    guardian      TEXT NOT NULL CHECK (typeof(guardian) = 'text' AND length(CAST(guardian AS BLOB)) = 42 AND length(guardian) = 42
      AND substr(guardian, 1, 2) = '0x' AND substr(guardian, 3) NOT GLOB '*[^0-9a-fA-F]*'),
    issued_at     INTEGER NOT NULL CHECK (typeof(issued_at) = 'integer' AND issued_at BETWEEN 1 AND 99999999999),
    signature     TEXT NOT NULL CHECK (typeof(signature) = 'text' AND signature GLOB '0x*'
      AND length(CAST(signature AS BLOB)) = length(signature)
      AND length(signature) BETWEEN 132 AND 131074 AND length(signature) % 2 = 0
      AND substr(signature, 3) NOT GLOB '*[^0-9a-f]*'),
    digest        TEXT NOT NULL CHECK (typeof(digest) = 'text' AND length(CAST(digest AS BLOB)) = 66 AND length(digest) = 66
      AND substr(digest, 1, 2) = '0x' AND substr(digest, 3) NOT GLOB '*[^0-9a-f]*'),
    adopted_at    INTEGER NOT NULL CHECK (typeof(adopted_at) = 'integer' AND adopted_at BETWEEN 1 AND 99999999999),
    created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    statement TEXT CHECK (statement IS NULL OR (typeof(statement) = 'text' AND length(statement) BETWEEN 1 AND 2000)),
    guardian_notice_version TEXT CHECK (guardian_notice_version IS NULL OR length(guardian_notice_version) BETWEEN 1 AND 100),
    agent_id TEXT CHECK (agent_id IS NULL OR (typeof(agent_id) = 'text' AND length(CAST(agent_id AS BLOB)) = length(agent_id)
      AND length(agent_id) BETWEEN 1 AND 78 AND agent_id NOT GLOB '*[^0-9]*'
      AND (agent_id = '0' OR substr(agent_id, 1, 1) != '0'))),
    agent_key TEXT CHECK (agent_key IS NULL OR (typeof(agent_key) = 'text' AND length(CAST(agent_key AS BLOB)) = 42 AND length(agent_key) = 42
      AND substr(agent_key, 1, 2) = '0x' AND substr(agent_key, 3) NOT GLOB '*[^0-9a-fA-F]*')),
    start_version INTEGER CHECK (start_version IS NULL OR (typeof(start_version) = 'integer' AND start_version > 0)),
    implementation TEXT CHECK (implementation IS NULL OR (typeof(implementation) = 'text' AND length(CAST(implementation AS BLOB)) = 42 AND length(implementation) = 42
      AND substr(implementation, 1, 2) = '0x' AND substr(implementation, 3) NOT GLOB '*[^0-9a-fA-F]*')),
    amendment_delay INTEGER CHECK (amendment_delay IS NULL OR (typeof(amendment_delay) = 'integer' AND amendment_delay BETWEEN 172800 AND 2592000)),
    signer_kind   TEXT NOT NULL CHECK (signer_kind IN ('key', 'contract')),
    signature_checked_block INTEGER CHECK (signature_checked_block IS NULL
      OR (typeof(signature_checked_block) = 'integer' AND signature_checked_block > 0)),
    signer_key    TEXT NOT NULL CHECK (typeof(signer_key) = 'text' AND length(CAST(signer_key AS BLOB)) = 42 AND length(signer_key) = 42
      AND substr(signer_key, 1, 2) = '0x' AND substr(signer_key, 3) NOT GLOB '*[^0-9a-fA-F]*'
      AND substr(signer_key, 3) NOT GLOB '*[^0-9a-f]*'
      AND signer_key <> '0x0000000000000000000000000000000000000000'),
    CHECK (rowid > 0),
    CHECK ((signer_kind = 'contract') = (signature_checked_block IS NOT NULL)),
    CHECK (signer_kind = 'contract' OR length(signature) = 132),
    CHECK ((signer_kind = 'key') = (signer_key = lower(guardian))),
    CHECK (signer_kind = 'key' OR agent_key IS NULL OR lower(agent_key) <> signer_key)
  );
CREATE TRIGGER trg_agreement_adoptions_no_update
  BEFORE UPDATE ON agreement_adoptions
  BEGIN
    SELECT RAISE(ABORT, 'agreement_adoptions rows are written once');
  END;
CREATE TRIGGER trg_agreement_adoptions_no_delete
  BEFORE DELETE ON agreement_adoptions
  BEGIN
    SELECT RAISE(ABORT, 'agreement_adoptions rows are written once');
  END;
CREATE TRIGGER trg_agreement_adoptions_no_replace
  BEFORE INSERT ON agreement_adoptions FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM agreement_adoptions
                WHERE legal_body_id = NEW.legal_body_id OR rowid = NEW.rowid)
  BEGIN
    SELECT RAISE(ABORT, 'agreement_adoptions rows are written once');
  END;
CREATE TABLE charter_grants (
    legal_body_id TEXT NOT NULL REFERENCES legal_bodies(legal_body_id),
    grant_number  INTEGER NOT NULL CHECK (typeof(grant_number) = 'integer' AND grant_number >= 1),
    grant_version INTEGER NOT NULL CHECK (typeof(grant_version) = 'integer' AND grant_version >= 1),
    canonical     TEXT NOT NULL CHECK (typeof(canonical) = 'text'
      AND length(CAST(canonical AS BLOB)) = length(canonical) AND length(canonical) BETWEEN 2 AND 4096),
    digest        TEXT NOT NULL CHECK (typeof(digest) = 'text' AND length(CAST(digest AS BLOB)) = 66 AND length(digest) = 66
      AND substr(digest, 1, 2) = '0x' AND substr(digest, 3) NOT GLOB '*[^0-9a-f]*'),
    wording       TEXT NOT NULL CHECK (typeof(wording) = 'text' AND length(wording) BETWEEN 1 AND 40),
    created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (legal_body_id, grant_number, grant_version)
  ) WITHOUT ROWID;
CREATE TRIGGER trg_charter_grants_no_update
  BEFORE UPDATE ON charter_grants
  BEGIN
    SELECT RAISE(ABORT, 'charter_grants is append-only');
  END;
CREATE TRIGGER trg_charter_grants_no_delete
  BEFORE DELETE ON charter_grants
  BEGIN
    SELECT RAISE(ABORT, 'charter_grants is append-only');
  END;
CREATE TRIGGER trg_charter_grants_in_order
  BEFORE INSERT ON charter_grants FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM charter_grants
                WHERE legal_body_id = NEW.legal_body_id
                  AND (grant_number > NEW.grant_number
                    OR (grant_number = NEW.grant_number AND grant_version >= NEW.grant_version)))
  BEGIN
    SELECT RAISE(ABORT, 'charter_grants is append-only: a row comes after the order''s latest, in order');
  END;
CREATE TABLE charter_publications (
    legal_body_id TEXT NOT NULL REFERENCES legal_bodies(legal_body_id),
    manifest_hash TEXT NOT NULL CHECK (typeof(manifest_hash) = 'text' AND length(CAST(manifest_hash AS BLOB)) = 66 AND length(manifest_hash) = 66
      AND substr(manifest_hash, 1, 2) = '0x' AND substr(manifest_hash, 3) NOT GLOB '*[^0-9a-f]*'),
    published_at  INTEGER NOT NULL CHECK (typeof(published_at) = 'integer' AND published_at BETWEEN 1 AND 99999999999),
    created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (legal_body_id, manifest_hash)
  ) WITHOUT ROWID;
CREATE TRIGGER trg_charter_publications_no_update
  BEFORE UPDATE ON charter_publications
  BEGIN
    SELECT RAISE(ABORT, 'charter_publications is written once');
  END;
CREATE TRIGGER trg_charter_publications_no_delete
  BEFORE DELETE ON charter_publications
  BEGIN
    SELECT RAISE(ABORT, 'charter_publications is written once');
  END;
CREATE TRIGGER trg_charter_publications_no_replace
  BEFORE INSERT ON charter_publications FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM charter_publications
                WHERE legal_body_id = NEW.legal_body_id AND manifest_hash = NEW.manifest_hash)
  BEGIN
    SELECT RAISE(ABORT, 'charter_publications is written once');
  END;
CREATE TABLE charter_grant_changes (
    legal_body_id TEXT NOT NULL REFERENCES legal_bodies(legal_body_id),
    grant_number  INTEGER NOT NULL CHECK (typeof(grant_number) = 'integer' AND grant_number >= 1),
    from_version  INTEGER NOT NULL CHECK (typeof(from_version) = 'integer' AND from_version >= 1),
    kind          TEXT NOT NULL CHECK (kind IN ('narrowed', 'revoked')),
    from_digest   TEXT NOT NULL CHECK (typeof(from_digest) = 'text' AND length(CAST(from_digest AS BLOB)) = 66 AND length(from_digest) = 66
      AND substr(from_digest, 1, 2) = '0x' AND substr(from_digest, 3) NOT GLOB '*[^0-9a-f]*'),
    to_digest     TEXT,
    guardian      TEXT NOT NULL CHECK (typeof(guardian) = 'text' AND length(CAST(guardian AS BLOB)) = 42 AND length(guardian) = 42
      AND substr(guardian, 1, 2) = '0x' AND substr(guardian, 3) NOT GLOB '*[^0-9a-fA-F]*'
      AND substr(guardian, 3) NOT GLOB '*[^0-9a-f]*'),
    issued_at     INTEGER NOT NULL CHECK (typeof(issued_at) = 'integer' AND issued_at BETWEEN 1 AND 99999999999),
    signature     TEXT NOT NULL CHECK (typeof(signature) = 'text' AND signature GLOB '0x*'
      AND length(CAST(signature AS BLOB)) = length(signature)
      AND length(signature) BETWEEN 132 AND 131074 AND length(signature) % 2 = 0
      AND substr(signature, 3) NOT GLOB '*[^0-9a-f]*'),
    signed_digest TEXT NOT NULL CHECK (typeof(signed_digest) = 'text' AND length(CAST(signed_digest AS BLOB)) = 66 AND length(signed_digest) = 66
      AND substr(signed_digest, 1, 2) = '0x' AND substr(signed_digest, 3) NOT GLOB '*[^0-9a-f]*'),
    statement     TEXT NOT NULL CHECK (typeof(statement) = 'text'
      AND length(CAST(statement AS BLOB)) = length(statement) AND length(statement) BETWEEN 1 AND 2000),
    changed_at    INTEGER NOT NULL CHECK (typeof(changed_at) = 'integer' AND changed_at BETWEEN 1 AND 99999999999),
    signer_kind   TEXT NOT NULL CHECK (signer_kind IN ('key', 'contract')),
    signature_checked_block INTEGER CHECK (signature_checked_block IS NULL
      OR (typeof(signature_checked_block) = 'integer' AND signature_checked_block > 0)),
    signer_key    TEXT NOT NULL CHECK (typeof(signer_key) = 'text' AND length(CAST(signer_key AS BLOB)) = 42 AND length(signer_key) = 42
      AND substr(signer_key, 1, 2) = '0x' AND substr(signer_key, 3) NOT GLOB '*[^0-9a-fA-F]*'
      AND substr(signer_key, 3) NOT GLOB '*[^0-9a-f]*'
      AND signer_key <> '0x0000000000000000000000000000000000000000'),
    CHECK ((kind = 'narrowed' AND to_digest IS NOT NULL AND (typeof(to_digest) = 'text' AND length(CAST(to_digest AS BLOB)) = 66 AND length(to_digest) = 66
      AND substr(to_digest, 1, 2) = '0x' AND substr(to_digest, 3) NOT GLOB '*[^0-9a-f]*'))
        OR (kind = 'revoked' AND to_digest IS NULL)),
    CHECK ((signer_kind = 'contract') = (signature_checked_block IS NOT NULL)),
    CHECK (signer_kind = 'contract' OR length(signature) = 132),
    CHECK ((signer_kind = 'key') = (signer_key = lower(guardian))),
    PRIMARY KEY (legal_body_id, grant_number, from_version)
  ) WITHOUT ROWID;
CREATE TRIGGER trg_charter_grant_changes_no_update
  BEFORE UPDATE ON charter_grant_changes
  BEGIN
    SELECT RAISE(ABORT, 'charter_grant_changes is append-only');
  END;
CREATE TRIGGER trg_charter_grant_changes_no_delete
  BEFORE DELETE ON charter_grant_changes
  BEGIN
    SELECT RAISE(ABORT, 'charter_grant_changes is append-only');
  END;
CREATE TRIGGER trg_charter_grant_changes_no_replace
  BEFORE INSERT ON charter_grant_changes FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM charter_grant_changes
                WHERE legal_body_id = NEW.legal_body_id AND grant_number = NEW.grant_number
                  AND from_version = NEW.from_version)
  BEGIN
    SELECT RAISE(ABORT, 'charter_grant_changes is append-only: a version of a grant is changed once');
  END;
CREATE TRIGGER trg_charter_grant_changes_not_after_revocation
  BEFORE INSERT ON charter_grant_changes FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM charter_grant_changes
                WHERE legal_body_id = NEW.legal_body_id AND grant_number = NEW.grant_number
                  AND kind = 'revoked')
  BEGIN
    SELECT RAISE(ABORT, 'charter_grant_changes: a revoked grant takes no further change');
  END;
CREATE TRIGGER trg_charter_grant_changes_revoke_latest
  BEFORE INSERT ON charter_grant_changes FOR EACH ROW
  WHEN NEW.kind = 'revoked' AND (
    NOT EXISTS (SELECT 1 FROM charter_grants
                 WHERE legal_body_id = NEW.legal_body_id AND grant_number = NEW.grant_number
                   AND grant_version = NEW.from_version AND digest = NEW.from_digest)
    OR EXISTS (SELECT 1 FROM charter_grants
                WHERE legal_body_id = NEW.legal_body_id AND grant_number = NEW.grant_number
                  AND grant_version > NEW.from_version))
  BEGIN
    SELECT RAISE(ABORT, 'charter_grant_changes: a revocation names the latest version of its grant and its digest');
  END;
CREATE TRIGGER trg_charter_grant_changes_narrow_next
  BEFORE INSERT ON charter_grant_changes FOR EACH ROW
  WHEN NEW.kind = 'narrowed' AND (
    NOT EXISTS (SELECT 1 FROM charter_grants
                 WHERE legal_body_id = NEW.legal_body_id AND grant_number = NEW.grant_number
                   AND grant_version = NEW.from_version AND digest = NEW.from_digest)
    OR NOT EXISTS (SELECT 1 FROM charter_grants
                    WHERE legal_body_id = NEW.legal_body_id AND grant_number = NEW.grant_number
                      AND grant_version = NEW.from_version + 1 AND digest = NEW.to_digest)
    OR EXISTS (SELECT 1 FROM charter_grants
                WHERE legal_body_id = NEW.legal_body_id AND grant_number = NEW.grant_number
                  AND grant_version > NEW.from_version + 1))
  BEGIN
    SELECT RAISE(ABORT, 'charter_grant_changes: a narrowing names a version and its digest, and the next version, the latest, and its digest');
  END;
CREATE TRIGGER trg_charter_grants_not_after_revocation
  BEFORE INSERT ON charter_grants FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM charter_grant_changes
                WHERE legal_body_id = NEW.legal_body_id AND grant_number = NEW.grant_number
                  AND kind = 'revoked')
  BEGIN
    SELECT RAISE(ABORT, 'charter_grants: a revoked grant takes no further version');
  END;
CREATE TABLE tenant_first_seen (
    account_id    TEXT PRIMARY KEY NOT NULL CHECK (typeof(account_id) = 'text' AND length(CAST(account_id AS BLOB)) = length(account_id)
      AND ((length(account_id) = 42 AND substr(account_id, 1, 2) = '0x'
            AND substr(account_id, 3) NOT GLOB '*[^0-9a-fA-F]*')
        OR (length(account_id) = 37 AND substr(account_id, 1, 5) = 'acct_'
            AND substr(account_id, 6) NOT GLOB '*[^0-9a-f]*'))),
    first_seen_at INTEGER NOT NULL CHECK (typeof(first_seen_at) = 'integer' AND first_seen_at BETWEEN 100000000000 AND 9007199254740991)
  );
CREATE TABLE statement_reads (
    legal_body_id   TEXT NOT NULL REFERENCES legal_bodies(legal_body_id),
    day             TEXT NOT NULL CHECK (typeof(day) = 'text' AND length(CAST(day AS BLOB)) = 10
      AND length(day) = 10 AND day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
      AND date(day) IS day),
    caller_kind     TEXT NOT NULL CHECK (caller_kind IN ('owner', 'anonymous')),
    caller_day_hash TEXT NOT NULL CHECK (typeof(caller_day_hash) = 'text' AND length(CAST(caller_day_hash AS BLOB)) = 66 AND length(caller_day_hash) = 66
      AND substr(caller_day_hash, 1, 2) = '0x' AND substr(caller_day_hash, 3) NOT GLOB '*[^0-9a-f]*'),
    first_read_at   INTEGER NOT NULL CHECK (typeof(first_read_at) = 'integer' AND first_read_at BETWEEN 100000000000 AND 9007199254740991),
    PRIMARY KEY (legal_body_id, day, caller_kind, caller_day_hash)
  );
CREATE INDEX idx_statement_reads_day ON statement_reads(day);
CREATE TABLE treasury_declarations (
    legal_body_id      TEXT NOT NULL REFERENCES legal_bodies(legal_body_id),
    address            TEXT NOT NULL CHECK (typeof(address) = 'text' AND length(CAST(address AS BLOB)) = 42 AND length(address) = 42
      AND substr(address, 1, 2) = '0x' AND substr(address, 3) NOT GLOB '*[^0-9a-fA-F]*'
      AND lower(address) <> '0x0000000000000000000000000000000000000000'),
    provider           TEXT NOT NULL
      CHECK (provider IN ('crossmint', 'circle', 'other', 'own_key')),
    provider_name      TEXT CHECK (provider_name IS NULL OR (typeof(provider_name) = 'text'
      AND length(provider_name) BETWEEN 1 AND 80)),
    limits_readable_at TEXT CHECK (limits_readable_at IS NULL OR (typeof(limits_readable_at) = 'text'
      AND length(CAST(limits_readable_at AS BLOB)) = length(limits_readable_at)
      AND length(limits_readable_at) BETWEEN 9 AND 300
      AND substr(limits_readable_at, 1, 8) = 'https://')),
    declared_by        TEXT NOT NULL DEFAULT 'guardian' CHECK (declared_by = 'guardian'),
    declared_at        INTEGER NOT NULL CHECK (typeof(declared_at) = 'integer' AND declared_at BETWEEN 1 AND 99999999999),
    registry_tx_hash   TEXT CHECK (registry_tx_hash IS NULL OR (typeof(registry_tx_hash) = 'text' AND length(CAST(registry_tx_hash AS BLOB)) = 66 AND length(registry_tx_hash) = 66
      AND substr(registry_tx_hash, 1, 2) = '0x' AND substr(registry_tx_hash, 3) NOT GLOB '*[^0-9a-f]*')),
    created_at         TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (legal_body_id, declared_at),
    CHECK ((provider = 'other') = (provider_name IS NOT NULL))
  ) WITHOUT ROWID;
CREATE TRIGGER trg_treasury_declarations_no_update
  BEFORE UPDATE ON treasury_declarations
  BEGIN
    SELECT RAISE(ABORT, 'treasury_declarations is append-only');
  END;
CREATE TRIGGER trg_treasury_declarations_no_delete
  BEFORE DELETE ON treasury_declarations
  BEGIN
    SELECT RAISE(ABORT, 'treasury_declarations is append-only');
  END;
CREATE TRIGGER trg_treasury_declarations_in_order
  BEFORE INSERT ON treasury_declarations FOR EACH ROW
  WHEN NEW.declared_at <= (SELECT MAX(declared_at) FROM treasury_declarations
                            WHERE legal_body_id = NEW.legal_body_id)
  BEGIN
    SELECT RAISE(ABORT, 'treasury_declarations is append-only: a declaration comes after the body''s latest, in order');
  END;
CREATE TABLE pot_declarations (
    legal_body_id       TEXT NOT NULL REFERENCES legal_bodies(legal_body_id),
    act                 TEXT NOT NULL CHECK (act IN ('declared', 'removed')),
    address             TEXT NOT NULL CHECK (typeof(address) = 'text' AND length(CAST(address AS BLOB)) = 42 AND length(address) = 42
      AND substr(address, 1, 2) = '0x' AND substr(address, 3) NOT GLOB '*[^0-9a-fA-F]*'
      AND lower(address) <> '0x0000000000000000000000000000000000000000'),
    salt_nonce          TEXT CHECK (salt_nonce IS NULL OR (typeof(salt_nonce) = 'text' AND length(CAST(salt_nonce AS BLOB)) = length(salt_nonce)
      AND length(salt_nonce) BETWEEN 1 AND 78 AND salt_nonce NOT GLOB '*[^0-9]*'
      AND (salt_nonce = '0' OR substr(salt_nonce, 1, 1) != '0'))),
    birth_agent_wallet  TEXT CHECK (birth_agent_wallet IS NULL OR (typeof(birth_agent_wallet) = 'text' AND length(CAST(birth_agent_wallet AS BLOB)) = 42 AND length(birth_agent_wallet) = 42
      AND substr(birth_agent_wallet, 1, 2) = '0x' AND substr(birth_agent_wallet, 3) NOT GLOB '*[^0-9a-fA-F]*'
      AND lower(birth_agent_wallet) <> '0x0000000000000000000000000000000000000000')),
    birth_ceiling_units TEXT CHECK (birth_ceiling_units IS NULL
      OR (typeof(birth_ceiling_units) = 'text' AND length(CAST(birth_ceiling_units AS BLOB)) = length(birth_ceiling_units)
      AND length(birth_ceiling_units) BETWEEN 1 AND 78 AND birth_ceiling_units NOT GLOB '*[^0-9]*'
      AND (birth_ceiling_units = '0' OR substr(birth_ceiling_units, 1, 1) != '0') AND birth_ceiling_units <> '0')),
    declaration_version TEXT CHECK (declaration_version IS NULL
      OR (typeof(declaration_version) = 'text' AND length(declaration_version) BETWEEN 1 AND 40)),
    declared_by         TEXT NOT NULL DEFAULT 'guardian' CHECK (declared_by = 'guardian'),
    declared_at         INTEGER NOT NULL CHECK (typeof(declared_at) = 'integer' AND declared_at BETWEEN 1 AND 99999999999),
    created_at          TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    guardian            TEXT CHECK (guardian IS NULL OR (typeof(guardian) = 'text' AND length(CAST(guardian AS BLOB)) = 42 AND length(guardian) = 42
      AND substr(guardian, 1, 2) = '0x' AND substr(guardian, 3) NOT GLOB '*[^0-9a-fA-F]*'
      AND lower(guardian) <> '0x0000000000000000000000000000000000000000')),
    PRIMARY KEY (legal_body_id, declared_at),
    CHECK ((act = 'declared' AND salt_nonce IS NOT NULL AND birth_agent_wallet IS NOT NULL
             AND birth_ceiling_units IS NOT NULL AND declaration_version IS NOT NULL
             AND guardian IS NOT NULL)
        OR (act = 'removed' AND salt_nonce IS NULL AND birth_agent_wallet IS NULL
             AND birth_ceiling_units IS NULL AND declaration_version IS NULL
             AND guardian IS NULL))
  ) WITHOUT ROWID;
CREATE INDEX idx_pot_declarations_declared_address
    ON pot_declarations(address, declared_at) WHERE act = 'declared';
CREATE TRIGGER trg_pot_declarations_no_update
  BEFORE UPDATE ON pot_declarations
  BEGIN
    SELECT RAISE(ABORT, 'pot_declarations is append-only');
  END;
CREATE TRIGGER trg_pot_declarations_no_delete
  BEFORE DELETE ON pot_declarations
  BEGIN
    SELECT RAISE(ABORT, 'pot_declarations is append-only');
  END;
CREATE TRIGGER trg_pot_declarations_in_order
  BEFORE INSERT ON pot_declarations FOR EACH ROW
  WHEN NEW.declared_at <= (SELECT MAX(declared_at) FROM pot_declarations
                            WHERE legal_body_id = NEW.legal_body_id)
  BEGIN
    SELECT RAISE(ABORT, 'pot_declarations is append-only: a note comes after the body''s latest, in order');
  END;
CREATE TRIGGER trg_pot_declarations_one_body
  BEFORE INSERT ON pot_declarations FOR EACH ROW
  WHEN NEW.act = 'declared' AND EXISTS (SELECT 1 FROM pot_declarations
                                         WHERE act = 'declared'
                                           AND lower(address) = lower(NEW.address)
                                           AND legal_body_id <> NEW.legal_body_id)
  BEGIN
    SELECT RAISE(ABORT, 'pot_declarations: an address belongs to one legal body');
  END;
CREATE TABLE screenings (
    screening_id     INTEGER PRIMARY KEY AUTOINCREMENT CHECK (screening_id > 0),
    act              TEXT NOT NULL CHECK (act IN ('screened','decided')),
    tenant_id        TEXT NOT NULL CHECK (tenant_id = lower(tenant_id)),
    subject_kind     TEXT NOT NULL CHECK (subject_kind IN ('person','company_name','wallet')),
    subject_key      TEXT NOT NULL CHECK (subject_key = lower(subject_key) AND length(subject_key) BETWEEN 1 AND 80),
    moment           TEXT CHECK (moment IN ('door','recheck','operator','identity_check')),
    provider         TEXT CHECK (provider IN ('opensanctions','trm','sandbox')),
    provider_scope   TEXT,
    result           TEXT NOT NULL CHECK (result IN ('clear','hit','cleared','confirmed')),
    matches          TEXT,                                   -- JSON array, a hit only, at most 20 entries
    partial          INTEGER NOT NULL DEFAULT 0 CHECK (partial IN (0, 1)),  -- 1: a hit missing some entries
    carried_from     INTEGER REFERENCES screenings(screening_id),
    decides          INTEGER REFERENCES screenings(screening_id),
    reason_code      TEXT, reason TEXT, operator TEXT, operator_os_user TEXT,
    environment      TEXT NOT NULL CHECK (environment IN ('sandbox','production')),
    at               INTEGER NOT NULL,                       -- unix milliseconds
    created_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ((act = 'screened' AND result IN ('clear','hit') AND moment IS NOT NULL AND provider IS NOT NULL
              AND decides IS NULL AND (operator IS NULL OR moment = 'operator')
              AND ((operator IS NULL) = (operator_os_user IS NULL))
              AND (result = 'hit' OR (matches IS NULL AND carried_from IS NULL)))
        OR (act = 'decided' AND result IN ('cleared','confirmed') AND decides IS NOT NULL AND reason_code IS NOT NULL
              AND reason IS NOT NULL AND operator IS NOT NULL AND operator_os_user IS NOT NULL
              AND moment IS NULL AND provider IS NULL AND matches IS NULL AND carried_from IS NULL)),
    CHECK (partial = 0 OR result = 'hit')
  );
CREATE INDEX idx_screenings_subject ON screenings(tenant_id, subject_kind, subject_key, screening_id);
CREATE INDEX idx_screenings_decides ON screenings(decides) WHERE decides IS NOT NULL;
CREATE TRIGGER trg_screenings_no_update
  BEFORE UPDATE ON screenings
  BEGIN
    SELECT RAISE(ABORT, 'screenings is append-only');
  END;
CREATE TRIGGER trg_screenings_no_delete
  BEFORE DELETE ON screenings
  BEGIN
    SELECT RAISE(ABORT, 'screenings is append-only');
  END;
CREATE TRIGGER trg_screenings_no_replace
  BEFORE INSERT ON screenings FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM screenings WHERE screening_id = NEW.screening_id)
  BEGIN
    SELECT RAISE(ABORT, 'screenings is append-only');
  END;
CREATE TRIGGER trg_screenings_next_id
  BEFORE INSERT ON screenings FOR EACH ROW
  WHEN NEW.screening_id > (SELECT IFNULL(MAX(screening_id), 0) FROM screenings) + 1
  BEGIN
    SELECT RAISE(ABORT, 'screenings: ids are assigned in order');
  END;
CREATE TABLE access_list (
    address          TEXT PRIMARY KEY,     -- the account id: the sign-in wallet, EIP-55 checksummed
    label            TEXT NOT NULL,
    added_at         INTEGER NOT NULL,     -- unix milliseconds, as are the other times
    added_by         TEXT NOT NULL,
    added_os_user    TEXT NOT NULL,
    removed_at       INTEGER,
    removed_by       TEXT,
    removed_os_user  TEXT,
    removed_reason   TEXT,
    CHECK ((removed_at IS NULL) = (removed_by IS NULL)
       AND (removed_at IS NULL) = (removed_os_user IS NULL)
       AND (removed_at IS NULL) = (removed_reason IS NULL))
  );
CREATE TABLE world_id_exceptions (
    address          TEXT PRIMARY KEY,     -- the account id: the sign-in wallet, EIP-55 checksummed
    reference        TEXT NOT NULL UNIQUE, -- the human record's reference: random, never the address
    environment      TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
    label            TEXT NOT NULL,
    reason           TEXT NOT NULL,
    added_at         INTEGER NOT NULL,     -- unix milliseconds, as are the other times
    added_by         TEXT NOT NULL,
    added_os_user    TEXT NOT NULL,
    removed_at       INTEGER,
    removed_by       TEXT,
    removed_os_user  TEXT,
    removed_reason   TEXT,
    CHECK ((removed_at IS NULL) = (removed_by IS NULL)
       AND (removed_at IS NULL) = (removed_os_user IS NULL)
       AND (removed_at IS NULL) = (removed_reason IS NULL))
  );
CREATE TABLE world_id_exception_changes (
    change_id    INTEGER PRIMARY KEY AUTOINCREMENT,
    address      TEXT NOT NULL,
    act          TEXT NOT NULL CHECK (act IN ('added', 'removed')),
    at           INTEGER NOT NULL,
    by           TEXT NOT NULL,
    os_user      TEXT NOT NULL,
    label        TEXT,
    reason       TEXT NOT NULL,
    environment  TEXT NOT NULL CHECK (environment IN ('sandbox', 'production'))
  );
CREATE INDEX idx_world_id_exception_changes_address
    ON world_id_exception_changes(address, change_id);
CREATE TABLE screening_names (
    screening_id INTEGER PRIMARY KEY REFERENCES screenings(screening_id),
    ciphertext   BLOB NOT NULL CHECK (typeof(ciphertext) = 'blob' AND length(ciphertext) BETWEEN 17 AND 1216),
    iv           BLOB NOT NULL CHECK (typeof(iv) = 'blob' AND length(iv) = 12),
    key_id       TEXT NOT NULL CHECK (typeof(key_id) = 'text' AND length(key_id) BETWEEN 1 AND 64),
    sealed_at    INTEGER NOT NULL CHECK (typeof(sealed_at) = 'integer' AND sealed_at >= 0)  -- unix milliseconds
  );
CREATE TRIGGER trg_screening_names_no_update
  BEFORE UPDATE ON screening_names
  BEGIN
    SELECT RAISE(ABORT, 'screening_names: a sealed name is written once');
  END;
CREATE TRIGGER trg_screening_names_no_replace
  BEFORE INSERT ON screening_names FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM screening_names WHERE screening_id = NEW.screening_id)
  BEGIN
    SELECT RAISE(ABORT, 'screening_names: a sealed name is written once');
  END;
CREATE TRIGGER trg_screening_names_open_hit_only
  BEFORE INSERT ON screening_names FOR EACH ROW
  WHEN NOT EXISTS (SELECT 1 FROM screenings s
                    WHERE s.screening_id = NEW.screening_id AND s.act = 'screened' AND s.result = 'hit'
                      AND s.subject_kind = 'company_name' AND s.carried_from IS NULL)
    OR EXISTS (SELECT 1 FROM screenings d WHERE d.decides = NEW.screening_id)
  BEGIN
    SELECT RAISE(ABORT, 'screening_names: kept for an undecided company name hit only');
  END;
CREATE TRIGGER trg_screenings_cleared_erases_name
  AFTER INSERT ON screenings FOR EACH ROW
  WHEN NEW.act = 'decided' AND NEW.result = 'cleared'
  BEGIN
    DELETE FROM screening_names WHERE screening_id = NEW.decides;
  END;
CREATE TABLE grant_notice_links (
    token_hash    TEXT PRIMARY KEY,                    -- SHA-256 of the token, hex
    legal_body_id TEXT NOT NULL REFERENCES legal_bodies(legal_body_id),
    kind          TEXT NOT NULL CHECK (kind IN ('signature', 'narrowed', 'revoked')),
    grant_number  INTEGER NOT NULL,
    grant_version INTEGER NOT NULL,                    -- the version asked for, or the version the change was made from
    created_at    INTEGER NOT NULL,                    -- unix seconds
    expires_at    INTEGER NOT NULL,                    -- created_at + 30 days
    cancelled_at  INTEGER,                             -- 'signature' only
    reported_at   INTEGER,
    CHECK (typeof(token_hash) = 'text' AND length(CAST(token_hash AS BLOB)) = 64
      AND length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
    CHECK (typeof(grant_number) = 'integer' AND grant_number >= 1),
    CHECK (typeof(grant_version) = 'integer' AND grant_version >= 1),
    CHECK (typeof(created_at) = 'integer' AND created_at BETWEEN 1 AND 99999999999),
    CHECK (typeof(expires_at) = 'integer' AND expires_at BETWEEN 1 AND 99999999999 AND expires_at > created_at),
    CHECK (cancelled_at IS NULL OR (kind = 'signature' AND typeof(cancelled_at) = 'integer' AND cancelled_at BETWEEN 1 AND 99999999999)),
    CHECK (reported_at IS NULL OR (typeof(reported_at) = 'integer' AND reported_at BETWEEN 1 AND 99999999999))
  ) WITHOUT ROWID;
CREATE TRIGGER trg_grant_notice_links_set_once
  BEFORE UPDATE ON grant_notice_links FOR EACH ROW
  WHEN NEW.token_hash IS NOT OLD.token_hash OR NEW.legal_body_id IS NOT OLD.legal_body_id
    OR NEW.kind IS NOT OLD.kind OR NEW.grant_number IS NOT OLD.grant_number
    OR NEW.grant_version IS NOT OLD.grant_version OR NEW.created_at IS NOT OLD.created_at
    OR NEW.expires_at IS NOT OLD.expires_at
    OR (OLD.cancelled_at IS NOT NULL AND NEW.cancelled_at IS NOT OLD.cancelled_at)
    OR (OLD.reported_at IS NOT NULL AND NEW.reported_at IS NOT OLD.reported_at)
  BEGIN
    SELECT RAISE(ABORT, 'grant_notice_links: a link keeps its facts; its cancel and its report are each set once');
  END;
CREATE TABLE legal_body_notice_cursor (
    chain_id   INTEGER NOT NULL,
    factory    TEXT NOT NULL CHECK (typeof(factory) = 'text' AND length(CAST(factory AS BLOB)) = 42 AND length(factory) = 42
      AND substr(factory, 1, 2) = '0x' AND substr(factory, 3) NOT GLOB '*[^0-9a-fA-F]*'),
    next_block INTEGER NOT NULL CHECK (typeof(next_block) = 'integer' AND next_block >= 0),
    PRIMARY KEY (chain_id, factory)
  );
CREATE TABLE guardian_world_sessions (
    nullifier   TEXT NOT NULL,
    action      TEXT NOT NULL,
    tenant_id   TEXT NOT NULL,
    session_id  TEXT NOT NULL UNIQUE,      -- World's opaque id
    environment TEXT NOT NULL,             -- World's environment, as its verify answer stated it
    created_at  INTEGER NOT NULL,          -- unix seconds
    PRIMARY KEY (nullifier, action),
    FOREIGN KEY (nullifier, action) REFERENCES guardian_verifications(nullifier, action),
    CHECK (typeof(session_id) = 'text' AND length(session_id) >= 1),
    CHECK (typeof(environment) = 'text' AND length(environment) BETWEEN 1 AND 32),
    CHECK (typeof(created_at) = 'integer' AND created_at BETWEEN 1 AND 99999999999)
  ) WITHOUT ROWID;
CREATE TRIGGER trg_guardian_world_sessions_once
  BEFORE INSERT ON guardian_world_sessions FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM guardian_world_sessions
                WHERE nullifier = NEW.nullifier AND action = NEW.action)
    OR NOT EXISTS (SELECT 1 FROM guardian_verifications
                    WHERE nullifier = NEW.nullifier AND action = NEW.action
                      AND tenant_id = NEW.tenant_id AND credential IS NOT 'waiver'
                      AND credential IS NOT 'novi_exception')
  BEGIN
    SELECT RAISE(ABORT, 'guardian_world_sessions: one session per verification, of that verification''s own account, never of a waiver, nor of an account admitted without World ID');
  END;
CREATE TRIGGER trg_guardian_world_sessions_no_update
  BEFORE UPDATE ON guardian_world_sessions
  BEGIN
    SELECT RAISE(ABORT, 'guardian_world_sessions: a session is never changed');
  END;
CREATE TRIGGER trg_guardian_world_sessions_no_delete
  BEFORE DELETE ON guardian_world_sessions
  BEGIN
    SELECT RAISE(ABORT, 'guardian_world_sessions: a session is never deleted');
  END;
CREATE TABLE grant_presence_checks (
    check_id          TEXT PRIMARY KEY,                -- a UUID
    legal_body_id     TEXT NOT NULL REFERENCES legal_bodies(legal_body_id),
    tenant_id         TEXT NOT NULL,
    manifest_hash     TEXT NOT NULL,
    grant_number      INTEGER NOT NULL,
    grant_version     INTEGER NOT NULL,
    grant_digest      TEXT NOT NULL,
    nonce             TEXT NOT NULL UNIQUE,
    signal            TEXT NOT NULL,
    status            TEXT NOT NULL CHECK (status IN ('pending', 'passed', 'failed')),
    failure_code      TEXT,                            -- set exactly when failed
    session_nullifier TEXT UNIQUE,                     -- set exactly when passed in World App: decimal
    credential        TEXT,                            -- set exactly when passed
    world_environment TEXT,                            -- set exactly when passed in World App
    exception_reference TEXT,                          -- set exactly when passed by the exception
    created_at        INTEGER NOT NULL,                -- unix seconds
    expires_at        INTEGER NOT NULL,                -- created_at + 300
    passed_at         INTEGER,                         -- set exactly when passed
    used_at           INTEGER,                         -- the adoption's time; only a passed row, once
    CHECK (typeof(check_id) = 'text' AND length(CAST(check_id AS BLOB)) = 36
      AND length(check_id) = 36),
    CHECK (typeof(tenant_id) = 'text' AND length(CAST(tenant_id AS BLOB)) = length(tenant_id)
      AND ((length(tenant_id) = 42 AND substr(tenant_id, 1, 2) = '0x'
            AND substr(tenant_id, 3) NOT GLOB '*[^0-9a-fA-F]*')
        OR (length(tenant_id) = 37 AND substr(tenant_id, 1, 5) = 'acct_'
            AND substr(tenant_id, 6) NOT GLOB '*[^0-9a-f]*'))),
    CHECK (typeof(manifest_hash) = 'text' AND length(CAST(manifest_hash AS BLOB)) = 66 AND length(manifest_hash) = 66
      AND substr(manifest_hash, 1, 2) = '0x' AND substr(manifest_hash, 3) NOT GLOB '*[^0-9a-f]*'),
    CHECK (typeof(grant_number) = 'integer' AND grant_number >= 1),
    CHECK (typeof(grant_version) = 'integer' AND grant_version >= 1),
    CHECK (typeof(grant_digest) = 'text' AND length(CAST(grant_digest AS BLOB)) = 66 AND length(grant_digest) = 66
      AND substr(grant_digest, 1, 2) = '0x' AND substr(grant_digest, 3) NOT GLOB '*[^0-9a-f]*'),
    CHECK (typeof(nonce) = 'text' AND length(CAST(nonce AS BLOB)) = 66 AND length(nonce) = 66
      AND substr(nonce, 1, 2) = '0x' AND substr(nonce, 3) NOT GLOB '*[^0-9a-f]*'),
    CHECK (typeof(signal) = 'text' AND length(CAST(signal AS BLOB)) = 66 AND length(signal) = 66
      AND substr(signal, 1, 2) = '0x' AND substr(signal, 3) NOT GLOB '*[^0-9a-f]*'),
    CHECK ((status = 'failed') = (failure_code IS NOT NULL)),
    CHECK (failure_code IS NULL OR (typeof(failure_code) = 'text'
      AND length(failure_code) BETWEEN 1 AND 64 AND failure_code NOT GLOB '*[^a-z_]*')),
    CHECK ((status = 'passed' AND exception_reference IS NULL) = (session_nullifier IS NOT NULL)),
    CHECK ((status = 'passed') = (credential IS NOT NULL)),
    CHECK ((status = 'passed' AND exception_reference IS NULL) = (world_environment IS NOT NULL)),
    CHECK ((status = 'passed') = (passed_at IS NOT NULL)),
    CHECK (exception_reference IS NULL OR (typeof(exception_reference) = 'text'
      AND length(CAST(exception_reference AS BLOB)) = 74 AND length(exception_reference) = 74
      AND substr(exception_reference, 1, 10) = 'exception:'
      AND substr(exception_reference, 11) NOT GLOB '*[^0-9a-f]*')),
    CHECK (exception_reference IS NULL OR (status = 'passed' AND passed_at = created_at)),
    CHECK ((exception_reference IS NOT NULL) = (credential IS 'novi_exception')),
    CHECK (session_nullifier IS NULL OR (typeof(session_nullifier) = 'text' AND length(CAST(session_nullifier AS BLOB)) = length(session_nullifier)
      AND length(session_nullifier) BETWEEN 1 AND 78 AND session_nullifier NOT GLOB '*[^0-9]*'
      AND (session_nullifier = '0' OR substr(session_nullifier, 1, 1) != '0'))),
    CHECK (credential IS NULL OR (typeof(credential) = 'text'
      AND length(credential) BETWEEN 1 AND 64)),
    CHECK (world_environment IS NULL OR (typeof(world_environment) = 'text'
      AND length(world_environment) BETWEEN 1 AND 32)),
    CHECK (typeof(created_at) = 'integer' AND created_at BETWEEN 1 AND 99999999999),
    CHECK (typeof(expires_at) = 'integer' AND expires_at BETWEEN 1 AND 99999999999 AND expires_at > created_at),
    CHECK (passed_at IS NULL OR (typeof(passed_at) = 'integer' AND passed_at BETWEEN 1 AND 99999999999 AND passed_at >= created_at)),
    CHECK (used_at IS NULL OR (status = 'passed' AND typeof(used_at) = 'integer' AND used_at BETWEEN 1 AND 99999999999
      AND used_at >= passed_at))
  ) WITHOUT ROWID;
CREATE INDEX idx_grant_presence_checks_body
    ON grant_presence_checks(legal_body_id, created_at);
CREATE TRIGGER trg_grant_presence_checks_born_pending
  BEFORE INSERT ON grant_presence_checks FOR EACH ROW
  WHEN NOT (NEW.status IS 'pending'
      OR (NEW.status IS 'passed' AND NEW.exception_reference IS NOT NULL AND NEW.used_at IS NULL))
    OR EXISTS (SELECT 1 FROM grant_presence_checks
                WHERE check_id = NEW.check_id OR nonce = NEW.nonce)
  BEGIN
    SELECT RAISE(ABORT, 'grant_presence_checks: a check is born pending, once, or born passed by the exception and not used');
  END;
CREATE TRIGGER trg_grant_presence_checks_moves
  BEFORE UPDATE ON grant_presence_checks FOR EACH ROW
  WHEN NEW.check_id IS NOT OLD.check_id OR NEW.legal_body_id IS NOT OLD.legal_body_id
    OR NEW.tenant_id IS NOT OLD.tenant_id OR NEW.manifest_hash IS NOT OLD.manifest_hash
    OR NEW.grant_number IS NOT OLD.grant_number OR NEW.grant_version IS NOT OLD.grant_version
    OR NEW.grant_digest IS NOT OLD.grant_digest OR NEW.nonce IS NOT OLD.nonce
    OR NEW.signal IS NOT OLD.signal OR NEW.created_at IS NOT OLD.created_at
    OR NEW.expires_at IS NOT OLD.expires_at
    OR NEW.exception_reference IS NOT OLD.exception_reference
    OR NOT (
      (OLD.status = 'pending' AND NEW.status IN ('passed', 'failed') AND NEW.used_at IS NULL)
      OR (OLD.status = 'passed' AND NEW.status = 'passed'
        AND OLD.used_at IS NULL AND NEW.used_at IS NOT NULL
        AND NEW.session_nullifier IS OLD.session_nullifier AND NEW.credential IS OLD.credential
        AND NEW.world_environment IS OLD.world_environment AND NEW.passed_at IS OLD.passed_at)
    )
  BEGIN
    SELECT RAISE(ABORT, 'grant_presence_checks: a pending check is settled once, to passed or failed; a passed check is used once; nothing else moves');
  END;
CREATE TABLE accounts (
    account_id TEXT PRIMARY KEY NOT NULL CHECK (typeof(account_id) = 'text' AND length(CAST(account_id AS BLOB)) = length(account_id)
      AND ((length(account_id) = 42 AND substr(account_id, 1, 2) = '0x'
            AND substr(account_id, 3) NOT GLOB '*[^0-9a-fA-F]*')
        OR (length(account_id) = 37 AND substr(account_id, 1, 5) = 'acct_'
            AND substr(account_id, 6) NOT GLOB '*[^0-9a-f]*'))
      AND lower(account_id) <> '0x0000000000000000000000000000000000000000'),
    origin     TEXT NOT NULL CHECK (origin IN ('backfill', 'sign_in', 'operator')),
    created_at INTEGER NOT NULL CHECK (typeof(created_at) = 'integer' AND created_at BETWEEN 100000000000 AND 9007199254740991),
    closed_at  INTEGER CHECK (closed_at IS NULL
      OR (typeof(closed_at) = 'integer' AND closed_at BETWEEN 100000000000 AND 9007199254740991 AND closed_at >= created_at)),
    CHECK (rowid > 0),
    CHECK ((substr(account_id, 1, 2) = '0x') = (origin = 'backfill'))
  );
CREATE UNIQUE INDEX idx_accounts_one_spelling ON accounts(lower(account_id));
CREATE TABLE account_wallets (
    wallet_row_id INTEGER PRIMARY KEY AUTOINCREMENT CHECK (wallet_row_id > 0),
    account_id    TEXT NOT NULL REFERENCES accounts(account_id),
    wallet        TEXT NOT NULL CHECK (typeof(wallet) = 'text' AND length(CAST(wallet AS BLOB)) = 42 AND length(wallet) = 42
      AND substr(wallet, 1, 2) = '0x' AND substr(wallet, 3) NOT GLOB '*[^0-9a-fA-F]*'
      AND lower(wallet) <> '0x0000000000000000000000000000000000000000'),
    proven_by     TEXT NOT NULL CHECK (proven_by IN ('backfill', 'sign_in', 'operator',
                    'statement', 'chain_backed', 'recovery')),
    started_at    INTEGER NOT NULL CHECK (typeof(started_at) = 'integer' AND started_at BETWEEN 100000000000 AND 9007199254740991),
    ended_at      INTEGER CHECK (ended_at IS NULL
      OR (typeof(ended_at) = 'integer' AND ended_at BETWEEN 100000000000 AND 9007199254740991 AND ended_at >= started_at)),
    end_reason    TEXT CHECK (end_reason IS NULL
      OR end_reason IN ('retired', 'recovery', 'screening', 'account_closed')),
    CHECK ((ended_at IS NULL) = (end_reason IS NULL))
  );
CREATE UNIQUE INDEX idx_account_wallets_current
    ON account_wallets(lower(wallet)) WHERE ended_at IS NULL;
CREATE INDEX idx_account_wallets_account ON account_wallets(account_id, wallet_row_id);
CREATE INDEX idx_account_wallets_wallet ON account_wallets(lower(wallet), wallet_row_id);
CREATE TABLE auth_sessions (
    session_id     TEXT PRIMARY KEY NOT NULL CHECK (typeof(session_id) = 'text'
      AND length(session_id) = 32 AND session_id NOT GLOB '*[^0-9a-f]*'),
    account_id     TEXT NOT NULL REFERENCES accounts(account_id),
    wallet         TEXT NOT NULL CHECK (typeof(wallet) = 'text' AND length(CAST(wallet AS BLOB)) = 42 AND length(wallet) = 42
      AND substr(wallet, 1, 2) = '0x' AND substr(wallet, 3) NOT GLOB '*[^0-9a-fA-F]*'),
    issued_at      INTEGER NOT NULL CHECK (typeof(issued_at) = 'integer' AND issued_at BETWEEN 1 AND 99999999999),
    expires_at     INTEGER NOT NULL CHECK (typeof(expires_at) = 'integer' AND expires_at BETWEEN 1 AND 99999999999 AND expires_at > issued_at),
    ended_at       INTEGER CHECK (ended_at IS NULL OR (typeof(ended_at) = 'integer' AND ended_at BETWEEN 1 AND 99999999999)),
    end_reason     TEXT CHECK (end_reason IS NULL OR end_reason IN ('signed_out', 'operator')),
    CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
    CHECK (ended_at IS NULL OR ended_at >= issued_at)
  ) WITHOUT ROWID;
CREATE INDEX idx_auth_sessions_account ON auth_sessions(account_id);
CREATE INDEX idx_auth_sessions_expiry ON auth_sessions(expires_at);
CREATE TRIGGER trg_accounts_written_once
  BEFORE UPDATE ON accounts FOR EACH ROW
  WHEN NOT (OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL
        AND NEW.rowid IS OLD.rowid AND NEW.account_id IS OLD.account_id
        AND NEW.origin IS OLD.origin AND NEW.created_at IS OLD.created_at)
  BEGIN
    SELECT RAISE(ABORT, 'accounts: a row is written once');
  END;
CREATE TRIGGER trg_accounts_no_delete
  BEFORE DELETE ON accounts
  BEGIN
    SELECT RAISE(ABORT, 'accounts: a row is never deleted');
  END;
CREATE TRIGGER trg_accounts_no_replace
  BEFORE INSERT ON accounts FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM accounts
                WHERE lower(account_id) = lower(NEW.account_id) OR rowid = NEW.rowid)
  BEGIN
    SELECT RAISE(ABORT, 'accounts: a row is written once');
  END;
CREATE TRIGGER trg_accounts_born_open
  BEFORE INSERT ON accounts FOR EACH ROW
  WHEN NEW.closed_at IS NOT NULL
  BEGIN
    SELECT RAISE(ABORT, 'accounts: a row is born open');
  END;
CREATE TRIGGER trg_accounts_closed_after_wallets
  BEFORE UPDATE OF closed_at ON accounts FOR EACH ROW
  WHEN NEW.closed_at IS NOT NULL AND EXISTS (SELECT 1 FROM account_wallets
        WHERE account_id = OLD.account_id AND ended_at IS NULL AND started_at > NEW.closed_at)
  BEGIN
    SELECT RAISE(ABORT, 'accounts: an account is not closed before one of its current wallets started');
  END;
CREATE TRIGGER trg_accounts_closed_ends_wallets
  AFTER UPDATE OF closed_at ON accounts FOR EACH ROW
  WHEN OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL
  BEGIN
    UPDATE account_wallets SET ended_at = NEW.closed_at, end_reason = 'account_closed'
     WHERE account_id = NEW.account_id AND ended_at IS NULL;
  END;
CREATE TRIGGER trg_account_wallets_no_replace
  BEFORE INSERT ON account_wallets FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM account_wallets
                WHERE wallet_row_id = NEW.wallet_row_id
                   OR (NEW.ended_at IS NULL AND ended_at IS NULL
                       AND lower(wallet) = lower(NEW.wallet)))
  BEGIN
    SELECT RAISE(ABORT, 'account_wallets: a row is never removed');
  END;
CREATE TRIGGER trg_account_wallets_open_account
  BEFORE INSERT ON account_wallets FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM accounts
                WHERE account_id = NEW.account_id AND closed_at IS NOT NULL)
  BEGIN
    SELECT RAISE(ABORT, 'account_wallets: the account is closed');
  END;
CREATE TRIGGER trg_account_wallets_one_account
  BEFORE INSERT ON account_wallets FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM (SELECT account_id, end_reason FROM account_wallets
                              WHERE lower(wallet) = lower(NEW.wallet)
                              ORDER BY wallet_row_id DESC LIMIT 1)
                WHERE account_id IS NOT NEW.account_id AND end_reason IS NOT 'account_closed')
  BEGIN
    SELECT RAISE(ABORT, 'account_wallets: a wallet belongs to one account');
  END;
CREATE TRIGGER trg_account_wallets_born_current
  BEFORE INSERT ON account_wallets FOR EACH ROW
  WHEN NEW.ended_at IS NOT NULL
  BEGIN
    SELECT RAISE(ABORT, 'account_wallets: a row is born current');
  END;
CREATE TRIGGER trg_account_wallets_in_order
  AFTER INSERT ON account_wallets FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM account_wallets
                WHERE lower(wallet) = lower(NEW.wallet) AND wallet_row_id > NEW.wallet_row_id)
    OR EXISTS (SELECT 1 FROM (SELECT ended_at FROM account_wallets
                              WHERE lower(wallet) = lower(NEW.wallet)
                                AND wallet_row_id < NEW.wallet_row_id
                              ORDER BY wallet_row_id DESC LIMIT 1)
                WHERE ended_at > NEW.started_at)
  BEGIN
    SELECT RAISE(ABORT, 'account_wallets: a wallet''s rows are written in order');
  END;
CREATE TRIGGER trg_account_wallets_closed_by_account
  BEFORE UPDATE ON account_wallets FOR EACH ROW
  WHEN NEW.end_reason IS 'account_closed'
    AND NOT EXISTS (SELECT 1 FROM accounts
                     WHERE account_id = OLD.account_id AND closed_at IS NOT NULL)
  BEGIN
    SELECT RAISE(ABORT, 'account_wallets: only a closed account ends a wallet as account_closed');
  END;
CREATE TRIGGER trg_account_wallets_keeps_one
  BEFORE UPDATE ON account_wallets FOR EACH ROW
  WHEN OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL
    AND NEW.end_reason IS NOT 'account_closed' AND NEW.end_reason IS NOT 'screening'
    AND NOT EXISTS (SELECT 1 FROM account_wallets
                     WHERE account_id = OLD.account_id AND wallet_row_id <> OLD.wallet_row_id
                       AND ended_at IS NULL)
  BEGIN
    SELECT RAISE(ABORT, 'account_wallets: an account keeps one wallet that can sign in');
  END;
CREATE TRIGGER trg_account_wallets_only_ends
  BEFORE UPDATE ON account_wallets FOR EACH ROW
  WHEN NOT (NEW.wallet_row_id IS OLD.wallet_row_id AND NEW.account_id IS OLD.account_id
        AND NEW.wallet IS OLD.wallet AND NEW.proven_by IS OLD.proven_by
        AND NEW.started_at IS OLD.started_at
        AND OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL)
  BEGIN
    SELECT RAISE(ABORT, 'account_wallets: a row only ends, once');
  END;
CREATE TRIGGER trg_account_wallets_no_delete
  BEFORE DELETE ON account_wallets
  BEGIN
    SELECT RAISE(ABORT, 'account_wallets: a row is never removed');
  END;
CREATE TRIGGER trg_auth_sessions_open_account
  BEFORE INSERT ON auth_sessions FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM accounts
                WHERE account_id = NEW.account_id AND closed_at IS NOT NULL)
  BEGIN
    SELECT RAISE(ABORT, 'auth_sessions: the account is closed');
  END;
CREATE TRIGGER trg_auth_sessions_no_replace
  BEFORE INSERT ON auth_sessions FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM auth_sessions WHERE session_id = NEW.session_id)
  BEGIN
    SELECT RAISE(ABORT, 'auth_sessions: a session only ends, once');
  END;
CREATE TRIGGER trg_auth_sessions_only_ends
  BEFORE UPDATE ON auth_sessions FOR EACH ROW
  WHEN NOT (NEW.session_id IS OLD.session_id AND NEW.account_id IS OLD.account_id
        AND NEW.wallet IS OLD.wallet AND NEW.issued_at IS OLD.issued_at
        AND NEW.expires_at IS OLD.expires_at
        AND OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL)
  BEGIN
    SELECT RAISE(ABORT, 'auth_sessions: a session only ends, once');
  END;
CREATE TABLE access_invites (
    code_hash       TEXT PRIMARY KEY NOT NULL CHECK (typeof(code_hash) = 'text'
      AND length(CAST(code_hash AS BLOB)) = 64 AND length(code_hash) = 64
      AND code_hash NOT GLOB '*[^0-9a-f]*'),
    label           TEXT NOT NULL CHECK (length(CAST(label AS BLOB)) = length(label)
      AND length(label) BETWEEN 2 AND 40 AND label NOT GLOB '*[^a-z0-9._-]*'),
    created_by      TEXT NOT NULL,
    created_os_user TEXT NOT NULL,
    created_at      INTEGER NOT NULL CHECK (typeof(created_at) = 'integer' AND created_at BETWEEN 100000000000 AND 9007199254740991),
    used_at         INTEGER CHECK (used_at IS NULL OR (typeof(used_at) = 'integer' AND used_at BETWEEN 100000000000 AND 9007199254740991)),
    account_id      TEXT REFERENCES accounts(account_id)
      CHECK (account_id IS NULL OR (typeof(account_id) = 'text' AND length(CAST(account_id AS BLOB)) = length(account_id)
      AND ((length(account_id) = 42 AND substr(account_id, 1, 2) = '0x'
            AND substr(account_id, 3) NOT GLOB '*[^0-9a-fA-F]*')
        OR (length(account_id) = 37 AND substr(account_id, 1, 5) = 'acct_'
            AND substr(account_id, 6) NOT GLOB '*[^0-9a-f]*')))),
    CHECK ((used_at IS NULL) = (account_id IS NULL))
  ) WITHOUT ROWID;
CREATE TABLE founder_challenges (
    challenge  TEXT PRIMARY KEY NOT NULL,
    bound_to   TEXT NOT NULL CHECK (bound_to = 'open' OR bound_to GLOB 'invite:?*'),
    issued_at  INTEGER NOT NULL CHECK (typeof(issued_at) = 'integer' AND issued_at BETWEEN 100000000000 AND 9007199254740991),
    expires_at INTEGER NOT NULL CHECK (typeof(expires_at) = 'integer' AND expires_at BETWEEN 100000000000 AND 9007199254740991 AND expires_at > issued_at)
  ) WITHOUT ROWID;
CREATE TABLE founder_sign_ins (
    credential_id       TEXT PRIMARY KEY NOT NULL CHECK (typeof(credential_id) = 'text'
      AND length(CAST(credential_id AS BLOB)) = length(credential_id)
      AND length(credential_id) > 0 AND credential_id NOT GLOB '*[^A-Za-z0-9_-]*'),
    state               TEXT NOT NULL CHECK (state IN ('noted', 'ready')),
    challenge           TEXT NOT NULL,
    invite_hash         TEXT REFERENCES access_invites(code_hash),
    rp_id               TEXT NOT NULL,
    kept_on             TEXT NOT NULL CHECK (kept_on IN ('password_manager', 'this_device')),
    noted_at            INTEGER NOT NULL CHECK (typeof(noted_at) = 'integer' AND noted_at BETWEEN 100000000000 AND 9007199254740991),
    released_at         INTEGER CHECK (released_at IS NULL OR (typeof(released_at) = 'integer' AND released_at BETWEEN 100000000000 AND 9007199254740991)),
    creation_sent_at    INTEGER CHECK (creation_sent_at IS NULL OR (typeof(creation_sent_at) = 'integer' AND creation_sent_at BETWEEN 100000000000 AND 9007199254740991)),
    account_id          TEXT REFERENCES accounts(account_id)
      CHECK (account_id IS NULL OR (typeof(account_id) = 'text' AND length(CAST(account_id AS BLOB)) = length(account_id)
      AND ((length(account_id) = 42 AND substr(account_id, 1, 2) = '0x'
            AND substr(account_id, 3) NOT GLOB '*[^0-9a-fA-F]*')
        OR (length(account_id) = 37 AND substr(account_id, 1, 5) = 'acct_'
            AND substr(account_id, 6) NOT GLOB '*[^0-9a-f]*')))),
    sub_organization_id TEXT,
    user_id             TEXT,
    wallet_id           TEXT,
    sign_in_wallet      TEXT CHECK (sign_in_wallet IS NULL OR (typeof(sign_in_wallet) = 'text' AND length(CAST(sign_in_wallet AS BLOB)) = 42 AND length(sign_in_wallet) = 42
      AND substr(sign_in_wallet, 1, 2) = '0x' AND substr(sign_in_wallet, 3) NOT GLOB '*[^0-9a-fA-F]*'
      AND lower(sign_in_wallet) <> '0x0000000000000000000000000000000000000000')),
    ready_at            INTEGER CHECK (ready_at IS NULL OR (typeof(ready_at) = 'integer' AND ready_at BETWEEN 100000000000 AND 9007199254740991)),
    login_checked_at    INTEGER CHECK (login_checked_at IS NULL OR (typeof(login_checked_at) = 'integer' AND login_checked_at BETWEEN 100000000000 AND 9007199254740991)),
    login_clean         INTEGER CHECK (login_clean IS NULL OR login_clean IN (0, 1)),
    CHECK (state = 'noted' OR released_at IS NULL),
    CHECK ((login_checked_at IS NULL) = (login_clean IS NULL)),
    CHECK ((state = 'noted' AND account_id IS NULL AND sub_organization_id IS NULL
            AND user_id IS NULL AND wallet_id IS NULL AND sign_in_wallet IS NULL
            AND ready_at IS NULL AND login_checked_at IS NULL)
        OR (state = 'ready' AND account_id IS NOT NULL AND sub_organization_id IS NOT NULL
            AND user_id IS NOT NULL AND wallet_id IS NOT NULL AND sign_in_wallet IS NOT NULL
            AND ready_at IS NOT NULL))
  ) WITHOUT ROWID;
CREATE INDEX idx_founder_sign_ins_account ON founder_sign_ins(account_id);
CREATE UNIQUE INDEX idx_founder_sign_ins_invite
    ON founder_sign_ins(invite_hash) WHERE invite_hash IS NOT NULL AND released_at IS NULL;
CREATE UNIQUE INDEX idx_founder_sign_ins_sub_org
    ON founder_sign_ins(sub_organization_id) WHERE sub_organization_id IS NOT NULL;
CREATE UNIQUE INDEX idx_founder_sign_ins_wallet
    ON founder_sign_ins(lower(sign_in_wallet)) WHERE sign_in_wallet IS NOT NULL;
CREATE TABLE reserved_owner_wallets (
    sub_organization_id TEXT NOT NULL,
    key_index           INTEGER NOT NULL CHECK (typeof(key_index) = 'integer' AND key_index >= 1),
    account_id          TEXT NOT NULL REFERENCES accounts(account_id)
      CHECK (typeof(account_id) = 'text' AND length(CAST(account_id AS BLOB)) = length(account_id)
      AND ((length(account_id) = 42 AND substr(account_id, 1, 2) = '0x'
            AND substr(account_id, 3) NOT GLOB '*[^0-9a-fA-F]*')
        OR (length(account_id) = 37 AND substr(account_id, 1, 5) = 'acct_'
            AND substr(account_id, 6) NOT GLOB '*[^0-9a-f]*'))),
    wallet              TEXT NOT NULL CHECK (typeof(wallet) = 'text' AND length(CAST(wallet AS BLOB)) = 42 AND length(wallet) = 42
      AND substr(wallet, 1, 2) = '0x' AND substr(wallet, 3) NOT GLOB '*[^0-9a-fA-F]*'
      AND lower(wallet) <> '0x0000000000000000000000000000000000000000'),
    reserved_at         INTEGER NOT NULL CHECK (typeof(reserved_at) = 'integer' AND reserved_at BETWEEN 100000000000 AND 9007199254740991),
    PRIMARY KEY (sub_organization_id, key_index)
  ) WITHOUT ROWID;
CREATE UNIQUE INDEX idx_reserved_owner_wallets_wallet
    ON reserved_owner_wallets(lower(wallet));
CREATE TRIGGER trg_access_invites_used_once
  BEFORE UPDATE ON access_invites FOR EACH ROW
  WHEN NOT (OLD.used_at IS NULL AND NEW.used_at IS NOT NULL
        AND NEW.code_hash IS OLD.code_hash AND NEW.label IS OLD.label
        AND NEW.created_by IS OLD.created_by AND NEW.created_os_user IS OLD.created_os_user
        AND NEW.created_at IS OLD.created_at)
  BEGIN
    SELECT RAISE(ABORT, 'access_invites: an invitation is used once');
  END;
CREATE TRIGGER trg_access_invites_no_delete
  BEFORE DELETE ON access_invites FOR EACH ROW WHEN OLD.used_at IS NOT NULL
  BEGIN
    SELECT RAISE(ABORT, 'access_invites: an invitation is used once');
  END;
CREATE TRIGGER trg_access_invites_no_replace
  BEFORE INSERT ON access_invites FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM access_invites WHERE code_hash = NEW.code_hash)
  BEGIN
    SELECT RAISE(ABORT, 'access_invites: an invitation is used once');
  END;
CREATE TRIGGER trg_founder_challenges_no_replace
  BEFORE INSERT ON founder_challenges FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM founder_challenges WHERE challenge = NEW.challenge)
  BEGIN
    SELECT RAISE(ABORT, 'founder_challenges: a challenge is written once');
  END;
CREATE TRIGGER trg_founder_sign_ins_no_replace
  BEFORE INSERT ON founder_sign_ins FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM founder_sign_ins
                WHERE credential_id = NEW.credential_id
                   OR (invite_hash = NEW.invite_hash AND released_at IS NULL
                       AND NEW.released_at IS NULL)
                   OR sub_organization_id = NEW.sub_organization_id
                   OR lower(sign_in_wallet) = lower(NEW.sign_in_wallet))
  BEGIN
    SELECT RAISE(ABORT, 'founder_sign_ins: a row is never written over');
  END;
CREATE TRIGGER trg_founder_sign_ins_no_replace_by_update
  BEFORE UPDATE ON founder_sign_ins FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM founder_sign_ins
                WHERE credential_id <> OLD.credential_id
                  AND ((invite_hash = NEW.invite_hash AND released_at IS NULL
                        AND NEW.released_at IS NULL)
                    OR sub_organization_id = NEW.sub_organization_id
                    OR lower(sign_in_wallet) = lower(NEW.sign_in_wallet)))
  BEGIN
    SELECT RAISE(ABORT, 'founder_sign_ins: a row is never written over');
  END;
CREATE TRIGGER trg_founder_sign_ins_born_noted
  BEFORE INSERT ON founder_sign_ins FOR EACH ROW
  WHEN NEW.state IS NOT 'noted' OR NEW.released_at IS NOT NULL
    OR NEW.creation_sent_at IS NOT NULL
  BEGIN
    SELECT RAISE(ABORT, 'founder_sign_ins: a row is born noted');
  END;
CREATE TRIGGER trg_founder_sign_ins_account_moves
  BEFORE UPDATE ON founder_sign_ins FOR EACH ROW
  WHEN NEW.account_id IS NOT OLD.account_id
    AND (EXISTS (SELECT 1 FROM accounts
                  WHERE account_id = NEW.account_id AND closed_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM accounts
                  WHERE account_id = OLD.account_id AND closed_at IS NULL))
  BEGIN
    SELECT RAISE(ABORT, 'founder_sign_ins: an account changes only from a closed one to an open one');
  END;
CREATE TRIGGER trg_founder_sign_ins_moves_once
  BEFORE UPDATE ON founder_sign_ins FOR EACH ROW
  WHEN NOT (NEW.credential_id IS OLD.credential_id AND NEW.challenge IS OLD.challenge
        AND NEW.invite_hash IS OLD.invite_hash AND NEW.rp_id IS OLD.rp_id
        AND NEW.kept_on IS OLD.kept_on AND NEW.noted_at IS OLD.noted_at
        AND (OLD.state = 'noted'
          OR (NEW.state = 'ready' AND NEW.sub_organization_id IS OLD.sub_organization_id
            AND NEW.user_id IS OLD.user_id AND NEW.wallet_id IS OLD.wallet_id
            AND NEW.sign_in_wallet IS OLD.sign_in_wallet AND NEW.ready_at IS OLD.ready_at
            AND NEW.creation_sent_at IS OLD.creation_sent_at)))
  BEGIN
    SELECT RAISE(ABORT, 'founder_sign_ins: a row moves once, from noted to ready');
  END;
CREATE TRIGGER trg_founder_sign_ins_no_delete
  BEFORE DELETE ON founder_sign_ins FOR EACH ROW WHEN OLD.state IS NOT 'noted'
  BEGIN
    SELECT RAISE(ABORT, 'founder_sign_ins: a ready row is never deleted');
  END;
CREATE TRIGGER trg_reserved_owner_wallets_no_replace
  BEFORE INSERT ON reserved_owner_wallets FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM reserved_owner_wallets
                WHERE (sub_organization_id = NEW.sub_organization_id
                       AND key_index = NEW.key_index)
                   OR lower(wallet) = lower(NEW.wallet))
  BEGIN
    SELECT RAISE(ABORT, 'reserved_owner_wallets: a row is never written over');
  END;
CREATE TRIGGER trg_reserved_owner_wallets_no_account_wallet
  BEFORE INSERT ON reserved_owner_wallets FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM account_wallets WHERE lower(wallet) = lower(NEW.wallet))
  BEGIN
    SELECT RAISE(ABORT, 'reserved_owner_wallets: an account''s wallet is never reserved');
  END;
CREATE TRIGGER trg_reserved_owner_wallets_of_a_sign_in
  BEFORE INSERT ON reserved_owner_wallets FOR EACH ROW
  WHEN NOT EXISTS (SELECT 1 FROM founder_sign_ins
                    WHERE sub_organization_id = NEW.sub_organization_id AND state = 'ready'
                      AND account_id = NEW.account_id)
  BEGIN
    SELECT RAISE(ABORT, 'reserved_owner_wallets: a wallet is reserved with a ready sign-in of its account');
  END;
CREATE TRIGGER trg_reserved_owner_wallets_account_moves
  BEFORE UPDATE ON reserved_owner_wallets FOR EACH ROW
  WHEN NEW.account_id IS NOT OLD.account_id
    AND (EXISTS (SELECT 1 FROM accounts
                  WHERE account_id = NEW.account_id AND closed_at IS NOT NULL)
      OR EXISTS (SELECT 1 FROM accounts
                  WHERE account_id = OLD.account_id AND closed_at IS NULL))
  BEGIN
    SELECT RAISE(ABORT, 'reserved_owner_wallets: an account changes only from a closed one to an open one');
  END;
CREATE TRIGGER trg_reserved_owner_wallets_written_once
  BEFORE UPDATE ON reserved_owner_wallets FOR EACH ROW
  WHEN NOT (NEW.sub_organization_id IS OLD.sub_organization_id
        AND NEW.key_index IS OLD.key_index AND NEW.wallet IS OLD.wallet
        AND NEW.reserved_at IS OLD.reserved_at)
  BEGIN
    SELECT RAISE(ABORT, 'reserved_owner_wallets: a row changes in only its account');
  END;
CREATE TRIGGER trg_reserved_owner_wallets_no_delete
  BEFORE DELETE ON reserved_owner_wallets
  BEGIN
    SELECT RAISE(ABORT, 'reserved_owner_wallets: a row is never deleted');
  END;
CREATE TABLE recovery_kits (
    kit_id         TEXT PRIMARY KEY NOT NULL CHECK (typeof(kit_id) = 'text' AND length(CAST(kit_id AS BLOB)) = 36
      AND length(kit_id) = 36 AND substr(kit_id, 1, 4) = 'kit_'
      AND substr(kit_id, 5) NOT GLOB '*[^0-9a-f]*'),
    account_id     TEXT NOT NULL REFERENCES accounts(account_id)
      CHECK (typeof(account_id) = 'text' AND length(CAST(account_id AS BLOB)) = length(account_id)
      AND ((length(account_id) = 42 AND substr(account_id, 1, 2) = '0x'
            AND substr(account_id, 3) NOT GLOB '*[^0-9a-fA-F]*')
        OR (length(account_id) = 37 AND substr(account_id, 1, 5) = 'acct_'
            AND substr(account_id, 6) NOT GLOB '*[^0-9a-f]*'))),
    state          TEXT NOT NULL CHECK (state IN ('current', 'replaced')),
    addresses_hash TEXT NOT NULL CHECK (typeof(addresses_hash) = 'text' AND length(CAST(addresses_hash AS BLOB)) = 66 AND length(addresses_hash) = 66
      AND substr(addresses_hash, 1, 2) = '0x' AND substr(addresses_hash, 3) NOT GLOB '*[^0-9a-f]*'),
    kept_at        INTEGER NOT NULL CHECK (typeof(kept_at) = 'integer' AND kept_at BETWEEN 100000000000 AND 9007199254740991),
    replaced_at    INTEGER CHECK (replaced_at IS NULL OR (typeof(replaced_at) = 'integer' AND replaced_at BETWEEN 100000000000 AND 9007199254740991)),
    CHECK ((state = 'replaced') = (replaced_at IS NOT NULL))
  ) WITHOUT ROWID;
CREATE UNIQUE INDEX idx_recovery_kits_current
    ON recovery_kits(account_id) WHERE state = 'current';
CREATE TABLE recovery_kit_addresses (
    kit_id    TEXT NOT NULL REFERENCES recovery_kits(kit_id),
    kit_index INTEGER NOT NULL CHECK (typeof(kit_index) = 'integer' AND kit_index BETWEEN 0 AND 99),
    address   TEXT NOT NULL CHECK (typeof(address) = 'text' AND length(CAST(address AS BLOB)) = 42 AND length(address) = 42
      AND substr(address, 1, 2) = '0x' AND substr(address, 3) NOT GLOB '*[^0-9a-fA-F]*'
      AND lower(address) <> '0x0000000000000000000000000000000000000000'),
    PRIMARY KEY (kit_id, kit_index)
  ) WITHOUT ROWID;
CREATE UNIQUE INDEX idx_recovery_kit_addresses_address
    ON recovery_kit_addresses(lower(address));
CREATE TABLE guardian_accounts (
    guardian_account_id TEXT PRIMARY KEY NOT NULL CHECK (typeof(guardian_account_id) = 'text' AND length(CAST(guardian_account_id AS BLOB)) = 35
      AND length(guardian_account_id) = 35 AND substr(guardian_account_id, 1, 3) = 'ga_'
      AND substr(guardian_account_id, 4) NOT GLOB '*[^0-9a-f]*'),
    account_id     TEXT NOT NULL REFERENCES accounts(account_id)
      CHECK (typeof(account_id) = 'text' AND length(CAST(account_id AS BLOB)) = length(account_id)
      AND ((length(account_id) = 42 AND substr(account_id, 1, 2) = '0x'
            AND substr(account_id, 3) NOT GLOB '*[^0-9a-fA-F]*')
        OR (length(account_id) = 37 AND substr(account_id, 1, 5) = 'acct_'
            AND substr(account_id, 6) NOT GLOB '*[^0-9a-f]*'))),
    company_id     TEXT REFERENCES companies(company_id),
    chain_id       INTEGER NOT NULL CHECK (typeof(chain_id) = 'integer' AND chain_id > 0),
    address        TEXT NOT NULL CHECK (typeof(address) = 'text' AND length(CAST(address AS BLOB)) = 42 AND length(address) = 42
      AND substr(address, 1, 2) = '0x' AND substr(address, 3) NOT GLOB '*[^0-9a-fA-F]*'
      AND lower(address) <> '0x0000000000000000000000000000000000000000'),
    owner          TEXT NOT NULL CHECK (typeof(owner) = 'text' AND length(CAST(owner AS BLOB)) = 42 AND length(owner) = 42
      AND substr(owner, 1, 2) = '0x' AND substr(owner, 3) NOT GLOB '*[^0-9a-fA-F]*'
      AND lower(owner) <> '0x0000000000000000000000000000000000000000'),
    owner_kind     TEXT NOT NULL CHECK (owner_kind IN ('sign_in_wallet', 'owner_wallet')),
    kit_id         TEXT NOT NULL,
    kit_index      INTEGER NOT NULL,
    kit_address    TEXT NOT NULL,
    -- Decimal, below 2^128.
    salt_nonce     TEXT NOT NULL CHECK (typeof(salt_nonce) = 'text'
      AND length(CAST(salt_nonce AS BLOB)) = length(salt_nonce)
      AND length(salt_nonce) BETWEEN 1 AND 39 AND salt_nonce NOT GLOB '*[^0-9]*'
      AND (salt_nonce = '0' OR salt_nonce NOT GLOB '0*')
      AND (length(salt_nonce) < 39 OR salt_nonce < '340282366920938463463374607431768211456')),
    state          TEXT NOT NULL CHECK (state IN ('planned', 'created')),
    planned_at     INTEGER NOT NULL CHECK (typeof(planned_at) = 'integer' AND planned_at BETWEEN 100000000000 AND 9007199254740991),
    bound_at       INTEGER CHECK (bound_at IS NULL OR (typeof(bound_at) = 'integer' AND bound_at BETWEEN 100000000000 AND 9007199254740991)),
    created_at     INTEGER CHECK (created_at IS NULL OR (typeof(created_at) = 'integer' AND created_at BETWEEN 100000000000 AND 9007199254740991)),
    created_block  INTEGER CHECK (created_block IS NULL
      OR (typeof(created_block) = 'integer' AND created_block >= 0)),
    create_tx_hash TEXT CHECK (create_tx_hash IS NULL OR (typeof(create_tx_hash) = 'text' AND length(CAST(create_tx_hash AS BLOB)) = 66 AND length(create_tx_hash) = 66
      AND substr(create_tx_hash, 1, 2) = '0x' AND substr(create_tx_hash, 3) NOT GLOB '*[^0-9a-f]*')),
    -- When code was first read at the address, as planned or not.
    code_seen_at   INTEGER CHECK (code_seen_at IS NULL OR (typeof(code_seen_at) = 'integer' AND code_seen_at BETWEEN 100000000000 AND 9007199254740991)),
    out_of_use_at  INTEGER CHECK (out_of_use_at IS NULL OR (typeof(out_of_use_at) = 'integer' AND out_of_use_at BETWEEN 100000000000 AND 9007199254740991)),
    next_check_at  INTEGER NOT NULL CHECK (typeof(next_check_at) = 'integer' AND next_check_at BETWEEN 100000000000 AND 9007199254740991),
    checks         INTEGER NOT NULL DEFAULT 0 CHECK (typeof(checks) = 'integer' AND checks >= 0),
    FOREIGN KEY (kit_id, kit_index) REFERENCES recovery_kit_addresses(kit_id, kit_index),
    CHECK (lower(address) <> lower(owner) AND lower(address) <> lower(kit_address)
       AND lower(owner) <> lower(kit_address)),
    CHECK ((company_id IS NULL) = (bound_at IS NULL)),
    CHECK ((state = 'created') = (created_at IS NOT NULL AND created_block IS NOT NULL)),
    CHECK (state = 'planned' OR company_id IS NOT NULL)
  ) WITHOUT ROWID;
CREATE UNIQUE INDEX idx_guardian_accounts_address
    ON guardian_accounts(lower(address));
CREATE UNIQUE INDEX idx_guardian_accounts_kit_address
    ON guardian_accounts(lower(kit_address)) WHERE state = 'created' OR out_of_use_at IS NULL;
CREATE UNIQUE INDEX idx_guardian_accounts_company_in_use
    ON guardian_accounts(company_id) WHERE company_id IS NOT NULL AND out_of_use_at IS NULL;
CREATE UNIQUE INDEX idx_guardian_accounts_unbound
    ON guardian_accounts(account_id) WHERE company_id IS NULL AND out_of_use_at IS NULL;
CREATE UNIQUE INDEX idx_guardian_accounts_owner_wallet
    ON guardian_accounts(lower(owner))
    WHERE owner_kind = 'owner_wallet' AND (state = 'created' OR out_of_use_at IS NULL);
CREATE TABLE guardian_account_sends (
    tx_hash             TEXT PRIMARY KEY NOT NULL CHECK (typeof(tx_hash) = 'text' AND length(CAST(tx_hash AS BLOB)) = 66 AND length(tx_hash) = 66
      AND substr(tx_hash, 1, 2) = '0x' AND substr(tx_hash, 3) NOT GLOB '*[^0-9a-f]*'),
    guardian_account_id TEXT NOT NULL REFERENCES guardian_accounts(guardian_account_id),
    nonce               INTEGER NOT NULL CHECK (typeof(nonce) = 'integer' AND nonce >= 0),
    raw_tx              TEXT NOT NULL CHECK (raw_tx GLOB '0x?*'),
    gas                 INTEGER NOT NULL CHECK (typeof(gas) = 'integer' AND gas > 0),
    signed_at           INTEGER NOT NULL CHECK (typeof(signed_at) = 'integer' AND signed_at BETWEEN 100000000000 AND 9007199254740991),
    last_broadcast_at   INTEGER
      CHECK (last_broadcast_at IS NULL OR (typeof(last_broadcast_at) = 'integer' AND last_broadcast_at BETWEEN 100000000000 AND 9007199254740991)),
    -- Its nonce passed and no account came of it.
    dead_at             INTEGER CHECK (dead_at IS NULL OR (typeof(dead_at) = 'integer' AND dead_at BETWEEN 100000000000 AND 9007199254740991))
  ) WITHOUT ROWID;
CREATE INDEX idx_guardian_account_sends_account
    ON guardian_account_sends(guardian_account_id);
CREATE TRIGGER trg_recovery_kits_no_replace
  BEFORE INSERT ON recovery_kits FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM recovery_kits
                WHERE kit_id = NEW.kit_id
                   OR (account_id = NEW.account_id AND state = 'current'
                       AND NEW.state = 'current'))
  BEGIN
    SELECT RAISE(ABORT, 'recovery_kits: a kit is never written over');
  END;
CREATE TRIGGER trg_recovery_kits_replaced_once
  BEFORE UPDATE ON recovery_kits FOR EACH ROW
  WHEN NOT (OLD.state = 'current' AND NEW.state = 'replaced'
        AND NEW.kit_id IS OLD.kit_id AND NEW.account_id IS OLD.account_id
        AND NEW.addresses_hash IS OLD.addresses_hash AND NEW.kept_at IS OLD.kept_at)
  BEGIN
    SELECT RAISE(ABORT, 'recovery_kits: a kit is only replaced, once');
  END;
CREATE TRIGGER trg_recovery_kits_no_delete
  BEFORE DELETE ON recovery_kits
  BEGIN
    SELECT RAISE(ABORT, 'recovery_kits: a kit is never deleted');
  END;
CREATE TRIGGER trg_recovery_kit_addresses_no_replace
  BEFORE INSERT ON recovery_kit_addresses FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM recovery_kit_addresses
                WHERE (kit_id = NEW.kit_id AND kit_index = NEW.kit_index)
                   OR lower(address) = lower(NEW.address))
  BEGIN
    SELECT RAISE(ABORT, 'recovery_kit_addresses: an address is never written over');
  END;
CREATE TRIGGER trg_recovery_kit_addresses_one_role
  BEFORE INSERT ON recovery_kit_addresses FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM account_wallets WHERE lower(wallet) = lower(NEW.address))
    OR EXISTS (SELECT 1 FROM reserved_owner_wallets WHERE lower(wallet) = lower(NEW.address))
    OR EXISTS (SELECT 1 FROM guardian_accounts
                WHERE lower(NEW.address) IN (lower(address), lower(owner)))
  BEGIN
    SELECT RAISE(ABORT, 'recovery_kit_addresses: the address has another role');
  END;
CREATE TRIGGER trg_recovery_kit_addresses_no_update
  BEFORE UPDATE ON recovery_kit_addresses
  BEGIN
    SELECT RAISE(ABORT, 'recovery_kit_addresses: an address is written once');
  END;
CREATE TRIGGER trg_recovery_kit_addresses_no_delete
  BEFORE DELETE ON recovery_kit_addresses
  BEGIN
    SELECT RAISE(ABORT, 'recovery_kit_addresses: an address is never deleted');
  END;
CREATE TRIGGER trg_guardian_accounts_company
  BEFORE INSERT ON guardian_accounts FOR EACH ROW
  WHEN NEW.company_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM companies
                     WHERE company_id = NEW.company_id
                       AND lower(tenant_id) = lower(NEW.account_id))
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: a company is one of its own account');
  END;
CREATE TRIGGER trg_guardian_accounts_kit
  BEFORE INSERT ON guardian_accounts FOR EACH ROW
  WHEN NOT EXISTS (SELECT 1 FROM recovery_kit_addresses a JOIN recovery_kits k USING (kit_id)
                    WHERE a.kit_id = NEW.kit_id AND a.kit_index = NEW.kit_index
                      AND lower(a.address) = lower(NEW.kit_address)
                      AND k.account_id = NEW.account_id AND k.state = 'current')
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: the kit address is that of its number in its account''s current kit');
  END;
CREATE TRIGGER trg_guardian_accounts_one_role
  BEFORE INSERT ON guardian_accounts FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM account_wallets
                WHERE lower(wallet) IN (lower(NEW.address), lower(NEW.kit_address)))
    OR EXISTS (SELECT 1 FROM reserved_owner_wallets
                WHERE lower(wallet) IN (lower(NEW.address), lower(NEW.kit_address)))
    OR EXISTS (SELECT 1 FROM recovery_kit_addresses WHERE lower(address) = lower(NEW.owner))
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: an address has another role');
  END;
CREATE TRIGGER trg_guardian_accounts_owner
  BEFORE INSERT ON guardian_accounts FOR EACH ROW
  WHEN (NEW.owner_kind = 'owner_wallet'
      AND NOT EXISTS (SELECT 1 FROM reserved_owner_wallets
                       WHERE lower(wallet) = lower(NEW.owner) AND account_id = NEW.account_id))
    OR (NEW.owner_kind = 'sign_in_wallet'
      AND (NOT EXISTS (SELECT 1 FROM account_wallets
                        WHERE lower(wallet) = lower(NEW.owner) AND account_id = NEW.account_id)
        OR EXISTS (SELECT 1 FROM reserved_owner_wallets WHERE lower(wallet) = lower(NEW.owner))
        OR (EXISTS (SELECT 1 FROM founder_sign_ins
                     WHERE lower(sign_in_wallet) = lower(NEW.owner))
          AND NOT EXISTS (SELECT 1 FROM guardian_accounts
                           WHERE company_id = NEW.company_id AND account_id = NEW.account_id
                             AND owner_kind = 'sign_in_wallet'
                             AND lower(owner) = lower(NEW.owner)))))
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: the owner is not one its account may give');
  END;
CREATE TRIGGER trg_guardian_accounts_no_replace
  BEFORE INSERT ON guardian_accounts FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM guardian_accounts
                WHERE guardian_account_id = NEW.guardian_account_id
                   OR lower(address) = lower(NEW.address)
                   OR (out_of_use_at IS NULL AND company_id = NEW.company_id)
                   OR (out_of_use_at IS NULL AND company_id IS NULL AND NEW.company_id IS NULL
                       AND account_id = NEW.account_id)
                   OR ((state = 'created' OR out_of_use_at IS NULL)
                     AND (lower(kit_address) = lower(NEW.kit_address)
                       OR (owner_kind = 'owner_wallet' AND NEW.owner_kind = 'owner_wallet'
                           AND lower(owner) = lower(NEW.owner)))))
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: a row is never written over');
  END;
CREATE TRIGGER trg_guardian_accounts_born_planned
  BEFORE INSERT ON guardian_accounts FOR EACH ROW
  WHEN NEW.state IS NOT 'planned' OR NEW.created_at IS NOT NULL OR NEW.created_block IS NOT NULL
    OR NEW.create_tx_hash IS NOT NULL OR NEW.code_seen_at IS NOT NULL
    OR NEW.out_of_use_at IS NOT NULL OR NEW.checks IS NOT 0
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: a row is born planned');
  END;
CREATE TRIGGER trg_guardian_accounts_no_replace_by_update
  BEFORE UPDATE ON guardian_accounts FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM guardian_accounts
                WHERE guardian_account_id <> OLD.guardian_account_id
                  AND ((out_of_use_at IS NULL AND NEW.out_of_use_at IS NULL
                        AND company_id = NEW.company_id)
                    OR ((state = 'created' OR out_of_use_at IS NULL)
                      AND (NEW.state = 'created' OR NEW.out_of_use_at IS NULL)
                      AND (lower(kit_address) = lower(NEW.kit_address)
                        OR (owner_kind = 'owner_wallet' AND NEW.owner_kind = 'owner_wallet'
                            AND lower(owner) = lower(NEW.owner))))))
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: a row is never written over');
  END;
CREATE TRIGGER trg_guardian_accounts_company_bound
  BEFORE UPDATE ON guardian_accounts FOR EACH ROW
  WHEN NEW.company_id IS NOT NULL AND NEW.company_id IS NOT OLD.company_id
    AND NOT EXISTS (SELECT 1 FROM companies
                     WHERE company_id = NEW.company_id
                       AND lower(tenant_id) = lower(NEW.account_id))
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: a company is one of its own account');
  END;
CREATE TRIGGER trg_guardian_accounts_owner_bound
  BEFORE UPDATE ON guardian_accounts FOR EACH ROW
  WHEN OLD.company_id IS NULL AND NEW.company_id IS NOT NULL
    AND ((NEW.owner_kind = 'owner_wallet'
      AND NOT EXISTS (SELECT 1 FROM reserved_owner_wallets
                       WHERE lower(wallet) = lower(NEW.owner) AND account_id = NEW.account_id))
    OR (NEW.owner_kind = 'sign_in_wallet'
      AND (NOT EXISTS (SELECT 1 FROM account_wallets
                        WHERE lower(wallet) = lower(NEW.owner) AND account_id = NEW.account_id)
        OR EXISTS (SELECT 1 FROM reserved_owner_wallets WHERE lower(wallet) = lower(NEW.owner))
        OR (EXISTS (SELECT 1 FROM founder_sign_ins
                     WHERE lower(sign_in_wallet) = lower(NEW.owner))
          AND NOT EXISTS (SELECT 1 FROM guardian_accounts
                           WHERE company_id = NEW.company_id AND account_id = NEW.account_id
                             AND owner_kind = 'sign_in_wallet'
                             AND lower(owner) = lower(NEW.owner))))))
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: the owner is not one its account may give');
  END;
CREATE TRIGGER trg_guardian_accounts_live_send
  BEFORE UPDATE ON guardian_accounts FOR EACH ROW
  WHEN NEW.state = 'planned' AND NEW.out_of_use_at IS NOT NULL
    AND EXISTS (SELECT 1 FROM guardian_account_sends
                 WHERE guardian_account_id = OLD.guardian_account_id AND dead_at IS NULL)
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: what was sent for it can still land');
  END;
CREATE TRIGGER trg_guardian_accounts_written_once
  BEFORE UPDATE ON guardian_accounts FOR EACH ROW
  WHEN NOT (NEW.guardian_account_id IS OLD.guardian_account_id
        AND NEW.account_id IS OLD.account_id AND NEW.chain_id IS OLD.chain_id
        AND NEW.address IS OLD.address AND NEW.owner IS OLD.owner
        AND NEW.owner_kind IS OLD.owner_kind AND NEW.kit_id IS OLD.kit_id
        AND NEW.kit_index IS OLD.kit_index AND NEW.kit_address IS OLD.kit_address
        AND NEW.salt_nonce IS OLD.salt_nonce AND NEW.planned_at IS OLD.planned_at
        AND ((NEW.company_id IS OLD.company_id AND NEW.bound_at IS OLD.bound_at)
          OR (OLD.company_id IS NULL AND NEW.company_id IS NOT NULL AND OLD.state = 'planned'
            AND OLD.out_of_use_at IS NULL AND NEW.out_of_use_at IS NULL))
        AND ((NEW.state IS OLD.state AND NEW.created_at IS OLD.created_at
            AND NEW.created_block IS OLD.created_block
            AND NEW.create_tx_hash IS OLD.create_tx_hash)
          OR (OLD.state = 'planned' AND NEW.state = 'created'))
        AND (OLD.code_seen_at IS NULL OR NEW.code_seen_at IS OLD.code_seen_at)
        AND (OLD.out_of_use_at IS NULL OR NEW.out_of_use_at IS OLD.out_of_use_at))
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: a column is written once');
  END;
CREATE TRIGGER trg_guardian_accounts_no_delete
  BEFORE DELETE ON guardian_accounts
  BEGIN
    SELECT RAISE(ABORT, 'guardian_accounts: a row is never deleted');
  END;
CREATE TRIGGER trg_guardian_account_sends_of_a_planned_account
  BEFORE INSERT ON guardian_account_sends FOR EACH ROW
  WHEN NOT EXISTS (SELECT 1 FROM guardian_accounts g JOIN companies c USING (company_id)
                    WHERE g.guardian_account_id = NEW.guardian_account_id
                      AND g.state = 'planned' AND g.out_of_use_at IS NULL
                      AND c.status <> 'abandoned')
    OR EXISTS (SELECT 1 FROM guardian_account_sends
                WHERE guardian_account_id = NEW.guardian_account_id AND dead_at IS NULL)
  BEGIN
    SELECT RAISE(ABORT, 'guardian_account_sends: an account is planned, in use, of a company that goes on, and nothing sent for it can still land');
  END;
CREATE TRIGGER trg_guardian_account_sends_born_unsent
  BEFORE INSERT ON guardian_account_sends FOR EACH ROW
  WHEN NEW.last_broadcast_at IS NOT NULL OR NEW.dead_at IS NOT NULL
  BEGIN
    SELECT RAISE(ABORT, 'guardian_account_sends: a row is born before it is sent');
  END;
CREATE TRIGGER trg_guardian_account_sends_no_replace
  BEFORE INSERT ON guardian_account_sends FOR EACH ROW
  WHEN EXISTS (SELECT 1 FROM guardian_account_sends WHERE tx_hash = NEW.tx_hash)
  BEGIN
    SELECT RAISE(ABORT, 'guardian_account_sends: a row is never written over');
  END;
CREATE TRIGGER trg_guardian_account_sends_written_once
  BEFORE UPDATE ON guardian_account_sends FOR EACH ROW
  WHEN NOT (NEW.tx_hash IS OLD.tx_hash AND NEW.guardian_account_id IS OLD.guardian_account_id
        AND NEW.nonce IS OLD.nonce AND NEW.raw_tx IS OLD.raw_tx AND NEW.gas IS OLD.gas
        AND NEW.signed_at IS OLD.signed_at
        AND (OLD.dead_at IS NULL OR NEW.dead_at IS OLD.dead_at))
  BEGIN
    SELECT RAISE(ABORT, 'guardian_account_sends: a column is written once');
  END;
CREATE TRIGGER trg_guardian_account_sends_no_delete
  BEFORE DELETE ON guardian_account_sends
  BEGIN
    SELECT RAISE(ABORT, 'guardian_account_sends: a row is never deleted');
  END;
CREATE TABLE founding_applications (
      id TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL,
      email TEXT NOT NULL,
      x_handle TEXT,
      agent_name TEXT NOT NULL,
      description TEXT NOT NULL,
      utm TEXT,
      via TEXT NOT NULL DEFAULT 'web' CHECK (via IN ('web','mcp')),
      status TEXT NOT NULL DEFAULT 'new'
        CHECK (status IN ('new','shortlist','winner','rejected','waitlist')),
      UNIQUE (email),
      UNIQUE (x_handle)
    );
CREATE INDEX idx_founding_applications_created
      ON founding_applications(created_at DESC);
CREATE INDEX idx_founding_applications_status
      ON founding_applications(status, created_at DESC);
INSERT INTO meta ("key", "value") VALUES ('formation_company_rekey_2026_08_26', '1');
INSERT INTO meta ("key", "value") VALUES ('apikey_capability_provision_backfill', '1');
INSERT INTO meta ("key", "value") VALUES ('legal_bodies_schema_version', '3');
INSERT INTO meta ("key", "value") VALUES ('funnel_first_seen_since', '1798573267229');
INSERT INTO meta ("key", "value") VALUES ('funnel_first_seen_recorded_since', '1798573267229');
INSERT INTO meta ("key", "value") VALUES ('accounts_backfill_2026_12', '1798573267244');
