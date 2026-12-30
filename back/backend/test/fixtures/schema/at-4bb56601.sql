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
      updated_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    , per_tx_cap TEXT, trust_policy TEXT, root_passkey_id TEXT, wallet_provider TEXT, circle_wallet_set_id TEXT, circle_operator_wallet_id TEXT, circle_pocket_wallet_id TEXT, pocket_address TEXT, previous_operator TEXT, operator_rotated_at INTEGER, public_id TEXT, formation_provider TEXT, formation_environment TEXT, ein_real TEXT, formation_filed_at INTEGER, formation_filing_number TEXT, oa_manifest_version INTEGER, oa_manifest_anchored_hash TEXT, oa_manifest_pending_hash TEXT, oa_amendment_executable_at INTEGER, oa_manifest_pending_version INTEGER, company_id TEXT);
CREATE INDEX idx_entities_agent_id ON entities(agent_id);
CREATE INDEX idx_entities_owner_tenant ON entities(owner_tenant_id);
CREATE TABLE documents (
      id         TEXT PRIMARY KEY,
      oa_hash    TEXT,
      path       TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    , entity_key TEXT, doc_type TEXT, sha256 TEXT, content_type TEXT, size INTEGER, provider_doc_id TEXT, company_id TEXT);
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
    );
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
    );
CREATE TABLE api_keys (
      id           TEXT PRIMARY KEY,
      owner_tenant TEXT NOT NULL,
      hash         TEXT NOT NULL,
      label        TEXT,
      created_at   INTEGER NOT NULL,
      revoked_at   INTEGER
    , entity_id TEXT, capability TEXT, expires_at INTEGER);
CREATE INDEX idx_api_keys_hash ON api_keys(hash);
CREATE TABLE passkeys (
      id           TEXT PRIMARY KEY,
      owner_tenant TEXT NOT NULL,
      name         TEXT,
      challenge    TEXT NOT NULL,
      attestation  TEXT NOT NULL,
      created_at   INTEGER NOT NULL,
      revoked_at   INTEGER
    );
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
      human_id   TEXT NOT NULL,
      resource   TEXT NOT NULL,
      used       INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (human_id, resource)
    );
CREATE TABLE world_human_cache (
      agent_address TEXT PRIMARY KEY,
      human_id      TEXT NOT NULL,
      cached_at     INTEGER NOT NULL
    );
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
      updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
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
      valid_before INTEGER NOT NULL,
      payer_address TEXT,
      -- Persisted BEFORE broadcast (the bridge-legs rule): a crash mid-settle re-broadcasts the
      -- SAME signed transaction rather than re-quoting, which is how a double charge is avoided.
      raw_tx      BLOB,
      tx_hash     TEXT,
      attempt     INTEGER NOT NULL DEFAULT 0,
      refund_tx_hash TEXT,
      created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
CREATE UNIQUE INDEX idx_formation_payments_one_live
      ON formation_payments(company_id, product) WHERE status IN ('quoted','settling');
CREATE INDEX idx_formation_payments_company
      ON formation_payments(company_id, status);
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
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      deleted_at TEXT
    );
CREATE TABLE meta (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
CREATE UNIQUE INDEX idx_entities_public_id ON entities(public_id);
CREATE INDEX idx_formation_parties_tenant ON formation_parties(tenant_id);
CREATE UNIQUE INDEX idx_formation_parties_company
    ON formation_parties(company_id);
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
INSERT INTO meta ("key", "value") VALUES ('formation_company_rekey_2026_08_26', '1');
INSERT INTO meta ("key", "value") VALUES ('apikey_capability_provision_backfill', '1');
