-- =====================================================================
--  Template: one audit table per audited table
--
--  Replace <BASE> with the table being audited, e.g.
--      <BASE> = TXN_VEHICLE_LOG   ->  TXN_VEHICLE_LOG_AUDITS
--      <BASE> = MST_USER          ->  MST_USER_AUDITS
--
--  Keep these four columns exactly as named:
--      AUDITABLE_TYPE, AUDITABLE_ID, ACTION, CHANGES
--  The reporting app detects audit tables by that column set, never by
--  table name, so a new table appears on /audits.html with no code
--  change. Rename or drop one of the four and the table becomes
--  invisible to the app.
--
--  Keep the `_AUDITS` suffix. The app also resolves <TABLE>_AUDITS back
--  to <TABLE>, which is stronger evidence than AUDITABLE_TYPE (a display
--  label). With both present it reports them as mutually confirmed.
-- =====================================================================

CREATE TABLE `<BASE>_AUDITS` (
  `ID`              bigint unsigned NOT NULL AUTO_INCREMENT,

  -- Constant per table in this layout, e.g. 'Vehicle Log'. Kept so the
  -- format stays uniform and a central table remains possible.
  `AUDITABLE_TYPE`  varchar(50)     NOT NULL,
  -- The <BASE>.ID this entry describes. No foreign key: audit rows must
  -- outlive the record, including a hard delete.
  `AUDITABLE_ID`    bigint          NOT NULL,
  `AUDITABLE_LABEL` varchar(255)        NULL DEFAULT NULL,

  `ACTION`          ENUM('create','update','delete','restore') NOT NULL,

  `USER_ID`         bigint              NULL DEFAULT NULL,
  `USER_NAME`       varchar(150)        NULL DEFAULT NULL,
  `USER_EMAIL`      varchar(255)        NULL DEFAULT NULL,

  -- { "<COLUMN>": { "old": …, "new": …, "label": "…",
  --                 "old_display": "…", "new_display": "…" } }
  `CHANGES`         json            NOT NULL,

  `IP_ADDRESS`      varchar(45)         NULL DEFAULT NULL,
  `CREATED_ON`      datetime(6)     NOT NULL DEFAULT CURRENT_TIMESTAMP(6),

  PRIMARY KEY (`ID`),
  KEY `IDX_<BASE>_AUD_TARGET`  (`AUDITABLE_TYPE`, `AUDITABLE_ID`),
  KEY `IDX_<BASE>_AUD_RECORD`  (`AUDITABLE_ID`),
  KEY `IDX_<BASE>_AUD_USER`    (`USER_ID`),
  KEY `IDX_<BASE>_AUD_CREATED` (`CREATED_ON`),
  KEY `IDX_<BASE>_AUD_ACTION`  (`ACTION`, `CREATED_ON`),

  CONSTRAINT `CHK_<BASE>_AUD_CHANGES`
    CHECK (JSON_TYPE(`CHANGES`) = 'OBJECT')

) ENGINE=InnoDB
  DEFAULT CHARSET=utf8mb4
  COLLATE=utf8mb4_0900_ai_ci
  COMMENT='Audit trail for <BASE>';


-- =====================================================================
--  Writing rules — the four verbs
-- =====================================================================
--
--  create   every column the insert set.  old = null throughout.
--
--  update   only the columns that actually changed. Writing unchanged
--           columns is allowed but makes every entry look like a full
--           rewrite.
--
--  delete   soft delete. IS_DELETED 0 -> 1, plus the rest of the row
--           mirrored into `old` with new = null, so the record can be
--           reconstructed from the audit entry alone.
--
--  restore  IS_DELETED 1 -> 0. Use this verb, not 'update'.
--           Without it an un-delete is indistinguishable from an
--           ordinary edit and can only be found by reading the JSON:
--
--               WHERE JSON_EXTRACT(`CHANGES`,'$.IS_DELETED.old') = 1
--                 AND JSON_EXTRACT(`CHANGES`,'$.IS_DELETED.new') = 0
--
--           instead of  WHERE ACTION = 'restore', which uses an index.
--           These are real events: MST_VEHICLE_AUDIT contains 367 of
--           them, so the old snapshot format already distinguishes them
--           and this format should not lose that.
--
--  `old` and `new` are the audited fact and must always be written.
--  `label` and the `_display` captions are presentation only, resolved
--  once at write time and never again — so they may disagree with the
--  referenced row later. Never store a caption without its raw value.
-- =====================================================================
